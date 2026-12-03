/**
 * 对外协议转换层 —— 内部统一走 OpenAI chat/completions，
 * 对客户端额外暴露两套协议（抄 9router 的思路，但按需精简）：
 *
 *   /v1/messages   Claude Messages API（Anthropic 客户端直连）
 *   /v1/responses  OpenAI Responses API（Codex CLI 等只认这套的客户端）
 *
 * 共同做法：进来的请求先翻译成 chat 格式 → 走现有 router.chat →
 * 再把结果翻译回客户端要的格式。转发层完全不动。
 */

import { randomUUID } from "node:crypto";
import { randomHex } from "./crypto/cosy.ts";

const enc = new TextEncoder();

/* ───────────────────────── /v1/messages（Claude 协议） ───────────────────────── */

/** Claude Messages 请求 → OpenAI chat 请求 */
export function claudeReqToChat(body: Record<string, any>): Record<string, any> {
  const messages: any[] = [];
  // Claude 的 system 是顶层字段
  if (body.system) {
    const text = typeof body.system === "string"
      ? body.system
      : Array.isArray(body.system) ? body.system.map((b: any) => b.text ?? "").join("\n") : "";
    if (text) messages.push({ role: "system", content: text });
  }
  for (const m of body.messages ?? []) {
    if (typeof m.content === "string") {
      messages.push({ role: m.role, content: m.content });
      continue;
    }
    if (!Array.isArray(m.content)) continue;
    const toolCalls: any[] = [];
    const toolResults: any[] = [];
    const parts: any[] = [];
    for (const b of m.content) {
      if (b.type === "text") parts.push({ type: "text", text: b.text });
      else if (b.type === "image") {
        const src = b.source ?? {};
        const url = src.type === "base64" ? `data:${src.media_type};base64,${src.data}` : src.url;
        parts.push({ type: "image_url", image_url: { url } });
      } else if (b.type === "tool_use") {
        toolCalls.push({
          id: b.id, type: "function",
          function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
        });
      } else if (b.type === "tool_result") {
        const out = typeof b.content === "string"
          ? b.content
          : Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? "").join("") : JSON.stringify(b.content ?? "");
        toolResults.push({ role: "tool", tool_call_id: b.tool_use_id, content: out });
      }
    }
    if (toolResults.length) messages.push(...toolResults);
    if (toolCalls.length) {
      messages.push({ role: "assistant", content: parts.length ? parts.map(p => p.text ?? "").join("") : null, tool_calls: toolCalls });
    } else if (parts.length) {
      messages.push({ role: m.role, content: parts });
    }
  }

  const chat: Record<string, any> = { model: body.model, messages, stream: body.stream === true };
  if (body.max_tokens !== undefined) chat.max_tokens = body.max_tokens;
  if (body.temperature !== undefined) chat.temperature = body.temperature;
  if (body.top_p !== undefined) chat.top_p = body.top_p;
  if (body.stop_sequences) chat.stop = body.stop_sequences;
  if (body.tools?.length) {
    chat.tools = body.tools.map((t: any) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.input_schema ?? { type: "object", properties: {} } },
    }));
  }
  return chat;
}

/** OpenAI chat 响应体（非流式）→ Claude Message */
export function chatResToClaude(res: Record<string, any>, model: string): Record<string, any> {
  const choice = res.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const content: any[] = [];
  // 推理模型：reasoning_content 映射成 Claude 的 thinking block（放最前）
  const reasoning = msg.reasoning_content ?? msg.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    content.push({ type: "thinking", thinking: reasoning });
  }
  if (msg.content) content.push({ type: "text", text: String(msg.content) });
  for (const tc of msg.tool_calls ?? []) {
    content.push({
      type: "tool_use", id: tc.id, name: tc.function?.name,
      input: safeParse(tc.function?.arguments),
    });
  }
  return {
    id: res.id ?? `msg_${Date.now().toString(36)}`,
    type: "message", role: "assistant", model,
    content,
    stop_reason: mapStopClaude(choice.finish_reason),
    stop_sequence: null,
    usage: {
      input_tokens: res.usage?.prompt_tokens ?? 0,
      output_tokens: res.usage?.completion_tokens ?? 0,
    },
  };
}

