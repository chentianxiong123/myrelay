import { describe, expect, it } from "bun:test";
import {
  claudeReqToChat, chatResToClaude, chatStreamToClaude,
} from "../src/protocols/claude.ts";
import {
  responsesReqToChat, chatResToResponses, chatStreamToResponses,
} from "../src/protocols/responses.ts";
import {
  chatReqToTrae, traeStreamToChat,
} from "../src/protocols/trae.ts";
import {
  chatReqToCursor, cursorStreamToChat,
} from "../src/protocols/cursor.ts";
import {
  chatReqToQoder, qoderStreamToChat,
} from "../src/protocols/qoder.ts";

/* ───────────── /v1/messages ───────────── */

describe("Claude 协议：请求转换", () => {
  it("system 抽成 system 消息", () => {
    const chat = claudeReqToChat({
      model: "claude-x",
      system: "be brief",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 100,
    });
    expect(chat.messages[0]).toEqual({ role: "system", content: "be brief" });
    expect(chat.messages[1]).toEqual({ role: "user", content: "hi" });
    expect(chat.max_tokens).toBe(100);
  });

  it("数组形式 system 拼接", () => {
    const chat = claudeReqToChat({
      model: "m", system: [{ type: "text", text: "a" }, { type: "text", text: "b" }], messages: [],
    });
    expect(chat.messages[0].content).toBe("a\nb");
  });

  it("tool_use → OpenAI tool_calls", () => {
    const chat = claudeReqToChat({
      model: "m",
      messages: [{
        role: "assistant",
        content: [{ type: "tool_use", id: "tu1", name: "get_weather", input: { city: "SH" } }],
      }],
    });
    const msg = chat.messages[0];
    expect(msg.tool_calls[0].function.name).toBe("get_weather");
    expect(JSON.parse(msg.tool_calls[0].function.arguments)).toEqual({ city: "SH" });
  });

  it("tool_result → OpenAI tool 消息", () => {
    const chat = claudeReqToChat({
      model: "m",
      messages: [{
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "tu1", content: "42" }],
      }],
    });
    expect(chat.messages[0]).toEqual({ role: "tool", tool_call_id: "tu1", content: "42" });
  });

  it("base64 图片 → data URI", () => {
    const chat = claudeReqToChat({
      model: "m",
      messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "ABC" } }] }],
    });
    expect(chat.messages[0].content[0].image_url.url).toBe("data:image/png;base64,ABC");
  });

  it("Claude tools → OpenAI tools", () => {
    const chat = claudeReqToChat({
      model: "m", messages: [],
      tools: [{ name: "f", description: "d", input_schema: { type: "object" } }],
    });
    expect(chat.tools[0].function.name).toBe("f");
    expect(chat.tools[0].function.parameters).toEqual({ type: "object" });
  });
});

describe("Claude 协议：响应转换", () => {
  it("chat 响应 → Claude message", () => {
    const out = chatResToClaude({
      id: "c1", choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    }, "claude-x");
    expect(out.content[0]).toEqual({ type: "text", text: "hello" });
    expect(out.stop_reason).toBe("end_turn");
    expect(out.usage.input_tokens).toBe(5);
  });

  it("tool_calls → tool_use", () => {
    const out = chatResToClaude({
      choices: [{
        message: { content: null, tool_calls: [{ id: "t1", function: { name: "f", arguments: '{"a":1}' } }] },
        finish_reason: "tool_calls",
      }],
    }, "m");
    expect(out.content[0].type).toBe("tool_use");
    expect(out.content[0].input).toEqual({ a: 1 });
    expect(out.stop_reason).toBe("tool_use");
  });

  it("length → max_tokens", () => {
    const out = chatResToClaude({ choices: [{ message: { content: "x" }, finish_reason: "length" }] }, "m");
    expect(out.stop_reason).toBe("max_tokens");
  });
});

/* ───────────── /v1/responses ───────────── */

