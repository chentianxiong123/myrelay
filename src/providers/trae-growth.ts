import { fetchVia } from "../net.ts";
import type { InstanceConfig } from "../config.ts";

/**
 * Trae 成长中心 —— 每日签到领积分 + 权益/额度查询。
 *
 * 协议参考实现：shuishuipingan/trae2api-hub 的 trae_client.py（照抄实测口径）：
 *   - 签到状态  POST <ug>/trae/api/v2/ug/checkin_credits/status  body {"req_source":1|2}
 *   - 领取签到  POST <ug>/trae/api/v2/ug/checkin_credits/claim    同 body
 *   - 权益用量  POST <pay>/trae/api/v2/pay/ide_user_ent_usage
 *   - 支付状态  POST <pay>/trae/api/v1/pay/ide_user_pay_status
 *
 * 主机区分（实测，别搞混）：
 *   - core 数据面 /api/ide/v1/N  → trae-api-cn.mchost.guru（cn）/ core-normal.traeapi.us（intl）
 *   - ug 签到活动 /trae/api/v2/ug/N → **api.trae.cn**（cn，签到只在这里注册）
 *   - pay 权益 /trae/api/vN/pay/N  → api.trae.com.cn（cn）/ grow-normal.traeapi.us（intl）
 *
 * 鉴权与 chat 完全一致：x-ide-token + Authorization: Cloud-IDE-JWT <token>（cn）
 * 或 Bearer <token>（intl），加设备头。
 */

const APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8";
const PLUGIN_CHANNEL = "icube-ai";
const IDE_VERSION_CODE = "20260212";

const PATH_CHECKIN_STATUS = "/trae/api/v2/ug/checkin_credits/status";
const PATH_CHECKIN_CLAIM = "/trae/api/v2/ug/checkin_credits/claim";
const PATH_ENT_USAGE_V2 = "/trae/api/v2/pay/ide_user_ent_usage";
const PATH_ENT_USAGE_V1 = "/trae/api/v1/pay/ide_user_ent_usage";
const PATH_PAY_STATUS = "/trae/api/v1/pay/ide_user_pay_status";

const HOSTS = {
  cn: {
    core: "https://trae-api-cn.mchost.guru",
    ug: "https://api.trae.cn",
    pay: "https://api.trae.com.cn",
    ua: "Trae CN/3.4.3",
  },
  intl: {
    core: "https://core-normal.traeapi.us",
    ug: "https://grow-normal.traeapi.us",
    pay: "https://grow-normal.traeapi.us",
    ua: "Trae/3.6.2",
  },
} as const;

export type TraeRealm = "cn" | "intl";

export interface TraeGrowthResult {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

/** 鉴权头 + 设备指纹（与 chat 同一套，Trae 不需要 COSY 签名） */
export function traeAuthHeaders(token: string, realm: TraeRealm, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-App-Id": APP_ID,
    "x-plugin-channel": PLUGIN_CHANNEL,
    "x-ide-version-code": IDE_VERSION_CODE,
    "x-ide-token": token,
    Authorization: (realm === "intl" ? "Bearer " : "Cloud-IDE-JWT ") + token,
    "User-Agent": HOSTS[realm].ua,
    // 设备头：稳定派生，保证同一账号长期同一台"虚拟物理机"
    "X-Device-Id": deviceId(token),
    "X-Machine-Id": machineId(token),
    "X-Request-Id": requestId(),
    ...(extra ?? {}),
  };
  return h;
}

function hex(sha: string): string {
  return sha;
}
function deviceId(token: string): string {
  // 稳定派生：同 token 恒定同设备（不存盘，重启后也不变）
  let h = 0;
  for (let i = 0; i < token.length; i++) h = (h * 31 + token.charCodeAt(i)) >>> 0;
  const a = hex(h.toString(16).padStart(8, "0"));
  const b = hex(((h * 2654435761) >>> 0).toString(16).padStart(8, "0"));
  return `${a}-${b}-4${b.slice(1)}-8${a.slice(1)}-${b}${a}`.slice(0, 36);
}
function machineId(token: string): string {
  let h = 5381;
  for (let i = 0; i < token.length; i++) h = ((h * 33) ^ token.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, "0");
}
function requestId(): string {
  const u = crypto.randomUUID().replace(/-/g, "");
  return `${u.slice(0, 8)}-${u.slice(8, 12)}-4${u.slice(13, 16)}-8${u.slice(17, 20)}-${u.slice(20, 32)}`;
}

