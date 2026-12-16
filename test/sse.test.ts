import { describe, expect, it } from "bun:test";
import {
  sseData,
  parseSseEvent,
  readSseLines,
  readSseEvents,
  readSseEventsFrom,
  readSseFields,
} from "../src/protocols/sse.ts";
import { claudeToOpenAIStream } from "../src/providers/anthropic.ts";
import { restoreResponseStream } from "../src/opencode/fingerprint.ts";

/** 把若干字符串块拼成一个 ReadableStream（可控制分块边界，模拟真实上游） */
function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(c));
      ctrl.close();
    },
  });
}

/** 收集 readSseLines 的输出行 */
async function collectLines(stream: ReadableStream<Uint8Array>, opts?: { residual?: boolean }): Promise<string[]> {
  const out: string[] = [];
  await readSseLines(stream, (l) => out.push(l), opts);
  return out;
}

/* ───────────── sseData：取 data 字段 ───────────── */

describe("SSE 公共解析：sseData", () => {
  it("取 data: 后的载荷", () => {
    expect(sseData("data: hello")).toBe("hello");
  });

  it("data: 后带空格时去掉该空格（RFC 规定省略前导单空格）", () => {
    expect(sseData("data: hello")).toBe("hello");
    expect(sseData("data:hello")).toBe("hello");
  });

  it("非 data 行返回 null", () => {
    expect(sseData("event: message")).toBeNull();
    expect(sseData("id: 42")).toBeNull();
    expect(sseData("retry: 1000")).toBeNull();
    expect(sseData(": 注释/心跳")).toBeNull();
    expect(sseData("")).toBeNull();
  });

  it("空 data 行返回空串（不是 null）", () => {
    expect(sseData("data:")).toBe("");
    expect(sseData("data:   ")).toBe("");
  });

  it("只取第一个冒号之后的内容（载荷里的冒号保留）", () => {
    expect(sseData('data: {"url":"https://x.y"}')).toBe('{"url":"https://x.y"}');
  });
});

/* ───────────── parseSseEvent：解析成事件对象 ───────────── */

describe("SSE 公共解析：parseSseEvent", () => {
  it("合法 JSON 返回对象", () => {
    expect(parseSseEvent('data: {"a":1}')).toEqual({ a: 1 });
  });

  it("[DONE] 哨兵返回 null（不作为事件）", () => {
    expect(parseSseEvent("data: [DONE]")).toBeNull();
  });

  it("空载荷返回 null", () => {
    expect(parseSseEvent("data:")).toBeNull();
  });

  it("非法 JSON 返回 null（不抛异常）", () => {
    expect(parseSseEvent("data: {not json")).toBeNull();
  });

  it("非 data 行返回 null", () => {
    expect(parseSseEvent("event: x")).toBeNull();
  });
});

/* ───────────── readSseLines：切行与残余 ───────────── */

describe("SSE 公共解析：readSseLines", () => {
  it("按 \\n 切行，最后一行是半截时留到下一块", async () => {
    const lines = await collectLines(streamOf("a\nb\nc"));
    expect(lines).toEqual(["a", "b"]);
  });

  it("跨块的半行会与下一块拼起来", async () => {
    // 第一块结尾是 "he"，第二块开头是 "llo" → 应还原成一行 "hello"
    const lines = await collectLines(streamOf("he", "llo\nworld\n"));
    expect(lines).toEqual(["hello", "world"]);
  });

  it("默认不处理流结束时的残余行", async () => {
    const lines = await collectLines(streamOf("a\nb"));
    expect(lines).toEqual(["a"]);
  });

  it("residual: true 时处理流结束时的残余行", async () => {
    const lines = await collectLines(streamOf("a\nb"), { residual: true });
    expect(lines).toEqual(["a", "b"]);
  });

  it("空流不报错、回调不触发", async () => {
    const lines = await collectLines(streamOf());
    expect(lines).toEqual([]);
  });
});

/* ───────────── readSseEvents：逐事件 ───────────── */