describe("Responses 协议：请求转换", () => {
  it("字符串 input → user 消息", () => {
    const chat = responsesReqToChat({ model: "m", input: "hello" });
    expect(chat.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "hello" }] });
  });

  it("instructions → system", () => {
    const chat = responsesReqToChat({ model: "m", instructions: "be brief", input: "hi" });
    expect(chat.messages[0]).toEqual({ role: "system", content: "be brief" });
  });

  it("function_call → tool_calls", () => {
    const chat = responsesReqToChat({
      model: "m",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "weather?" }] },
        { type: "function_call", call_id: "c1", name: "get_weather", arguments: '{"city":"SH"}' },
      ],
    });
    const asst = chat.messages.find((m: any) => m.role === "assistant");
    expect(asst.tool_calls[0].id).toBe("c1");
    expect(asst.tool_calls[0].function.name).toBe("get_weather");
  });

  it("function_call_output → tool 消息", () => {
    const chat = responsesReqToChat({
      model: "m",
      input: [
        { type: "function_call", call_id: "c1", name: "f", arguments: "{}" },
        { type: "function_call_output", call_id: "c1", output: "42" },
      ],
    });
    expect(chat.messages.find((m: any) => m.role === "tool")).toEqual({ role: "tool", tool_call_id: "c1", content: "42" });
  });

  it("reasoning 项被跳过", () => {
    const chat = responsesReqToChat({
      model: "m",
      input: [{ type: "reasoning", summary: [] }, { type: "message", role: "user", content: "hi" }],
    });
    expect(chat.messages).toHaveLength(1);
  });

  it("max_output_tokens → max_tokens", () => {
    const chat = responsesReqToChat({ model: "m", input: "x", max_output_tokens: 256 });
    expect(chat.max_tokens).toBe(256);
  });

  it("tools 只保留 function 类型", () => {
    const chat = responsesReqToChat({
      model: "m", input: "x",
      tools: [{ type: "function", name: "f", parameters: {} }, { type: "web_search" }],
    });
    expect(chat.tools).toHaveLength(1);
    expect(chat.tools[0].function.name).toBe("f");
  });

  it("非法 arguments 不死循环，回落 {}", () => {
    const chat = responsesReqToChat({
      model: "m",
      input: [{ type: "function_call", call_id: "c1", name: "f", arguments: "not json" }],
    });
    const asst = chat.messages.find((m: any) => m.role === "assistant");
    expect(asst.tool_calls[0].function.arguments).toBe("{}");
  });
});

