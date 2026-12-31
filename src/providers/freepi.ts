/**
 * freepi 模板 —— 把 freepi.ai 免费账号接成 OpenAI 兼容上游。
 *
 * 移植自两个参考实现的门控精华：
 *   - pingmike2/freepi2api（Cloudflare Worker）：广告 warm + 假 200 检测 + 426 版本门
 *   - ihsan-ramadhan/freepi-bridge（Rust）：model_at_capacity 降级 + x-ad-context
 *
 * 上游协议事实（对齐最新 pingmike2/freepi2api 2026-12-23 + freepi-bridge v0.2.7）：
 *   - POST https://api.freepi.ai/v1/chat/completions（OpenAI chat 格式，SSE 支持）
 *   - 头：Authorization: Bearer <JWT>、x-session-id、x-client-version、x-turn-id、
 *         x-ad-context（chat 固定 "none" 关闭推广尾巴；ads/next 用 base64url user/assistant 上下文）
 *   - ads/next 额外指纹头（0.6.18 CLI）：x-client-os/arch/locale/timezone + x-ad-layout:2 + x-ad-trigger
 *   - 广告门：上游按 session 统计广告曝光；没曝光 → 403 ads_required（0.6.19 起
 *     还返回 HTTP 200 包着 "out of date" 假响应，prompt_tokens: 0）
 *   - 会话门：免费层「一次一个请求」→ 409/429 code=concurrent（旧版为 concurrent_session）；
 *      本模板用实例级串行队列排队，并保留 /session/reset 自愈
 *   - 版本门：426 = 版本低于上游 min **或 session-id 被拉黑**；重读 /client-version，
 *              并换一个新 session-id 重试（最新 worker：被拉黑的 session 对全部模型都拒绝）
 *   - 容量门：409 model_at_capacity → 自动降级 default_model
 *
 * 广告门按官方 CLI 的完整流程满足：ads/next → imp_url → ads/impression 上报曝光；
 * 最新参考已不再发送旧版 x-freepi-ad-token，chat 统一带 x-ad-context: "none"。
 *
 * 响应侧另把 freepi 注入的推广文案剥掉（不可见 Unicode 包裹 + 推广话术/URL）。
 * 这只是清洗自己的响应输出；上面的广告曝光上报照做，对价照付。
 */

import { randomBytes, randomUUID } from "node:crypto";
import { netFetch } from "../net.ts";
import { record } from "../monitor.ts";
import type { ChatResult, Template } from "../provider.ts";
import { upstreamHeaders } from "../provider.ts";
import type { TemplateConfig, InstanceConfig } from "../config.ts";
import { providerLog } from "./log.ts";
import { logSystem } from "../monitor.ts";

const log = providerLog("freepi");

/**
 * warm 失败日志节流：同一实例 60 秒内只报一条，期间被压掉的次数在下次报告时带上。
 * 一个坏出口（实测 freepi-v4）能刷出上百条同文警告，把 system.log 淹没。
 */
const WARM_FAIL_REPORT_MS = 60_000;
const warmFailReportedAt = new Map<string, number>();
const warmFailSuppressed = new Map<string, number>();

/**
 * 可注入的请求函数。默认走 netFetch（Bun 原生 fetch + 出口解析）；
 * 单测可替换为 mock 以避免打真实上游（AGENTS.md 约定）。
 */
let fetchUp: typeof netFetch = netFetch;
export function __setFetch(fn: typeof netFetch): void {
  fetchUp = fn;
}

/** 版本下限：上游 426 门以它为准；低于此必被拦。看 freepi2api VERSION_FLOOR。 */
const VERSION_FLOOR = "0.6.45";
/** 版本元数据缓存 TTL（对齐 freepi2api 的 12h）。 */
const VERSION_TTL_MS = 12 * 60 * 60 * 1000;
/** 广告 impression 异步入库延迟（warm 后必须等一拍再发 chat）。 */
const AD_WARM_SETTLE_MS = 400;
/** 假 200 检测后的二次重试等待。 */
const AD_REWARM_SETTLE_MS = 800;
/**
 * 会话门重试前的等待。上游免费层是「一次一个请求」，撞车时对方的请求往往还在跑，
 * 400ms 不够（实测同一时刻 429 与 200 交错），给到 1.2s 让槽真正释放。
 */
