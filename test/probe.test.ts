import { describe, expect, test } from "bun:test";
import { buildModelsUrl, buildProbeHeaders, extractModelIds, sanitizeError } from "../src/probe.ts";
import type { TemplateConfig, InstanceConfig } from "../src/config.ts";

const tpl = (over: Partial<TemplateConfig>): TemplateConfig =>
  ({ type: "openai", upstream: "", ...over }) as TemplateConfig;
const inst = (over: Partial<InstanceConfig>): InstanceConfig =>
  ({ id: "i1", template: "x", ...over }) as InstanceConfig;

describe("buildModelsUrl — 每个上游的路径规则", () => {
  test("默认补 /v1/models", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://api.example.com" }), inst({}));
    expect(r.url).toBe("https://api.example.com/v1/models");
  });

  test("已有版本段就直接接 /models", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://api.example.com/v2" }), inst({}));
    expect(r.url).toBe("https://api.example.com/v2/models");
  });

  test("智谱用 /api/paas/v4/models", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://open.bigmodel.cn/api/paas/v4" }), inst({}));
    expect(r.url).toBe("https://open.bigmodel.cn/api/paas/v4/models");
  });

  test("阿里 dashscope 用 compatible-mode", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://dashscope.aliyuncs.com/compatible-mode/v1" }), inst({}));
    expect(r.url).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1/models");
  });

  test("火山方舟 v3 路径保留", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://ark.cn-beijing.volces.com/api/v3" }), inst({}));
    expect(r.url).toBe("https://ark.cn-beijing.volces.com/api/v3/models");
  });

  test("chat/completions 结尾会被剥掉", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://api.example.com/v1/chat/completions" }), inst({}));
    expect(r.url).toBe("https://api.example.com/v1/models");
  });

  test("cloudflare 把 accountId 填进路径", () => {
    const r = buildModelsUrl(
      tpl({ type: "cloudflare", upstream: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1" }),
      inst({ accountId: "acc123" }),
    );
    // /ai/v1/models 是 POST 推理端点（GET 返回 405），模型目录只有 Workers AI 的 /ai/models/search
    expect(r.url).toBe("https://api.cloudflare.com/client/v4/accounts/acc123/ai/models/search");
  });

  test("opencode 用 inference/openai/v1", () => {
    const r = buildModelsUrl(tpl({ upstream: "https://opencode.ai/inference/openai/v1" }), inst({}));
    expect(r.url).toBe("https://opencode.ai/inference/openai/v1/models");
  });

  test("没有 upstream 时标记不支持", () => {
    const r = buildModelsUrl(tpl({}), inst({}));
    expect(r.unsupported).toBe(true);
  });
});

describe("buildProbeHeaders", () => {
  test("默认 Bearer 认证", () => {
    const h = buildProbeHeaders(tpl({}), inst({ apiKey: "sk-abc" }));
    expect(h.authorization).toBe("Bearer sk-abc");
  });

  test("anthropic 用 x-api-key + anthropic-version", () => {
    const h = buildProbeHeaders(tpl({ type: "anthropic" }), inst({ apiKey: "sk-ant-x" }));
    expect(h["x-api-key"]).toBe("sk-ant-x");
    expect(h["anthropic-version"]).toBe("2023-06-01");
    expect(h.authorization).toBeUndefined();
  });

  test("没 key 就不加认证头（匿名探测）", () => {
    const h = buildProbeHeaders(tpl({}), inst({}));
    expect(h.authorization).toBeUndefined();
  });
});

describe("extractModelIds", () => {
  test("{data:[]} 信封", () => {
    expect(extractModelIds({ data: [{ id: "a" }, { id: "b" }] })).toEqual(["a", "b"]);
  });

  test("裸数组", () => {
    expect(extractModelIds(["x", "y"])).toEqual(["x", "y"]);
  });

  test("去掉 models/ 前缀（Gemini）", () => {
    expect(extractModelIds({ data: [{ id: "models/gemini-2.5-flash" }] })).toEqual(["gemini-2.5-flash"]);
  });

  test("去重并排序", () => {
    expect(extractModelIds({ data: [{ id: "b" }, { id: "a" }, { id: "b" }] })).toEqual(["a", "b"]);
  });

  test("兼容 {models:[]} 与 {result:[]}", () => {
    expect(extractModelIds({ models: ["m"] })).toEqual(["m"]);
    expect(extractModelIds({ result: [{ model: "r" }] })).toEqual(["r"]);
  });

  test("无法识别时返回空", () => {
    expect(extractModelIds({ foo: "bar" })).toEqual([]);
  });
});

describe("sanitizeError — key 脱敏", () => {
  test("抹掉具体 key", () => {
    const out = sanitizeError("failed with oc_sk_5e966b9b9bc7_cX_xafN8s4mb3NKhq8KEJL7MiM8eKRPF", "oc_sk_5e966b9b9bc7_cX_xafN8s4mb3NKhq8KEJL7MiM8eKRPF");
    expect(out).not.toContain("5e966b9b9bc7");
    expect(out).toContain("***");
  });

  test("兜底抹掉常见 key 形状", () => {
    expect(sanitizeError("bad key sk-abcdefghijklmnop", "")).not.toContain("abcdefghijklmnop");
  });
});
