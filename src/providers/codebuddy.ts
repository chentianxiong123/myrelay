import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/**
 * CodeBuddy / WorkBuddy（腾讯）模板 —— **源码级**对接。
 *
 * 协议参考 EchoPing07/Buddy-2API-Go（internal/upstream/*）：
 *   端点 https://copilot.tencent.com/v2/chat/completions（国内）
 *        https://www.codebuddy.ai/v2/chat/completions（国际）
 *
 * 硬约束（踩过的坑，照抄）：
 *   1. 拒绝非流式请求（400 code 11101）→ 强制 stream=true；
 *   2. 需要 CLI 的 header 集，缺 `X-IDE-Version` / `X-Agent-Intent` /
 *      `X-Conversation-ID` 会被当成非 CLI 客户端拦；
 *   3. 上游专有字段 `prompt_cache_key`（参考实现 internal/upstream/cache_key.go），
 *      缺了不影响正确性但会丢掉前缀缓存。
 *
 * 认证：OAuth 设备流换到的 accessToken（Bearer）；免费额度来自
 * 额度包 + 每日签到 `/v2/billing/meter/daily-checkin` + 新手礼包。
 *
 * 错误码（internal/upstream/classify.go）：
 *   14018 / HTTP 402 → 额度耗尽    6004 → 模型级限流
 *   11102 → 无此模型            11128 → 渠道未获批（风控）
 *   401 → 凭证失效
 */

const CN_BASE = "https://copilot.tencent.com/v2";
const INTL_BASE = "https://www.codebuddy.ai/v2";

/** internal/upstream/models.go:13-24 的国内版内置模型 */
const DEFAULT_MODELS = [
  "auto", "hy3", "glm-5.3", "glm-5.2", "glm-5.1", "glm-5v-turbo",
  "kimi-k3-1", "kimi-k2.7", "kimi-k2.6", "minimax-m3",
  "deepseek-v4-pro", "deepseek-v4-flash",
];

/** 上游错误码 → 监控原因 */
function classify(status: number, text: string): string | undefined {
  if (status === 401) return "auth_expired";
  if (status === 402 || /14018/.test(text)) return "quota_exhausted";
  if (/6004/.test(text)) return "model_rate_limited";
  if (/11102/.test(text)) return "unknown_model";
  if (/11128/.test(text)) return "channel_not_approved";
  if (status === 400 && /11101/.test(text)) return "non_stream_rejected";
  return undefined;
}

export class CodeBuddyTemplate implements Template {
  readonly type = "codebuddy";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? (cfg.realm === "intl" ? INTL_BASE : CN_BASE)).replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    // X-Conversation-ID 稳定复用，便于上游做会话级前缀缓存
    const conversationId = instance.conversationId || `myrelay-${instance.id}`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      "user-agent": "CLI/2.109.2 CodeBuddy/2.109.2",
      "x-product": "SaaS",
      "x-ide-type": "CLI",
      "x-ide-name": "CLI",
      "x-ide-version": "CLI/2.109.2",
      "x-ide-type-cli": "1",
      "x-agent-intent": "craft",
      "x-conversation-id": conversationId,
      "x-requested-with": "XMLHttpRequest",
      "x-codebuddy-request": "1",
    };
    const key = instance.apiKey || "";
    if (key) headers.authorization = `Bearer ${key}`;

    // CodeBuddy 只接受流式（非流式直接 400 code 11101），并回传 usage
    const payload = {
      ...body,
      model,
      stream: true,
      stream_options: { include_usage: true },
      prompt_cache_key: conversationId,
    };

    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/chat/completions`, {
        method: "POST", headers, body: JSON.stringify(payload),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);

      const out: Record<string, string> = {};
      const ct = resp.headers.get("content-type");
      if (ct) out["content-type"] = ct;

      if (resp.status >= 400) {
        const text = (await resp.clone().text().catch(() => "")).slice(0, 400);
        record(resp.status, this.type, classify(resp.status, text), instance.id);
        return { status: resp.status, body: resp.body, headers: out };
      }
      record(resp.status, this.type, undefined, instance.id);
      return { status: resp.status, body: resp.body, headers: out };
    } catch (e) {
      const err = String(e).slice(0, 160);
      log(instance.id, model, "fetch-error", err);
      record(502, this.type, err, instance.id);
      return { status: 502, body: null };
    }
  }
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [codebuddy]`, ...a);
}