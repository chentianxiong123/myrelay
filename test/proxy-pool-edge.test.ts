import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { Router } from "../src/router.ts";
import { normalizeExits, normalizeProxyPools, type AppConfig } from "../src/config.ts";
import { applyTestOutcomes } from "../src/test-run.ts";
import { egressProxyForInstance } from "../src/routes/panel.ts";

const HOUR = 3_600_000;

function baseCfg(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    bind: "127.0.0.1", port: 8787, token: "", panelLogin: false, panelPassword: "",
    autoCheckUpgrade: false, logLevel: "error", dailyTest: { enabled: false, hour: 4, minute: 0, concurrency: 3 },
    logPath: "logs", default: "t", strategy: "sticky",
    cooldownMs: 30000, quotaCooldownMs: 120000, cooldownStrategy: "linear", cooldownMaxMs: 1800000,
    cooldownRules: [], testPrompt: "", sticky: { persist: false, ttlSeconds: 86400, maxEntries: 10000, requireSession: false },
    stats: { blockCount: 20, blockMinutes: 10 }, monitor: { errorRateThreshold: 10 },
    templates: { t: { type: "openai", upstream: "http://up", models: ["m"] } },
    instances: [{ id: "i1", template: "t", name: "inst", enabled: true, proxyPool: "p" }],
    exits: {
      e1: { url: "http://127.0.0.1:10001", type: "http", isActive: true, noProxy: "" },
      e2: { url: "http://127.0.0.1:10002", type: "http", isActive: true, noProxy: "" },
    },
    proxyPools: { p: { exits: ["e1", "e2"], strategy: "round-robin", retryAttempts: 1, isActive: true } },
    ...overrides,
  };
}

function fakeRouter(cfg: AppConfig, behavior: (proxy: string) => any, calls?: string[]) {
  const r = new Router(cfg);
  const tpl: any = {
    type: "openai",
    models: () => ["m"],
    async chat(_m: string, _b: any, _h: any, inst: any) {
      calls?.push(inst.proxy ?? "");
      return behavior(inst.proxy ?? "");
    },
  };
  r.templates.set("t", tpl);
  return r;
}

function jsonBody(res: any): Promise<string> {
  return new Response(res.body).text();
}

describe("配置归一化边缘", () => {
  it("exits 类型推断：socks5 / ech / 本机（local）", () => {
    const ex = normalizeExits({
      exits: {
        a: { url: "socks5://1.2.3.4:1080" },
        b: { url: "ECH" },
        c: { url: "本机" },
      },
    });
    expect(ex.a.type).toBe("socks5");
    expect(ex.b.type).toBe("ech");
    expect(ex.c.type).toBe("local");
    expect(Object.keys(ex).length).toBe(3);
  });

  it("旧格式单值 proxyPools 与新 pools 可以共存，各自归位", () => {
    const raw = {
      exits: { x: { url: "http://127.0.0.1:1", isActive: false } },
      proxyPools: {
        old1: { proxyUrl: "http://127.0.0.1:2", type: "socks5" },
        newp: { exits: ["x"], strategy: "round-robin", retryAttempts: 3 },
      },
    };
    const exits = normalizeExits(raw);
    expect(exits.old1.type).toBe("socks5");
    expect(exits.x.isActive).toBe(false);
    const pools = normalizeProxyPools(raw.proxyPools);
    expect(Object.keys(pools)).toEqual(["newp"]);
    expect(pools.newp.exits).toEqual(["x"]);
    expect(pools.newp.retryAttempts).toBe(3);
  });

  it("空/非法 exits 项被丢弃，池 exits 去重", () => {
    expect(normalizeExits({ exits: { a: null, b: "x" } })).toEqual({});
    const pools = normalizeProxyPools({ p: { exits: ["a", "a", "  ", 123]} });
    expect(pools.p.exits).toEqual(["a"]);
  });
});

