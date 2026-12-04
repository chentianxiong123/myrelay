import { fetchVia } from "../net.ts";
import type { InstanceConfig } from "../config.ts";

/**
 * Qoder 成长中心 —— 签到领积分 + 额度查询 + 套餐 + Pro 福利包。
 *
 * 协议参考实现：wearetheone777/dumate2api 的 src/qoder/{constants,session}.js（照抄实测口径）。
 *
 * 鉴权：Authorization: Bearer <dt-token>；签到类接口额外带 `cosy-clienttype: 10`
 * （普通接口是 5）。这些端点**不需要 COSY 签名**（纯 bearer）。
 *
 * 端点（cn / global 两套，账号不通用）：
 *   用户信息  GET  /api/v1/userinfo
 *   套餐      GET  /api/v2/user/plan
 *   额度      GET  /api/v2/quota/usage
 *   活动列表  GET  /sash/api/v1/me/campaigns              （只读；签到状态从这里判定）
 *   领取      POST /sash/api/v1/me/campaigns/{id}/claim
 *   核验      GET  /sash/api/v1/me/campaigns/{id}/reward    （只读，核验这批发给了谁）
 *   积分汇总  GET  /sash/api/v1/ai-conversations/credits-summary
 *   热力图    GET  /sash/api/v1/ai-conversations/credits-heatmap
 *   Pro 资格  GET  /sash/api/v1/me/pro-upgrade/eligibility
 *   Pro 领取  POST /sash/api/v1/me/pro-upgrade/claim
 *
 * **额度语义（界面不能相加）**：
 *   userQuota   订阅套餐内额度（Free 套餐恒为 0）
 *   addOnQuota  签到/赠送的积分 —— **这才是免费用户实际能用的**
 *   orgResourcePackage 团队共享池（cap=-1 表示不限量，不是 0）
 *
 * **重要**：新账号两个额度都是 0，此时聊天请求会**挂起不返回**（不报错也不超时），
 * 必须先签到领积分。
 */

const ENDPOINTS = {
  cn: {
    userinfo: "https://openapi.qoder.com.cn/api/v1/userinfo",
    plan: "https://openapi.qoder.com.cn/api/v2/user/plan",
    quota: "https://openapi.qoder.com.cn/api/v2/quota/usage",
    campaigns: "https://openapi.qoder.com.cn/sash/api/v1/me/campaigns",
    creditsSummary: "https://openapi.qoder.com.cn/sash/api/v1/ai-conversations/credits-summary",
    creditsHeatmap: "https://openapi.qoder.com.cn/sash/api/v1/ai-conversations/credits-heatmap",
    proEligibility: "https://openapi.qoder.com.cn/sash/api/v1/me/pro-upgrade/eligibility",
    proClaim: "https://openapi.qoder.com.cn/sash/api/v1/me/pro-upgrade/claim",
  },
  global: {
    userinfo: "https://openapi.qoder.sh/api/v1/userinfo",
    plan: "https://openapi.qoder.sh/api/v2/user/plan",
    quota: "https://openapi.qoder.sh/api/v2/quota/usage",
    campaigns: "https://openapi.qoder.sh/sash/api/v1/me/campaigns",
    creditsSummary: "https://openapi.qoder.sh/sash/api/v1/ai-conversations/credits-summary",
    creditsHeatmap: "https://openapi.qoder.sh/sash/api/v1/ai-conversations/credits-heatmap",
    proEligibility: "https://openapi.qoder.sh/sash/api/v1/me/pro-upgrade/eligibility",
    proClaim: "https://openapi.qoder.sh/sash/api/v1/me/pro-upgrade/claim",
  },
} as const;

/** 签到类接口的 clienttype（普通请求是 5） */
const CHECKIN_CLIENT_TYPE = "10";
const NORMAL_CLIENT_TYPE = "5";

export type QoderRealm = "cn" | "global";

export interface QoderResult {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

export function qoderRealmOf(instance: InstanceConfig, cfgRealm?: string): QoderRealm {
  const raw = String(instance.realm ?? cfgRealm ?? "cn").trim();
  return raw === "global" || raw === "intl" ? "global" : "cn";
}

function endpointsOf(realm: QoderRealm) {
  return ENDPOINTS[realm];
}

function bearer(token: string, clientType: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    "cosy-clienttype": clientType,
  };
}

async function req(
  url: string,
  method: "GET" | "POST",
  token: string,
  clientType: string,
  proxy: string,
): Promise<{ status: number; data: any; raw: string }> {
  const resp = await fetchVia(url, {
    method,
    headers: bearer(token, clientType),
    ...(method === "POST" ? { body: "{}" } : {}),
  }, proxy);
  const raw = await resp.text();
  let data: any = null;
  try { data = JSON.parse(raw); } catch { /* 非 JSON */ }
  return { status: resp.status, data, raw };
}

