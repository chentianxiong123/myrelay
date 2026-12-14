import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { fetchVia } from "../net.ts";
import { record, logSystem } from "../monitor.ts";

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
    // 通用上游走 fetchVia：空代理直连，http/https 用 Bun 原生 proxy 选项，
    // socks5 走 wreq-js。此前用裸 fetch 忽略了 instance.proxy（bug）。
    try {
      const resp = await fetchVia(`${this.base}/chat/completions`, {
        method: "POST", headers, body: JSON.stringify({ ...body, model }),
      }, instance.proxy || "", { noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      const h: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) h["content-type"] = ct;
      record(resp.status, instance.template, undefined, instance.id);
      return { status: resp.status, body: resp.body, headers: h };
    } catch (e) {
      const errMsg = String(e).slice(0, 300);
      logSystem("request_error", `instance=${instance.id} model=${model} proxy=${instance.proxy ?? "none"} error=${errMsg}`, "debug");
      record(502, instance.template, errMsg, instance.id);
      return { status: 502, body: null, errorText: errMsg };
    }
  }
}