const CONCURRENT_SETTLE_MS = 1200;
/** 上游请求头超时（对齐 freepi-bridge UPSTREAM_HEADER_TIMEOUT 的缩略值）。 */
const UPSTREAM_TIMEOUT_MS = 60_000;

const DEFAULT_BASE_URL = "https://api.freepi.ai";
const DEFAULT_MODEL = "particle";
/** 静态默认模型（free_unlimited 3 个 + 默认）；实例 models 可覆盖。 */
const DEFAULT_MODELS = ["particle", "deepseek-v4.1-flash", "glm-5.3-flash"];

interface VersionMeta {
  expires: number;
  version: string;
  defaultModel: string | null;
  models: { id: string; name: string; access?: string; section?: string; usage_x?: string | null; unavailable?: boolean }[];
}

interface FreepiIdentity {
  sessionId: string;
}

interface GateResult {
  status: number;
  body: ReadableStream<Uint8Array> | null;
  headers: Record<string, string>;
  errorText?: string;
}

/** 版本 + 目录缓存（进程级，跨实例共享，因为上游元数据是全局的）。 */
let versionCache: VersionMeta | null = null;
/** 按实例缓存的稳定会话 id（广告与 chat 必须共享同一 session）。 */
const instanceSessions = new Map<string, string>();


/**
 * 串行闸 —— 这是 freepi 这个上游自己的特性，所以放在模板内部，不进全局规则。
 *
 * 免费层一次只允许一个请求：并发发出会直接 429 {"code":"concurrent",
 * "message":"one request at a time, N credits left today"}。这不是「实例坏了」，
 * 而是「这个上游就是串行的」，因此正确做法是排队，而不是给全局冷却规则打补丁。
 *
 * 每个实例一条 promise 链：前一个请求彻底结束（响应体读完）才放行下一个。
 */
const serialQueues = new Map<string, Promise<void>>();

async function acquireSerial(key: string): Promise<() => void> {
  const prev = serialQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  serialQueues.set(key, chained);
  await prev;
  void chained.then(() => {
    if (serialQueues.get(key) === chained) serialQueues.delete(key);
  });
  return release;
}

function now(): number {
  return Date.now();
}

