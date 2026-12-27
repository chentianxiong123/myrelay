import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gateway } from "../src/gateway.ts";
import { loadState, mergeState, sanitizeHealth, saveState, type PersistedState } from "../src/state-store.ts";
import { createDailyTestScheduler, scheduledAt } from "../src/daily-test.ts";
import { DEFAULT_DAILY_TEST } from "../src/config.ts";

/**
 * 重启不丢状态。
 *
 * 以前 health（冷却 / 失败数 / 隔离）只在内存里：进程重启、甚至一次 config 热重载
 * 都会重建 Router，冷却全部失效 —— 「429 已冻结 24 小时」重启后立刻复活，
 * 坏实例又被真实请求打。这里钉住：落盘、读回、过期丢弃、合并、变化触发落盘。
 */

const HOUR = 3_600_000;
const tmpFile = () => join(mkdtempSync(join(tmpdir(), "myrelay-state-")), "state.json");

describe("sanitizeHealth：只留有用且没过期的", () => {
  it("未来冷却保留，过期冷却丢掉", () => {
    const now = 1_000_000;
    const out = sanitizeHealth({
      a: { cooldownUntil: now + HOUR, fails: 2 },
      b: { cooldownUntil: now - HOUR, fails: 0 },
      c: { cooldownUntil: 0, fails: 0 },
    }, now);
    expect(Object.keys(out)).toEqual(["a"]);
    expect(out.a).toEqual({ cooldownUntil: now + HOUR, fails: 2 });
  });

  it("隔离带规则名一起保留", () => {
    const out = sanitizeHealth({ x: { cooldownUntil: Number.MAX_SAFE_INTEGER, fails: 1, banned: true, banRule: "无效密钥" } });
    expect(out.x).toEqual({ cooldownUntil: Number.MAX_SAFE_INTEGER, fails: 1, banned: true, banRule: "无效密钥" });
  });

  it("结构不对的条目直接跳过", () => {
    expect(sanitizeHealth({ a: null, b: 42, c: "x" } as any)).toEqual({});
  });
});

describe("落盘 / 读回", () => {
  it("round-trip：写进去读回来一致", () => {
    const f = tmpFile();
    try {
      const state: PersistedState = {
        version: 1, savedAt: new Date().toISOString(),
        health: { a: { cooldownUntil: Date.now() + HOUR, fails: 1 } },
        dailyTest: { tpl: { lastRunAt: 123 } },
      };
      expect(saveState(state, f)).toBe(true);
      const back = loadState(f);
      expect(back?.health.a.fails).toBe(1);
      expect(back?.dailyTest?.tpl.lastRunAt).toBe(123);
    } finally { rmSync(join(f, ".."), { recursive: true, force: true }); }
  });

  it("文件不存在 → null（不是抛错）", () => {
    expect(loadState(join(tmpdir(), "myrelay-nope", "state.json"))).toBeNull();
  });

  it("文件坏了 → null，服务照常启动", () => {
    const f = tmpFile();
    try {
      writeFileSync(f, "{ 这不是 json");
      expect(loadState(f)).toBeNull();
    } finally { rmSync(join(f, ".."), { recursive: true, force: true }); }
  });
});

describe("mergeState：两份快照合并", () => {
  it("health 覆盖；dailyTest 取较晚的 lastRunAt", () => {
    const a: PersistedState = { version: 1, savedAt: "", health: { x: { cooldownUntil: 1, fails: 1 } }, dailyTest: { t: { lastRunAt: 100 } } };
    const b: PersistedState = { version: 1, savedAt: "", health: { y: { cooldownUntil: 2, fails: 0 } }, dailyTest: { t: { lastRunAt: 50 } } };
    const m = mergeState(a, b);
    expect(Object.keys(m.health).sort()).toEqual(["x", "y"]);
    expect(m.dailyTest?.t.lastRunAt).toBe(100);
  });
});

