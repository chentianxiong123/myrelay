import { randomBytes } from "crypto";
import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/** 参考常量（EchoPing07/Buddy-2API-Go internal/upstream/fingerprint.go） */
const DEFAULT_IDE_VERSION = "2.109.2";
const STAINLESS_PACKAGE_VERSION = "5.10.1";
const NODE_RUNTIME_VERSION = "v22.13.1";

/** 32-hex（无连字符）请求/会话 ID */
function uuidHex(): string { return randomBytes(16).toString("hex"); }
/** n 字节 → 2n-hex（B3 span id 用 8 字节） */
function randHex(n: number): string { return randomBytes(n).toString("hex"); }
/** 参考 stainlessOS()：随宿主 OS 对齐官方 SDK */
function stainlessOS(): string {
  const p = process.platform;
  return p === "win32" ? "Windows" : p === "darwin" ? "macOS" : "Linux";
}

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
 *      缺了不影响正确性但会丢掉前缀缓存；
 *   4. 官方 openai-js SDK 指纹（x-stainless-* / X-Conversation-Request-ID /
 *      X-Conversation-Message-ID / X-B3 族）照抄，个人中心「请求明细」按这些识别客户端。
 *      可配：`user_agent` 整体覆盖 UA，`ide_version` 改 CLI 版本（缺省 2.109.2）。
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
  private ua: string;
  private ideVersion: string;

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? (cfg.realm === "intl" ? INTL_BASE : CN_BASE)).replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
    this.ideVersion = cfg.ide_version ?? DEFAULT_IDE_VERSION;
    // UA 可配：cfg.user_agent 整体覆盖，否则 CLI/<ver> CodeBuddy/<ver>（参考口径）
    this.ua = cfg.user_agent ?? `CLI/${this.ideVersion} CodeBuddy/${this.ideVersion}`;
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    // X-Conversation-ID 稳定复用，便于上游做会话级前缀缓存
    const conversationId = instance.conversationId || `myrelay-${instance.id}`;
    // 会话级 TraceId：B3 / traceparent 双族随会话延续
    const traceId = uuidHex();
    const spanId = randHex(8);
    const origin = this.cfg.realm === "intl" ? "https://www.codebuddy.ai" : "https://www.codebuddy.cn";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      "user-agent": this.ua,
      "x-product": "SaaS",
      // 通用指纹头（参考 commonHeaders）：Origin/Referer + B3 追踪族
      origin,
      referer: `${origin}/`,
      "x-requested-with": "XMLHttpRequest",
      "x-request-id": traceId,
      "x-b3-traceid": traceId,
      "x-b3-spanid": spanId,
      "x-b3-sampled": "1",
      b3: `${traceId}-${spanId}-1-`,
      // IDE/CLI 头（缺 X-IDE-Version / X-Agent-Intent / X-Conversation-ID 会被当非 CLI 拦）
      "x-ide-type": "CLI",
      "x-ide-name": "CLI",
      "x-ide-version": this.ideVersion,
      "x-ide-type-cli": "1",
      "x-agent-intent": "craft",
      "x-conversation-id": conversationId,
      "x-conversation-request-id": uuidHex(),
      "x-conversation-message-id": uuidHex(),
      // openai-js SDK 指纹（参考 chatHeaders：个人中心按这些识别客户端）
      "x-stainless-arch": "x64",
      "x-stainless-lang": "js",
      "x-stainless-os": stainlessOS(),
      "x-stainless-package-version": STAINLESS_PACKAGE_VERSION,
      "x-stainless-retry-count": "0",
      "x-stainless-runtime": "node",
      "x-stainless-runtime-version": NODE_RUNTIME_VERSION,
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