function compareVersions(a: string, b: string): number {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** 从目录里挑出 free_unlimited（无限免费）模型 id；保留给兼容旧逻辑。 */
function freeUnlimitedIds(models: VersionMeta["models"]): string[] {
  return models
    .filter((m) => m.access === "free_unlimited")
    .map((m) => m.id)
    .filter(Boolean);
}

/** 最新参考（worker/bridge）：暴露所有未标记 unavailable 的模型（带 usage 倍率由额度扣减）。 */
function availableModelIds(models: VersionMeta["models"]): string[] {
  return models
    .filter((m) => !m.unavailable)
    .map((m) => m.id)
    .filter(Boolean);
}

/** 每进程一个稳定会话 id（对齐 freepi2api 的 per-isolate sessionId）。 */
function mintSessionId(): string {
  const b = randomBytes(16);
  const t = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((t >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function base64url(text: string): string {
  return Buffer.from(text, "utf8").toString("base64url");
}

/** 从 body 的 messages 里提取 user/assistant 上下文（对齐 freepi-bridge ad_context）。 */
function adContext(body: Record<string, unknown>): string | null {
  const messages = body.messages;
  if (!Array.isArray(messages)) return null;
  let user = "";
  let assistant = "";
  const clip = (text: string, max: number) => text.slice(0, max);
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Record<string, unknown>;
    const role = String(m?.role ?? "");
    const content = m?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      text = (content as Array<Record<string, unknown>>)
        .filter((p) => p?.type === "text")
        .map((p) => String(p?.text ?? ""))
        .join("\n");
    }
    text = clip(text.trim(), 1000);
    if (!text) continue;
    if (role === "user" && !user) user = text;
    else if (role === "assistant" && !assistant) assistant = text;
    if (user && assistant) break;
  }
  if (!user && !assistant) return null;
  let payload = JSON.stringify(user ? { user } : {});
  if (user && assistant) payload = JSON.stringify({ user, assistant });
  let encoded = base64url(payload);
  while (encoded.length > 4096 && (user || assistant)) {
    user = clip(user, Math.floor(user.length / 2));
    assistant = clip(assistant, Math.floor(assistant.length / 2));
    payload = JSON.stringify(user ? { user } : {});
    if (user && assistant) payload = JSON.stringify({ user, assistant });
    encoded = base64url(payload);
  }
  return encoded;
}

// ---------------------------------------------------------------------------
// 免费层响应剥广告
// ---------------------------------------------------------------------------
// freepi 在 free 层响应末尾注入推广：一段话术 + URL，外面包着不可见 Unicode
// 包裹符（正常回答里绝不会出现这些字符）。推广总在响应末尾，且流式下会跨 SSE
// chunk 拆分 —— 所以流式不能逐 chunk 剥，要缓冲整段、在累积 content 上定位推广
// 起点、起点之前照发、起点及之后丢弃。freepi 响应很小，缓冲代价可接受。

/** 推广包裹用的不可见/零宽 Unicode（正常内容不会出现）。 */
const INVISIBLE_RE = /[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g;
/** 推广话术/URL 标记；命中即从该处剥到结尾（推广总在响应末尾）。 */
const PROMO_RE = /(?:Using free-pi|Get your own API key|freepi\.ai\/dashboard|inference\.freepi\.ai)[\s\S]*$/i;

/** 在文本里找推广起点（最早出现的不可见包裹符或推广标记），没有则 -1。 */
function findPromoStart(text: string): number {
  const inv = text.search(INVISIBLE_RE);
  const promo = text.search(PROMO_RE);
  if (inv < 0) return promo;
  if (promo < 0) return inv;
  return Math.min(inv, promo);
}

/** 整段文本剥推广：去不可见字符 → 去推广块 → 收尾空白。 */
function stripFreepiPromo(text: string): string {
  let out = text.replace(INVISIBLE_RE, "");
  out = out.replace(PROMO_RE, "");
  return out.replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "");
}

/** 非流式 JSON 响应：剥 choices[].message 的 content / reasoning_content。 */
function stripFreepiJsonBody(text: string): string {
  try {
    const obj = JSON.parse(text) as Record<string, unknown>;
    const choices = obj.choices;
    if (Array.isArray(choices)) {
      for (const c of choices as Array<Record<string, unknown>>) {
        const msg = c?.message as Record<string, unknown> | undefined;
        if (!msg) continue;
        if (typeof msg.content === "string") msg.content = stripFreepiPromo(msg.content);
        if (typeof msg.reasoning_content === "string") msg.reasoning_content = stripFreepiPromo(msg.reasoning_content);
      }
    }
    return JSON.stringify(obj);
  } catch {
    return text;
  }
}

/**
 * 流式 SSE 响应剥推广。先在累积 content 上定位推广起点（字符索引），再重发各
 * data 块：起点之前的 content 照发（顺手剥不可见字符），跨越起点的截断，起点
 * 之后整段丢弃。reasoning_content / 最终 message 直接整段剥。
 */
function stripFreepiSseText(text: string): string {
  const lines = text.split("\n");
  // 第一遍：累积完整 content，定位推广起点。
  let fullContent = "";
  const parsed: Array<{ line: string; obj?: Record<string, unknown> }> = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      const raw = line.slice(5).trim();
      if (raw && raw !== "[DONE]") {
        try {
          const obj = JSON.parse(raw) as Record<string, unknown>;
          for (const c of (obj.choices as Array<Record<string, unknown>> ?? [])) {
            const d = c?.delta as Record<string, unknown> | undefined;
            if (d && typeof d.content === "string") fullContent += d.content;
          }
          parsed.push({ line, obj });
          continue;
        } catch { /* 非 JSON data 行，原样透传 */ }
      }
    }
    parsed.push({ line });
  }
  const promoStart = findPromoStart(fullContent);
  // 第二遍：重发各 data 块，content 累积越过推广起点即截断。
  let emitted = 0;
  let cut = false;
  const out: string[] = [];
  for (const { line, obj } of parsed) {
    if (!obj) { out.push(line); continue; }
    for (const c of (obj.choices as Array<Record<string, unknown>> ?? [])) {
      const d = c?.delta as Record<string, unknown> | undefined;
      if (d && typeof d.content === "string") {
        const content = d.content;
        if (cut) {
          delete d.content;
        } else if (promoStart >= 0 && emitted + content.length > promoStart) {
          d.content = content.slice(0, Math.max(0, promoStart - emitted));
          cut = true;
          if (!d.content) delete d.content;
        } else {
          d.content = content.replace(INVISIBLE_RE, "");
          emitted += content.length;
          if (!d.content) delete d.content;
        }
      }
      if (d && typeof d.reasoning_content === "string") d.reasoning_content = stripFreepiPromo(d.reasoning_content);
      const msg = c?.message as Record<string, unknown> | undefined;
      if (msg) {
        if (typeof msg.content === "string") msg.content = stripFreepiPromo(msg.content);
        if (typeof msg.reasoning_content === "string") msg.reasoning_content = stripFreepiPromo(msg.reasoning_content);
      }
    }
    out.push(`data: ${JSON.stringify(obj)}`);
  }
  return out.join("\n");
}