describe("Gateway：出口/池选择细节", () => {
  it("round-robin 按顺序循环；random 只从健康集合里选", () => {
    const cfg = baseCfg();
    const g = new Gateway("sticky", 30000);
    const pool = { ...cfg.proxyPools.p, strategy: "round-robin" as const };
    expect(g.pickPoolExit("i1", "p", pool, cfg.exits)).toBe("e1");
    expect(g.pickPoolExit("i1", "p", pool, cfg.exits)).toBe("e2");
    expect(g.pickPoolExit("i1", "p", pool, cfg.exits)).toBe("e1");
    // exclude 生效
    expect(g.pickPoolExit("i1", "p", pool, cfg.exits, new Set(["e1"]))).toBe("e2");
    // 冷却后 random 只会选到剩下那个
    const rp = { ...cfg.proxyPools.p, strategy: "random" as const };
    g.exitFail("e1");
    for (let i = 0; i < 20; i++) expect(g.pickPoolExit("i1", "p", rp, cfg.exits)).toBe("e2");
  });

  it("出口不存在 / 已停用的成员不进候选", () => {
    const cfg = baseCfg({
      exits: {
        e1: { url: "http://127.0.0.1:10001", isActive: false, noProxy: "" },
        e2: { url: "http://127.0.0.1:10002", isActive: true, noProxy: "" },
      },
      proxyPools: { p: { exits: ["e1", "missing", "e2"], strategy: "random" } },
    });
    const g = new Gateway("sticky", 30000);
    expect(g.poolCandidates("i1", cfg.proxyPools.p, cfg.exits)).toEqual(["e2"]);
  });

  it("出口冷却到期后自动恢复候选", () => {
    const g = new Gateway("sticky", 30000);
    const cfg = baseCfg();
    const real = Date.now;
    try {
      let t = 1_000_000;
      Date.now = () => t;
      g.exitFail("e1");
      expect(g.poolCandidates("i1", cfg.proxyPools.p, cfg.exits)).toEqual(["e2"]);
      t += 24 * 3600 * 1000 + 1000; // exitCooldownMs 默认 24h
      expect(g.poolCandidates("i1", cfg.proxyPools.p, cfg.exits).sort()).toEqual(["e1", "e2"]);
    } finally {
      Date.now = real;
    }
  });

  it("exitFail 直接踢出：冷却 exitCooldownMs（默认 24h），不再短退避", () => {
    const g = new Gateway("sticky", 30000, undefined, undefined, 120000, "exponential", 5000);
    g.exitFail("e1");
    const left = g.status().exitHealth.e1.cooldownLeftMs;
    expect(left).toBeGreaterThan(23 * 3600 * 1000);
    expect(left).toBeLessThanOrEqual(24 * 3600 * 1000);
  });

  it("pairFail 无规则时走模板 quotaCooldownMs 覆盖", () => {
    const cfg = baseCfg({
      templates: { t: { type: "openai", upstream: "http://up", models: ["m"], quotaCooldownMs: 5000 } },
    });
    const g = new Gateway("sticky", 30000, undefined, undefined, 120000, "fixed", 1800000, []);
    g.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "limit");
    const left = g.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    expect(left).toBeGreaterThan(4000);
    expect(left).toBeLessThanOrEqual(5000);
  });

  it("pairFail 规则 minFails：第一次不命中走默认，第二次命中规则", () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "连败才冻", status: [429], templates: ["t"], minFails: 2, cooldownMs: 1000, strategy: "fixed" }],
    });
    const g = new Gateway("sticky", 30000, undefined, undefined, 120000, "fixed", 1800000, cfg.cooldownRules);
    g.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "limit");
    const first = g.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    expect(first).toBeGreaterThan(60000); // 默认 quotaCooldownMs=120000
    g.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "limit");
    const second = g.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    expect(second).toBeLessThanOrEqual(1000);
  });

  it("pairOk/exitOk 清冷却，pairFail 不影响别的实例", () => {
    const g = new Gateway("sticky", 30000);
    g.exitFail("e1");
    g.pairFail("i1", "e1", 500, undefined, undefined, "err");
    expect(g.exitHealthy("e1")).toBe(false);
    g.exitOk("e1");
    expect(g.exitHealthy("e1")).toBe(true);
    expect(g.pairHealthy("i1", "e1")).toBe(false); // pair 仍冷却
    g.pairOk("i1", "e1");
    expect(g.pairHealthy("i1", "e1")).toBe(true);
  });

  it("快照/恢复（等价重启）：exitHealth / pairHealth 不丢，过期项不落盘", () => {
    const cfg = baseCfg();
    const g = new Gateway("sticky", 30000, undefined, undefined, 120000, "fixed", 1800000, [
      { name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" },
    ]);
    g.exitFail("e1");
    g.pairFail("i1", "e2", 429, cfg.instances, cfg.templates, "x");
    const seedPool = { exitHealth: g.snapshotExits(), pairHealth: g.snapshotPairs() };
    expect(Object.keys(seedPool.exitHealth)).toEqual(["e1"]);
    expect(Object.keys(seedPool.pairHealth)).toEqual(["i1\u0000e2"]);
    const g2 = new Gateway("sticky", 30000, undefined, undefined, 120000, "fixed", 1800000, [], undefined, undefined, undefined, seedPool);
    expect(g2.exitHealthy("e1")).toBe(false);
    expect(g2.pairHealthy("i1", "e2")).toBe(false);
    expect(g2.pairHealthy("i2", "e2")).toBe(true); // 别的实例不受影响
    // 过期后 snapshot 不再带
    const real = Date.now;
    try {
      Date.now = () => real() + 25 * HOUR;
      expect(g2.exitHealthy("e1")).toBe(true);
      expect(g2.pairHealthy("i1", "e2")).toBe(true);
      // 快照里 cooldownUntil 归零（只留 fails 计数，便于降权）
      expect(g2.snapshotExits().e1?.cooldownUntil ?? 0).toBe(0);
      expect(g2.snapshotPairs()["i1\u0000e2"]?.cooldownUntil ?? 0).toBe(0);
    } finally {
      Date.now = real;
    }
  });

  it("reset 清空出口/实例×出口状态", () => {
    const g = new Gateway("sticky", 30000);
    g.exitFail("e1");
    g.pairFail("i1", "e2", 429);
    g.reset();
    expect(g.exitHealthy("e1")).toBe(true);
    expect(g.pairHealthy("i1", "e2")).toBe(true);
  });
});

