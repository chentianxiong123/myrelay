import { describe, expect, it } from "bun:test";
import { findInstanceTarget } from "../src/routes/panel.ts";

/**
 * /api/instance/update 的目标查找。
 *
 * 修掉的 bug：原来找不到实例时会退化成
 *   Object.values(raw.providers ?? {}).find((p) => true)
 * —— 拿 providers 的**第一个**值。传一个不存在的 id，改的却是别的实例，
 * 而且不报错。这类「静默改错对象」的 bug 比直接报错更难查。
 */
describe("findInstanceTarget：按 id 精确找实例", () => {
  const raw = {
    instances: [
      { id: "alpha-default", template: "alpha", name: "A", proxy: "http://a" },
      { id: "beta-default", template: "beta", name: "B", proxy: "http://b" },
    ],
    templates: { alpha: { type: "openai" }, beta: { type: "openai" } },
  };

  it("按 id 找到对应实例", () => {
    const r = findInstanceTarget(raw, "beta-default");
    expect(r).not.toBeNull();
    expect(r!.isLegacy).toBe(false);
    expect(r!.target.name).toBe("B");
  });

  it("不存在的 id 返回 null —— 绝不退化成「取第一个」", () => {
    expect(findInstanceTarget(raw, "does-not-exist")).toBeNull();
    expect(findInstanceTarget(raw, "")).toBeNull();
  });

  it("没有 instances 字段时也返回 null，而不是拿 providers 的第一个", () => {
    expect(findInstanceTarget({ providers: { alpha: { upstream: "x" } } }, "whatever")).toBeNull();
  });

  it("旧格式 config：按 `${name}-default` 反查 providers 里的那一个", () => {
    const legacy = {
      providers: {
        alpha: { upstream: "https://a", api_key: "ka" },
        beta: { upstream: "https://b", api_key: "kb" },
      },
    };
    const r = findInstanceTarget(legacy, "beta-default");
    expect(r).not.toBeNull();
    expect(r!.isLegacy).toBe(true);
    expect(r!.target.upstream).toBe("https://b");
    expect(r!.target.api_key).toBe("kb");
  });

  it("旧格式 config：id 对不上就返回 null", () => {
    const legacy = { providers: { alpha: { upstream: "https://a" } } };
    expect(findInstanceTarget(legacy, "gamma-default")).toBeNull();
    expect(findInstanceTarget(legacy, "beta-default")).toBeNull();
  });

  it("新格式优先：即使 providers 里也有同名键，也用 instances 里的", () => {
    const mixed = {
      instances: [{ id: "alpha-default", template: "alpha", name: "from-instances" }],
      providers: { alpha: { upstream: "https://legacy", name: "from-providers" } },
    };
    const r = findInstanceTarget(mixed, "alpha-default");
    expect(r!.isLegacy).toBe(false);
    expect(r!.target.name).toBe("from-instances");
  });

  it("旧格式里 providers 的值不是对象时不当成目标", () => {
    expect(findInstanceTarget({ providers: { alpha: "not-an-object" } }, "alpha-default")).toBeNull();
  });
});
