/** Claude Messages 协议适配（/v1/messages ↔ OpenAI chat/completions）。内部统一走 chat 格式。 */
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