export function traeRealmOf(instance: InstanceConfig, cfgRealm?: string): TraeRealm {
  if (instance.realm === "intl") return "intl";
  if (cfgRealm === "intl") return "intl";
  return "cn";
}

/** 发一个 JSON POST，返回解析后的对象；失败抛错（消息含上游片段，便于面板显示） */
async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  proxy: string,
): Promise<any> {
  const resp = await fetchVia(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }, proxy);
  const text = await resp.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!resp.ok) {
    const snippet = (data?.message ?? data?.error ?? text ?? "").toString().slice(0, 200);
    throw new Error(`上游 ${resp.status}${snippet ? `：${snippet}` : ""}`);
  }
  return data ?? {};
}

/** 每日签到状态（仅国内版真实可用；国际版上游 404，如实报错） */
export async function traeCheckinStatus(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<TraeGrowthResult> {
  const realm = traeRealmOf(instance, cfgRealm);
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const hosts = HOSTS[realm];
  const body = { req_source: realm === "intl" ? 2 : 1 };
  try {
    const data = await postJson(
      `${hosts.ug}${PATH_CHECKIN_STATUS}`,
      body,
      traeAuthHeaders(token, realm),
      instance.proxy ?? "",
    );
    return {
      ok: true,
      checked_in: data?.checked_in === true || data?.did_checked_in === true,
      enabled: data?.enable !== false,
      credits: data?.credits ?? data?.extra_credits ?? null,
      extra_credits: data?.extra_credits ?? null,
      message: data?.message ?? "",
      raw: data,
    };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 领取每日签到积分 */
export async function traeCheckinClaim(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<TraeGrowthResult> {
  const realm = traeRealmOf(instance, cfgRealm);
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const hosts = HOSTS[realm];
  const body = { req_source: realm === "intl" ? 2 : 1 };
  try {
    const data = await postJson(
      `${hosts.ug}${PATH_CHECKIN_CLAIM}`,
      body,
      traeAuthHeaders(token, realm),
      instance.proxy ?? "",
    );
    return {
      ok: true,
      credits: data?.credits ?? data?.extra_credits ?? null,
      already: data?.code === 4004 || data?.already === true,
      checked_in: data?.checked_in === true || data?.did_checked_in === true,
      message: data?.message ?? "",
      raw: data,
    };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}

/** 权益/额度查询（v2 优先，回退 v1） */
export async function traeEntitlement(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<TraeGrowthResult> {
  const realm = traeRealmOf(instance, cfgRealm);
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const hosts = HOSTS[realm];
  const paths = [PATH_ENT_USAGE_V2, PATH_ENT_USAGE_V1];
  let lastErr = "";
  for (const p of paths) {
    try {
      const data = await postJson(
        `${hosts.pay}${p}`,
        {},
        traeAuthHeaders(token, realm),
        instance.proxy ?? "",
      );
      return { ok: true, source: p, raw: data };
    } catch (e) {
      lastErr = String(e).slice(0, 200);
    }
  }
  return { ok: false, error: lastErr };
}

/** 支付/套餐状态 */
export async function traePayStatus(
  instance: InstanceConfig,
  cfgRealm?: string,
): Promise<TraeGrowthResult> {
  const realm = traeRealmOf(instance, cfgRealm);
  const token = (instance.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（access token）" };
  const hosts = HOSTS[realm];
  try {
    const data = await postJson(
      `${hosts.pay}${PATH_PAY_STATUS}`,
      {},
      traeAuthHeaders(token, realm),
      instance.proxy ?? "",
    );
    return { ok: true, raw: data };
  } catch (e) {
    return { ok: false, error: String(e).slice(0, 200) };
  }
}
