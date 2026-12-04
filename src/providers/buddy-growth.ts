import { fetchVia } from "../net.ts";
import type { InstanceConfig } from "../config.ts";

/**
 * CodeBuddy / WorkBuddy 成长中心 —— 额度查询 + 每日签到 + 任务领奖 + 抽奖。
 *
 * 协议参考实现：NookMux/Buddy-2API-Go（internal/upstream/{client,growth,tasks}.go）。
 * 要点（实测口径，照抄）：
 *   - 全部走 cn 上游 https://copilot.tencent.com
 *   - 鉴权头走 billingHeaders：x-product: SaaS + Bearer <token> + 设备域头
 *   - 信封统一 {code,msg,data}；code != 0 = 业务错误
 *   - 额度  POST /v2/billing/meter/get-user-resource
 *   - 签到  POST /v2/billing/meter/daily-checkin
 *   - 礼包  POST /v2/billing/meter/claim-gift（每号一次）
 *   - 任务  GET  /v2/activity/growth/tasks（+X-Client-Platform: miniprogram = 小程序口径）
 *   - 领奖  POST /activity/growth/tasks/<code>/claim
 *           ⚠️ 默认任务走 **Web 域** https://www.workbuddy.cn（无 /v2 前缀）；
 *              小程序任务走 chat 域 + mp 头，400 时降级 Web 域
 */

const CN_BASE = "https://copilot.tencent.com";
const WEB_BASE = "https://www.workbuddy.cn";
/** 国际版域名：chat 数据面 www.codebuddy.ai；成长/任务域国际版不提供（国内版专有） */
const INTL_BASE = "https://www.codebuddy.ai";

const PATH_RESOURCE = "/v2/billing/meter/get-user-resource";
const PATH_CHECKIN = "/v2/billing/meter/daily-checkin";
const PATH_CLAIM_GIFT = "/v2/billing/meter/claim-gift";
const PATH_CHECKIN_ACTIVITY = "/v2/billing/meter/checkin-activity-status";
const PATH_TASKS = "/v2/activity/growth/tasks";
const PATH_TASKS_ACCEPT = "/v2/activity/growth/tasks/accept";
const PATH_STREAK = "/activity/growth/streak";
const PATH_LOTTERY_CHANCES = "/activity/growth/lottery/chances";
const PATH_LOTTERY_DRAW = "/activity/growth/lottery/draw";

export interface BuddyResult {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

/** CodeBuddy 区域：cn=国内版 copilot.tencent.com / intl=国际版 www.codebuddy.ai */
export type BuddyRealm = "cn" | "intl";

export function buddyRealmOf(instance: InstanceConfig, cfgRealm?: string): BuddyRealm {
  if (instance.realm === "intl") return "intl";
  if (cfgRealm === "intl") return "intl";
  return "cn";
}

/** 该区域的 chat 上游域名 */
function baseOf(realm: BuddyRealm): string {
  return realm === "intl" ? INTL_BASE : CN_BASE;
}

/** cn 域标识头（accountHeader：未带某维度时用 X-No-xxx 显式声明，避免被当成共享账号） */
function accountHeader(value: string | undefined, header: string, noHeader: string): [string, string] {
  const v = String(value ?? "").trim();
  if (!v) return [noHeader, "1"];
  return [header, v];
}

export function buddyHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Product": "SaaS",
    "User-Agent": "CodeBuddy-CLI/2.109.2 (linux; arm64) node/22.18.0",
  };
  const [ak, av] = accountHeader(token, "Authorization", "X-No-Authorization");
  h[ak] = ak === "Authorization" ? `Bearer ${av}` : av;
  h["X-No-User-Id"] = "1";
  h["X-No-Enterprise-Id"] = "1";
  return { ...h, ...(extra ?? {}) };
}

/** 发 POST，返回 {status, data}（data 是解析后的信封 data 节点） */
async function post(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  proxy: string,
): Promise<{ status: number; data: any; raw: any }> {
  const resp = await fetchVia(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }, proxy);
  const text = await resp.text();
  let raw: any = null;
  try { raw = JSON.parse(text); } catch { /* 非 JSON */ }
  // 信封 {code,msg,data}；code != 0 = 业务错误
  const code = typeof raw?.code === "number" ? raw.code : null;
  const data = raw?.data ?? raw;
  if (!resp.ok) {
    const snippet = (raw?.msg ?? raw?.message ?? text ?? "").toString().slice(0, 200);
    throw new Error(`上游 ${resp.status}${snippet ? `：${snippet}` : ""}`);
  }
  if (code !== null && code !== 0) {
    const snippet = (raw?.msg ?? "").toString().slice(0, 200);
    throw new Error(`业务错误 code=${code}${snippet ? `：${snippet}` : ""}`);
  }
  return { status: resp.status, data, raw };
}