describe("SSE 公共解析：readSseEvents", () => {
  it("按顺序回调事件，跳过 [DONE]/空/非法行/非 data 行", async () => {
    const seen: any[] = [];
    await readSseEvents(
      streamOf('data: {"n":1}\n\ndata: [DONE]\n\nevent: x\n\ndata: {bad\n\ndata: {"n":2}\n'),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("事件跨块时正确拼接", async () => {
    const seen: any[] = [];
    await readSseEvents(streamOf('data: {"n"', ':1}\n'), (ev) => seen.push(ev));
    expect(seen).toEqual([{ n: 1 }]);
  });
});

/* ───────────── readSseEventsFrom：已有 reader + 首块 ───────────── */

describe("SSE 公共解析：readSseEventsFrom", () => {
  it("首块里的事件不丢（与后续块的事件一起回调）", async () => {
    const reader = streamOf('data: {"n":1}\n', 'data: {"n":2}\n').getReader();
    const first = await reader.read();
    const firstText = new TextDecoder().decode(first.value);
    const seen: any[] = [];
    await readSseEventsFrom(reader, firstText, (ev) => seen.push(ev));
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });
});

/* ───────────── readSseFields：SSE 字段级（Trae 形态） ───────────── */

describe("SSE 公共解析：readSseFields", () => {
  it("event: 给出事件名，data: 给出负载", async () => {
    const seen: Array<{ event: string; data: string }> = [];
    await readSseFields(
      streamOf("event: output\ndata: {\"text\":\"hi\"}\n\n"),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ event: "output", data: '{"text":"hi"}' }]);
  });

  it("多行 data 用 \\n 连接", async () => {
    const seen: Array<{ event: string; data: string }> = [];
    await readSseFields(
      streamOf("event: x\ndata: line1\ndata: line2\n\n"),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ event: "x", data: "line1\nline2" }]);
  });

  it(": 开头的注释/心跳行被忽略", async () => {
    const seen: Array<{ event: string; data: string }> = [];
    await readSseFields(
      streamOf(": keep-alive\n\nevent: x\ndata: y\n\n"),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ event: "x", data: "y" }]);
  });

  it("id: / retry: 字段被忽略", async () => {
    const seen: Array<{ event: string; data: string }> = [];
    await readSseFields(
      streamOf("id: 7\nretry: 100\nevent: x\ndata: y\n\n"),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ event: "x", data: "y" }]);
  });

  it("流结束时没有最后的空行，残余事件也会补发", async () => {
    const seen: Array<{ event: string; data: string }> = [];
    await readSseFields(
      streamOf("event: x\ndata: y\n"),
      (ev) => seen.push(ev),
    );
    expect(seen).toEqual([{ event: "x", data: "y" }]);
  });
});

/* ───────────── anthropic 原生 SSE → OpenAI chunk ───────────── */

describe("Anthropic 原生 SSE → OpenAI chunk", () => {
  const collectChunks = async (stream: ReadableStream<Uint8Array>): Promise<any[]> => {
    const out: any[] = [];
    const dec = new TextDecoder();
    const reader = stream.getReader();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("data:")) continue;
        const raw = t.slice(5).trim();
        if (!raw || raw === "[DONE]") continue;
        try { out.push(JSON.parse(raw)); } catch { /* 跳过 */ }
      }
    }
    return out;
  };

  it("message_start → role 增量；content_block_delta → 内容增量", async () => {
    const upstream = streamOf(
      'data: {"type":"message_start","message":{"id":"msg_1"}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n',
    );
    const chunks = await collectChunks(claudeToOpenAIStream(upstream, "claude-x"));
    const texts = chunks.map(c => c.choices?.[0]?.delta?.content ?? "").join("");
    expect(texts).toBe("Hello world");
    expect(chunks[0].choices[0].delta.role).toBe("assistant");
  });

  it("tool_use 的 content_block_start → tool_calls", async () => {
    const upstream = streamOf(
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu_1","name":"read"}}\n\n',
    );
    const chunks = await collectChunks(claudeToOpenAIStream(upstream, "claude-x"));
    const tc = chunks[0].choices[0].delta.tool_calls?.[0];
    expect(tc.function.name).toBe("read");
    expect(tc.id).toBe("tu_1");
  });

  it("input_json_delta → tool_calls 参数增量", async () => {
    const upstream = streamOf(
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":1}"}}\n\n',
    );
    const chunks = await collectChunks(claudeToOpenAIStream(upstream, "claude-x"));
    expect(chunks[0].choices[0].delta.tool_calls?.[0]?.function?.arguments).toBe('{"a":1}');
  });
});

/* ───────────── fingerprint：响应侧工具名还原 ───────────── */

describe("OpenCode 指纹：响应侧工具名还原", () => {
  it("data 行里的工具名被还原，其余行原样保留", async () => {
    const upstream = streamOf(
      'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"mcp__x__read"}}]}}]}\n',
      ": keep-alive\n",
    );
    const out = await new Response(
      restoreResponseStream(upstream, new Map([["mcp__x__read", "read"]])),
    ).text();
    expect(out).toContain('"name":"read"');
    expect(out).toContain(": keep-alive");
  });

  it("[DONE] 与非 data 行不被改写", async () => {
    const upstream = streamOf("data: [DONE]\n");
    const out = await new Response(
      restoreResponseStream(upstream, new Map([["a", "b"]])),
    ).text();
    expect(out).toBe("data: [DONE]\n");
  });

  it("没有改名映射时直接返回原流", () => {
    const upstream = streamOf("data: x\n");
    expect(restoreResponseStream(upstream, new Map())).toBe(upstream);
    expect(restoreResponseStream(upstream, null)).toBe(upstream);
  });
});