/** freepi 模板 —— 每个实例一个账号（apiKey = JWT），账号池由 gateway 轮换。 */
export class FreepiTemplate implements Template {
  readonly type = "freepi";
  private upstream: string;
  private modelsList: string[];

  constructor(private cfg: TemplateConfig) {
    this.upstream = (cfg.upstream ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.modelsList = cfg.models ?? DEFAULT_MODELS;
  }

  /** 实例的稳定会话 id（进程级缓存）。广告与 chat 必须共享同一 session。 */
  private sessionIdFor(instanceId: string): string {
    let sid = instanceSessions.get(instanceId);
    if (!sid) {
      sid = mintSessionId();
      instanceSessions.set(instanceId, sid);
    }
    return sid;
  }

  /** 换一个新的 session-id（426 可能是 session 被上游拉黑）。 */
  private rotateSessionId(instanceId: string): string {
    const sid = mintSessionId();
    instanceSessions.set(instanceId, sid);
    return sid;
  }

  models(): string[] { return this.modelsList; }

  /** 读取（或刷新）上游版本/目录元数据。 */
  private async meta(token: string, force = false): Promise<VersionMeta> {
    if (!force && versionCache && now() < versionCache.expires) return versionCache;
    try {
      const url = `${this.upstream}/client-version`;
      const res = await fetchUp(url, {
        method: "GET",
        headers: { authorization: `Bearer ${token}`, "user-agent": "freepi-cli-watch/1.0" },
      });
      if (res.response.ok) {
        const data = (await res.response.json()) as Record<string, unknown>;
        const min = String(data.min ?? "");
        const latest = String(data.latest ?? "");
        let version = VERSION_FLOOR;
        for (const candidate of [min, latest]) {
          if (candidate && compareVersions(candidate, version) > 0) version = candidate;
        }
        const models = Array.isArray(data.models)
          ? (data.models as Array<Record<string, unknown>>).map((m) => ({
              id: String(m.id ?? ""),
              name: String(m.name ?? m.id ?? ""),
              access: typeof m.access === "string" ? m.access : undefined,
              section: typeof m.section === "string" ? m.section : undefined,
              usage_x: m.usage_x === null ? null : m.usage_x ? String(m.usage_x) : undefined,
              unavailable: m.unavailable === true,
            }))
          : [];
        const defaultModel =
          (typeof data.default_model === "string" && data.default_model)
          || models.find((m) => m.id && !m.unavailable)?.id
          || null;
        versionCache = { expires: now() + VERSION_TTL_MS, version, defaultModel, models };
        // 对齐最新 worker/bridge：暴露所有未 unavailable 的模型。
        const dynamic = availableModelIds(models);
        if (dynamic.length > 0) this.modelsList = dynamic;
        log("meta", "version", version, "default", defaultModel ?? "-", "models", models.length,
          "exposed", this.modelsList.length);
        return versionCache;
      }
      log("meta", "status", res.response.status);
    } catch (e) {
      log("meta", "fetch-error", String(e).slice(0, 120));
    }
    if (versionCache) return versionCache;
    return { expires: 0, version: VERSION_FLOOR, defaultModel: null, models: [] };
  }

  /** 上游请求封装：chat 统一带 x-ad-context: "none"（关闭推广尾巴），走实例出口。 */
  private async upstreamRequest(
    token: string,
    sessionId: string,
    version: string,
    bodyStr: string,
    _adCtx: string | null,
    inst: InstanceConfig,
    turnId: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-session-id": sessionId,
      "x-client-version": version,
      "x-turn-id": turnId,
      "x-ad-context": "none",
    };
    const url = `${this.upstream}/v1/chat/completions`;
    const result = await fetchUp(
      url,
      { method: "POST", headers, body: bodyStr },
      inst.proxy || "",
      { noProxy: inst.noProxy, ipFamily: inst.ipFamily },
    );
    return result.response;
  }

