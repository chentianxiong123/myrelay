/** Qoder agent_chat_generation 协议适配（chat/completions ↔ Qoder 双层信封 SSE）。 */
import { randomUUID } from "node:crypto";
import { cursorText } from "./cursor.ts";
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
