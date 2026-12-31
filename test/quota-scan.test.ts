import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { Router } from "../src/router.ts";
import { normalizeQuotaRules, type AppConfig } from "../src/config.ts";
import { parseRetryAfterMs } from "../src/provider.ts";
import { createQuotaRuleScheduler, resolveQuotaTargets, runQuotaRule } from "../src/quota-scan.ts";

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

function fakeRouter(cfg: AppConfig, behavior: (proxy: string) => any, calls: string[] = []) {
  const r = new Router(cfg);
  r.templates.set("t", {
    type: "openai",
    models: () => ["m"],
    async chat(_m: string, _b: any, _h: any, inst: any) {
      calls.push(inst.proxy ?? "");
      return behavior(inst.proxy ?? "");
    },
  } as any);
  return r;
}

describe("retry-after 解析", () => {
  it("秒数 / HTTP 日期 / 无效值", () => {
    expect(parseRetryAfterMs({ "retry-after": "120" })).toBe(120000);
    const now = Date.parse("Wed, 30 Dec 2026 16:00:00 GMT");
    expect(parseRetryAfterMs({ "Retry-After": "Wed, 30 Dec 2026 16:05:00 GMT" }, now)).toBe(300000);
    expect(parseRetryAfterMs({ "retry-after": "0" })).toBeUndefined();
    expect(parseRetryAfterMs({ "retry-after": "abc" })).toBeUndefined();
    expect(parseRetryAfterMs({})).toBeUndefined();
  });
});

describe("Gateway：retry-after 写入额度冷却", () => {
  it("有 retry-after 时优先于规则 24h；并记入 quotaStats", () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结24h", status: [429], templates: ["t"], cooldownMs: 24 * HOUR, strategy: "fixed" }],
    });
    const g = new Gateway("sticky", 30000, undefined, undefined, 120000, "linear", 1800000, cfg.cooldownRules);
    g.pairFail("i1", "e1", 429, cfg.instances, cfg.templates, "limit", undefined, 5000);
    const left = g.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    expect(left).toBeGreaterThan(3000);
    expect(left).toBeLessThanOrEqual(5000);
    expect(g.status().quotaStats["i1\u0000e1"].lastStatus).toBe(429);
    expect(g.status().quotaStats["i1\u0000e1"].retryAfterMs).toBe(5000);
    expect(g.status().health["i1"]).toBeUndefined();
  });
});