describe("Router：池请求/重试/嵌入/兼容分支", () => {
  it("retryAttempts=0：传输失败不重试，直接返回 502，且只记出口不记实例", async () => {
    const cfg = baseCfg({ proxyPools: { p: { exits: ["e1", "e2"], strategy: "round-robin", retryAttempts: 0 } } });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 502, body: null, errorText: "ECONNREFUSED", transport: true }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(502);
    expect(calls.length).toBe(1);
    expect(calls[0]).toBe("http://127.0.0.1:10001");
    expect(r.gateway.exitHealthy("e1")).toBe(false);
    expect(r.gateway.exitHealthy("e2")).toBe(true);
    expect(r.status().health["i1"]).toBeUndefined();
  });

  it("重试次数用尽后返回最后错误，未尝试的出口不受影响", async () => {
    const cfg = baseCfg({
      exits: {
        e1: { url: "http://127.0.0.1:10001", isActive: true, noProxy: "" },
        e2: { url: "http://127.0.0.1:10002", isActive: true, noProxy: "" },
        e3: { url: "http://127.0.0.1:10003", isActive: true, noProxy: "" },
      },
      proxyPools: { p: { exits: ["e1", "e2", "e3"], strategy: "round-robin", retryAttempts: 1 } },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 502, body: null, errorText: "dead", transport: true }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(502);
    expect(calls.length).toBe(2); // 1 次初始 + 1 次重试
    expect(new Set(calls).size).toBe(2); // 换了一个出口，不重复打同一个
    const used = ["e1", "e2", "e3"].filter((_, i) => calls.includes(`http://127.0.0.1:${10001 + i}`));
    for (const n of used) expect(r.gateway.exitHealthy(n)).toBe(false);
    expect(["e1", "e2", "e3"].filter(n => !used.includes(n)).every(n => r.gateway.exitHealthy(n))).toBe(true);
  });

  it("池策略 round-robin：连续两次成功分别走 e1、e2", async () => {
    const cfg = baseCfg();
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }), calls);
    const pick = r.pick("m", "s1");
    await r.chat((pick as any).resolved, {});
    await r.chat((pick as any).resolved, {});
    expect(calls).toEqual(["http://127.0.0.1:10001", "http://127.0.0.1:10002"]);
  });

  it("HTTP 500 按默认退避冷却 (实例,出口)，不会重试换出口", async () => {
    const cfg = baseCfg();
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 500, body: new Response("err").body, errorText: "upstream boom" }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(500);
    expect(calls.length).toBe(1);
    expect(Object.keys(r.status().pairHealth).length).toBe(1);
    expect(r.status().health["i1"]).toBeUndefined();
  });

  it("额度类 429 按 (实例,出口) 冷却，不冷却实例；同请求内换下一个出口重试成功", async () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" }],
      proxyPools: { p: { exits: ["e1", "e2"], strategy: "round-robin", retryAttempts: 1 } },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, (proxy) => proxy.includes("10001")
      ? { status: 429, body: new Response("limit").body, errorText: "Free usage limit reached" }
      : { status: 200, body: null }, calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(200);
    expect(calls.length).toBe(2);
    expect(r.status().health["i1"]).toBeUndefined();          // 实例不冻结
    expect(r.gateway.pairHealthy("i1", "e1")).toBe(false);    // 429 的 (实例,出口) 冷却
    expect(r.gateway.pairHealthy("i1", "e2")).toBe(true);     // 换到 e2 成功
  });

  it("额度类 429 全部候选耗尽：返回最后 429，pair 全冷却，实例不冷却，下次直接 503 pool_exhausted", async () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" }],
      proxyPools: { p: { exits: ["e1", "e2"], strategy: "round-robin", retryAttempts: 5 } },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 429, body: new Response("limit").body, errorText: "limit" }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(429);
    expect(calls.length).toBe(2);
    expect(Object.keys(r.status().pairHealth).length).toBe(2);
    expect(r.status().health["i1"]).toBeUndefined();
    const res2 = await r.chat((pick as any).resolved, {});
    expect(res2.status).toBe(503);
    expect(await jsonBody(res2)).toContain("pool_exhausted");
    expect(calls.length).toBe(2); // 冷却后不再路由
  });

  it("ban 规则（401 invalid api key）冷却升级为实例永久隔离", async () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "无效密钥", status: [401], keywords: ["invalid api key"], action: "ban" }],
    });
    const r = fakeRouter(cfg, () => ({ status: 401, body: new Response("invalid_api_key").body, errorText: "invalid_api_key" }));
    const pick = r.pick("m", "s1");
    await r.chat((pick as any).resolved, {});
    expect(r.status().health["i1"]?.banned).toBe(true);
  });

  it("forceExit（内部测试）：即使该出口已冷却/停用，也强制走它并带回 exitName", async () => {
    const cfg = baseCfg({
      exits: {
        e1: { url: "http://127.0.0.1:10001", isActive: false, noProxy: "" },
        e2: { url: "http://127.0.0.1:10002", isActive: true, noProxy: "" },
      },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {}, undefined, undefined, { silent: true, forceExit: "e1" });
    expect(res.exitName).toBe("e1");
    expect(calls).toEqual(["http://127.0.0.1:10001"]);
    expect(res.status).toBe(200);
  });

  it("silent 模式不修改任何健康状态（成功不复活冷却）", async () => {
    const cfg = baseCfg({ cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" }] });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    r.gateway.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "x");
    const before = r.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    const pick = r.pick("m", "s1");
    await r.chat((pick as any).resolved, {}, undefined, undefined, { silent: true, forceExit: "e1" });
    expect(r.status().pairHealth["i1\u0000e1"].cooldownLeftMs).toBeGreaterThan(before - 5000);
  });

  it("池成员全停用 → 503 pool_exhausted，无实例冷却", async () => {
    const cfg = baseCfg({
      exits: {
        e1: { url: "http://127.0.0.1:10001", isActive: false, noProxy: "" },
        e2: { url: "http://127.0.0.1:10002", isActive: false, noProxy: "" },
      },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }), calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(503);
    expect(await jsonBody(res)).toContain("pool_exhausted");
    expect(calls.length).toBe(0);
    expect(r.status().health["i1"]).toBeUndefined();
  });

  it("单出口绑定：传输失败冷却实例本身，同时记出口连通失败；成功会清 health", async () => {
    const cfg = baseCfg({
      instances: [{ id: "i2", template: "t", name: "单出口", enabled: true, exit: "e1" }],
      proxyPools: {},
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 502, body: null, errorText: "timeout", transport: true }), calls);
    const pick = r.pick("m", "s2");
    expect(calls.length).toBe(0);
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(502);
    expect(r.status().health["i2"]?.cooldownLeftMs).toBeGreaterThan(0);
    expect(r.gateway.exitHealthy("e1")).toBe(false);
    expect(calls[0]).toBe("http://127.0.0.1:10001");
  });

  it("兼容旧数据：instance.proxyPool 指向出口名时按出口解析", async () => {
    const cfg = baseCfg({
      instances: [{ id: "legacy", template: "t", name: "旧实例", enabled: true, proxyPool: "e1" }],
      proxyPools: {},
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }), calls);
    const pick = r.pick("m", "s3");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(200);
    expect(res.exitName).toBe("e1");
    expect(calls).toEqual(["http://127.0.0.1:10001"]);
  });

  it("兼容 ECH：proxyPool='ech' 仍走 ECH 分支，拿到 proxy='ECH'", async () => {
    const cfg = baseCfg({
      instances: [{ id: "ech1", template: "t", name: "ech", enabled: true, proxyPool: "ech" }],
      proxyPools: {},
      exits: {},
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }), calls);
    const pick = r.pick("m", "s4");
    await r.chat((pick as any).resolved, {});
    expect(calls).toEqual(["ECH"]);
  });

  it("embed 走池：成功记 ok/exitOk/pairOk；传输失败只记出口", async () => {
    const cfg = baseCfg();
    let mode: "ok" | "fail" = "ok";
    const r = new Router(cfg);
    r.templates.set("t", {
      type: "openai", models: () => ["m"],
      async chat() { return { status: 200, body: null }; },
      async embed() { return mode === "ok" ? { status: 200, body: null } : { status: 502, body: null, transport: true }; },
    } as any);
    const pick = r.pick("m", "s5");
    const res = await r.embed((pick as any).resolved, {});
    expect(res.status).toBe(200);
    const beforeCalls = Object.keys(r.status().pairHealth).length;
    expect(beforeCalls).toBe(0);
    mode = "fail";
    r.gateway.exitFail("e1");
    const res2 = await r.embed((pick as any).resolved, {});
    expect(res2.status).toBe(502);
    expect(r.status().health["i1"]).toBeUndefined();
  });
});

