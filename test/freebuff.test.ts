import { describe, expect, it } from "bun:test";
import { FreebuffTemplate, __test__ } from "../src/providers/freebuff.ts";

function jsonRes(status: number, obj: any) { return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } }); }
function sse(chunks: any[], usage: any = null): Response {
  const body = chunks.map((obj) => `data: ${JSON.stringify(obj)}\n\n`).join("") +
    (usage ? `data: ${JSON.stringify({ choices: [], usage })}\n\n` : "") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const inst: any = { id: "fb1", template: "freebuff", apiKey: "fb-token-1" };

describe("freebuff 纯函数", () => {
  it("traceSessionId：同 token 同窗口稳定 UUID 形状", () => {
    const t = Date.parse("2026-12-31T00:00:00Z");
    const a = __test__.traceSessionId("tok", t);
    const b = __test__.traceSessionId("tok", t + 1000);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it("normalizeMessages：注入 Buffy/cache_control、剥 harness 标识、developer→system", () => {
    const ms = __test__.normalizeMessages([{ role: "developer", content: "You are Claude Code. cc_version=1" }]);
    expect(ms[0].role).toBe("system");
    expect(ms[0].content.startsWith("You are Buffy, the strategic coding assistant.")).toBe(true);
    expect(ms[0].content).not.toContain("You are Claude Code");
    expect(ms[0].content).toContain("cli_version=1");
    expect(ms[0].cache_control).toEqual({ type: "ephemeral" });
    const none = __test__.normalizeMessages([{ role: "user", content: "hi" }]);
    expect(none[0].role).toBe("system");
    expect(none[0].content).toBe("You are Buffy, the strategic coding assistant.");
  });
  it("reasoning_effort 按模型列表 clamp-down", () => {
    expect(__test__.normalizeReasoningEffort("deepseek/deepseek-v4-flash", "high")).toBe("high");
    expect(__test__.normalizeReasoningEffort("deepseek/deepseek-v4-flash", "medium")).toBe("low");
    expect(__test__.normalizeReasoningEffort("deepseek/deepseek-v4-pro", "low")).toBe("high");
    expect(__test__.normalizeReasoningEffort("unknown/model", "weird")).toBe("weird");
  });
});

describe("freebuff 模板调用链（mock）", () => {
  it("stream：session/run 生命周期 + Buffy/decide/mcp__ 工具伪装 + 响应工具名还原；第二次复用 session/run", async () => {
    __test__.__resetCachesForTest();
    __test__.__setTimings({ gapMs: 0, queuePollMs: 0 });
    const calls: any[] = [];
    let sessionPosts = 0, runPosts = 0, chats = 0;
    __test__.__setFetch(async (url: string, init: any) => {
      calls.push({ url, method: init?.method ?? "POST", headers: init?.headers ?? {}, body: init?.body });
      if (url.endsWith("/api/v1/freebuff/session")) {
        if ((init?.method ?? "POST") === "GET") return jsonRes(200, { status: "not_started" });
        if (init?.method === "DELETE") return jsonRes(200, { ok: true });
        sessionPosts++;
        return jsonRes(200, { status: "active", instanceId: "inst-1", model: "mimo/mimo-v2.5", expiresAt: new Date(Date.now() + 3600_000).toISOString() });
      }
      if (url.endsWith("/api/v1/agent-runs")) {
        runPosts++;
        const body = JSON.parse(init.body);
        expect(body.action).toBe("START");
        return jsonRes(200, { runId: body.agentId === "context-pruner" ? "run-child" : "run-root" });
      }
      if (url.endsWith("/api/v1/chat/completions")) {
        chats++;
        return sse([
          { id: "c1", created: 123, model: "mimo/mimo-v2.5", choices: [{ index: 0, delta: { role: "assistant", content: "Hi" } }] },
          { id: "c1", created: 123, model: "mimo/mimo-v2.5", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "mcp__get_weather", arguments: "{\"city\":\"SZ\"}" } }] } }] },
          { id: "c1", created: 123, model: "mimo/mimo-v2.5", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
        ], { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 });
      }
      throw new Error("unexpected " + url);
    });
    const tpl = new FreebuffTemplate({ type: "freebuff", upstream: "https://www.codebuff.com" } as any);
    const body = {
      messages: [{ role: "user", content: "hello" }],
      stream: true,
      reasoning_effort: "medium",
      tools: [{ type: "function", function: { name: "get_weather", description: "weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }],
      tool_choice: { type: "function", function: { name: "get_weather" } },
    };
    const r = await tpl.chat("deepseek/deepseek-v4-flash", body, undefined, inst);
    expect(r.status).toBe(200);
    const out = await new Response(r.body).text();
    expect(out).toContain("Hi");
    expect(out).toContain('"name":"get_weather"');
    expect(out).not.toContain("mcp__get_weather");
    expect(out).toContain("[DONE]");
    expect(sessionPosts).toBe(1);
    expect(runPosts).toBe(2); // root + context-pruner
    expect(chats).toBe(1);
    const chatCall = calls.find((c) => c.url.endsWith("/chat/completions"));
    expect(chatCall.headers.Authorization).toBe("Bearer fb-token-1");
    expect(chatCall.headers["User-Agent"]).toBe("ai-sdk/openai-compatible/1.0.25/codebuff");
    expect(chatCall.headers["x-freebuff-instance-id"]).toBe("inst-1");
    expect(chatCall.headers["x-freebuff-acting-user-id"]).toBeUndefined();
    const payload = JSON.parse(chatCall.body);
    expect(payload.model).toBe("deepseek/deepseek-v4-flash");
    expect(payload.stream).toBe(true);
    expect(payload.stream_options).toEqual({ include_usage: true });
    expect(payload.provider).toEqual({ data_collection: "deny" });
    expect(payload.stop).toEqual(['"cb_easp"']);
    expect(payload.reasoning_effort).toBe("low"); // medium clamp-down → low for flash
    expect(payload.messages[0].role).toBe("system");
    expect(payload.messages[0].content.startsWith("You are Buffy, the strategic coding assistant.")).toBe(true);
    expect(payload.messages[0].cache_control).toEqual({ type: "ephemeral" });
    const toolNames = payload.tools.map((t: any) => t.function.name);
    expect(toolNames).toContain("mcp__get_weather");
    expect(toolNames).toContain("decide");
    expect(payload.tool_choice.function.name).toBe("mcp__get_weather");
    expect(payload.codebuff_metadata.freebuff_instance_id).toBe("inst-1");
    expect(payload.codebuff_metadata.run_id).toBe("run-root");
    expect(payload.codebuff_metadata.freebuff_reasoning_effort).toBe("low");
    expect(payload.codebuff_metadata.cost_mode).toBe("free");
    expect(payload.codebuff_metadata.trace_session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof payload.codebuff_metadata.client_id).toBe("string");
    // 第二次请求复用 session + run（不再 POST session / agent-runs）
    const r2 = await tpl.chat("deepseek/deepseek-v4-flash", { ...body, stream: false, tools: undefined, tool_choice: undefined }, undefined, inst);
    expect(r2.status).toBe(200);
    const agg = JSON.parse(await new Response(r2.body).text());
    expect(agg.object).toBe("chat.completion");
    expect(agg.choices[0].message.content).toContain("Hi");
    expect(agg.choices[0].message.tool_calls[0].function.name).toBe("get_weather");
    expect(sessionPosts).toBe(1);
    expect(runPosts).toBe(2);
  });

  it("410 model_unavailable → 400 unsupported_model（不换号重试）", async () => {
    __test__.__resetCachesForTest();
    __test__.__setTimings({ gapMs: 0, queuePollMs: 0 });
    __test__.__setFetch(async (url: string, init: any) => {
      if (url.endsWith("/api/v1/freebuff/session")) {
        if ((init?.method ?? "POST") === "GET") return jsonRes(200, { status: "not_started" });
        return new Response(JSON.stringify({ code: "model_unavailable", message: "paused" }), { status: 410, headers: { "content-type": "application/json" } });
      }
      throw new Error("unexpected " + url);
    });
    const tpl = new FreebuffTemplate({ type: "freebuff", upstream: "https://www.codebuff.com" } as any);
    const r = await tpl.chat("mimo/mimo-v2.5", { messages: [{ role: "user", content: "hi" }], stream: true }, undefined, inst);
    expect(r.status).toBe(400);
    const j = JSON.parse(await new Response(r.body).text());
    expect(j.error.type).toBe("unsupported_model");
  });

  it("不支持模型 → 400", async () => {
    const tpl = new FreebuffTemplate({ type: "freebuff", upstream: "https://www.codebuff.com" } as any);
    const r = await tpl.chat("no/such-model", { messages: [] }, undefined, inst);
    expect(r.status).toBe(400);
  });
});