/** 发 GET */
async function get(
  url: string,
  headers: Record<string, string>,
  proxy: string,
): Promise<{ status: number; data: any; raw: any }> {
  const resp = await fetchVia(url, { method: "GET", headers }, proxy);
  const text = await resp.text();
  let raw: any = null;
  try { raw = JSON.parse(text); } catch { /* 非 JSON */ }
  const code = typeof raw?.code === "number" ? raw.code : null;
  const data = raw?.data ?? raw;
  if (!resp.ok) {
    const snippet = (raw?.msg ?? raw?.message ?? text ?? "").toString().slice(0, 200);
    throw new Error(`上游 ${resp.status}${snippet ? `：${snippet}` : ""}`);
  }
  if (code !== null && code !== 0) {
    const snippet = (raw?.msg ?? "").toString().slice(0, 200);
    throw new Error(`业务错误 code=${code}${snippet ? `：${snippet}` : ""}`);
  }
  return { status: resp.status, data, raw };
}

/** 官方余额/额度（get-user-resource） */
export async function buddyResource(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await post(`${base}${PATH_RESOURCE}`, {}, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 每日签到领额度 */
export async function buddyCheckin(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await post(`${base}${PATH_CHECKIN}`, {}, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 新手礼包（每号一次） */
export async function buddyClaimGift(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await post(`${base}${PATH_CLAIM_GIFT}`, {}, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 签到活动状态 */
export async function buddyCheckinStatus(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await post(`${base}${PATH_CHECKIN_ACTIVITY}`, {}, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 任务列表（默认口径 + 小程序口径合并去重） */
export async function buddyTasks(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  const proxy = instance.proxy ?? "";
  const byCode = new Map<string, any>();
  let lastErr = "";
  // 默认口径
  try {
    const r = await get(`${base}${PATH_TASKS}`, buddyHeaders(token), proxy);
    for (const t of toArray(r.data?.tasks ?? r.data)) byCode.set(String(t.task_code ?? t.code ?? ""), { ...t, mp: false });
  } catch (e) { lastErr = String(e).slice(0, 200); }
  // 小程序口径（超集）
  try {
    const r = await get(
      `${base}${PATH_TASKS}`,
      buddyHeaders(token, { "X-Client-Platform": "miniprogram" }),
      proxy,
    );
    for (const t of toArray(r.data?.tasks ?? r.data)) {
      const code = String(t.task_code ?? t.code ?? "");
      const prev = byCode.get(code);
      byCode.set(code, prev ? { ...prev, ...t, mp: true } : { ...t, mp: true });
    }
  } catch (e) { if (!lastErr) lastErr = String(e).slice(0, 200); }
  const tasks = [...byCode.values()];
  if (!tasks.length && lastErr) return { ok: false, error: lastErr };
  return { ok: true, tasks, count: tasks.length };
}

function toArray(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (v && typeof v === "object") {
    for (const k of ["tasks", "list", "items"]) if (Array.isArray(v[k])) return v[k];
  }
  return [];
}

/**
 * 领奖：默认任务走 **Web 域** https://www.workbuddy.cn/activity/growth/tasks/<code>/claim（无 /v2）；
 * 小程序任务先走 chat 域 + mp 头，400 时降级 Web 域。
 * claim 幂等，重复领返回 already_claimed。
 */
export async function buddyTaskClaim(
  instance: InstanceConfig,
  taskCode: string,
  isMp: boolean,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  if (!taskCode) return { ok: false, error: "缺少 task_code" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  const proxy = instance.proxy ?? "";
  const path = `/activity/growth/tasks/${encodeURIComponent(taskCode)}/claim`;
  const webHeaders = buddyHeaders(token);
  let lastErr = "";
  if (isMp) {
    try {
      const r = await post(
        `${base}${path}`,
        {},
        buddyHeaders(token, { "X-Client-Platform": "miniprogram" }),
        proxy,
      );
      return { ok: true, data: r.data, raw: r.raw, via: "chat-mp" };
    } catch (e) { lastErr = String(e).slice(0, 200); }
  }
  try {
    const r = await post(`${WEB_BASE}${path}`, {}, webHeaders, proxy);
    return { ok: true, data: r.data, raw: r.raw, via: "web" };
  } catch (e) {
    lastErr = String(e).slice(0, 200);
    return { ok: false, error: lastErr };
  }
}

/** 连登状态（连签天数 + 补签卡 + 兑换状态，一响应三用途） */
export async function buddyStreak(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await get(`${base}${PATH_STREAK}`, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 抽奖次数余额 */
export async function buddyLotteryChances(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await get(`${base}${PATH_LOTTERY_CHANCES}`, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 抽奖一次 */
export async function buddyLotteryDraw(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<BuddyResult> {
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const realm = buddyRealmOf(instance, cfgRealm);
  const base = baseOf(realm);
  try {
    const r = await post(`${base}${PATH_LOTTERY_DRAW}`, {}, buddyHeaders(token), instance.proxy ?? "");
    return { ok: true, data: r.data, raw: r.raw };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}
