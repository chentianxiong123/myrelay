import { describe, expect, it } from "bun:test";
import { toClaudeMessages, toClaudeTools, mapFinish, claudeToOpenAIStream } from "../src/providers/anthropic.ts";

describe("Anthropic 转换：请求方向", () => {
  it("system 抽到顶层，不进 messages", () => {
    const { system, messages } = toClaudeMessages([
      { role: "system", content: "be brief" },
      { role: "user", content: "hi" },
    ]);
    expect(system).toBe("be brief");
    expect(messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("多条 system 拼接", () => {
    const { system } = toClaudeMessages([
      { role: "system", content: "a" },
      { role: "system", content: "b" },
      { role: "user", content: "hi" },
    ]);
    expect(system).toBe("a\nb");
  });

  it("OpenAI tool 结果 → Claude tool_result", () => {
    const { messages } = toClaudeMessages([
      { role: "user", content: "q" },
      { role: "tool", tool_call_id: "call_1", content: "42" },
    ]);
    expect(messages[1]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "call_1", content: "42" }],
    });
  });

  it("OpenAI tool_calls → Claude tool_use", () => {
    const { messages } = toClaudeMessages([
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "c1", function: { name: "get_weather", arguments: '{"city":"SH"}' } }],
      },
    ]);
    expect(messages[0].content[0]).toEqual({
      type: "tool_use", id: "c1", name: "get_weather", input: { city: "SH" },
    });
  });

  it("data URI 图片 → base64 source", () => {
    const { messages } = toClaudeMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this" },
          { type: "image_url", image_url: { url: "data:image/png;base64,ABC123" } },
        ],
      },
    ]);
    expect(messages[0].content[1]).toEqual({
      type: "image", source: { type: "base64", media_type: "image/png", data: "ABC123" },
    });
  });

  it("tool_calls 的 arguments 非法 JSON 不炸", () => {
    const { messages } = toClaudeMessages([
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "not json" } }] },
    ]);
    expect(messages[0].content[0].input).toEqual({});
  });
});

describe("Anthropic 转换：tools 与 finish_reason", () => {
  it("OpenAI tools → Claude input_schema", () => {
    const out = toClaudeTools([
      { type: "function", function: { name: "f", description: "d", parameters: { type: "object", properties: { a: { type: "string" } } } } },
    ]);
    expect(out[0]).toEqual({
      name: "f", description: "d",
      input_schema: { type: "object", properties: { a: { type: "string" } } },
    });
  });

  it("stop reason 映射", () => {
    expect(mapFinish("end_turn")).toBe("stop");
    expect(mapFinish("max_tokens")).toBe("length");
    expect(mapFinish("tool_use")).toBe("tool_calls");
    expect(mapFinish("stop_sequence")).toBe("stop");
  });
});

describe("Anthropic 转换：SSE 响应方向", () => {
  const makeUpstream = (events: any[]): ReadableStream<Uint8Array> => {
    const enc = new TextEncoder();
    return new ReadableStream({
      start(ctrl) {
        for (const e of events) {
          ctrl.enqueue(enc.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
        }
        ctrl.close();
      },
    });
  };

  const collect = async (stream: ReadableStream<Uint8Array>): Promise<any[]> => {
    const dec = new TextDecoder();
    let text = "";
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
    }
    return text.split("\n\n").filter(l => l.startsWith("data:")).map(l => {
      const d = l.slice(5).trim();
      return d === "[DONE]" ? "[DONE]" : JSON.parse(d);
    });
  };

  it("文本流翻译成 OpenAI chunk，并以 [DONE] 收尾", async () => {
    const up = makeUpstream([
      { type: "message_start", message: { id: "m1" } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " world" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ]);
    const out = await collect(claudeToOpenAIStream(up, "claude-test"));
    const texts = out.filter(o => o !== "[DONE]").map(o => o.choices[0].delta.content).filter(Boolean).join("");
    expect(texts).toBe("Hello world");
    expect(out[out.length - 1]).toBe("[DONE]");
    const finish = out.filter(o => o !== "[DONE]").find(o => o.choices[0].finish_reason);
    expect(finish.choices[0].finish_reason).toBe("stop");
  });

  it("工具调用流翻译成 tool_calls", async () => {
    const up = makeUpstream([
      { type: "message_start", message: { id: "m1" } },
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu1", name: "get_weather" } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"city":' } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"SH"}' } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" } },
      { type: "message_stop" },
    ]);
    const out = await collect(claudeToOpenAIStream(up, "claude-test"));
    const calls = out.filter(o => o !== "[DONE]").flatMap(o => o.choices[0].delta.tool_calls ?? []);
    expect(calls[0].function.name).toBe("get_weather");
    const args = calls.map(c => c.function.arguments ?? "").join("");
    expect(args).toBe('{"city":"SH"}');
    const finish = out.filter(o => o !== "[DONE]").find(o => o.choices[0].finish_reason);
    expect(finish.choices[0].finish_reason).toBe("tool_calls");
  });

  it("上游 error 事件翻译成 error 负载", async () => {
    const up = makeUpstream([
      { type: "error", error: { type: "overloaded_error", message: "busy" } },
    ]);
    const out = await collect(claudeToOpenAIStream(up, "claude-test"));
    expect(out[0].error.message).toBe("busy");
  });
});
