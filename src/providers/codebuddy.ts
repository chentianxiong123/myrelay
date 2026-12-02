import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";

/**
 * CodeBuddy / WorkBuddy（腾讯）模板 —— OpenAI 兼容，但有两个硬约束：
 *   1. 拒绝非流式请求（400 code 11101）→ 强制 stream=true，非流式客户端由上层聚合
 *   2. 需要 CLI 的 header 集（User-Agent / X-Product / x-codebuddy-request）
 * 端点：https://copilot.tencent.com/v2/chat/completions
 * 认证：Bearer token（OAuth 或 apikey），免费层靠签到积分。
 */
export class CodeBuddyTemplate implements Template {
  readonly type = "codebuddy";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://copilot.tencent.com/v2").replace(/\/$/, "");
    this.modelsList = cfg.models ?? [];
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "User-Agent": "CLI/2.108.1 CodeBuddy/2.108.1",
      "X-Product": "SaaS",
      "X-IDE-Type": "CLI",
      "X-IDE-Name": "CLI",
      "x-requested-with": "XMLHttpRequest",
      "x-codebuddy-request": "1",
    };
    const key = instance.apiKey || "";
    if (key) headers.authorization = `Bearer ${key}`;
    // CodeBuddy 只接受流式
    const payload = { ...body, model, stream: true };
    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/chat/completions`, {
        method: "POST", headers, body: JSON.stringify(payload),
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