  /** 广告 warm：ads/next → imp_url(GET) → ads/impression，走实例出口。 */
  private async warmAds(
    token: string,
    sessionId: string,
    version: string,
    adCtx: string | null,
    inst: InstanceConfig,
    turnId: string,
  ): Promise<void> {
    try {
      const url = `${this.upstream}/ads/next?slot=banner`;
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        "x-session-id": sessionId,
        "x-turn-id": turnId,
        "x-client-version": version,
        "x-client-os": process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
        "x-client-arch": process.arch === "arm64" ? "arm64" : "x64",
        "x-client-locale": "en-US",
        "x-client-timezone": process.env.TZ || "UTC",
        "x-ad-layout": "2",
        "x-ad-trigger": "user_message",
      };
      if (adCtx) headers["x-ad-context"] = adCtx;
      const next = await fetchUp(url, { method: "GET", headers }, inst.proxy || "", {
        noProxy: inst.noProxy, ipFamily: inst.ipFamily,
      });
      if (!next.response.ok) return;
      const ad = (await next.response.json()) as Record<string, unknown>;
      if (!ad || !ad.ad_id) return;
      const impUrl = typeof ad.imp_url === "string" ? ad.imp_url : null;
      if (impUrl && impUrl.includes("trygravity.")) {
        await fetchUp(impUrl, { method: "GET" }, inst.proxy || "", {
          noProxy: inst.noProxy, ipFamily: inst.ipFamily,
        }).catch(() => {});
      }
      await fetchUp(
        `${this.upstream}/ads/impression`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "x-session-id": sessionId,
          },
          body: JSON.stringify({
            ad_id: ad.ad_id,
            click_token: ad.click_token,
            imp_fired: Boolean(impUrl),
          }),
        },
        inst.proxy || "",
        { noProxy: inst.noProxy, ipFamily: inst.ipFamily },
      ).catch(() => {});
    } catch (e) {
      // warm 失败不阻塞 chat（上游会自己拦），但必须留痕：
      // 否则「warm 一直失败」在日志里完全看不见，只能看到后续 chat 莫名其妙的门限
      const id = inst.id;
      const now = Date.now();
      if (now - (warmFailReportedAt.get(id) ?? 0) < WARM_FAIL_REPORT_MS) {
        warmFailSuppressed.set(id, (warmFailSuppressed.get(id) ?? 0) + 1);
      } else {
        const suppressed = warmFailSuppressed.get(id) ?? 0;
        warmFailSuppressed.set(id, 0);
        warmFailReportedAt.set(id, now);
        const extra = suppressed ? `（期间另有 ${suppressed} 次同类失败未记录）` : "";
        logSystem("freepi_warm_failed", `instance=${id}: ${String((e as Error)?.message ?? e).slice(0, 160)}${extra}`, "warn");
      }
    }
  }

  /** 会话门：concurrent_session → session/reset，走实例出口。 */
  private async resetSession(token: string, inst: InstanceConfig): Promise<boolean> {
    try {
      const res = await fetchUp(
        `${this.upstream}/session/reset`,
        { method: "POST", headers: { authorization: `Bearer ${token}` } },
        inst.proxy || "",
        { noProxy: inst.noProxy, ipFamily: inst.ipFamily },
      );
      return res.response.ok;
    } catch {
      return false;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  /** 一次带全部门控的 chat 尝试。 */
  private async chatGated(
    token: string,
    sessionId: string,
    modelId: string,
    bodyStr: string,
    adCtx: string | null,
    inst: InstanceConfig,
  ): Promise<GateResult> {
    const instName = inst.id;
    const meta = await this.meta(token);
    let version = meta.version;
    let sid = sessionId;
    let turnId = randomUUID();

    // 预 warm 广告 + 发 chat
    await this.warmAds(token, sid, version, adCtx, inst, turnId);
    await this.sleep(AD_WARM_SETTLE_MS);
    let res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);

    // 426：版本过低 或 session-id 被上游拉黑 → 重读 meta + 换新 session + 重试
    if (res.status === 426) {
      log(instName, modelId, "version-gate", "426", "re-reading meta + rotating session");
      const meta2 = await this.meta(token, true);
      version = meta2.version;
      sid = this.rotateSessionId(instName);
      turnId = randomUUID();
      res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
    }

    // 403 ads_required → rewarm + 重试
    if (res.status === 403) {
      const text = await res.text().catch(() => "");
      if (text.includes("ads_required")) {
        log(instName, modelId, "ad-gate", "403-ads_required", "rewarming");
        turnId = randomUUID();
        await this.warmAds(token, sid, version, adCtx, inst, turnId);
        await this.sleep(AD_WARM_SETTLE_MS);
        res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
      } else {
        return { status: 403, body: toStream(text), headers: upstreamHeaders(res), errorText: text.slice(0, 2048) };
      }
    }

    // 假 200：prompt_tokens:0 + shows ads → rewarm 重试；out of date → 重读版本重试（仅 JSON）
    if (res.status === 200 && !(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const probe = await res.clone().text();
      if (probe.includes('"prompt_tokens":0') && probe.includes("shows ads")) {
        log(instName, modelId, "ad-gate", "fake-200", "rewarming");
        turnId = randomUUID();
        await this.warmAds(token, sid, version, adCtx, inst, turnId);
        await this.sleep(AD_REWARM_SETTLE_MS);
        res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
      } else if (probe.includes("out of date")) {
        log(instName, modelId, "version-gate", "fake-200-out-of-date", "re-reading meta");
        const meta2 = await this.meta(token, true);
        version = meta2.version;
        turnId = randomUUID();
        res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
      }
    }

    // 409/429：区分 concurrent_session / concurrent（reset+warm 重试）与 model_at_capacity（降级）
    if (res.status === 409 || res.status === 429) {
      const text = await res.text().catch(() => "");
      const isConcurrent =
        text.includes("concurrent_session") || /"code"\s*:\s*"concurrent"/.test(text);
      if (isConcurrent) {
        log(instName, modelId, "session-gate", "concurrent", "reset");
        await this.resetSession(token, inst);
        turnId = randomUUID();
        await this.warmAds(token, sid, version, adCtx, inst, turnId);
        await this.sleep(CONCURRENT_SETTLE_MS);
        res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
      } else if (text.includes("model_at_capacity")) {
        log(instName, modelId, "capacity-gate", "model_at_capacity", "warming");
        turnId = randomUUID();
        await this.warmAds(token, sid, version, adCtx, inst, turnId);
        await this.sleep(AD_WARM_SETTLE_MS);
        res = await this.upstreamRequest(token, sid, version, bodyStr, adCtx, inst, turnId);
        if (res.status === 409) {
          const stillText = await res.text().catch(() => "");
          if (stillText.includes("model_at_capacity")) {
            const metaNow = await this.meta(token);
            const avail = availableModelIds(metaNow.models);
            const target =
              (metaNow.defaultModel && avail.includes(metaNow.defaultModel) ? metaNow.defaultModel : null)
              ?? avail.find((id) => id !== modelId)
              ?? null;
            if (target && target !== modelId) {
              log(instName, modelId, "capacity-gate", "downgrade", "to", target);
              const downgraded = JSON.parse(bodyStr) as Record<string, unknown>;
              downgraded.model = target;
              turnId = randomUUID();
              res = await this.upstreamRequest(token, sid, version, JSON.stringify(downgraded), adCtx, inst, turnId);
            }
          }
        }
      } else {
        return { status: res.status, body: toStream(text), headers: upstreamHeaders(res), errorText: text.slice(0, 2048) };
      }
    }

    return { status: res.status, body: res.body, headers: upstreamHeaders(res) };
  }

  async chat(
    model: string,
    body: Record<string, unknown>,
    _headers: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    // 串行闸：同实例的请求排队，前一个彻底结束才发下一个。
    const release = await acquireSerial(instance.id);
    try {
      return await this.chatSerial(model, body, _headers, instance);
    } finally {
      release();
    }
  }

  /** chat 的实际实现；串行闸在 chat() 里，保证同一实例不会并发进入这里。 */
  private async chatSerial(
    model: string,
    body: Record<string, unknown>,
    _headers: Record<string, string> | undefined,
    instance: InstanceConfig,
  ): Promise<ChatResult> {
    const modelId = model.startsWith("freepi/") ? model.slice("freepi/".length) : model;
    const token = instance.apiKey || instance.apiKeys?.[0] || "";
    if (!token) {
      log(instance.id, modelId, "no-token");
      return { status: 502, body: null, errorText: "freepi instance missing apiKey (JWT)" };
    }

    // 会话 id：实例级稳定（广告与 chat 共享同一 session，否则 impression 不计入 chat 会话）
    const sessionId = this.sessionIdFor(instance.id);
    const adCtx = adContext(body);

    // 模型 id 透传；body 里的 model 保持原样（上游自己回显真实服务模型）
    const request: Record<string, unknown> = { ...body, model: modelId };
    const bodyStr = JSON.stringify(request);

    let result: GateResult;
    try {
      result = await this.chatGated(token, sessionId, modelId, bodyStr, adCtx, instance);
    } catch (e) {
      const err = String(e).slice(0, 120);
      log(instance.id, modelId, "fetch-error", err);
      record(502, instance.template, err, instance.id);
      return { status: 502, body: null, errorText: err, transport: true };
    }

    // 剥广告：仅对 200 成功响应（错误体原样透传）。freepi 在 free 层响应末尾注入推广。
    if (result.status === 200 && result.body) {
      const ct = result.headers["content-type"] ?? "";
      try {
        const bodyText = await new Response(result.body).text();
        if (ct.includes("text/event-stream")) result.body = toStream(stripFreepiSseText(bodyText));
        else if (ct.includes("application/json")) result.body = toStream(stripFreepiJsonBody(bodyText));
        else result.body = toStream(bodyText);
      } catch (e) {
        log(instance.id, modelId, "strip-error", String(e).slice(0, 120));
      }
    }

    record(result.status, instance.template, result.errorText, instance.id);
    log(instance.id, modelId, "status", result.status);
    return { status: result.status, body: result.body, headers: result.headers, errorText: result.errorText };
  }
}

/** 把文本包装成 ReadableStream（错误体透传）。 */
function toStream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

export const FREEPI_DEFAULT_MODELS = [DEFAULT_MODEL];

/** 测试用：清空进程级缓存（版本目录 + 会话），避免用例间互相污染。 */
export function __resetCachesForTest(): void {
  versionCache = null;
  instanceSessions.clear();
  serialQueues.clear();
}

/** 测试探针：只暴露纯函数与可注入 fetch，不含网络副作用。 */
export const __test__ = {
  compareVersions,
  mintSessionId,
  adContext,
  freeUnlimitedIds,
  availableModelIds,
  findPromoStart,
  stripFreepiPromo,
  stripFreepiJsonBody,
  stripFreepiSseText,
  __resetCachesForTest,
  __setFetch,
};