/** OpenAI SSE 流 → Claude SSE 流 */
export function chatStreamToClaude(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const id = `msg_${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let blockIdx = 0;
  let textOpen = false;
  let thinkOpen = false;
  const toolByKey = new Map<number, { id: string; name: string; args: string }>();

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (event: string, data: any) => {
        ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const ensureStart = () => {
        if (started) return;
        started = true;
        send("message_start", {
          type: "message_start",
          message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } },
        });
      };
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            const data = t.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let ev: any;
            try { ev = JSON.parse(data); } catch { continue; }
            const delta = ev.choices?.[0]?.delta ?? {};
            const finish = ev.choices?.[0]?.finish_reason;

            ensureStart();

            // 推理增量 → thinking block（先于正文）
            const rDelta = delta.reasoning_content ?? delta.reasoning;
            if (typeof rDelta === "string" && rDelta) {
              if (!thinkOpen) {
                thinkOpen = true;
                send("content_block_start", { type: "content_block_start", index: blockIdx, content_block: { type: "thinking", thinking: "" } });
              }
              send("content_block_delta", { type: "content_block_delta", index: blockIdx, delta: { type: "thinking_delta", thinking: rDelta } });
            }

            if (delta.content) {
              if (thinkOpen) {
                send("content_block_stop", { type: "content_block_stop", index: blockIdx });
                thinkOpen = false; blockIdx++;
              }
              if (!textOpen) {
                textOpen = true;
                send("content_block_start", { type: "content_block_start", index: blockIdx, content_block: { type: "text", text: "" } });
              }
              send("content_block_delta", { type: "content_block_delta", index: blockIdx, delta: { type: "text_delta", text: delta.content } });
            }

            for (const tc of delta.tool_calls ?? []) {
              const idx = tc.index ?? 0;
              let cur = toolByKey.get(idx);
              if (!cur && tc.function?.name) {
                if (textOpen) {
                  send("content_block_stop", { type: "content_block_stop", index: blockIdx });
                  textOpen = false;
                  blockIdx++;
                }
                cur = { id: tc.id ?? `toolu_${Date.now()}_${idx}`, name: tc.function.name, args: "" };
                toolByKey.set(idx, cur);
                send("content_block_start", {
                  type: "content_block_start", index: blockIdx,
                  content_block: { type: "tool_use", id: cur.id, name: cur.name, input: {} },
                });
              }
              if (cur && tc.function?.arguments) {
                cur.args += tc.function.arguments;
                send("content_block_delta", {
                  type: "content_block_delta", index: blockIdx,
                  delta: { type: "input_json_delta", partial_json: tc.function.arguments },
                });
              }
            }

            if (finish) {
              if (thinkOpen) { send("content_block_stop", { type: "content_block_stop", index: blockIdx }); thinkOpen = false; blockIdx++; }
              if (textOpen) { send("content_block_stop", { type: "content_block_stop", index: blockIdx }); textOpen = false; }
              for (let i = 0; i < toolByKey.size; i++) {
                send("content_block_stop", { type: "content_block_stop", index: blockIdx });
                blockIdx++;
              }
              send("message_delta", {
                type: "message_delta",
                delta: { stop_reason: mapStopClaude(finish), stop_sequence: null },
                usage: { output_tokens: ev.usage?.completion_tokens ?? 0 },
              });
              send("message_stop", { type: "message_stop" });
            }
          }
        }
      } catch (e) {
        try { send("error", { type: "error", error: { type: "api_error", message: String(e).slice(0, 200) } }); } catch {}
      } finally {
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

function mapStopClaude(finish: string | null | undefined): string | null {
  switch (finish) {
    case "stop": return "end_turn";
    case "length": return "max_tokens";
    case "tool_calls": return "tool_use";
    case "content_filter": return "end_turn";
    default: return finish ? "end_turn" : null;
  }
}

function safeParse(s: any): any {
  if (typeof s !== "string") return s ?? {};
  try { return JSON.parse(s); } catch { return {}; }
}

/* ─────────────────────── /v1/responses（OpenAI Responses API） ─────────────────────── */

/** Responses 请求 → OpenAI chat 请求 */
export function responsesReqToChat(body: Record<string, any>): Record<string, any> {
  const messages: any[] = [];
  if (body.instructions) messages.push({ role: "system", content: body.instructions });

  let curAssistant: any = null;
  const pendingResults: any[] = [];
  const flushAssistant = () => { if (curAssistant) { messages.push(curAssistant); curAssistant = null; } };
  const flushResults = () => { for (const r of pendingResults) messages.push(r); pendingResults.length = 0; };

  const items = typeof body.input === "string"
    ? [{ type: "message", role: "user", content: [{ type: "input_text", text: body.input }] }]
    : Array.isArray(body.input) ? body.input : [];

  for (const item of items) {
    const type = item.type ?? (item.role ? "message" : null);

    if (type === "message") {
      flushAssistant(); flushResults();
      const content = Array.isArray(item.content)
        ? item.content.map((c: any) => {
            if (c.type === "input_text" || c.type === "output_text") return { type: "text", text: c.text };
            if (c.type === "input_image") return { type: "image_url", image_url: { url: c.image_url ?? c.file_id ?? "" } };
            return c;
          })
        : item.content;
      messages.push({ role: item.role, content });
    } else if (type === "function_call") {
      if (!item.name) continue;
      if (!curAssistant) curAssistant = { role: "assistant", content: null, tool_calls: [] };
      curAssistant.tool_calls.push({
        id: item.call_id, type: "function",
        function: { name: item.name, arguments: coerceArgs(item.arguments) },
      });
    } else if (type === "function_call_output") {
      flushAssistant();
      pendingResults.push({ role: "tool", tool_call_id: item.call_id, content: coerceOutput(item.output) });
    } else if (type === "reasoning") {
      continue;
    }
  }
  flushAssistant(); flushResults();

  const chat: Record<string, any> = { model: body.model, messages, stream: body.stream === true };
  if (body.max_output_tokens !== undefined) chat.max_tokens = body.max_output_tokens;
  if (body.temperature !== undefined) chat.temperature = body.temperature;
  if (body.top_p !== undefined) chat.top_p = body.top_p;
  if (Array.isArray(body.tools)) {
    chat.tools = body.tools
      .filter((t: any) => t.type === "function")
      .map((t: any) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  }
  return chat;
}

function coerceArgs(v: any): string {
  if (v === undefined || v === null || v === "") return "{}";
  if (typeof v !== "string") { try { return JSON.stringify(v); } catch { return "{}"; } }
  try { JSON.parse(v); return v; } catch { return "{}"; }
}
function coerceOutput(v: any): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map((c: any) => c?.text ?? String(c)).join("");
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** OpenAI chat 响应（非流式）→ Responses 对象 */
export function chatResToResponses(res: Record<string, any>, model: string): Record<string, any> {
  const choice = res.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const output: any[] = [];

  // 推理模型：reasoning_content → reasoning item（summary）
  const reasoning = msg.reasoning_content ?? msg.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    output.push({
      type: "reasoning", id: `rs_${Date.now().toString(36)}`,
      summary: [{ type: "summary_text", text: reasoning }],
    });
  }

  if (msg.content) {
    output.push({
      type: "message", id: `msg_${Date.now().toString(36)}`, role: "assistant", status: "completed",
      content: [{ type: "output_text", text: String(msg.content), annotations: [] }],
    });
  }
  for (const tc of msg.tool_calls ?? []) {
    output.push({
      type: "function_call", id: `fc_${tc.id}`, call_id: tc.id,
      name: tc.function?.name, arguments: coerceArgs(tc.function?.arguments), status: "completed",
    });
  }
  return {
    id: res.id ?? `resp_${Date.now().toString(36)}`,
    object: "response", created_at: Math.floor(Date.now() / 1000), model, status: "completed",
    output,
    output_text: msg.content ? String(msg.content) : "",
    usage: {
      input_tokens: res.usage?.prompt_tokens ?? 0,
      output_tokens: res.usage?.completion_tokens ?? 0,
      total_tokens: res.usage?.total_tokens ?? 0,
    },
  };
}

/** OpenAI SSE 流 → Responses SSE 流 */
export function chatStreamToResponses(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const respId = `resp_${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let seq = 0;
  let itemIdx = 0;
  let textItemId: string | null = null;
  let textSoFar = "";
  let reasoningItemId: string | null = null;
  let reasoningSoFar = "";
  const toolItems = new Map<number, { id: string; callId: string; name: string }>();

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (type: string, data: any) => {
        ctrl.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`));
      };
      const ensureStart = () => {
        if (started) return;
        started = true;
        send("response.created", { response: { id: respId, object: "response", status: "in_progress", model, output: [] } });
        send("response.in_progress", { response: { id: respId, object: "response", status: "in_progress", model, output: [] } });
      };
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            const data = t.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let ev: any;
            try { ev = JSON.parse(data); } catch { continue; }
            const delta = ev.choices?.[0]?.delta ?? {};
            const finish = ev.choices?.[0]?.finish_reason;
            ensureStart();

            // 推理增量 → response.reasoning_summary_text.delta
            const rDelta = delta.reasoning_content ?? delta.reasoning;
            if (typeof rDelta === "string" && rDelta) {
              if (!reasoningItemId) {
                reasoningItemId = `rs_${Date.now().toString(36)}`;
                send("response.output_item.added", { output_index: itemIdx, item: { type: "reasoning", id: reasoningItemId, summary: [] } });
                send("response.reasoning_summary_part.added", { item_id: reasoningItemId, output_index: itemIdx, summary_index: 0, part: { type: "summary_text", text: "" } });
              }
              reasoningSoFar += rDelta;
              send("response.reasoning_summary_text.delta", { item_id: reasoningItemId, output_index: itemIdx, summary_index: 0, delta: rDelta });
            }

            if (delta.content) {
              if (!textItemId) {
                textItemId = `msg_${Date.now().toString(36)}`;
                send("response.output_item.added", { output_index: itemIdx, item: { type: "message", id: textItemId, role: "assistant", status: "in_progress", content: [] } });
                send("response.content_part.added", { item_id: textItemId, output_index: itemIdx, content_index: 0, part: { type: "output_text", text: "", annotations: [] } });
              }
              textSoFar += delta.content;
              send("response.output_text.delta", { item_id: textItemId, output_index: itemIdx, content_index: 0, delta: delta.content });
            }

            for (const tc of delta.tool_calls ?? []) {
              const idx = tc.index ?? 0;
              let cur = toolItems.get(idx);
              if (!cur && tc.function?.name) {
                if (textItemId) {
                  send("response.output_text.done", { item_id: textItemId, output_index: itemIdx, content_index: 0, text: textSoFar });
                  send("response.output_item.done", { item_id: textItemId, output_index: itemIdx, item: { type: "message", id: textItemId, role: "assistant", status: "completed", content: [{ type: "output_text", text: textSoFar, annotations: [] }] } });
                  itemIdx++; textItemId = null; textSoFar = "";
                }
                cur = { id: `fc_${Date.now().toString(36)}_${idx}`, callId: tc.id ?? `call_${idx}`, name: tc.function.name };
                toolItems.set(idx, cur);
                send("response.output_item.added", { output_index: itemIdx, item: { type: "function_call", id: cur.id, call_id: cur.callId, name: cur.name, arguments: "", status: "in_progress" } });
              }
              if (cur && tc.function?.arguments) {
                send("response.function_call_arguments.delta", { item_id: cur.id, output_index: itemIdx, delta: tc.function.arguments });
              }
            }

            if (finish) {
              const output: any[] = [];
              if (textItemId) {
                send("response.output_text.done", { item_id: textItemId, output_index: itemIdx, content_index: 0, text: textSoFar });
                const msgItem = { type: "message", id: textItemId, role: "assistant", status: "completed", content: [{ type: "output_text", text: textSoFar, annotations: [] }] };
                send("response.output_item.done", { output_index: itemIdx, item: msgItem });
                output.push(msgItem);
              }
              for (const [, ti] of toolItems) {
                const fcItem = { type: "function_call", id: ti.id, call_id: ti.callId, name: ti.name, status: "completed", arguments: "{}" };
                send("response.output_item.done", { output_index: itemIdx, item: fcItem });
                output.push(fcItem);
              }
              send("response.completed", {
                response: {
                  id: respId, object: "response", status: "completed", model, output,
                  output_text: textSoFar,
                  usage: { input_tokens: ev.usage?.prompt_tokens ?? 0, output_tokens: ev.usage?.completion_tokens ?? 0, total_tokens: ev.usage?.total_tokens ?? 0 },
                },
              });
            }
          }
        }
      } catch (e) {
        try { send("error", { error: { type: "server_error", message: String(e).slice(0, 200) } }); } catch {}
      } finally {
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

/* ─────────────────── 反向：OpenAI chat → Responses（Codex 上游用） ─────────────────── */

/** OpenAI chat 请求 → Responses 请求（发给 Codex /chatgpt.com/backend-api/codex/responses） */
export function chatReqToResponses(req: Record<string, any>): Record<string, any> {
  const input: any[] = [];
  let instructions = "";
  for (const m of req.messages ?? []) {
    if (m.role === "system") {
      instructions = typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content) ? m.content.map((c: any) => c?.text ?? "").join("") : "";
      continue;
    }
    if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id, output: coerceOutput(m.content) });
      continue;
    }
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      for (const tc of m.tool_calls) {
        input.push({
          type: "function_call", call_id: tc.id,
          name: tc.function?.name, arguments: coerceArgs(tc.function?.arguments),
        });
      }
      continue;
    }
    const content = Array.isArray(m.content)
      ? m.content.map((c: any) => {
          if (c.type === "image_url") return { type: "input_image", image_url: c.image_url?.url ?? c.image_url };
          return { type: "input_text", text: c.text ?? String(c) };
        })
      : [{ type: "input_text", text: String(m.content ?? "") }];
    input.push({ type: "message", role: m.role, content });
  }
  const out: Record<string, any> = { model: req.model, input, stream: req.stream === true };
  if (instructions) out.instructions = instructions;
  if (req.max_tokens !== undefined) out.max_output_tokens = req.max_tokens;
  if (req.temperature !== undefined) out.temperature = req.temperature;
  if (req.top_p !== undefined) out.top_p = req.top_p;
  if (Array.isArray(req.tools)) {
    out.tools = req.tools
      .filter((t: any) => t.type === "function")
      .map((t: any) => ({ type: "function", name: t.function?.name, description: t.function?.description, parameters: t.function?.parameters }));
  }
  return out;
}

/** Responses 响应对象（非流式）→ OpenAI chat 响应 */
export function responsesResToChat(res: Record<string, any>, model: string): Record<string, any> {
  const output = res.output ?? [];
  const text = output
    .filter((o: any) => o.type === "message")
    .map((o: any) => (Array.isArray(o.content) ? o.content.map((c: any) => c?.text ?? "").join("") : String(o.content ?? "")))
    .join("");
  const toolCalls = output
    .filter((o: any) => o.type === "function_call")
    .map((o: any) => ({ id: o.call_id, type: "function", function: { name: o.name, arguments: coerceArgs(o.arguments) } }));
  const message: Record<string, any> = { role: "assistant", content: text || null };
  if (toolCalls.length) message.tool_calls = toolCalls;
  const reasoning = output.find((o: any) => o.type === "reasoning")?.summary?.[0]?.text;
  if (reasoning) message.reasoning_content = reasoning;
  return {
    id: res.id ?? `chatcmpl_${Date.now().toString(36)}`,
    object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, message, finish_reason: toolCalls.length ? "tool_calls" : "stop" }],
    usage: {
      prompt_tokens: res.usage?.input_tokens ?? 0,
      completion_tokens: res.usage?.output_tokens ?? 0,
      total_tokens: res.usage?.total_tokens ?? 0,
    },
  };
}

/** Responses SSE 流 → OpenAI chat SSE 流（Codex 上游响应用） */
export function responsesStreamToChat(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const id = `chatcmpl_${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let toolIdx = 0;
  const toolIndex = new Map<string, number>(); // call_id → 流内 index

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const chunk = (delta: Record<string, any>, finish: string | null = null, usage?: any) => {
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })}\n\n`));
      };
      const ensureStart = () => {
        if (started) return;
        started = true;
        chunk({ role: "assistant", content: "" });
      };
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith("data:")) continue;
            const payload = t.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            let ev: any;
            try { ev = JSON.parse(payload); } catch { continue; }
            ensureStart();
            if (ev.type === "response.output_text.delta") {
              chunk({ content: ev.delta ?? "" });
            } else if (ev.type === "response.output_item.done") {
              const item = ev.item ?? {};
              if (item.type === "function_call") {
                let idx = toolIndex.get(item.call_id);
                if (idx === undefined) { idx = toolIdx++; toolIndex.set(item.call_id, idx); }
                chunk({ tool_calls: [{ index: idx, id: item.call_id, type: "function", function: { name: item.name ?? "", arguments: coerceArgs(item.arguments) } }] });
              }
            } else if (ev.type === "response.completed") {
              const usage = ev.response?.usage;
              chunk({}, "stop", usage ? { prompt_tokens: usage.input_tokens ?? 0, completion_tokens: usage.output_tokens ?? 0, total_tokens: usage.total_tokens ?? 0 } : undefined);
            }
          }
        }
      } catch (e) {
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`)); } catch {}
      } finally {
        try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Trae（trae-api-cn.mchost.guru 国内版 / core-normal.traeapi.us 国际版）
//
// 协议源码级对接，参考实现 shuishuipingan/trae2api-hub 的 trae_client.py：
//   POST {core}/api/ide/v1/llm_raw_chat
//   鉴权 = x-ide-token + Authorization: Cloud-IDE-JWT <token>（同一个 access token）
//   上游**永远返回 SSE**，事件序列：
//     event: output        data: {"response": 增量正文, "reasoning_content": 增量思考}
//     event: token_usage   data: {prompt_tokens, completion_tokens, ...}
//     event: done          data: {"finish_reason": "stop"}
//     data: [DONE]
//
// 硬约束（踩过的坑）：
//   - messages[].content **必须是 parts 数组** [{"type":"text","text":...}]，
//     传字符串上游直接 4001；
//   - role 只认 system / user / assistant，其它一律归一到 user；
//   - 只有下面白名单里的采样参数发送是安全的，多余字段一律不发，避免 4001。
// ---------------------------------------------------------------------------

const TRAE_ROLE_ALIAS: Record<string, string> = { human: "user", ai: "assistant", model: "assistant" };

function traeTextPart(text: unknown): Record<string, any> {
  return { type: "text", text: text == null ? "" : String(text) };
}

/** 任意 content → Trae 认的 parts 数组。非文本 part（图片等）原样透传。 */
function traeParts(content: unknown): Record<string, any>[] {
  if (content == null) return [traeTextPart("")];
  if (typeof content === "string") return [traeTextPart(content)];
  const items: unknown[] = Array.isArray(content) ? content : (typeof content === "object" ? [content] : [content]);
  const out: Record<string, any>[] = [];
  for (const it of items) {
    if (typeof it === "string") { out.push(traeTextPart(it)); continue; }
    if (it && typeof it === "object") {
      const p = it as Record<string, any>;
      if (p.type === "text") out.push(traeTextPart(p.text));
      else if (typeof p.text === "string" && !p.type) out.push(traeTextPart(p.text));
      else out.push({ ...p });
    }
  }
  return out.length ? out : [traeTextPart("")];
}

/** 实测逐个单独发送都不触发 4001 的采样参数白名单 */
const TRAE_PASSTHROUGH = ["temperature", "top_p", "max_tokens", "stop", "presence_penalty", "frequency_penalty"];

/** OpenAI chat 请求 → Trae llm_raw_chat 请求体 */
export function chatReqToTrae(req: Record<string, any>, model: string): Record<string, any> {
  const out: Record<string, any> = {
    model_name: String(model ?? "").trim(),
    messages: [],
    stream: req.stream !== false,
  };
  for (const m of req.messages ?? []) {
    let role = String(m?.role ?? "user").trim().toLowerCase();
    role = TRAE_ROLE_ALIAS[role] ?? role;
    if (role !== "system" && role !== "user" && role !== "assistant") role = "user";
    out.messages.push({ role, content: traeParts(m?.content) });
  }
  for (const k of TRAE_PASSTHROUGH) if (req[k] !== undefined && req[k] !== null) out[k] = req[k];
  return out;
}

/** Trae SSE → OpenAI chat.completion.chunk 流 */
export function traeStreamToChat(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const id = `chatcmpl_${Date.now().toString(36)}`;
  let buf = "";
  let evName = "";
  let dataLines: string[] = [];
  let started = false;
  let usage: any;
  let reasoning = "";

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (delta: Record<string, any>, finish: string | null = null, u?: any) => {
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], usage: u ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })}\n\n`));
      };
      const ensureStart = () => { if (started) return; started = true; send({ role: "assistant", content: "" }); };

      const dispatch = (raw: string) => {
        if (raw.trim() === "[DONE]") { ensureStart(); send({}, "stop", usage); return; }
        let d: any;
        try { d = JSON.parse(raw); } catch { return; }
        const ev = evName || "message";
        if (ev === "output" && d && typeof d === "object") {
          const text = d.response ?? d.text ?? "";
          if (typeof text === "string" && text.length) { ensureStart(); send({ content: text }); }
        } else if (ev === "token_usage" && d && typeof d === "object") {
          const p = d.prompt_tokens ?? d.input_tokens ?? 0;
          const c = d.completion_tokens ?? d.output_tokens ?? 0;
          usage = { prompt_tokens: p, completion_tokens: c, total_tokens: d.total_tokens ?? p + c };
        } else if (ev === "done" && d && typeof d === "object") {
          ensureStart(); send({}, d.finish_reason ?? "stop", usage);
        } else if (ev === "reasoning" && d && typeof d === "object" && typeof d.response === "string") {
          reasoning += d.response;
        }
      };

      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (!t) {
              if (dataLines.length) { dispatch(dataLines.join("\n")); evName = ""; dataLines = []; }
              continue;
            }
            if (t.startsWith(":")) continue;            // 注释/心跳行
            const i = t.indexOf(":");
            const field = i === -1 ? t : t.slice(0, i).trim();
            let value = i === -1 ? "" : t.slice(i + 1);
            if (value.startsWith(" ")) value = value.slice(1);
            if (field === "event") evName = value.trim();
            else if (field === "data") dataLines.push(value);
            // id / retry 与协议无关，忽略
          }
        }
        if (dataLines.length) { dispatch(dataLines.join("\n")); dataLines = []; }
        if (reasoning) send({ reasoning_content: reasoning });
        if (!started) ensureStart();
        send({}, "stop", usage);
      } catch (e) {
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`)); } catch {}
      } finally {
        try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Cursor（cursor.com/api/chat，匿名 Web 端点，无 Authorization）
//
// 协议参考 Xchat1/cursor2api-go：
//   POST https://cursor.com/api/chat
//   body: {context:[], model:"google/gemini-3-flash", id:<16 hex>,
//          messages:[{role, parts:[{type:"text",text}]}], trigger:"submit-message"}
//   回复是纯 `data:` 帧（无 event: 行）：
//     {"type":"text-delta","delta":"增量"}
//     {"type":"finish","messageMetadata":{"usage":{inputTokens,outputTokens,totalTokens}}}
//     data: [DONE]
//   免费档选 google/gemini-3-flash；`x-is-human` 已不再校验，发空串即可。
// ---------------------------------------------------------------------------

const CURSOR_MODEL: Record<string, string> = {
  "gemini-3-flash": "google/gemini-3-flash",
  "gemini-3-flash-thinking": "google/gemini-3-flash",
  "claude-sonnet-4.6": "anthropic/claude-sonnet-4.6",
  "claude-sonnet-4-5": "anthropic/claude-sonnet-4.6",
};

function cursorText(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "string" ? p : (p as any)?.text ?? ""))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof content === "object") return String((content as any).text ?? "");
  return String(content);
}

