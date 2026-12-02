import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";

/**
 * Qoder 模板（基础版）—— PAT 认证，档位模型名。
 * 端点：https://api3.qoder.sh/algo/api/v2/service/pro/sse/agent_chat_generation
 * 认证：instance.apiKey = Personal Access Token（pt-...）
 * 模型：ultimate / auto / performance / efficient / lite / qmodel_* / kmodel / gmodel / dmodel / mmodel
 *
 * 注意：Qoder 原生端点是 agent_chat_generation（SSE envelope + model_config），
 * 本基础版走标准 OpenAI 兼容路径，复杂协议（system 提升、model_config 拉取）待迭代。
 */
export class QoderTemplate implements Template {
  readonly type = "qoder";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://api3.qoder.sh").replace(/\/$/, "");
    this.modelsList = cfg.models ?? [];
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    const key = instance.apiKey || "";
    if (key) headers.authorization = `Bearer ${key}`;
    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/algo/api/v2/service/pro/sse/agent_chat_generation`, {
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