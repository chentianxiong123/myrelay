import { describe, expect, it } from "bun:test";
import { DevecoTemplate, __test__ } from "../src/providers/deveco.ts";

const setFetch = __test__.__setFetch ?? (() => {});

// —— 纯函数测试 ——
describe("deveco 纯函数", () => {
  it("uuid32 是 32 位小写 hex", () => {
    const id = __test__.uuid32();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("jwtExp 解析 exp 字段", () => {
    // 伪造 3 段 JWT，payload = {exp: 1900000000}
    const b64 = Buffer.from(JSON.stringify({ exp: 1900000000 })).toString("base64url");
    const token = `aaa.${b64}.ccc`;
    expect(__test__.jwtExp(token)).toBe(1900000000);
    expect(__test__.jwtExp("not-a-jwt")).toBeNull();
  });

  it("normalizeBody: developer→system, tool_choice 对象→枚举, max_completion_tokens→max_tokens", () => {
    const out = __test__.normalizeBody({
      messages: [
        { role: "developer", content: "sys" },
        { role: "user", content: "hi" },
      ],
      tool_choice: { type: "function", function: { name: "read" } },
      max_completion_tokens: 4096,
    });
    expect((out.messages as any[])[0].role).toBe("system");
    expect(out.tool_choice).toBe("auto");
    expect(out.max_tokens).toBe(4096);
    expect(out.max_completion_tokens).toBeUndefined();
  });

  it("normalizeBody: tool_choice 枚举原样保留, max_tokens 不动", () => {
    const out = __test__.normalizeBody({
      messages: [{ role: "user", content: "hi" }],
      tool_choice: "none",
      max_tokens: 2048,
    });
    expect(out.tool_choice).toBe("none");
    expect(out.max_tokens).toBe(2048);
  });

  it("parseCatalogModelIds: 解析 model_configs 并过滤 blacklist", () => {
    const raw = {
      code: 0,
      body: {
        version: 5,
        inner_models: [
          {
            model_configs: [
              { model_id: "GLM-5.1" },
              { model_id: "GLM-5.3" },
              { model_id: "deepseek-v4-flash" },
            ],
            task_default_model_map: { blacklist: "deepseek-v4-flash" },
          },
        ],
      },
    };
    const ids = __test__.parseCatalogModelIds(raw as any);
    expect(ids).toEqual(["GLM-5.1", "GLM-5.3"]);
  });

  it("parseCatalogModelIds: 空响应返回空数组", () => {
    expect(__test__.parseCatalogModelIds({} as any)).toEqual([]);
    expect(__test__.parseCatalogModelIds({ body: {} } as any)).toEqual([]);
  });
});

// —— 模板测试（mock fetch，不打真实上游）——
function sseStream(...chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(c));
      ctrl.close();
    },
  });
}

async function collectText(stream: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!stream) return "";
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out;
}

const instance = { id: "d1", template: "deveco", apiKey: "jwt-abc" } as any;

