/** Cursor /api/chat 协议适配（chat/completions ↔ Cursor SSE）。 */
import { randomHex } from "../crypto/cosy.ts";
import { readSseLines, sseData } from "./sse.ts";
import { logSystem } from "../monitor.ts";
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

export function cursorText(content: unknown): string {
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
  const enc = new TextEncoder();
  const id = `chatcmpl_${Date.now().toString(36)}`;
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

      try {
        await readSseLines(upstream, (line) => {
          const payload = sseData(line);
          if (payload !== null) dispatch(payload);
        });
        if (failed) { ensureStart(); send({}, "error"); }
        if (!started) ensureStart();
        send({}, "stop", usage);
      } catch (e) {
        // 上游流中途失败：以前这里补一个 finish_reason:"stop" 就收工，
        // 客户端以为模型正常说完了，错误彻底消失。必须如实报出去 ——
        // 只有「客户端已经断开、写不进去」才允许忽略。
        logSystem("stream_failed", `cursor model=${model}：${String((e as Error)?.message ?? e).slice(0, 200)}`, "warn");
        try { ensureStart(); send({}, "error"); } catch { /* 客户端已断开，写不进去 */ }
      } finally {
        try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch { /* 客户端已断开，写不进去 */ }
        try { ctrl.close(); } catch { /* 流已结束或已被取消，关闭失败无影响 */ }
      }
    },
  });
}
