import { describe, expect, it } from "bun:test";
import { FreepiTemplate, __test__ } from "../src/providers/freepi.ts";

const setFetch = __test__.__setFetch;

/** 构造一个带 JSON 体的 Response */
function jsonRes(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function textRes(status: number, text: string): Response {
  return new Response(text, { status, headers: { "content-type": "text/plain" } });
}

/** 记录所有请求，按 URL 分派响应。 */
interface MockSpec {
  clientVersion?: unknown;
  clientVersionStatus?: number;
  chatStatus?: number;
  chatBody?: unknown;
  adsNext?: unknown;
  adsNextStatus?: number;
  impressionStatus?: number;
  resetStatus?: number;
}
function mockFetch(spec: MockSpec) {
  const calls: { url: string; init?: RequestInit; body?: string }[] = [];
  const fnRaw = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ url: u.pathname, init, body: typeof init?.body === "string" ? init.body : undefined });
    const path = u.pathname;
    if (path === "/client-version") {
      if (spec.clientVersionStatus && spec.clientVersionStatus !== 200) return textRes(spec.clientVersionStatus, "err");
      return jsonRes(200, spec.clientVersion ?? { min: "0.6.28", latest: "0.6.39", default_model: "particle", models: [] });
    }
    if (path === "/ads/next") {
      if (spec.adsNextStatus && spec.adsNextStatus !== 200) return textRes(spec.adsNextStatus, "err");
      return jsonRes(200, spec.adsNext ?? { ad_id: "ad-1", click_token: "tok-1", imp_url: null });
    }
    if (path === "/ads/impression") return jsonRes(spec.impressionStatus ?? 200, { ok: true });
    if (path === "/session/reset") return jsonRes(spec.resetStatus ?? 200, { ok: true });
    if (path === "/v1/chat/completions") {
      if (spec.chatStatus && spec.chatStatus !== 200) return textRes(spec.chatStatus, spec.chatBody ? JSON.stringify(spec.chatBody) : "err");
      return jsonRes(200, spec.chatBody ?? { model: "particle", choices: [{ message: { content: "hi" } }] });
    }
    return textRes(404, "not found");
  };
  // netFetch 形状：{ response, via }。测试返回 via: null（直连语义）。
  const fn = async (url: string, init?: RequestInit) => {
    const response = await fnRaw(url, init);
    return { response, via: null };
  };
  return { fn, fnRaw, calls };
}

const instance = { id: "f1", template: "freepi", apiKey: "JWT-abc" } as any;
const body = { model: "particle", messages: [{ role: "user", content: "hello" }] };

