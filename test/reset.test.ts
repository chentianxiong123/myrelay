import { describe, expect, it } from "bun:test";
import { resetConfigFromExample } from "../src/config.ts";

const example = {
  templates: {
    trae: { type: "trae", models: ["a"] },
    cursor: { type: "cursor", models: ["b"] },
  },
};

describe("resetConfigFromExample", () => {
  it("旧格式 providers：带密钥的实例保留且模板记回", () => {
    const raw = {
      port: 8787,
      default: "zen",
      providers: { zen: { enabled: false, upstream: "https://opencode.ai", models: ["m1"], api_key: "REAL-SECRET" } },
    };
    const { config, preserved, dropped } = resetConfigFromExample(raw, example);
    // zen 带密钥 → 保留
    expect(preserved).toContain("zen-default");
    expect(dropped).not.toContain("zen-default");
    const zen = config.instances.find((i: any) => i.template === "zen");
    expect(zen.apiKey).toBe("REAL-SECRET");
    // 其模板记回（不在 example）
    expect(config.templates.zen.type).toBe("opencodezen");
    // example 模板也在
    expect(config.templates.trae).toBeDefined();
    expect(config.templates.cursor).toBeDefined();
    // default 指向存在的模板
    expect(config.templates[config.default]).toBeDefined();
    // 旧 providers 键已移除
    expect(config.providers).toBeUndefined();
  });

  it("新格式：密钥实例的模板不在默认集时一并记回", () => {
    const raw = {
      templates: { qoder: { type: "qoder", models: ["x"] } },
      instances: [{ id: "qoder-1", template: "qoder", apiKey: "COSY-KEY", enabled: false }],
    };
    const { config, preserved } = resetConfigFromExample(raw, example);
    expect(preserved).toContain("qoder-1");
    expect(config.templates.qoder.type).toBe("qoder");
    expect(config.instances.find((i: any) => i.id === "qoder-1").apiKey).toBe("COSY-KEY");
  });

  it("未启用且无密钥的空壳实例重置为默认（禁用、空密钥）", () => {
    const raw = {
      instances: [{ id: "trae-1", template: "trae", apiKey: "", enabled: false }],
    };
    const { config, preserved, dropped } = resetConfigFromExample(raw, example);
    expect(dropped).toContain("trae-1");
    expect(preserved).not.toContain("trae-1");
    const t = config.instances.find((i: any) => i.template === "trae");
    expect(t.enabled).toBe(false);
    expect(t.apiKey).toBe("");
  });

  it("YOUR_KEY 占位符不算真实密钥，空壳被重置", () => {
    const raw = { instances: [{ id: "cursor-1", template: "cursor", apiKey: "YOUR_KEY", enabled: true }] };
    const { config, dropped } = resetConfigFromExample(raw, example);
    expect(dropped).toContain("cursor-1");
    const c = config.instances.find((i: any) => i.template === "cursor");
    expect(c.apiKey).toBe("");
  });

  it("每个模板都补一个默认实例", () => {
    const { config } = resetConfigFromExample({}, example);
    expect(config.instances).toHaveLength(2);
    expect(config.instances.every((i: any) => i.enabled === false)).toBe(true);
  });
});