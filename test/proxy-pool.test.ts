import { describe, expect, it } from "bun:test";
import { normalizeExits, normalizeProxyPools, type AppConfig } from "../src/config.ts";
import { Gateway } from "../src/gateway.ts";
import { Router } from "../src/router.ts";
import { applyTestOutcomes } from "../src/test-run.ts";
import { loadState, saveState, mergeState, type PersistedState } from "../src/state-store.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  r.templates.set("t", {
    type: "openai",
    models: () => ["m"],
    async chat(_m: string, _b: any, _h: any, inst: any) {
      calls?.push(inst.proxy);
      return behavior(inst.proxy);
    },
  } as any);
  return r;
}

describe("出口 / 代理池配置规范化", () => {
  it("旧格式单值 proxyPools 加载时当成出口；新格式 pools 只认 exits 数组", () => {
    const raw = {
      proxyPools: {
        "香港01": { proxyUrl: "http://127.0.0.1:10000", type: "http", isActive: true },
        "池A": { exits: ["香港01"] },
      },
    };
    const exits = normalizeExits(raw);
    expect(exits["香港01"].url).toBe("http://127.0.0.1:10000");
    const pools = normalizeProxyPools(raw.proxyPools);
    expect(Object.keys(pools)).toEqual(["池A"]);
    expect(pools["池A"].exits).toEqual(["香港01"]);
    expect(pools["池A"].retryAttempts).toBe(1);
    expect(pools["池A"].strategy).toBe("random");
  });

  it("retryAttempts 夹在 0..5，strategy 归一", () => {
    const pools = normalizeProxyPools({
      p: { exits: ["a", "a", "b"], retryAttempts: 99, strategy: "round-robin" },
    });
    expect(pools.p.exits).toEqual(["a", "b"]);
    expect(pools.p.retryAttempts).toBe(1); // 越界回退默认
    expect(pools.p.strategy).toBe("round-robin");
  });
});

describe("Gateway：出口健康与实例×出口健康", () => {
  it("exitFail 短冷却并过滤候选；exitOk 恢复", () => {
    const g = new Gateway("sticky", 30000);
    const exits = baseCfg().exits;
    const pool = baseCfg().proxyPools.p;
    expect(g.poolCandidates("i1", pool, exits).sort()).toEqual(["e1", "e2"]);
    g.exitFail("e1");
    expect(g.exitHealthy("e1")).toBe(false);
    expect(g.poolCandidates("i1", pool, exits)).toEqual(["e2"]);
    g.exitOk("e1");
    expect(g.poolCandidates("i1", pool, exits).sort()).toEqual(["e1", "e2"]);
  });

  it("pairFail 按规则冷却 (实例,出口)，不冷却实例本身；ban 升级到实例", () => {
    const cfg = baseCfg({
      cooldownRules: [
        { name: "429冻结", status: [429], templates: ["t"], cooldownMs: 24 * HOUR, strategy: "fixed" },
        { name: "无效密钥", status: [401], keywords: ["invalid api key"], action: "ban" },
      ],
    });
    const g = new Gateway("sticky", 30000, cfg.sticky, undefined, cfg.quotaCooldownMs, cfg.cooldownStrategy, cfg.cooldownMaxMs, cfg.cooldownRules);
    const banned = g.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "FreeUsageLimitError");
    expect(banned).toBe(false);
    expect(g.pairHealthy("i1", "e1")).toBe(false);
    expect(g.pairHealthy("i1", "e2")).toBe(true);
    expect(g.status().health["i1"]).toBeUndefined();
    const p = g.status().pairHealth["i1\u0000e1"];
    expect(p.cooldownLeftMs).toBeGreaterThan(23 * HOUR);
    // 另一个实例用同一个出口不受影响（key 是 实例×出口）
    expect(g.pairHealthy("i2", "e1")).toBe(true);

    const ban = g.pairFail("i1", "e2", 401, cfg.instances, cfg.templates, "invalid_api_key");
    expect(ban).toBe(true);
    expect(g.status().health["i1"]?.banned).toBe(true);
  });
});

