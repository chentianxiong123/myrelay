import { describe, expect, it } from "bun:test";
import {
  createDailyTestScheduler, effectiveSchedule, isDue, runDailyTest, scheduledAt,
} from "../src/daily-test.ts";
import { DEFAULT_DAILY_TEST, normalizeDailyTest } from "../src/config.ts";

/**
 * 每日任务：按模板定时跑一次「测试示例」，失败的实例喂给现有冷却规则链（自动排除）。
 *
 * 关键约束（这些测试就是为了钉住它们）：
 *   - 一天只跑一次；跨重启不补跑（否则重启风暴会把上游打爆）
 *   - 只测**启用**的实例
 *   - 好坏判定 / 冷却时长全走已有机制（gateway.ok / gateway.fail），不另造状态
 *   - 时间按本机时区
 */

const HOUR = 3_600_000;

/** 假 router：chat 按实例 id 返回不同结果；记录 ok/fail 调用 */
function fakeRouter(behavior: Record<string, { status: number; content?: string; error?: string }>) {
  const ok: string[] = [];
  const fail: Array<{ id: string; status: number }> = [];
  const health: Record<string, { cooldownLeftMs: number; fails: number }> = {};
  return {
    calls: { ok, fail },
    templates: new Map([["tpl", { chat: () => ({}) }]]),
    gateway: {
      ok: (id: string) => { ok.push(id); },
      fail: (_s: string | undefined, id: string, status: number) => {
        fail.push({ id, status });
        health[id] = { cooldownLeftMs: 24 * HOUR, fails: 1 };
      },
    },
    status: () => ({ sticky: {}, health }),
    async chat(resolved: any) {
      const b = behavior[resolved.instance.id] ?? { status: 500 };
      // 上游报错就走响应体（不是抛异常）：429 的正文里带 usage limit
      const payload = b.error
        ? { error: { message: b.error } }
        : { choices: [{ message: { content: b.content ?? "OK" } }] };
      return { status: b.status, body: JSON.stringify(payload) };
    },
  } as any;
}

const mkInst = (id: string, enabled = true) => ({ id, template: "tpl", name: id, enabled });

function fakeCfg(over: any = {}) {
  return {
    dailyTest: { ...DEFAULT_DAILY_TEST, enabled: true, hour: 4, minute: 0, concurrency: 3 },
    testPrompt: "只回复OK",
    templates: { tpl: { type: "openai", models: ["m1"] } },
    instances: [mkInst("good"), mkInst("quota"), mkInst("off", false)],
    ...over,
  } as any;
}

describe("调度时间：按本机时区，一天一次", () => {
  it("scheduledAt 是今天的那个时刻", () => {
    const now = new Date(2026, 11, 27, 10, 30, 0).getTime();
    const at = scheduledAt(now, 4, 0);
    expect(new Date(at).getHours()).toBe(4);
    expect(new Date(at).getDate()).toBe(27);
    expect(at).toBeLessThan(now);
  });

  it("过了点且今天没跑过 → 到点", () => {
    const now = new Date(2026, 11, 27, 5, 0, 0).getTime();
    expect(isDue(now, { hour: 4, minute: 0 }, 0)).toBe(true);
  });

  it("今天已经跑过 → 不再跑", () => {
    const now = new Date(2026, 11, 27, 5, 0, 0).getTime();
    const lastRun = scheduledAt(now, 4, 0);
    expect(isDue(now, { hour: 4, minute: 0 }, lastRun)).toBe(false);
  });

  it("还没到点 → 不跑（即使上次跑在很久以前）", () => {
    const now = new Date(2026, 11, 27, 3, 0, 0).getTime();
    expect(isDue(now, { hour: 4, minute: 0 }, now - 48 * HOUR)).toBe(false);
  });
});

describe("生效调度：模板覆盖 → 全局默认", () => {
  it("模板没写就用全局", () => {
    const cfg = { dailyTest: normalizeDailyTest({ enabled: true, hour: 6, minute: 30 }), templates: { tpl: {} } } as any;
    expect(effectiveSchedule(cfg, "tpl")).toMatchObject({ enabled: true, hour: 6, minute: 30 });
  });

  it("模板写了就覆盖，只覆盖写的字段", () => {
    const cfg = {
      dailyTest: normalizeDailyTest({ enabled: true, hour: 6, minute: 30 }),
      templates: { tpl: { dailyTest: { hour: 23 } } },
    } as any;
    expect(effectiveSchedule(cfg, "tpl")).toMatchObject({ enabled: true, hour: 23, minute: 30 });
  });

  it("全局总开关关闭 → 模板即使写了 enabled:true 也不生效（总开关优先）", () => {
    const cfg = {
      dailyTest: normalizeDailyTest({ enabled: false, hour: 6, minute: 30 }),
      templates: { tpl: { dailyTest: { enabled: true, hour: 23 } } },
    } as any;
    expect(effectiveSchedule(cfg, "tpl").enabled).toBe(false);
  });

  it("非法值回退：hour=99 / minute=-1 / concurrency=0", () => {
    const r = normalizeDailyTest({ enabled: true, hour: 99, minute: -1, concurrency: 0 }, DEFAULT_DAILY_TEST);
    expect(r).toMatchObject({ hour: 4, minute: 0, concurrency: 3 });
    expect(r.enabled).toBe(true);
  });
});

