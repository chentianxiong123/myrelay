import { describe, expect, it } from "bun:test";
import { convertLegacyProviders, resetConfigFromExample } from "../src/config.ts";

/**
 * 旧格式 config（providers）的兼容转换。
 *
 * 旧格式：providers = { [模板名]: { upstream, api_key, proxy, enabled, models } }
 * 新格式：templates（供应商定义）+ instances（具体出口与凭据）
 *
 * loadConfig 与 resetConfigFromExample 原本各写了一遍这套转换，现已收拢到
 * convertLegacyProviders —— 差异只有「旧 provider 是否生成实例」这一个参数。
 */
describe("convertLegacyProviders：旧 providers → templates + instances", () => {
  it("每个旧 provider 都生成模板与实例", () => {
    const templates: Record<string, any> = {};
    const instances: any[] = [];
    convertLegacyProviders({
      providers: {
        alpha: { upstream: "https://a.example", api_key: "ka", proxy: "http://p", enabled: true, models: ["m1"] },
        beta: { upstream: "https://b.example", api_key: "kb", enabled: false },
      },
    }, templates, instances, true);

    expect(Object.keys(templates).sort()).toEqual(["alpha", "beta"]);
    expect(instances.map(i => i.id).sort()).toEqual(["alpha-default", "beta-default"]);
    expect(instances[0]).toEqual({
      id: "alpha-default", template: "alpha", name: "alpha",
      enabled: true, proxy: "http://p", apiKey: "ka",
    });
  });

  it("模板类型映射：zen / opencodezen → opencodezen，其余 → openai", () => {
    const templates: Record<string, any> = {};
    convertLegacyProviders({
      providers: { zen: { upstream: "https://z" }, opencodezen: { upstream: "https://oz" }, normal: { upstream: "https://n" } },
    }, templates, [], true);
    expect(templates.zen.type).toBe("opencodezen");
    expect(templates.opencodezen.type).toBe("opencodezen");
    expect(templates.normal.type).toBe("openai");
  });

  it("upstream 兼容两种写法：upstream ?? base_url", () => {
    const templates: Record<string, any> = {};
    convertLegacyProviders({
      providers: { withUpstream: { upstream: "https://u" }, withBaseUrl: { base_url: "https://b" } },
    }, templates, [], true);
    expect(templates.withUpstream.upstream).toBe("https://u");
    expect(templates.withBaseUrl.upstream).toBe("https://b");
  });

  it("models / user_agent 原样带过去", () => {
    const templates: Record<string, any> = {};
    convertLegacyProviders({
      providers: { alpha: { upstream: "https://a", models: ["m1", "m2"], user_agent: "UA/1.0" } },
    }, templates, [], true);
    expect(templates.alpha.models).toEqual(["m1", "m2"]);
    expect(templates.alpha.user_agent).toBe("UA/1.0");
  });

  it("addProviderInstances=false 时只生成模板，不生成实例", () => {
    const templates: Record<string, any> = {};
    const instances: any[] = [];
    convertLegacyProviders({
      providers: { alpha: { upstream: "https://a", api_key: "ka" } },
    }, templates, instances, false);
    expect(Object.keys(templates)).toEqual(["alpha"]);
    expect(instances).toEqual([]);
  });

  it("没有 providers 字段时什么都不做", () => {
    const templates: Record<string, any> = {};
    const instances: any[] = [];
    convertLegacyProviders({}, templates, instances, true);
    expect(templates).toEqual({});
    expect(instances).toEqual([]);
  });
});

describe("resetConfigFromExample：重置模板时保留有效实例", () => {
  it("带真实密钥的旧 provider 实例被保留下来", () => {
    const raw = { providers: { alpha: { upstream: "https://a", api_key: "secret-key" } } };
    const { config, preserved } = resetConfigFromExample(raw, { templates: {} });
    expect(config.instances.some((i: any) => i.apiKey === "secret-key")).toBe(true);
    expect(preserved).toContain("alpha-default");
  });

  it("api_key 映射成实例的 apiKey，旧字段名不残留", () => {
    const raw = { providers: { alpha: { upstream: "https://a", api_key: "secret-key" } } };
    const { config } = resetConfigFromExample(raw, { templates: {} });
    const inst = config.instances.find((i: any) => i.id === "alpha-default");
    expect(inst.apiKey).toBe("secret-key");
    expect("api_key" in inst).toBe(false);
  });

  it("转换后旧 providers 字段被删掉", () => {
    const raw = { providers: { alpha: { upstream: "https://a" } } };
    const { config } = resetConfigFromExample(raw, { templates: {} });
    expect("providers" in config).toBe(false);
  });

  it("已有实例不会被旧 provider 的实例顶掉", () => {
    const raw = {
      instances: [{ id: "custom-1", template: "alpha", name: "自定义", enabled: true, apiKey: "k" }],
      providers: { alpha: { upstream: "https://a", api_key: "ka" } },
    };
    const { config } = resetConfigFromExample(raw, { templates: {} });
    expect(config.instances.some((i: any) => i.id === "custom-1")).toBe(true);
  });
});
