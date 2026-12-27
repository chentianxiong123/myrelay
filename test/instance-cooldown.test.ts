import { describe, expect, it } from "bun:test";
import { Gateway } from "../src/gateway.ts";
import { applyTestOutcomes } from "../src/routes/panel.ts";
import type { InstanceConfig } from "../src/config.ts";

/**
 * 一键测试 → 现有的失败冷却机制。
 *
 * 以前面板的一键测试是 silent 的：既不记统计、也不触发冷却。于是「测出 429」
 * 这件事对运行态毫无影响 —— 实例照样留在池子里继续被真实请求打。
 *
 * 现在测试结果按**真实失败**喂进 gateway.fail，冷却时长完全由 config.cooldownRules
 * 决定（例如仓库里那条「opencodezen 429 冻结24小时」）。这里测的就是这个接线，
 * 而不是另起一套冻结机制。
 */

const HOUR = 3_600_000;

// 与生产 config.json 里的规则一致：429 → 24 小时，fixed
const RULES = [
  { name: "opencodezen 429 冻结24小时（特例）", status: [429], templates: ["opencodezen"], cooldownMs: 24 * HOUR, strategy: "fixed" as const },
];

const mk = (id: string, extra: Partial<InstanceConfig> = {}): InstanceConfig =>
  ({ id, template: "opencodezen", name: id, enabled: true, ...extra });

const newGateway = () => new Gateway("sticky", 30_000, undefined, undefined, 120_000, "linear", 1_800_000, RULES as any);

describe("测试结果 → 冷却规则链", () => {
  it("429 命中规则 → 冷却 24 小时，并且不参与路由", () => {
    const g = newGateway();
    const insts = [mk("a"), mk("b")];
    const tpls = { opencodezen: { type: "opencodezen" } };

    applyTestOutcomes({ gateway: g }, { instances: insts, templates: tpls }, [
      { id: "a", ok: false, status: 429, error: "Free usage limit reached" },
    ]);

    const left = g.status().health["a"]?.cooldownLeftMs ?? 0;
    expect(left).toBeGreaterThan(23.9 * HOUR);
    expect(left).toBeLessThanOrEqual(24 * HOUR);
    expect(g.healthy(insts).map(i => i.id)).toEqual(["b"]);
  });

  it("没有规则命中的失败（502）→ 走默认冷却，不是 24 小时", () => {
    const g = newGateway();
    const insts = [mk("a")];
    applyTestOutcomes({ gateway: g }, { instances: insts, templates: { opencodezen: {} } }, [
      { id: "a", ok: false, status: 502, error: "" },
    ]);
    const left = g.status().health["a"]?.cooldownLeftMs ?? 0;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(HOUR); // 默认 30s 起（linear 累加），绝不该是 24h
  });

  it("测试通过的实例会被清掉冷却（ok()），避免被一次失败钉死", () => {
    const g = newGateway();
    const insts = [mk("a")];
    applyTestOutcomes({ gateway: g }, { instances: insts, templates: { opencodezen: {} } }, [
      { id: "a", ok: false, status: 429, error: "quota" },
    ]);
    expect(g.status().health["a"].cooldownLeftMs).toBeGreaterThan(0);
    applyTestOutcomes({ gateway: g }, { instances: insts, templates: { opencodezen: {} } }, [
      { id: "a", ok: true, status: 200 },
    ]);
    expect(g.status().health["a"].cooldownLeftMs).toBe(0);
    expect(g.healthy(insts).map(i => i.id)).toEqual(["a"]);
  });

  it("规则带 templates 作用域：别的模板 429 不会吃到 opencodezen 那条 24h", () => {
    const g = newGateway();
    const insts = [mk("x", { template: "agnes" })];
    applyTestOutcomes({ gateway: g }, { instances: insts, templates: { agnes: {} } }, [
      { id: "x", ok: false, status: 429, error: "quota" },
    ]);
    const left = g.status().health["x"]?.cooldownLeftMs ?? 0;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(HOUR);
  });

  it("空结果不炸", () => {
    const g = newGateway();
    expect(() => applyTestOutcomes({ gateway: g }, { instances: [], templates: {} }, [])).not.toThrow();
  });
});
