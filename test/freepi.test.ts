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
  it("正常请求：先 warm 广告，再发 chat，带齐四头", async () => {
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

  it("409 model_at_capacity → 降级 default_model", async () => {
    let capacityCalls = 0;
    const m = mockFetch({ clientVersion: { min: "0.6.28", latest: "0.6.39", default_model: "particle", models: [] } });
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
});
