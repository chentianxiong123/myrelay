import { fetchVia } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";

/**
 * 百度搭子 DuMate 模板 —— **源码级**对接。
 *
 * 协议参考 wearetheone777/dumate2api（src/web-pool.js）：
 *   POST https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions
 *   Authorization: Bearer <36 位 app token>
 *   必带头 X-Dumate-Client-Type: web / X-Dumate-Account-Id: global
 *
 * 免费额度来自每日签到 `POST /api/dumate/points/loginBonus`（仅国内版），
 * 额度耗尽上游返 402 或「余额/积分 不足|耗尽|用完」，参考实现硬冷却到
 * 次日 04:00 签到窗口 —— 这里如实映射成 429 + Retry-After。
 *
 * 响应是**标准 OpenAI SSE**（data: 帧 / data: [DONE] / choices[0].delta.content），
 * 所以这里不做协议转换，只做头注入 + 错误分类。真实后端模型由响应头
 * X-Dumate-Gw-Realmodel 回传，顺手透传给上层便于观察。
 */

const DEFAULT_MODELS = ["model-text", "kimi-k31", "glm-53", "glm-53-flash", "deepseek-v4-pro", "deepseek-v41-flash", "qwen38-flash"];

/**
 * 参考实现 src/modelmap.js 实测 200 的 7 个云端路由名之外，
 * `claude-*` / `gpt-*` / `o1` / `o3` 全部别名到 `model-text`。
 */
const ALIASES: Array<[RegExp, string]> = [
  [/^claude/i, "model-text"],
  [/^gpt-?/i, "model-text"],
  [/^o[13]$|^o1|^o3/, "model-text"],
];

/** 上游错误判据（参考实现 upstream-errors.js:139,141,156,179 的四条正则原文） */
const HARD_QUOTA = /(积分|余额|额度|credit)[^，。；]{0,6}(不足|耗尽|用完|已尽|exhaust|insufficient)/i;

export function mapModel(model: string): string {
  for (const [re, to] of ALIASES) if (re.test(model)) return to;
  return model;
}

/** 距次日 04:00 签到窗口的秒数（参考实现的硬冷却口径）；下限 60s 避免 Retry-After: 0 */
export function secondsToNextCheckin(now = new Date()): number {
  const next = new Date(now);
  next.setHours(4, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return Math.max(60, Math.round((next.getTime() - now.getTime()) / 1000));
}

export class DuMateTemplate implements Template {
  readonly type = "dumate";
  private base: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.base = (cfg.upstream ?? "https://dumate-svc.baidu.com").replace(/\/$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  models(): string[] { return this.modelsList; }

  async chat(model: string, body: Record<string, any>, _h: Record<string, string> | undefined, instance: InstanceConfig): Promise<ChatResult> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-dumate-client-type": "web",
      "x-dumate-account-id": "global",
      accept: body.stream === false ? "application/json" : "text/event-stream",
    };
    const token = instance.apiKey || "";
    if (token) headers.authorization = `Bearer ${token}`;

    const payload = { ...body, model: mapModel(model) };
    const t0 = Date.now();
    try {
      const resp = await fetchVia(`${this.base}/gateway/apis/v1/chat/completions`, {
        method: "POST", headers, body: JSON.stringify(payload),
      }, instance.proxy || "", { strictProxy: instance.strictProxy, noProxy: instance.noProxy, ipFamily: instance.ipFamily });
      const ms = Date.now() - t0;
      log(instance.id, model, "status", resp.status, `${(ms / 1000).toFixed(2)}s`);
      const out: Record<string, string> = {};
      const real = resp.headers.get("x-dumate-gw-realmodel");
      if (real) out["x-dumate-gw-realmodel"] = real; // 真实后端模型，透传给上层观察
      const ct = resp.headers.get("content-type");
      if (ct) out["content-type"] = ct;

      if (resp.status >= 400) {
        // 只有错误响应才读克隆体做判据匹配；2xx 流式响应绝不能碰，否则会被缓冲成整段返回
        const text = await readClone(resp);
        record(resp.status, this.type, classifyError(resp.status, text), instance.id);
        if (resp.status === 402) return quota429(model);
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

/** 读出上游错误正文做判据匹配（读的是克隆体，主 body 仍可透传） */
async function readClone(resp: Response): Promise<string> {
  try {
    return (await resp.clone().text()).slice(0, 400);
  } catch { return ""; }
}

/** 错误分类：额度 / 会话失效 / 限流 */
export function classifyError(status: number, text: string): string | undefined {
  if (status === 402) return "quota_exhausted";
  if (status === 401) return "session_dead";
  if (status === 429) return "rate_limited";
  if (HARD_QUOTA.test(text)) return "quota_exhausted";
  if (/10001|10006/.test(text)) return "session_dead";
  return undefined;
}

function quota429(model: string): ChatResult {
  const retryAfter = secondsToNextCheckin();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(JSON.stringify({
        model,
        error: {
          message: `DuMate 额度已用尽（402）。免费额度靠每日签到，下次签到窗口在次日 04:00，约 ${Math.round(retryAfter / 60)} 分钟后重试`,
          type: "quota_exhausted",
          code: "insufficient_credits",
        },
      })));
      c.close();
    },
  });
  return { status: 429, body, headers: { "content-type": "application/json", "retry-after": String(retryAfter) } };
}

function log(...a: unknown[]): void {
  console.log(`[${new Date().toISOString().slice(11, 19)}] [dumate]`, ...a);
}