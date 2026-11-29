import type { ChatResult, Provider } from "../provider.ts";
import type { ProviderConfig } from "../config.ts";

/**
 * 通用 OpenAI 兼容上游。普通转发，不需要特殊 TLS 指纹。
 * 配置里填 base_url / api_key / models 即可。
 */
export class OpenAIProvider implements Provider {
  readonly kind = "openai";
  private base: string;
  private key: string;
  private modelsList: string[];

  constructor(private cfg: ProviderConfig) {
    this.base = (cfg.base_url ?? "").replace(/\/$/, "");
    this.key = cfg.api_key ?? "";
    this.modelsList = cfg.models ?? [];
  }

  models(): string[] {
    return this.modelsList;
  }

  async chat(
    model: string,
    body: Record<string, any>,
    _headers?: Record<string, string>,
  ): Promise<ChatResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.key) headers.authorization = `Bearer ${this.key}`;

    const t0 = Date.now();
    try {
      const resp = await fetch(`${this.base}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ...body, model }),
      });
      const ms = Date.now() - t0;
      console.log(`[${new Date().toISOString().slice(11, 19)}] openai ${model} status ${resp.status} ${(ms / 1000).toFixed(2)}s`);
      const h: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) h["content-type"] = ct;
      return { status: resp.status, body: resp.body, headers: h };
    } catch (e) {
      console.log("openai", model, "fetch-error", String(e).slice(0, 120));
      return { status: 502, body: null };
    }
  }
}