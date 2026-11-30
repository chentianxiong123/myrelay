import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { recordRequest } from "../stats.ts";

/** 通用 OpenAI 兼容模板 —— 普通转发，不需要特殊 TLS 指纹。 */
export class OpenAITemplate implements Template {
  readonly type = "openai";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "").replace(/\/$/, "");
    this.modelsList = cfg.models ?? [];
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const key = instance.apiKey || "";
    if (key) headers.authorization = `Bearer ${key}`;
    const t0 = Date.now();
    // 通用上游用普通 fetch（instance.proxy 走 netFetch 的 wreq 也行，但通用场景直连优先）
    try {
      const resp = await fetch(`${this.base}/chat/completions`, {
        method: "POST", headers, body: JSON.stringify({ ...body, model }),
      });
      const ms = Date.now() - t0;
      const h: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) h["content-type"] = ct;
      recordRequest({ model, route: instance.id, status: resp.status, durationMs: ms });
      return { status: resp.status, body: resp.body, headers: h };
    } catch (e) {
      recordRequest({ model, route: instance.id, status: 502, durationMs: Date.now() - t0 });
      return { status: 502, body: null };
    }
  }
}
