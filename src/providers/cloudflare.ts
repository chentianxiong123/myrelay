import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";

/**
 * Cloudflare Workers AI 模板 —— OpenAI 兼容端点，accountId 在路径里。
 * 端点：https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1/chat/completions
 * 免费层：10,000 Neurons/天，不训练数据，无地区限制。
 * 认证：instance.apiKey = Cloudflare API Token（Bearer）。
 */
export class CloudflareTemplate implements Template {
  readonly type = "cloudflare";
  private accountId: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    // upstream 形如 https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1
    // 或直接给 accountId
    const up = (cfg.upstream ?? "").replace(/\/$/, "");
    const m = up.match(/accounts\/([^/]+)\/ai/);
    this.accountId = m?.[1] ?? up;
    this.modelsList = cfg.models ?? [];
  }

  models(): string[] { return this.modelsList; }

  private endpoint(instance: InstanceConfig): string {
    // 实例级 accountId（面板填的）优先；否则退回模板 upstream 里解析的
    const aid = instance.accountId || this.accountId;
    return `https://api.cloudflare.com/client/v4/accounts/${aid}/ai/v1/chat/completions`;
  }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const key = instance.apiKey || "";
    if (key) headers.authorization = `Bearer ${key}`;
    const t0 = Date.now();
    try {
      const resp = await fetchVia(this.endpoint(instance), {
        method: "POST", headers, body: JSON.stringify({ ...body, model }),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      const h: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) h["content-type"] = ct;
      record(resp.status, this.type, undefined, instance.id);
      return { status: resp.status, body: resp.body, headers: h };
    } catch (e) {
      record(502, this.type, String(e).slice(0, 120), instance.id);
      return { status: 502, body: null };
    }
  }
}