describe("Router：429 带 retry-after → 冷却用真实时间并换出口", () => {
  it("规则 24h 不生效，改用 retry-after=5s；失败出口冷却、成功出口可路由", async () => {
    const cfg = baseCfg({
      cooldownRules: [{ name: "429冻结", status: [429], templates: ["t"], cooldownMs: HOUR, strategy: "fixed" }],
      proxyPools: { p: { exits: ["e1", "e2"], strategy: "round-robin", retryAttempts: 1 } },
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, (proxy) => proxy.includes("10001")
      ? { status: 429, body: new Response("limit").body, errorText: "limit", headers: { "retry-after": "5" } }
      : { status: 200, body: null }, calls);
    const pick = r.pick("m", "s1");
    const res = await r.chat((pick as any).resolved, {});
    expect(res.status).toBe(200);
    expect(calls.length).toBe(2);
    const left = r.status().pairHealth["i1\u0000e1"].cooldownLeftMs;
    expect(left).toBeGreaterThan(3000);
    expect(left).toBeLessThanOrEqual(5000);
    expect(r.status().health["i1"]).toBeUndefined();
    expect(r.status().quotaStats["i1\u0000e1"].lastStatus).toBe(429);
    expect(r.status().quotaStats["i1\u0000e2"].lastStatus).toBe(200);
  });
});

describe("额度规则引擎", () => {
  it("按规则逐出口扫描：200 记 healthy、429 用 retry-after 冷却，冷却后不再扫（force 才重扫）", async () => {
    const cfg = baseCfg({
      quotaRules: [{ name: "r", template: "t", maxTokens: 8, concurrency: 1, useRetryAfter: true }],
    });
    const calls: string[] = [];
    const r = fakeRouter(cfg, (proxy) => proxy.includes("10001")
      ? { status: 200, body: null }
      : { status: 429, body: new Response("limit").body, errorText: "limit", headers: { "retry-after": "120" } }, calls);

    expect(resolveQuotaTargets(cfg, cfg.quotaRules![0])).toEqual([{ instance: cfg.instances[0], poolName: "p" }]);

    const run = await runQuotaRule(r, cfg, cfg.quotaRules![0]);
    expect(run.targets.length).toBe(1);
    expect(run.targets[0].total).toBe(2);
    expect(run.targets[0].usable).toBe(1);
    expect(calls).toEqual(["http://127.0.0.1:10001", "http://127.0.0.1:10002"]);

    const qs = r.status().quotaStats;
    expect(qs["i1\u0000e1"].lastStatus).toBe(200);
    expect(qs["i1\u0000e2"].lastStatus).toBe(429);
    expect(qs["i1\u0000e2"].retryAfterMs).toBe(120000);
    const left = r.status().pairHealth["i1\u0000e2"].cooldownLeftMs;
    expect(left).toBeGreaterThan(115000);
    expect(left).toBeLessThanOrEqual(120000); // 用 retry-after，不是规则 24h/默认退避
    expect(r.status().health["i1"]).toBeUndefined();

    // 冷却中的出口不再进入候选，扫描也跳过（省流量）
    expect(r.gateway.poolCandidates("i1", cfg.proxyPools.p, cfg.exits)).toEqual(["e1"]);
    const run2 = await runQuotaRule(r, cfg, cfg.quotaRules![0]);
    expect(run2.targets[0].skipped).toContain("e2");
    expect(run2.targets[0].total).toBe(1);
    expect(calls).toEqual(["http://127.0.0.1:10001", "http://127.0.0.1:10002", "http://127.0.0.1:10001"]);

    // force 才重扫冷却中的出口
    const forced = await runQuotaRule(r, cfg, { ...cfg.quotaRules![0], force: true });
    expect(forced.targets[0].total).toBe(2);
  });

  it("调度器：手动 runNow 记录状态；无 interval 不起定时器", async () => {
    const cfg = baseCfg({ quotaRules: [{ name: "r", template: "t", concurrency: 1 }] });
    const r = fakeRouter(cfg, () => ({ status: 200, body: null }));
    const sched = createQuotaRuleScheduler({ cfg: () => cfg, router: () => r });
    sched.start();
    const st0 = sched.status();
    expect(st0[0].nextRunAt).toBeNull();
    const runs = await sched.runNow("r");
    expect(runs.length).toBe(1);
    expect(sched.status()[0].lastRunAt).not.toBeNull();
    expect(sched.status()[0].last?.targets[0].usable).toBe(2);
    await expect(sched.runNow("nope")).rejects.toThrow("quota rule not found");
    sched.stop();
  });

  it("normalizeQuotaRules：无目标丢弃、clamp 参数、默认值", () => {
    const rules = normalizeQuotaRules([
      { name: "a", template: " opencodezen ", maxTokens: 9999, concurrency: 99, intervalMs: 1000 },
      { instanceId: "i1", useRetryAfter: false, force: true },
      { name: "no-target" },
      null,
    ]);
    expect(rules.length).toBe(2);
    expect(rules[0].template).toBe("opencodezen");
    expect(rules[0].maxTokens).toBe(1024);
    expect(rules[0].concurrency).toBe(6);
    expect(rules[0].intervalMs).toBe(0); // 小于 1 分钟不启用自动定时
    expect(rules[0].enabled).toBe(true);
    expect(rules[1].name).toBe("quota-rule-2");
    expect(rules[1].useRetryAfter).toBe(false);
    expect(rules[1].force).toBe(true);
    expect(rules[1].maxTokens).toBe(16);
  });
});