/** OpenAI chat 请求 → Cursor /api/chat 请求体（无 model 顶层字段冲突，模型名带厂商前缀） */
export function chatReqToCursor(req: Record<string, any>, model: string): Record<string, any> {
  const upstream = CURSOR_MODEL[model] ?? (model.includes("/") ? model : `google/${model}`);
  return {
    context: [],
    model: upstream,
    id: randomHex(8),
    messages: (req.messages ?? []).map((m: any) => ({
      role: m?.role === "developer" ? "system" : m?.role ?? "user",
      parts: [{ type: "text", text: cursorText(m?.content) }],
    })),
    trigger: "submit-message",
  };
}

/** Cursor SSE → OpenAI chat.completion.chunk 流 */
export function cursorStreamToChat(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const id = `chatcmpl_${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let usage: any;
  let failed = "";

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (delta: Record<string, any>, finish: string | null = null, u?: any) => {
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], usage: u ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })}\n\n`));
      };
      const ensureStart = () => { if (started) return; started = true; send({ role: "assistant", content: "" }); };

      const dispatch = (raw: string) => {
        if (raw === "[DONE]") return;
        let d: any;
        try { d = JSON.parse(raw); } catch { return; }
        if (d.type === "error") { failed = String(d.errorText ?? "cursor API error"); return; }
        if (d.type === "finish") {
          const u = d.messageMetadata?.usage;
          if (u) usage = { prompt_tokens: u.inputTokens ?? 0, completion_tokens: u.outputTokens ?? 0, total_tokens: u.totalTokens ?? 0 };
          ensureStart(); send({}, "stop", usage); return;
        }
        // 除 error/finish 外的所有 type 一律取 delta（text-delta 等）
        if (typeof d.delta === "string" && d.delta.length) { ensureStart(); send({ content: d.delta }); }
      };

      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (t.startsWith("data: ")) dispatch(t.slice(6).trim());
          }
        }
        if (failed) { ensureStart(); send({}, "error"); }
        if (!started) ensureStart();
        send({}, "stop", usage);
      } catch (e) {
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`)); } catch {}
      } finally {
        try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Qoder（gateway.qoder.com.cn 国内版 / api1.qoder.sh 国际版）
//
// 协议参考 shuishuipingan/trae2api-hub 的 trae_qoder.py：
//   POST {base}/algo/api/v2/service/pro/sse/agent_chat_generation
//        ?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1
//   认证 = COSY 三段 Bearer（见 crypto/cosy.ts）
//
// 三条硬约束（踩过的坑，照抄）：
//   - 模型放 `model_config.key`，**没有顶层 model 字段**；
//   - **绝不能发 `business` 块**——带上它上游回 1210「API 调用参数有误」；
//   - body 签名/传输前先过 Encode=1 置换编码。
// 回复是**双层信封**：`data:` 帧是 {body: "<字符串化 JSON>"}，里层才是
// OpenAI 风格 chunk（choices[0].delta.content / reasoning_content）。
// ---------------------------------------------------------------------------

const QODER_ALWAYS_THINKING = new Set(["gmodel", "gfmodel"]);

/** OpenAI chat 请求 → Qoder agent_chat_generation 请求体 */
export function chatReqToQoder(req: Record<string, any>, model: string): Record<string, any> {
  const msgs = (req.messages ?? []).map((m: any) => ({
    role: m?.role === "developer" ? "system" : m?.role ?? "user",
    content: cursorText(m?.content),
  }));
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const lastText = lastUser?.content ?? "";
  const thinking = req.enable_thinking === true;

  const params: Record<string, any> = {};
  if (typeof req.max_tokens === "number" && req.max_tokens > 0) params.max_tokens = req.max_tokens;
  if (thinking) {
    params.enable_thinking = true;
    if (typeof req.reasoning_effort === "string" && req.reasoning_effort) params.reasoning_effort = req.reasoning_effort;
  } else if (!QODER_ALWAYS_THINKING.has(model)) {
    // GLM 系模型拒绝 enable_thinking:false（回 1210），对它们干脆省略该字段
    params.enable_thinking = false;
  }

  const recordId = randomUUID();
  return {
    request_id: randomUUID(),
    request_set_id: recordId,
    chat_record_id: recordId,
    session_id: String(req.session_id ?? `qoder-${randomUUID()}`),
    stream: true,
    chat_task: "FREE_INPUT",
    is_reply: true,
    is_retry: false,
    source: 1,
    version: "3",
    session_type: "qodercli",
    agent_id: "agent_common",
    task_id: "common",
    code_language: "",
    chat_prompt: "",
    image_urls: null,
    aliyun_user_type: "",
    system: "",
    messages: msgs,
    tools: req.tools ?? [],
    parameters: params,
    chat_context: {
      chatPrompt: "",
      imageUrls: null,
      extra: {
        context: [],
        modelConfig: { key: model, is_reasoning: thinking },
        originalContent: lastText,
      },
      features: [],
      text: lastText,
    },
    model_config: { key: model, source: "system", is_reasoning: thinking },
  };
}

/** Qoder 双层信封 SSE → OpenAI chat.completion.chunk 流 */
export function qoderStreamToChat(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  const id = `chatcmpl_${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let usage: any;
  let finished = false;

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const send = (delta: Record<string, any>, finish: string | null = null, u?: any) => {
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], usage: u ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } })}\n\n`));
      };
      const ensureStart = () => { if (started) return; started = true; send({ role: "assistant", content: "" }); };

      const dispatch = (raw: string) => {
        let env: any;
        try { env = JSON.parse(raw); } catch { return; }
        if (raw === "[DONE]" || env?.body === "[DONE]") { ensureStart(); send({}, "stop", usage); finished = true; return; }
        // 错误信封不能被 body 遮蔽
        const code = env?.code ?? env?.errorCode;
        if ((code !== undefined && code !== null && code !== "" && code !== 0 && code !== "0") || env?.error || env?.success === false) return;
        if (typeof env?.body !== "string") return;
        let inner: any;
        try { inner = JSON.parse(env.body); } catch { return; }
        // usage 两种形状：独立末帧（choices:[]）或附着在带 finish_reason 的末帧
        if (inner?.usage) {
          const u = inner.usage;
          usage = { prompt_tokens: u.prompt_tokens ?? 0, completion_tokens: u.completion_tokens ?? 0, total_tokens: u.total_tokens ?? 0 };
        }
        const c = inner?.choices?.[0];
        if (!c) return;
        const delta = c.delta ?? {};
        if (typeof delta.content === "string" && delta.content.length) { ensureStart(); send({ content: delta.content }); }
        if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length) { ensureStart(); send({ reasoning_content: delta.reasoning_content }); }
        if (c.finish_reason) { ensureStart(); send({}, c.finish_reason, usage); finished = true; }
      };

      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            const t = line.trim();
            if (t.startsWith("data:")) dispatch(t.slice(5).trim());
          }
        }
        if (!finished) { ensureStart(); send({}, "stop", usage); }
      } catch (e) {
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`)); } catch {}
      } finally {
        try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch {}
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}
