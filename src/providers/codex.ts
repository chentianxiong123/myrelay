import { chatReqToResponses, responsesResToChat, responsesStreamToChat } from "../protocols/responses.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

const DEFAULT_MODELS = ["gpt-5-codex", "gpt-5.1-codex", "codex-mini"];

/**
 * Codex 模板 —— 抄 cpa（CLIProxyAPI）的 Codex 接入点。
 *
 * Codex 有免费额度（ChatGPT OAuth 登录，token 存实例 apiKey）。
 * 上游是 ChatGPT 后端的 Responses API（HTTP），非 WebSocket：
 *   POST {upstream}/responses
 * 内部协议统一为 OpenAI chat，这里做 chat ↔ Responses 双向转换。
 */
export class CodexTemplate implements Template {
  readonly type = "codex";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://chatgpt.com/backend-api/codex").replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  async chat(
    model: string,
    body: Record<string, any>,
    _h: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const token = instance.apiKey || "";
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const req = chatReqToResponses({ ...body, model });
    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/responses`, {
        method: "POST", headers, body: JSON.stringify(req),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      const out: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) out["content-type"] = ct;

      if (req.stream === true && resp.body) {
        record(resp.status, this.type, undefined, instance.id);
        log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
        return { status: resp.status, body: responsesStreamToChat(resp.body, model), headers: out };
      }
      // 非流式：聚合 JSON → chat 响应
      const text = await resp.text();
      let res: Record<string, any> = {};
      try { res = JSON.parse(text); } catch { /* 保持空 */ }
      record(resp.status, this.type, undefined, instance.id);
      log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
      return {
        status: resp.status,
        body: new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode(JSON.stringify(responsesResToChat(res, model))));
            ctrl.close();
          },
        }),
        headers: out,
      };
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, model, "fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}