describe("freepi 纯函数", () => {
  it("compareVersions 语义正确", () => {
    expect(__test__.compareVersions("0.6.39", "0.6.28")).toBe(1);
    expect(__test__.compareVersions("0.6.28", "0.6.39")).toBe(-1);
    expect(__test__.compareVersions("0.6.39", "0.6.39")).toBe(0);
    expect(__test__.compareVersions("0.6.39", "0.6.9")).toBe(1);
    expect(__test__.compareVersions("0.10.0", "0.9.0")).toBe(1);
  });

  it("mintSessionId 是合法 uuidv7 形状", () => {
    const id = __test__.mintSessionId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("adContext 提取 user/assistant 文本并 base64url 编码", () => {
    const ctx = __test__.adContext({ messages: [
      { role: "user", content: "hello world" },
      { role: "assistant", content: "hi there" },
    ] });
    expect(ctx).toBeTruthy();
    const decoded = Buffer.from(ctx!, "base64url").toString();
    expect(decoded).toContain("hello world");
    expect(decoded).toContain("hi there");
  });
});

describe("freepi 门控流程", () => {
  it("正常请求：先 warm 广告，再发 chat，带齐官方 CLI 头", async () => {
    const m = mockFetch({});
    setFetch(m.fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    // 调用顺序：client-version(meta) → ads/next → ads/impression → chat
    const paths = m.calls.map((c) => c.url);
    expect(paths).toContain("/ads/next");
    expect(paths).toContain("/ads/impression");
    expect(paths).toContain("/v1/chat/completions");
    // chat 请求带四头
    const chat = m.calls.find((c) => c.url === "/v1/chat/completions")!;
    const h = chat.init!.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer JWT-abc");
    expect(h["x-client-version"]).toBe("0.6.39");
    expect(h["x-session-id"]).toBeTruthy();
    expect(h["x-turn-id"]).toBeTruthy();
    // 广告令牌：取自 /ads/next 的 click_token，与官方 CLI 的 x-freepi-ad-token 对齐
    expect(h["x-freepi-ad-token"]).toBe("tok-1");
  });

  it("403 ads_required → rewarm + 重试一次", async () => {
    let first = true;
    // 正常 mock（chat 默认 200）；override 只制造第一次 403
    const m = mockFetch({});
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions" && first) {
        first = false;
        return { response: textRes(403, JSON.stringify({ code: "ads_required" })), via: null };
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    // 两次 chat 尝试
    const chats = m.calls.filter((c) => c.url === "/v1/chat/completions");
    expect(chats.length).toBe(2);
  });

  it("426 版本门：强制重读 meta 后重试", async () => {
    let first = true;
    const m = mockFetch({});
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions" && first) {
        first = false;
        return { response: textRes(426, "upgrade required"), via: null };
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    const chats = m.calls.filter((c) => c.url === "/v1/chat/completions");
    expect(chats.length).toBe(2);
  });

  it("409 concurrent_session → session/reset + 重试", async () => {
    let first = true;
    const m = mockFetch({});
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions" && first) {
        first = false;
        return { response: textRes(409, JSON.stringify({ code: "concurrent_session" })), via: null };
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    expect(m.calls.some((c) => c.url === "/session/reset")).toBe(true);
    expect(m.calls.filter((c) => c.url === "/v1/chat/completions").length).toBe(2);
  });

  it("假 200（prompt_tokens:0 + shows ads）→ rewarm 重试", async () => {
    let first = true;
    const m = mockFetch({});
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions" && first) {
        first = false;
        return { response: jsonRes(200, { prompt_tokens: 0, error: { message: "shows ads" } }), via: null };
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    expect(m.calls.filter((c) => c.url === "/v1/chat/completions").length).toBe(2);
  });

  it("缺 token → 502，不发请求", async () => {
    const m = mockFetch({});
    setFetch(m.fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, { id: "f2", template: "freepi" } as any);
    expect(r.status).toBe(502);
    expect(m.calls.length).toBe(0);
  });

  it("409 model_at_capacity → 降级到另一 free_unlimited 模型", async () => {
    __test__.__resetCachesForTest();
    let capacityCalls = 0;
    const m = mockFetch({ clientVersion: { min: "0.6.28", latest: "0.6.39", default_model: "particle", models: [
      { id: "particle", access: "free_unlimited" },
      { id: "deepseek-v4.1-flash", access: "free_unlimited" },
    ] } });
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions") {
        capacityCalls++;
        // 前两次返回 capacity 满，第三次（降级后）成功
        if (capacityCalls <= 2) {
          return { response: textRes(409, JSON.stringify({ code: "model_at_capacity" })), via: null };
        }
        return r;
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("deepseek-v4.1-flash", body, undefined, instance);
    expect(r.status).toBe(200);
    // 降级后请求的 model 应改为 default_model (particle)
    const chats = m.calls.filter((c) => c.url === "/v1/chat/completions");
    const lastChatBody = JSON.parse(chats[chats.length - 1].body!);
    expect(lastChatBody.model).toBe("particle");
  });

  it("ads/next 未返回 click_token 时不带 x-freepi-ad-token", async () => {
    __test__.__resetCachesForTest();
    const m = mockFetch({ adsNext: { ad_id: "ad-1", imp_url: null } });
    setFetch(m.fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", body, undefined, instance);
    expect(r.status).toBe(200);
    const chat = m.calls.find((c) => c.url === "/v1/chat/completions")!;
    const h = chat.init!.headers as Record<string, string>;
    expect(h["x-freepi-ad-token"]).toBeUndefined();
  });

  it("广告令牌一次性：只在紧随其后的那一次 chat 上出现", async () => {
    __test__.__resetCachesForTest();
    let adCalls = 0;
    const m = mockFetch({});
    const orig = m.fn;
    const fn = async (url: string, init?: RequestInit) => {
      const p = new URL(url).pathname;
      if (p === "/ads/next") {
        adCalls++;
        // 第一次返回带令牌的广告，之后返回不带令牌的广告
        if (adCalls > 1) {
          return { response: jsonRes(200, { ad_id: "ad-2", imp_url: null }), via: null };
        }
      }
      return orig(url, init);
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    await tpl.chat("particle", body, undefined, instance);
    await tpl.chat("particle", body, undefined, instance);
    const chats = m.calls.filter((c) => c.url === "/v1/chat/completions");
    expect(chats.length).toBe(2);
    const h1 = chats[0].init!.headers as Record<string, string>;
    const h2 = chats[1].init!.headers as Record<string, string>;
    expect(h1["x-freepi-ad-token"]).toBe("tok-1");
    // 上一枚已被消费，第二次 warm 没拿到新令牌，因此不再携带
    expect(h2["x-freepi-ad-token"]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 剥广告 + 只用 free_unlimited
// ---------------------------------------------------------------------------

async function readBody(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!stream) return "";
  return await new Response(stream).text();
}

/** freepi 推广的不可见包裹符 + 推广文案（还原真实形态）。 */
const INV = String.fromCodePoint(0x2063, 0x2060);
const PROMO = `${INV}Using free-pi from another tool? Get your own API key at https://freepi.ai/dashboard/api and set your tool's base URL to https://inference.freepi.ai/api/v1.${INV}`;

describe("freepi 剥广告（纯函数）", () => {
  it("findPromoStart：无推广 -1，定位不可见符/话术", () => {
    expect(__test__.findPromoStart("hello")).toBe(-1);
    expect(__test__.findPromoStart(`hello${INV}x`)).toBe(5);
    expect(__test__.findPromoStart("hello Using free-pi x")).toBe(6);
  });

  it("stripFreepiPromo：剥掉不可见符 + 推广，只留正文", () => {
    const out = __test__.stripFreepiPromo(`hello world\n\n${PROMO}`);
    expect(out).toBe("hello world");
    expect(out).not.toContain("freepi.ai");
    expect(out).not.toContain("Using free-pi");
  });

  it("stripFreepiPromo：无推广时只收尾空白", () => {
    expect(__test__.stripFreepiPromo("clean answer\n\n")).toBe("clean answer");
    expect(__test__.stripFreepiPromo("no promo")).toBe("no promo");
  });

  it("stripFreepiPromo：仅靠话术标记也能剥（无不可见符）", () => {
    const out = __test__.stripFreepiPromo("answer\n\nGet your own API key at https://freepi.ai/dashboard/api");
    expect(out).toBe("answer");
  });

  it("stripFreepiJsonBody：剥 message.content 里的推广", () => {
    const bodyJson = JSON.stringify({
      choices: [{ message: { role: "assistant", content: `hi\n\n${PROMO}` } }],
    });
    const out = JSON.parse(__test__.stripFreepiJsonBody(bodyJson));
    expect(out.choices[0].message.content).toBe("hi");
  });

  it("stripFreepiJsonBody：非 JSON 原样返回", () => {
    expect(__test__.stripFreepiJsonBody("not json")).toBe("not json");
  });

  it("stripFreepiSseText：剥跨 chunk 拆分的推广", () => {
    const d = (content: string) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}`;
    const sse = [
      d("hello"), "",
      d(`\n\n${INV}Using free-pi`), "",
      d(" from another tool? Get your own API key at https://freepi.ai/dashboard/api"), "",
      "data: [DONE]", "",
    ].join("\n");
    const out = __test__.stripFreepiSseText(sse);
    expect(out).not.toContain("Using free-pi");
    expect(out).not.toContain("freepi.ai");
    expect(out).toContain("hello");
  });
});

describe("freepi 只用 free_unlimited", () => {
  it("freeUnlimitedIds：只挑 free_unlimited，滤掉 free / premium_only", () => {
    const models = [
      { id: "particle", access: "free_unlimited" },
      { id: "deepseek-v4.1-flash", access: "free_unlimited" },
      { id: "glm-5.3-flash", access: "free_unlimited" },
      { id: "gpt-oss-20b", access: "free" },
      { id: "gpt-6.2-astra", access: "premium_only" },
    ];
    expect(__test__.freeUnlimitedIds(models as any)).toEqual(["particle", "deepseek-v4.1-flash", "glm-5.3-flash"]);
  });

  it("chat 后 models() 只暴露 free_unlimited（混入 free/premium 也不暴露）", async () => {
    __test__.__resetCachesForTest();
    const m = mockFetch({
      clientVersion: {
        min: "0.6.28", latest: "0.6.39", default_model: "particle",
        models: [
          { id: "particle", access: "free_unlimited" },
          { id: "deepseek-v4.1-flash", access: "free_unlimited" },
          { id: "glm-5.3-flash", access: "free_unlimited" },
          { id: "gpt-oss-20b", access: "free" },
          { id: "gpt-6.2-astra", access: "premium_only" },
        ],
      },
    });
    setFetch(m.fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    await tpl.chat("particle", body, undefined, instance);
    expect(tpl.models()).toEqual(["particle", "deepseek-v4.1-flash", "glm-5.3-flash"]);
  });
});

describe("freepi 剥广告（集成）", () => {
  it("非流式 200 响应：chat 返回前剥掉推广", async () => {
    __test__.__resetCachesForTest();
    const m = mockFetch({
      clientVersion: { min: "0.6.28", latest: "0.6.39", default_model: "particle", models: [{ id: "particle", access: "free_unlimited" }] },
      chatBody: { model: "particle", choices: [{ message: { role: "assistant", content: `hello\n\n${PROMO}` } }] },
    });
    setFetch(m.fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", { ...body, stream: false }, undefined, instance);
    expect(r.status).toBe(200);
    const obj = JSON.parse(await readBody(r.body));
    expect(obj.choices[0].message.content).toBe("hello");
  });

  it("流式 200 响应：跨 chunk 推广被剥净", async () => {
    __test__.__resetCachesForTest();
    const m = mockFetch({
      clientVersion: { min: "0.6.28", latest: "0.6.39", default_model: "particle", models: [{ id: "particle", access: "free_unlimited" }] },
    });
    const orig = m.fn;
    const d = (content: string) => JSON.stringify({ choices: [{ index: 0, delta: { content } }] });
    const fn = async (url: string, init?: RequestInit) => {
      const r = await orig(url, init);
      if (new URL(url).pathname === "/v1/chat/completions") {
        const sse = [
          `data: ${d("hello")}`, "",
          `data: ${d(`\n\n${INV}Using free-pi`)}`, "",
          `data: ${d(" from another tool? Get your own API key at https://freepi.ai/dashboard/api")}`, "",
          "data: [DONE]", "",
        ].join("\n");
        return { response: new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }), via: null };
      }
      return r;
    };
    setFetch(fn as any);
    const tpl = new FreepiTemplate({ type: "freepi", upstream: "https://api.freepi.ai", models: ["particle"] } as any);
    const r = await tpl.chat("particle", { ...body, stream: true }, undefined, instance);
    expect(r.status).toBe(200);
    const text = await readBody(r.body);
    expect(text).not.toContain("Using free-pi");
    expect(text).not.toContain("freepi.ai");
    expect(text).toContain("hello");
  });
});