describe("deveco 模板", () => {
  it("流式请求：带齐 Chat-Id/Session-Id/lang，剥离 id: 行", async () => {
    const calls: { url: string; headers?: Record<string, string> }[] = [];
    const mock = async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      if (url.includes("authrouter/auth/api/jwToken/check")) {
        return { response: new Response(JSON.stringify({ status: true, userInfo: { accessToken: "AT-1" } }), { status: 200 }), via: null };
      }
      const body = sseStream(
        "id: 1\ndata: {\"choices\":[{\"delta\":{\"content\":\"你好\"}}]}\n\n",
        "id: 2\ndata: {\"choices\":[{\"delta\":{\"content\":\"世界\"},\"finish_reason\":\"stop\"}]}\n\n",
      );
      return { response: new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }), via: null };
    };
    setFetch(mock as any);
    const tpl = new DevecoTemplate({ type: "deveco", upstream: "https://cn.devecostudio.huawei.com", models: ["GLM-5.3"] } as any);
    const r = await tpl.chat("GLM-5.3", { model: "GLM-5.3", stream: true, messages: [{ role: "user", content: "hi" }] }, undefined, instance);
    expect(r.status).toBe(200);
    const chat = calls.find((c) => c.url.includes("/chat/completions"))!;
    expect(chat.headers!.authorization).toBe("Bearer AT-1");
    expect(chat.headers!["Chat-Id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(chat.headers!["Session-Id"]).toMatch(/^[0-9a-f]{32}$/);
    expect(chat.headers!.lang).toBe("en");
    // 剥离 id: 行后透传 data
    const text = await collectText(r.body);
    expect(text).toContain('"content":"你好"');
    expect(text).toContain('"content":"世界"');
    expect(text).not.toContain("id: 1");
    expect(text).not.toContain("id: 2");
  });

  it("非流式：不带 /no-stream 且透传 JSON", async () => {
    const calls: string[] = [];
    const mock = async (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.includes("authrouter/auth/api/jwToken/check")) {
        return { response: new Response(JSON.stringify({ status: true, userInfo: { accessToken: "AT-2" } }), { status: 200 }), via: null };
      }
      return { response: new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), { status: 200, headers: { "content-type": "application/json" } }), via: null };
    };
    setFetch(mock as any);
    const tpl = new DevecoTemplate({ type: "deveco", upstream: "https://cn.devecostudio.huawei.com", models: ["GLM-5.3"] } as any);
    const r = await tpl.chat("GLM-5.3", { model: "GLM-5.3", stream: false, messages: [{ role: "user", content: "hi" }] }, undefined, instance);
    expect(r.status).toBe(200);
    expect(calls.some((u) => u.includes("/no-stream/chat/completions"))).toBe(true);
  });

  it("坏 token（HTTP 200 + errorCode:4016）→ 转 401", async () => {
    const mock = async (url: string) => {
      if (url.includes("authrouter/auth/api/jwToken/check")) {
        return { response: new Response(JSON.stringify({ status: true, userInfo: { accessToken: "AT-3" } }), { status: 200 }), via: null };
      }
      return { response: new Response(JSON.stringify({ errorCode: 4016, message: "invalid accessToken" }), { status: 200, headers: { "content-type": "application/json" } }), via: null };
    };
    setFetch(mock as any);
    const tpl = new DevecoTemplate({ type: "deveco", upstream: "https://cn.devecostudio.huawei.com", models: ["GLM-5.3"] } as any);
    const r = await tpl.chat("GLM-5.3", { model: "GLM-5.3", stream: false, messages: [{ role: "user", content: "hi" }] }, undefined, instance);
    expect(r.status).toBe(401);
  });

  it("缺 jwtToken → 401，不发请求", async () => {
    let called = false;
    setFetch((async () => { called = true; return { response: new Response(""), via: null }; }) as any);
    const tpl = new DevecoTemplate({ type: "deveco", upstream: "https://cn.devecostudio.huawei.com", models: ["GLM-5.3"] } as any);
    const r = await tpl.chat("GLM-5.3", { model: "GLM-5.3", stream: false, messages: [{ role: "user", content: "hi" }] }, undefined, { id: "d2", template: "deveco" } as any);
    expect(r.status).toBe(401);
    expect(called).toBe(false);
  });

  it("jwt 在提前刷新窗口内（距过期 < 5min）→ 不刷新，直接 401", async () => {
    // exp = now + 3min（在 5min 提前窗口内）
    const exp = Math.floor(Date.now() / 1000) + 180;
    const b64 = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    const expiringJwt = `aaa.${b64}.ccc`;
    let refreshCalled = false;
    const mock = async (url: string) => {
      if (url.includes("authrouter/auth/api/jwToken/check")) {
        refreshCalled = true;
        return { response: new Response(JSON.stringify({ status: true, userInfo: { accessToken: "AT-X" } }), { status: 200 }), via: null };
      }
      return { response: new Response(""), via: null };
    };
    setFetch(mock as any);
    const tpl = new DevecoTemplate({ type: "deveco", upstream: "https://cn.devecostudio.huawei.com", models: ["GLM-5.3"] } as any);
    const r = await tpl.chat("GLM-5.3", { model: "GLM-5.3", stream: false, messages: [{ role: "user", content: "hi" }] }, undefined, { id: "d3", template: "deveco", apiKey: expiringJwt } as any);
    expect(r.status).toBe(401);
    expect(refreshCalled).toBe(false); // 提前窗口内不发起刷新
  });
});
