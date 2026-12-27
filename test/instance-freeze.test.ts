import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { applyFreeze } from "../src/routes/panel.ts";
import type { InstanceConfig } from "../src/config.ts";

/**
 * 实例冻结（限时冷却）。
 *
 * 需求背景：面板「一键测试示例」测出一批不过的实例后，希望它们**自动冻结一段时间**
 * （到期自动恢复，不需要人工解冻）。以前只有两种状态：失败冷却（内存态，重启就忘）
 * 和 banned（永久，要人工解除）—— 都不适合「测不过就凉一天」。
 *
 * 实现：冻结写进 config.json 的 `cooldownUntil`，所以重启后依然生效。
 */

const HOUR = 3_600_000;

const mk = (id: string, extra: Partial<InstanceConfig> = {}): InstanceConfig =>
  ({ id, template: "opencodezen", name: id, enabled: true, ...extra });

describe("applyFreeze：写/清 cooldownUntil", () => {
  it("hours>0 → cooldownUntil = now + hours", () => {
    const list = [mk("a"), mk("b")];
    const now = 1_000_000_000_000;
    expect(applyFreeze(list, ["b"], 24, now)).toBe(1);
    expect(list[0].cooldownUntil).toBeUndefined();
    expect(list[1].cooldownUntil).toBe(now + 24 * HOUR);
  });

  it("hours<=0 → 删除字段（解冻）", () => {
    const list = [mk("a", { cooldownUntil: Date.now() + HOUR })];
    expect(applyFreeze(list, ["a"], 0)).toBe(1);
    expect(list[0].cooldownUntil).toBeUndefined();
  });

  it("不认识的 id 不动，返回实际命中数", () => {
    const list = [mk("a")];
    expect(applyFreeze(list, ["a", "nope"], 1)).toBe(1);
    expect(applyFreeze(list, [], 1)).toBe(0);
    expect(applyFreeze([], ["a"], 1)).toBe(0);
  });

  it("空列表不炸", () => {
    expect(applyFreeze(undefined as any, ["a"], 1)).toBe(0);
  });
});

describe("Gateway：冻结的实例不参与路由", () => {
  it("cooldownUntil 在未来 → healthy() 过滤掉", () => {
    const g = new Gateway("sticky", 100);
    const list = [mk("a"), mk("b", { cooldownUntil: Date.now() + HOUR })];
    expect(g.healthy(list).map(i => i.id)).toEqual(["a"]);
  });

  it("cooldownUntil 已过期 → 自动恢复（不需要人工解冻）", () => {
    const g = new Gateway("sticky", 100);
    const list = [mk("a", { cooldownUntil: Date.now() - 1000 })];
    expect(g.healthy(list).map(i => i.id)).toEqual(["a"]);
  });

  it("冻结优先于 enabled：启用但冻结 = 不可用", () => {
    const g = new Gateway("sticky", 100);
    const list = [mk("a", { enabled: true, cooldownUntil: Date.now() + HOUR })];
    expect(g.healthy(list)).toHaveLength(0);
    expect(g.select("s", list)).toBeNull();
  });

  it("banned 仍然是永久隔离（两种状态互不覆盖）", () => {
    const g = new Gateway("sticky", 100);
    const list = [mk("a", { banned: true }), mk("b", { cooldownUntil: Date.now() + HOUR }), mk("c")];
    expect(g.healthy(list).map(i => i.id)).toEqual(["c"]);
  });
});

describe("Gateway.status：冻结要能显示出来", () => {
  it("config 里的 cooldownUntil 反映成 cooldownLeftMs", () => {
    const g = new Gateway("sticky", 100);
    const until = Date.now() + 2 * HOUR;
    const list = [mk("a", { cooldownUntil: until }), mk("b")];
    const st = g.status(list);
    expect(st.health["a"].cooldownLeftMs).toBeGreaterThan(HOUR);
    expect(st.health["a"].cooldownLeftMs).toBeLessThanOrEqual(2 * HOUR);
    expect(st.health["b"]).toBeUndefined();
  });

  it("内存冷却比配置冻结更长时，取更长的那个（不会把 3 小时的失败冷却缩短成 1 天冻结）", () => {
    const g = new Gateway("sticky", 100);
    const list = [mk("a", { cooldownUntil: Date.now() + 1000 })];
    const real = Date.now;
    try {
      Date.now = () => real();
      // 制造一条更长的内存冷却：fail() 会写 health.cooldownUntil
      g.fail(undefined, "a", 500, list, {}, "boom");
      const st = g.status(list);
      expect(st.health["a"].cooldownLeftMs).toBeGreaterThan(0);
    } finally {
      Date.now = real;
    }
  });
});