describe("Router：绑池实例的选路 / 重试 / 归因", () => {
  it("传输失败换出口重试，成功时不冷却实例；坏出口记连通失败", async () => {
    const cfg = baseCfg();
    const calls: string[] = [];
    const r = fakeRouter(cfg, (proxy) => {
      if (proxy.includes("10001")) return { status: 502, body: null, errorText: "ECONNREFUSED", transport: true };
      return { status: 200, body: null };
    }, calls);
    const pick = r.pick("m", "s1");
    expect(pick.ok).toBe(true);
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(200);
    expect(calls).toContain("http://127.0.0.1:10001");
    expect(r.gateway.exitHealthy("e1")).toBe(false);
    expect(r.status().health["i1"]).toBeUndefined();
  });

  it("全部出口传输失败 → 返回 502，不冷却实例", async () => {
    const cfg = baseCfg();
    const r = fakeRouter(cfg, () => ({ status: 502, body: null, errorText: "timeout", transport: true }));
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(502);
    expect(r.status().health["i1"]).toBeUndefined();
    expect(r.gateway.poolCandidates("i1", cfg.proxyPools.p, cfg.exits)).toEqual([]);
  });

  it("HTTP 429 冷却 (实例,出口) 并在同请求内换另一个出口成功；后续不再走被冷却的出口", async () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: 24 * HOUR, strategy: "fixed" }],
    });
    let n = 0;
    const calls: string[] = [];
    const r = fakeRouter(cfg, (proxy) => {
      n++;
      if (n === 1) return { status: 429, body: new Response("quota").body, errorText: "FreeUsageLimitError" };
      return { status: 200, body: null };
    }, calls);
    const pick = r.pick("m", "s1");
    const res1 = await r.chat((pick as any).resolved, {});
    expect(res1.status).toBe(200);                       // 同请求内换出口重试成功
    expect(r.status().health["i1"]).toBeUndefined();      // 实例不冷却
    expect(Object.keys(r.status().pairHealth).length).toBe(1);
    expect(calls[0]).not.toBe(calls[1]);
    const res2 = await r.chat((pick as any).resolved, {});
    expect(res2.status).toBe(200);
    expect(calls[2]).toBe(calls[1]);                      // 已冷却的出口不再被路由
  });

  it("全池被筛掉 → 503 pool_exhausted，不冷却实例", async () => {
    const cfg = baseCfg();
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    r.gateway.exitFail("e1");
    r.gateway.exitFail("e2");
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(503);
    const text = await new Response(res.body).text();
    expect(text).toContain("pool_exhausted");
    expect(r.status().health["i1"]).toBeUndefined();
  });
});

describe("测试冷却下延到池（applyTestOutcomes）", () => {
  it("绑池实例测试失败：HTTP 错误冷却 (实例,出口)，传输失败冷却出口，不冷却实例", () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: 24 * HOUR, strategy: "fixed" }],
    });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    const gw = r.gateway;
    // HTTP 429 on e1
    applyTestOutcomes(r, cfg, [{ id: "i1", ok: false, status: 429, error: "FreeUsageLimitError", exitName: "e1" }]);
    expect(gw.pairHealthy("i1", "e1")).toBe(false);
    expect(gw.pairHealthy("i1", "e2")).toBe(true);
    expect(r.status().health["i1"]).toBeUndefined();
    // 传输失败 on e2 → 出口连通冷却，不冷却实例
    applyTestOutcomes(r, cfg, [{ id: "i1", ok: false, status: 0, error: "timeout", exitName: "e2", transport: true }]);
    expect(gw.exitHealthy("e2")).toBe(false);
    expect(r.status().health["i1"]).toBeUndefined();
    // 没有 exitName（池全筛空）→ 什么都不冷却
    applyTestOutcomes(r, cfg, [{ id: "i1", ok: false, status: 503, error: "pool_exhausted" }]);
    expect(r.status().health["i1"]).toBeUndefined();
  });

  it("绑单出口实例测试失败仍走实例级冷却", () => {
    const cfg = baseCfg({
      instances: [{ id: "i2", template: "t", name: "单出口", enabled: true, exit: "e1" }],
    });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    applyTestOutcomes(r, cfg, [{ id: "i2", ok: false, status: 502, error: "boom", exitName: "e1" }]);
    expect(r.status().health["i2"]).toBeDefined();
    expect(r.status().health["i2"].cooldownLeftMs).toBeGreaterThan(0);
  });
});

describe("state-store v2：出口/实例×出口健康落盘", () => {
  it("round-trip 与 merge 保留 exitHealth / pairHealth", () => {
    const file = join(mkdtempSync(join(tmpdir(), "myrelay-state2-")), "state.json");
    const state: PersistedState = {
      version: 2, savedAt: new Date().toISOString(),
      health: { i1: { cooldownUntil: Date.now() + HOUR, fails: 1 } },
      exitHealth: { e1: { cooldownUntil: Date.now() + HOUR, fails: 2 } },
      pairHealth: { "i1\u0000e2": { cooldownUntil: Date.now() + HOUR, fails: 3 } },
      dailyTest: {},
    };
    expect(saveState(state, file)).toBe(true);
    const got = loadState(file)!;
    expect(got.exitHealth?.e1.fails).toBe(2);
    expect(got.pairHealth?.["i1\u0000e2"].fails).toBe(3);
    const merged = mergeState(got, { version: 2, savedAt: "", health: {}, exitHealth: { e2: { cooldownUntil: Date.now() + HOUR, fails: 1 } } });
    expect(Object.keys(merged.exitHealth ?? {}).sort()).toEqual(["e1", "e2"]);
  });

  it("旧版 state.json（无 exitHealth/pairHealth）照样读", () => {
    const file = join(mkdtempSync(join(tmpdir(), "myrelay-state3-")), "state.json");
    const fs = require("node:fs") as typeof import("node:fs");
    fs.writeFileSync(file, JSON.stringify({ version: 1, savedAt: "x", health: { i1: { cooldownUntil: Date.now() + HOUR, fails: 1 } } }));
    const got = loadState(file)!;
    expect(got.version).toBe(2);
    expect(got.health.i1.fails).toBe(1);
    expect(got.exitHealth).toEqual({});
  });
});