describe("applyTestOutcomes：更多池归因", () => {
  it("绑池实例测试成功：清掉 (实例,出口) 冷却", () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" }],
    });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    r.gateway.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "x");
    expect(r.gateway.pairHealthy("i1", "e1")).toBe(false);
    applyTestOutcomes(r, cfg, [{ id: "i1", ok: true, status: 200, exitName: "e1" }]);
    expect(r.gateway.pairHealthy("i1", "e1")).toBe(true);
  });

  it("绑池实例测试 401 ban 规则 → 实例隔离", () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "无效密钥", status: [401], keywords: ["invalid api key"], action: "ban" }],
    });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    applyTestOutcomes(r, cfg, [{ id: "i1", ok: false, status: 401, error: "invalid api key", exitName: "e1" }]);
    expect(r.status().health["i1"]?.banned).toBe(true);
  });

  it("非池实例（直连/无绑定）仍走实例级冷却", () => {
    const cfg = baseCfg({
      instances: [{ id: "i3", template: "t", name: "直连", enabled: true }],
      proxyPools: {},
    });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    applyTestOutcomes(r, cfg, [{ id: "i3", ok: false, status: 500, error: "boom" }]);
    expect(r.status().health["i3"]?.cooldownLeftMs).toBeGreaterThan(0);
  });
});

