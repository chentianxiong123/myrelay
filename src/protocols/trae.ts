/** Trae llm_raw_chat 协议适配（chat/completions ↔ Trae SSE）。 */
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
