import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";

/**
 * Anthropic（Claude）模板 —— 非 OpenAI 格式，需要双向转换：
 *   请求：OpenAI chat/completions → Anthropic /v1/messages
 *   响应：Anthropic SSE 事件 → OpenAI SSE chunk（客户端无感）
 *
 * 端点：https://api.anthropic.com/v1/messages
 * 认证：x-api-key（不是 Authorization: Bearer）
 * 必带头：anthropic-version: 2023-06-01
 */

/** OpenAI messages → Claude messages + system 抽离 */
export function toClaudeMessages(messages: any[]): { system: string | undefined; messages: any[] } {
  let system: string | undefined;
  const out: any[] = [];
  for (const m of messages) {
    if (m.role === "system") {
      // Claude 的 system 是顶层字段，可拼接多条
      const text = typeof m.content === "string" ? m.content : (Array.isArray(m.content) ? m.content.map((c: any) => c.text ?? "").join("\n") : "");
      system = system ? `${system}\n${text}` : text;
      continue;
    }
    if (m.role === "tool") {
      // OpenAI tool 结果 → Claude user + tool_result block
      out.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: m.tool_call_id, content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }],
      });
      continue;
    }
    if (m.role === "assistant" && m.tool_calls?.length) {
      // OpenAI tool_calls → Claude tool_use block
      const blocks: any[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.tool_calls) {
        blocks.push({
          type: "tool_use",
          id: tc.id,
          name: tc.function?.name,
          input: safeJSON(tc.function?.arguments),
        });
      }
      out.push({ role: "assistant", content: blocks });
      continue;
    }
    if (Array.isArray(m.content)) {
      // 多模态：OpenAI image_url → Claude image
      const blocks = m.content.map((c: any) => {
        if (c.type === "text") return { type: "text", text: c.text };
        if (c.type === "image_url") {
          const url: string = c.image_url?.url ?? "";
          const m2 = url.match(/^data:(image\/[^;]+);base64,(.*)$/);
          if (m2) return { type: "image", source: { type: "base64", media_type: m2[1], data: m2[2] } };
          return { type: "image", source: { type: "url", url } };
        }
        return { type: "text", text: JSON.stringify(c) };
      });
      out.push({ role: m.role === "assistant" ? "assistant" : "user", content: blocks });
      continue;
    }
    out.push({ role: m.role === "assistant" ? "assistant" : "user", content: m.content ?? "" });
  }
  return { system, messages: out };
}

function safeJSON(s: any): any {
  if (typeof s !== "string") return s ?? {};
  try { return JSON.parse(s); } catch { return {}; }
}

/** OpenAI tools → Claude tools */
export function toClaudeTools(tools: any[]): any[] {
  return tools.map(t => ({
    name: t.function?.name,
    description: t.function?.description,
    input_schema: t.function?.parameters ?? { type: "object", properties: {} },
  }));
}

export class AnthropicTemplate implements Template {
  readonly type = "anthropic";
  private base: string;
  private modelsList: string[];
  private version: string;

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://api.anthropic.com/v1").replace(/\/$/, "");
    this.modelsList = cfg.models ?? [];
    this.version = (cfg as any).anthropicVersion ?? "2023-06-01";
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": this.version,
    };
    const key = instance.apiKey || "";
    if (key) headers["x-api-key"] = key;

    const { system, messages } = toClaudeMessages(body.messages ?? []);
    const payload: Record<string, any> = {
      model,
      messages,
      max_tokens: body.max_tokens ?? 4096,
      stream: true, // 一律流式，内部再转成 OpenAI 格式
    };
    if (system) payload.system = system;
    if (body.temperature !== undefined) payload.temperature = body.temperature;
    if (body.top_p !== undefined) payload.top_p = body.top_p;
    if (body.stop) payload.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
    if (body.tools?.length) payload.tools = toClaudeTools(body.tools);

    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/messages`, {
        method: "POST", headers, body: JSON.stringify(payload),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      if (!resp.ok || !resp.body) {
        record(resp.status, this.type, undefined, instance.id);
        const h: Record<string, string> = {};
        const ct = resp.headers.get("content-type");
        if (ct) h["content-type"] = ct;
        return { status: resp.status, body: resp.body, headers: h };
      }
      // Claude SSE → OpenAI SSE
      record(200, this.type, undefined, instance.id);
      return {
        status: 200,
        body: claudeToOpenAIStream(resp.body, model),
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      };
    } catch (e) {
      record(502, this.type, String(e).slice(0, 120), instance.id);
      return { status: 502, body: null };
    }
  }
}

/** 把 Claude 的 SSE 事件流翻译成 OpenAI chat.completion.chunk 流 */
export function claudeToOpenAIStream(upstream: ReadableStream<Uint8Array>, model: string): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const id = `chatcmpl-${Date.now().toString(36)}`;
  let buf = "";
  let started = false;
  let finished = false;
  let sawToolUse = false;

  const emit = (ctrl: ReadableStreamDefaultController, obj: any) => {
    ctrl.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`));
  };
  const chunk = (delta: any, finish: string | null = null) => ({
    id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

  return new ReadableStream<Uint8Array>({
    async start(ctrl) {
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

            switch (ev.type) {
              case "message_start": {
                if (!started) {
                  started = true;
                  emit(ctrl, chunk({ role: "assistant", content: "" }));
                }
                break;
              }
              case "content_block_start": {
                const cb = ev.content_block;
                if (cb?.type === "tool_use") {
                  sawToolUse = true;
                  emit(ctrl, chunk({
                    tool_calls: [{
                      index: ev.index ?? 0, id: cb.id, type: "function",
                      function: { name: cb.name, arguments: "" },
                    }],
                  }));
                } else if (cb?.type === "text" && cb.text) {
                  emit(ctrl, chunk({ content: cb.text }));
                }
                break;
              }
              case "content_block_delta": {
                const d = ev.delta;
                if (d?.type === "text_delta" && d.text) {
                  emit(ctrl, chunk({ content: d.text }));
                } else if (d?.type === "input_json_delta" && d.partial_json) {
                  emit(ctrl, chunk({
                    tool_calls: [{ index: ev.index ?? 0, function: { arguments: d.partial_json } }],
                  }));
                }
                break;
              }
              case "content_block_stop":
                break;
              case "message_delta": {
                const stop = ev.delta?.stop_reason;
                if (stop) {
                  finished = true;
                  emit(ctrl, chunk({}, mapFinish(stop)));
                }
                break;
              }
              case "message_stop": {
                if (!finished) emit(ctrl, chunk({}, sawToolUse ? "tool_calls" : "stop"));
                ctrl.enqueue(enc.encode("data: [DONE]\n\n"));
                finished = true;
                break;
              }
              case "error": {
                emit(ctrl, { error: { message: ev.error?.message ?? "upstream error", type: "upstream_error" } });
                ctrl.enqueue(enc.encode("data: [DONE]\n\n"));
                finished = true;
                break;
              }
            }
          }
        }
      } catch (e) {
        try { emit(ctrl, { error: { message: String(e).slice(0, 200), type: "stream_error" } }); } catch {}
      } finally {
        try { reader.releaseLock(); } catch {}
        try { ctrl.close(); } catch {}
      }
    },
  });
}

export function mapFinish(claude: string): string {
  switch (claude) {
    case "end_turn": return "stop";
    case "max_tokens": return "length";
    case "tool_use": return "tool_calls";
    case "stop_sequence": return "stop";
    default: return "stop";
  }
}