describe("Responses 协议：响应转换", () => {
  it("chat 响应 → responses 对象", () => {
    const out = chatResToResponses({
      id: "c1", choices: [{ message: { content: "hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
    }, "gpt-x");
    expect(out.object).toBe("response");
    expect(out.output_text).toBe("hello");
    expect(out.output[0].content[0].type).toBe("output_text");
    expect(out.usage.total_tokens).toBe(7);
  });

  it("tool_calls → function_call 输出项", () => {
    const out = chatResToResponses({
      choices: [{
        message: { content: null, tool_calls: [{ id: "t1", function: { name: "f", arguments: '{"a":1}' } }] },
        finish_reason: "tool_calls",
      }],
    }, "m");
    expect(out.output[0].type).toBe("function_call");
    expect(out.output[0].call_id).toBe("t1");
  });
});

/* ───────────── 流式 ───────────── */

const makeOpenAIStream = (chunks: any[]): ReadableStream<Uint8Array> => {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`));
      ctrl.enqueue(enc.encode("data: [DONE]\n\n"));
      ctrl.close();
    },
  });
};

const collectSSE = async (stream: ReadableStream<Uint8Array>): Promise<Array<{ event: string; data: any }>> => {
  const dec = new TextDecoder();
  let text = "";
  const reader = stream.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
  }
  return text.split("\n\n").filter(Boolean).map(block => {
    const evLine = block.split("\n").find(l => l.startsWith("event:"));
    const dataLine = block.split("\n").find(l => l.startsWith("data:"));
    return {
      event: evLine?.slice(6).trim() ?? "",
      // 收尾的 `data: [DONE]` 不是 JSON，按 null 处理
      data: (() => {
        if (!dataLine) return null;
        const raw = dataLine.slice(5).trim();
        if (!raw || raw === "[DONE]") return null;
        try { return JSON.parse(raw); } catch { return raw; }
      })(),
    };
  });
};

describe("Claude 协议：流式输出", () => {
  it("文本流转成 Claude 事件序列", async () => {
    const up = makeOpenAIStream([
      { choices: [{ delta: { role: "assistant", content: "" } }] },
      { choices: [{ delta: { content: "Hello" } }] },
      { choices: [{ delta: { content: " world" }, finish_reason: "stop" }] },
    ]);
    const events = await collectSSE(chatStreamToClaude(up, "claude-x"));
    const types = events.map(e => e.event);
    expect(types).toContain("message_start");
    expect(types).toContain("content_block_delta");
    expect(types).toContain("message_stop");
    const texts = events.filter(e => e.event === "content_block_delta").map(e => e.data.delta.text).join("");
    expect(texts).toBe("Hello world");
  });

  it("tool_calls 流转成 tool_use block", async () => {
    const up = makeOpenAIStream([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "f", arguments: '{"a"' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":1}" } }] }, finish_reason: "tool_calls" }] },
    ]);
    const events = await collectSSE(chatStreamToClaude(up, "m"));
    const start = events.find(e => e.event === "content_block_start");
    expect(start?.data.content_block.type).toBe("tool_use");
    const deltas = events.filter(e => e.event === "content_block_delta").map(e => e.data.delta.partial_json ?? "").join("");
    expect(deltas).toBe('{"a":1}');
    const stop = events.find(e => e.event === "message_delta");
    expect(stop?.data.delta.stop_reason).toBe("tool_use");
  });
});

describe("Responses 协议：流式输出", () => {
  it("文本流转成 responses 事件序列", async () => {
    const up = makeOpenAIStream([
      { choices: [{ delta: { content: "Hi" } }] },
      { choices: [{ delta: { content: " there" }, finish_reason: "stop" }] },
    ]);
    const events = await collectSSE(chatStreamToResponses(up, "gpt-x"));
    const types = events.map(e => e.event);
    expect(types).toContain("response.created");
    expect(types).toContain("response.output_text.delta");
    expect(types).toContain("response.completed");
    const text = events.filter(e => e.event === "response.output_text.delta").map(e => e.data.delta).join("");
    expect(text).toBe("Hi there");
    const completed = events.find(e => e.event === "response.completed");
    expect(completed?.data.response.output_text).toBe("Hi there");
    expect(completed?.data.response.status).toBe("completed");
  });

  it("sequence_number 单调递增", async () => {
    const up = makeOpenAIStream([
      { choices: [{ delta: { content: "a" } }] },
      { choices: [{ delta: { content: "b" }, finish_reason: "stop" }] },
    ]);
    const events = await collectSSE(chatStreamToResponses(up, "m"));
    const seqs = events.map(e => e.data.sequence_number);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
  });
});

/* ───────────── Trae（源码级对接） ───────────── */

const makeTraeStream = (frames: string[]): ReadableStream<Uint8Array> => {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(ctrl) { for (const f of frames) ctrl.enqueue(enc.encode(f)); ctrl.close(); },
  });
};

describe("Trae 协议：请求转换", () => {
  it("content 字符串归一成 parts 数组（传字符串上游直接 4001）", () => {
    const b = chatReqToTrae(
      { model: "m", messages: [{ role: "user", content: "hi" }], temperature: 0.2, tools: [{ type: "function" }] },
      "deepseek-v4.1-flash",
    );
    expect(b.model_name).toBe("deepseek-v4.1-flash");
    expect(b.stream).toBe(true);
    expect(b.messages[0].content).toEqual([{ type: "text", text: "hi" }]);
    expect(b.temperature).toBe(0.2);
    // 不在白名单里的字段一律不发，避免 4001
    expect(b.tools).toBeUndefined();
  });

  it("role 别名归一，未知 role → user", () => {
    const b = chatReqToTrae({
      messages: [{ role: "human", content: "a" }, { role: "ai", content: "b" }, { role: "tool", content: "c" }],
    }, "m");
    expect(b.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("非文本 part（图片）原样透传", () => {
    const b = chatReqToTrae({
      messages: [{
        role: "user",
        content: [{ type: "text", text: "看这个" }, { type: "image_url", image_url: { url: "https://x/y.png" } }],
      }],
    }, "m");
    expect(b.messages[0].content[0]).toEqual({ type: "text", text: "看这个" });
    expect(b.messages[0].content[1].image_url.url).toBe("https://x/y.png");
  });
});

describe("Trae 协议：SSE → chat 流", () => {
  it("output 增量 → content chunk，done 收尾", async () => {
    const up = makeTraeStream([
      "event: output\ndata: {\"response\":\"你好\",\"reasoning_content\":\"\"}\n\n",
      "event: output\ndata: {\"response\":\"世界\"}\n\n",
      "event: token_usage\ndata: {\"prompt_tokens\":5,\"completion_tokens\":2}\n\n",
      "event: done\ndata: {\"finish_reason\":\"stop\"}\n\n",
      "data: [DONE]\n\n",
    ]);
    const chunks = await collectSSE(traeStreamToChat(up, "deepseek-v4.1-flash"));
    const texts = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.delta?.content).filter(x => typeof x === "string" && x.length);
    expect(texts.join("")).toBe("你好世界");
    const fins = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.finish_reason).filter(Boolean);
    expect(fins[fins.length - 1]).toBe("stop");
  });

  it("无 event 名的 data 帧按 message 处理且不炸", async () => {
    const up = makeTraeStream(["data: {\"response\":\"x\"}\n\n", "data: [DONE]\n\n"]);
    const chunks = await collectSSE(traeStreamToChat(up, "m"));
    // message 事件不产出正文，但收尾必须给出 finish_reason + [DONE] 之外不报错
    expect(chunks.length).toBeGreaterThan(0);
  });
});

/* ───────────── Cursor（cursor.com/api/chat，匿名端点） ───────────── */

describe("Cursor 协议：请求转换", () => {
  it("模型名加厂商前缀，messages 变 parts 形态，trigger 固定", () => {
    const b: any = chatReqToCursor({ messages: [{ role: "user", content: "hi" }] }, "gemini-3-flash");
    expect(b.model).toBe("google/gemini-3-flash");
    expect(b.trigger).toBe("submit-message");
    expect(b.context).toEqual([]);
    expect(b.messages[0]).toEqual({ role: "user", parts: [{ type: "text", text: "hi" }] });
    expect(b.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it("已带前缀的模型名不再重复加前缀；developer 降级 system", () => {
    const b: any = chatReqToCursor(
      { messages: [{ role: "developer", content: [{ type: "text", text: "sys" }, { type: "text", text: "!" }] }] },
      "anthropic/claude-sonnet-4.6",
    );
    expect(b.model).toBe("anthropic/claude-sonnet-4.6");
    expect(b.messages[0].role).toBe("system");
    expect(b.messages[0].parts[0].text).toBe("sys\n!");
  });
});

describe("Cursor 协议：SSE → chat 流", () => {
  it("text-delta 出正文，finish 帧收 usage 并收尾", async () => {
    const up = makeTraeStream([
      "data: {\"type\":\"text-delta\",\"delta\":\"你好\"}\n\n",
      "data: {\"type\":\"text-delta\",\"delta\":\"世界\"}\n\n",
      "data: {\"type\":\"finish\",\"messageMetadata\":{\"usage\":{\"inputTokens\":7,\"outputTokens\":2,\"totalTokens\":9}}}\n\n",
      "data: [DONE]\n\n",
    ]);
    const chunks = await collectSSE(cursorStreamToChat(up, "google/gemini-3-flash"));
    const texts = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.delta?.content).filter(x => typeof x === "string" && x.length);
    expect(texts.join("")).toBe("你好世界");
    const last = chunks.filter(c => c.data).map(c => c.data).at(-1)!;
    expect(last.usage).toMatchObject({ prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 });
    const fins = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.finish_reason).filter(Boolean);
    expect(fins.at(-1)).toBe("stop");
  });

  it("未知 type 一律当 delta；空流也要给出收尾帧", async () => {
    const chunks = await collectSSE(cursorStreamToChat(makeTraeStream(["data: [DONE]\n\n"]), "m"));
    expect(chunks.some(c => c.data?.choices?.[0]?.finish_reason === "stop")).toBe(true);
  });
});

/* ───────────── Qoder（COSY 双层信封） ───────────── */

describe("Qoder 协议：请求转换", () => {
  it("模型放 model_config.key，没有顶层 model 字段", () => {
    const b: any = chatReqToQoder({ messages: [{ role: "user", content: "hi" }] }, "ultimate");
    expect(b.model_config.key).toBe("ultimate");
    expect(b.model_config.source).toBe("system");
    expect("model" in b).toBe(false);
    expect(b.stream).toBe(true);
  });

  it("绝不发 business 块（带上它上游回 1210）", () => {
    const b: any = chatReqToQoder({ messages: [{ role: "user", content: "hi" }] }, "ultimate");
    expect("business" in b).toBe(false);
  });

  it("GLM 系模型省略 enable_thinking:false（发了就 1210）", () => {
    const b: any = chatReqToQoder({ messages: [{ role: "user", content: "hi" }] }, "gmodel");
    expect(b.parameters.enable_thinking).toBeUndefined();
    const other: any = chatReqToQoder({ messages: [{ role: "user", content: "hi" }] }, "ultimate");
    expect(other.parameters.enable_thinking).toBe(false);
  });

  it("chat_context.text / originalContent 取最后一条 user 文本", () => {
    const b: any = chatReqToQoder({
      messages: [{ role: "user", content: "第一句" }, { role: "assistant", content: "回" }, { role: "user", content: "第二句" }],
    }, "ultimate");
    expect(b.chat_context.text).toBe("第二句");
    expect(b.chat_context.extra.originalContent).toBe("第二句");
  });
});

describe("Qoder 协议：双层信封 → chat 流", () => {
  const env = (inner: unknown) => `data: {"body":${JSON.stringify(JSON.stringify(inner))}}\n\n`;

  it("信封 body 是字符串化 JSON，解开后取 delta.content", async () => {
    const up = makeTraeStream([
      env({ choices: [{ delta: { content: "你好" } }] }),
      env({ choices: [{ delta: { reasoning_content: "想" } }] }),
      env({ choices: [{ delta: { content: "世界" } }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } }),
      env({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    ]);
    const chunks = await collectSSE(qoderStreamToChat(up, "ultimate"));
    const texts = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.delta?.content).filter(x => typeof x === "string" && x.length);
    expect(texts.join("")).toBe("你好世界");
    const fins = chunks.filter(c => c.data).map(c => c.data.choices?.[0]?.finish_reason).filter(Boolean);
    expect(fins.at(-1)).toBe("stop");
  });

  it("信封内 [DONE] 也算收尾", async () => {
    const chunks = await collectSSE(qoderStreamToChat(makeTraeStream(['data: {"body":"[DONE]"}\n\n']), "m"));
    expect(chunks.some(c => c.data?.choices?.[0]?.finish_reason === "stop")).toBe(true);
  });

  it("错误信封（code 非零）不产出正文，但流要正常收尾", async () => {
    const chunks = await collectSSE(qoderStreamToChat(makeTraeStream([
      'data: {"code":"1210","message":"API 调用参数有误"}\n\n',
    ]), "m"));
    expect(chunks.some(c => c.data?.choices?.[0]?.finish_reason === "stop")).toBe(true);
  });
});