function num(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 用户信息 */
export async function qoderUserinfo(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.userinfo, "GET", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return {
    ok: true,
    uid: r.data.id ?? r.data.uid ?? "",
    nickname: r.data.nickname ?? r.data.name ?? "",
    email: r.data.email ?? "",
    userType: r.data.user_type ?? "",
    organizationId: r.data.organization_id ?? "",
    organizationName: r.data.organization_name ?? "",
    raw: r.data,
  };
}

/** 套餐 */
export async function qoderPlan(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.plan, "GET", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return { ok: true, raw: r.data };
}

/** 额度（三块语义不同，别相加） */
export async function qoderQuota(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.quota, "GET", token, CHECKIN_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  const bucket = (o: any) => {
    if (!o || typeof o !== "object") return null;
    return {
      total: num(o.total), used: num(o.used), remaining: num(o.remaining),
      percentage: num(o.percentage), unit: o.unit || "credits",
    };
  };
  const org = r.data.orgResourcePackage && typeof r.data.orgResourcePackage === "object"
    ? {
      used: num(r.data.orgResourcePackage.used),
      remaining: num(r.data.orgResourcePackage.remaining),
      cap: num(r.data.orgResourcePackage.cap),
      unlimited: num(r.data.orgResourcePackage.cap) < 0,
      available: r.data.orgResourcePackage.available === true,
    }
    : null;
  return {
    ok: true,
    userQuota: bucket(r.data.userQuota ?? r.data.userResourcePackage),
    addOnQuota: bucket(r.data.addOnQuota ?? r.data.addOnResourcePackage),
    orgResourcePackage: org,
    isQuotaExceeded: r.data.isQuotaExceeded === true,
    raw: r.data,
  };
}

/** 活动列表（只读） */
export async function qoderCampaigns(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.campaigns, "GET", token, CHECKIN_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return {
    ok: true,
    claimable: r.data.claimable === true,
    campaigns: Array.isArray(r.data.campaigns) ? r.data.campaigns : [],
    raw: r.data,
  };
}

/** 签到状态（只读判定，不领取） */
export async function qoderCheckinStatus(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const list = await qoderCampaigns(inst, cfgRealm);
  if (!list.ok) return { ok: false, error: list.error };
  const camps = list.campaigns as any[];
  if (!camps.length) {
    return { ok: true, checkedIn: null, nextAt: null, note: "没有活动，查不出签到状态（不猜成已签）", campaigns: [] };
  }
  const daily = camps.find(c => c.claimStatus === "CLAIMABLE" || c.claimStatus === "CLAIMED")
    ?? camps[0];
  const checkedIn = daily?.claimStatus === "CLAIMED";
  const endAt = daily?.endAt ? Number(daily.endAt) : null;
  return {
    ok: true,
    checkedIn,
    claimable: daily?.claimStatus === "CLAIMABLE",
    campaignId: daily?.campaignId ?? daily?.id ?? "",
    nextAt: endAt ? new Date(endAt * 1000).toISOString() : null,
    campaigns: camps,
  };
}

/** 领取一个活动（幂等：已领的 claimStatus 不是 CLAIMABLE，重复领不会重复发） */
export async function qoderClaim(
  inst: InstanceConfig,
  campaignId: string,
  cfgRealm?: string,
): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  if (!campaignId) return { ok: false, error: "缺少 campaignId" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const url = `${ep.campaigns}/${encodeURIComponent(campaignId)}/claim`;
  const r = await req(url, "POST", token, CHECKIN_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) {
    const blob = `${r.raw} ${r.data?.message ?? r.data?.code ?? ""}`;
    const samePerson = /SAME_PERSON/i.test(blob);
    return {
      ok: false,
      error: `HTTP ${r.status}`,
      samePerson,
      status: samePerson ? "BLOCKED" : "",
      note: samePerson ? "额度被同一个人的另一个号领走了（换个号轮转）" : undefined,
    };
  }
  const d = r.data;
  const validity = d.benefit?.validity ?? {};
  return {
    ok: true,
    status: d.status ?? "",
    benefit: d.benefit ?? null,
    replayed: d.replayed === true,
    grantId: d.grantId ?? d.benefit?.grantId ?? "",
    campaignKey: d.campaignKey ?? d.benefit?.campaignKey ?? "",
    grantedAt: d.grantedAt ?? "",
    validityMode: validity.mode ?? "",
    validityDays: typeof validity.days === "number" ? validity.days : null,
    amount: typeof d.benefit?.amount === "number" ? d.benefit.amount : null,
    modelScope: d.benefit?.modelScope ?? null,
  };
}

/** 签到一次：查列表 → 领所有 CLAIMABLE 的 → 报实际到账差值 */
export async function qoderCheckin(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const before = await qoderQuota(inst, cfgRealm);
  const list = await qoderCampaigns(inst, cfgRealm);
  if (!list.ok) return { ok: false, error: list.error };
  const camps = list.campaigns as any[];
  const claimable = camps.filter(c => c.claimStatus === "CLAIMABLE");
  if (!claimable.length) {
    return {
      ok: true,
      claimed: 0,
      note: "没有可领的活动（今天可能已签，或活动已下线）",
      campaigns: camps,
    };
  }
  const details: any[] = [];
  let claimed = 0;
  for (const c of claimable) {
    const cid = c.campaignId ?? c.id ?? "";
    const r = await qoderClaim(inst, cid, cfgRealm);
    details.push({ campaignId: cid, ...r });
    if (r.ok) claimed++;
  }
  const after = await qoderQuota(inst, cfgRealm);
  const beforeAdd = num((before.addOnQuota as any)?.remaining);
  const afterAdd = num((after.addOnQuota as any)?.remaining);
  return {
    ok: true,
    claimed,
    details,
    quotaDelta: afterAdd - beforeAdd,
    note: claimed
      ? `领了 ${claimed} 个活动，积分余额 ${beforeAdd} → ${afterAdd}`
      : "活动都没领成功（可能被判同人）",
    campaigns: camps,
  };
}

/** 核验某个活动发给了谁（只读） */
export async function qoderVerifyClaim(
  inst: InstanceConfig,
  campaignId: string,
  cfgRealm?: string,
): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  if (!campaignId) return { ok: false, error: "缺少 campaignId" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const url = `${ep.campaigns}/${encodeURIComponent(campaignId)}/reward`;
  const r = await req(url, "GET", token, CHECKIN_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status === 404 || r.status === 405) {
    return { ok: false, unsupported: true, error: `核验端点不可用（HTTP ${r.status}）` };
  }
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  const d = r.data;
  const reward = d.reward && typeof d.reward === "object" ? d.reward : d;
  const blob = [d.code, d.subCode, d.errorCode, reward.code, d.message, d.reason]
    .filter(Boolean).map(String).join(" ");
  return {
    ok: true,
    status: String(reward.status ?? d.status ?? reward.claimStatus ?? "").trim(),
    grantId: String(reward.grantId ?? d.grantId ?? reward.benefit?.grantId ?? "").trim(),
    samePerson: /SAME_PERSON/i.test(blob) || /同一(个)?(人|用户)|同人|already claimed by the same/i.test(blob),
    campaignId,
  };
}

/** 积分汇总（真实消耗口径） */
export async function qoderCreditsSummary(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.creditsSummary, "GET", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return { ok: true, raw: r.data };
}

/** 积分热力图 */
export async function qoderCreditsHeatmap(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.creditsHeatmap, "GET", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return { ok: true, raw: r.data };
}

/** Pro 升级福利包资格（+1800，一次性） */
export async function qoderProEligibility(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.proEligibility, "GET", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  // 端点不存在（404/403/410）= 活动已下线，按「不可领取」处理，不当错误
  if (r.status === 404 || r.status === 403 || r.status === 410) {
    return { ok: true, eligible: false, offline: true, note: "Pro 福利包活动已下线（端点不存在）" };
  }
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return { ok: true, eligible: r.data.eligible === true || r.data.claimable === true, raw: r.data };
}

/** 领取 Pro 福利包 */
export async function qoderProClaim(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const token = (inst.apiKey ?? "").trim();
  if (!token) return { ok: false, error: "实例缺少 apiKey（先浏览器登录）" };
  const ep = endpointsOf(qoderRealmOf(inst, cfgRealm));
  const r = await req(ep.proClaim, "POST", token, NORMAL_CLIENT_TYPE, inst.proxy ?? "");
  if (r.status === 409) return { ok: false, already: true, error: "已领过（409）" };
  if (r.status === 404 || r.status === 403 || r.status === 410) {
    return { ok: false, offline: true, error: "Pro 福利包活动已下线" };
  }
  if (r.status !== 200 || !r.data) return { ok: false, error: `HTTP ${r.status}` };
  return { ok: true, raw: r.data };
}

/** 成长中心聚合 */
export async function qoderGrowth(inst: InstanceConfig, cfgRealm?: string): Promise<QoderResult> {
  const realm = qoderRealmOf(inst, cfgRealm);
  const [userinfo, quota, campaigns, plan] = await Promise.all([
    qoderUserinfo(inst, realm),
    qoderQuota(inst, realm),
    qoderCampaigns(inst, realm),
    qoderPlan(inst, realm),
  ]);
  const camps = (campaigns.campaigns as any[]) ?? [];
  const daily = camps.find(c => c.claimStatus === "CLAIMABLE" || c.claimStatus === "CLAIMED");
  return {
    ok: true,
    realm,
    userinfo,
    quota,
    plan,
    campaigns,
    checkin: {
      checkedIn: daily?.claimStatus === "CLAIMED",
      claimable: daily?.claimStatus === "CLAIMABLE",
      campaignId: daily?.campaignId ?? daily?.id ?? "",
      nextAt: daily?.endAt ? new Date(Number(daily.endAt) * 1000).toISOString() : null,
    },
  };
}