describe("runDailyTest：只测启用实例，结果喂给现有冷却机制", () => {
  it("429 的进 fail（带真实状态码），好的进 ok，停用的完全不测", async () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429, error: "usage limit" } });
    const logs: string[] = [];
    const sum = await runDailyTest(
      { cfg: () => fakeCfg(), router: () => router, log: (e, d) => logs.push(`${e} ${d}`) },
      "tpl",
    );
    expect(sum.total).toBe(2);              // off 不算
    expect(sum.ok).toBe(1);
    expect(sum.failed).toEqual(["quota"]);
    expect(sum.cooled).toBe(1);
    expect(router.calls.ok).toEqual(["good"]);
    expect(router.calls.fail).toEqual([{ id: "quota", status: 429 }]);
    expect(logs[0]).toContain("daily_test");
    expect(logs[0]).toContain("failed=quota");
  });

  it("模板不存在 → 全部判失败但不炸", async () => {
    const router = fakeRouter({});
    const sum = await runDailyTest({ cfg: () => fakeCfg(), router: () => router, log: () => {} }, "nope");
    expect(sum.total).toBe(0);
    expect(sum.ok).toBe(0);
  });
});

describe("调度器：一天一次、不补跑、可手动跑", () => {
  const mkScheduler = (cfg: any, router: any, nowRef: { t: number }) => {
    const real = Date.now;
    Date.now = () => nowRef.t;
    const s = createDailyTestScheduler({ cfg: () => cfg, router: () => router, log: () => {} });
    return { s, restore: () => { Date.now = real; } };
  };

  it("到点跑一次，第二次 tick 不再跑", async () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const nowRef = { t: new Date(2026, 11, 27, 1, 0, 0).getTime() };
    const { s, restore } = mkScheduler(fakeCfg(), router, nowRef);
    try {
      s.start(999_999_999); // 只为了 seed，不靠它的定时器
      await s.tick();
      expect(router.calls.fail).toHaveLength(0); // 还没到 4 点
      nowRef.t = new Date(2026, 11, 27, 4, 1, 0).getTime();
      await s.tick();
      expect(router.calls.fail).toEqual([{ id: "quota", status: 429 }]);
      await s.tick();                            // 同一天第二次
      expect(router.calls.fail).toHaveLength(1);
      expect(s.status().templates.tpl.last?.total).toBe(2);
    } finally { s.stop(); restore(); }
  });

  it("启动时已过点：今天不补跑（避免重启风暴）", async () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const nowRef = { t: new Date(2026, 11, 27, 6, 0, 0).getTime() }; // 4 点已过
    const { s, restore } = mkScheduler(fakeCfg(), router, nowRef);
    try {
      s.start(999_999_999);
      await s.tick();
      expect(router.calls.fail).toHaveLength(0);
      // 第二天到点才会跑
      nowRef.t = new Date(2026, 11, 28, 4, 1, 0).getTime();
      await s.tick();
      expect(router.calls.fail).toEqual([{ id: "quota", status: 429 }]);
    } finally { s.stop(); restore(); }
  });

  it("enabled=false 的模板完全不调度", async () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const cfg = fakeCfg({ dailyTest: { ...DEFAULT_DAILY_TEST, enabled: false } });
    const nowRef = { t: new Date(2026, 11, 27, 5, 0, 0).getTime() };
    const { s, restore } = mkScheduler(cfg, router, nowRef);
    try {
      s.start(999_999_999);
      await s.tick();
      expect(router.calls.fail).toHaveLength(0);
    } finally { s.stop(); restore(); }
  });

  it("无启用实例的模板不参与调度：nextRunAt 为 null（零定时器）", () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const cfg = fakeCfg({ instances: [mkInst("off", false)] });
    const nowRef = { t: new Date(2026, 11, 27, 1, 0, 0).getTime() };
    const { s, restore } = mkScheduler(cfg, router, nowRef);
    try {
      s.start();
      expect(s.status().nextRunAt).toBeNull();
      expect(s.status().templates.tpl.lastRunAt).toBe(0);
    } finally { s.stop(); restore(); }
  });

  it("nextRunAt 指向下一个到点时间（不再 60s 轮询）", () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const nowRef = { t: new Date(2026, 11, 27, 1, 0, 0).getTime() };
    const { s, restore } = mkScheduler(fakeCfg(), router, nowRef);
    try {
      expect(s.status().nextRunAt).toBe(new Date(2026, 11, 27, 4, 0, 0).getTime());
      s.start();
      expect(s.status().nextRunAt).toBe(new Date(2026, 11, 27, 4, 0, 0).getTime());
    } finally { s.stop(); restore(); }
  });

  it("runNow 无视时间直接跑（面板「立即跑一次」）", async () => {
    const router = fakeRouter({ good: { status: 200 }, quota: { status: 429 } });
    const nowRef = { t: new Date(2026, 11, 27, 1, 0, 0).getTime() };
    const { s, restore } = mkScheduler(fakeCfg(), router, nowRef);
    try {
      const sum = await s.runNow("tpl");
      expect(sum.total).toBe(2);
      expect(router.calls.fail).toEqual([{ id: "quota", status: 429 }]);
    } finally { restore(); }
  });
});