describe("Gateway：快照/恢复（等价于重启）", () => {
  const mkInst = (id: string) => ({ id, template: "opencodezen", name: id, enabled: true }) as any;

  it("冷却写进快照，新 Gateway 恢复后依然不参与路由", () => {
    const rules = [{ name: "429 冻结", status: [429], cooldownMs: 24 * HOUR, strategy: "fixed" as const }];
    const g1 = new Gateway("sticky", 30_000, undefined, undefined, 120_000, "linear", 1_800_000, rules as any);
    g1.fail(undefined, "a", 429, [mkInst("a")], { opencodezen: {} }, "quota");

    const snap = g1.snapshot();
    expect(snap.a.cooldownUntil).toBeGreaterThan(Date.now() + 23 * HOUR);

    const g2 = new Gateway("sticky", 30_000, undefined, undefined, 120_000, "linear", 1_800_000, rules as any, undefined, undefined, snap);
    expect(g2.healthy([mkInst("a")])).toHaveLength(0);
    expect(g2.status().health.a.cooldownLeftMs).toBeGreaterThan(23 * HOUR);
  });

  it("过期的冷却不会被带回来", () => {
    const g = new Gateway("sticky", 100);
    g.restore({ a: { cooldownUntil: Date.now() - 1000, fails: 3 } });
    expect(g.healthy([mkInst("a")])).toHaveLength(1); // 冷却过期 → 可用
    expect(g.status().health.a.cooldownLeftMs).toBe(0);
    expect(g.status().health.a.fails).toBe(3);        // 失败数保留（权重惩罚）
  });

  it("隔离状态一起恢复", () => {
    const g = new Gateway("sticky", 100);
    g.restore({ a: { cooldownUntil: 0, fails: 1, banned: true, banRule: "无效密钥" } });
    expect(g.healthy([mkInst("a")])).toHaveLength(0);
    expect(g.status().health.a.banned).toBe(true);
  });

  it("状态变化会回调 onChange（落盘用）；没有变化时不回调", () => {
    let n = 0;
    const g = new Gateway("sticky", 30_000);
    g.onChange = () => { n++; };
    g.fail(undefined, "a", 500, [mkInst("a")], { opencodezen: {} });
    expect(n).toBe(1);
    g.ok("a");              // 清掉了冷却 → 算变化
    expect(n).toBe(2);
    g.ok("a");              // 本来就没冷却/失败 → 不该再回调
    expect(n).toBe(2);
    g.unban("a");
    expect(n).toBe(3);
  });
});

describe("每日任务：上次运行时间也不丢", () => {
  const cfg = {
    dailyTest: { ...DEFAULT_DAILY_TEST, enabled: true, hour: 4, minute: 0, concurrency: 3 },
    templates: { tpl: { type: "openai", models: ["m"] } },
    instances: [{ id: "a", template: "tpl", enabled: true }],
  } as any;
  const router = {
    templates: new Map([["tpl", {}]]),
    gateway: { ok: () => {}, fail: () => {} },
    status: () => ({ sticky: {}, health: {} }),
    chat: async () => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: "OK" } }] }) }),
  } as any;

  it("seed 里已有今天的记录 → 重启后不再补跑，snapshot 原样带出", async () => {
    const real = Date.now;
    const now = new Date(2026, 11, 27, 5, 0, 0).getTime();
    Date.now = () => now;
    try {
      const at = scheduledAt(now, 4, 0);
      const s = createDailyTestScheduler({
        cfg: () => cfg, router: () => router, log: () => {},
        seed: { tpl: { lastRunAt: at, last: { at: "x", template: "tpl", total: 1, ok: 1, cooled: 0, failed: [] } } },
      });
      let calls = 0;
      router.chat = async () => { calls++; return { status: 200, body: JSON.stringify({ choices: [{ message: { content: "OK" } }] }) }; };
      await s.tick();
      expect(calls).toBe(0);                      // 今天跑过了，不重跑
      expect(s.snapshot().tpl.lastRunAt).toBe(at);
      expect(s.snapshot().tpl.last?.ok).toBe(1);
    } finally { Date.now = real; }
  });
});