describe("egressProxyForInstance（面板探测用）", () => {
  const cfg = baseCfg();
  const r = { gateway: new Gateway("sticky", 30000) };

  it("单出口 → 出口 url", () => {
    expect(egressProxyForInstance(cfg, r, { id: "x", exit: "e1" })).toBe("http://127.0.0.1:10001");
  });
  it("池 → 从未冷却出口里选一个 url", () => {
    const u = egressProxyForInstance(cfg, r, { id: "x", proxyPool: "p" });
    expect(u === "http://127.0.0.1:10001" || u === "http://127.0.0.1:10002").toBe(true);
  });
  it("池内出口全冷却 → null（拒绝直连）", () => {
    const g = new Gateway("sticky", 30000);
    g.exitFail("e1"); g.exitFail("e2");
    expect(egressProxyForInstance(cfg, { gateway: g }, { id: "x", proxyPool: "p" })).toBeNull();
  });
  it("绑定的出口/池不存在 → null（拒绝直连）", () => {
    expect(egressProxyForInstance(cfg, r, { id: "x", exit: "nope" })).toBeNull();
    expect(egressProxyForInstance(cfg, r, { id: "x", proxyPool: "nope" })).toBeNull();
  });
  it("直连 / ECH / 旧 proxyPool 指向出口名", () => {
    expect(egressProxyForInstance(cfg, r, { id: "x" })).toBe("");
    expect(egressProxyForInstance(cfg, r, { id: "x", proxyPool: "ech" })).toBe("ECH");
    expect(egressProxyForInstance(baseCfg({ proxyPools: {} }), r, { id: "x", proxyPool: "e1" })).toBe("http://127.0.0.1:10001");
  });
});
