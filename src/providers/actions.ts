/**
 * 供应商「特殊字段动作」注册表 —— 前端通用渲染的按钮背后，
 * 由这里按 `template.action` 分发到具体实现。
 *
 * 一个 action 签名：`(body) => Promise<{ ok: true; result: any } | { ok: false; error: string }>`
 * 前端把 draft 里 `uses` 列出的字段作为 body 发来，成功时把
 * `result` 里与 targetField 同名的值写回实例表单。
 */

import { loadConfig } from "../config.ts";
import type { InstanceConfig } from "../config.ts";
import {
  traeCheckinStatus, traeCheckinClaim, traeEntitlement, traePayStatus,
} from "./trae-growth.ts";
import {
  buddyResource, buddyCheckin, buddyClaimGift, buddyCheckinStatus,
  buddyTasks, buddyTaskClaim, buddyStreak, buddyLotteryChances, buddyLotteryDraw,
} from "./buddy-growth.ts";
import { oauthActions } from "./oauth-actions.ts";
import {
  qoderGrowth, qoderUserinfo, qoderPlan, qoderQuota, qoderCampaigns,
  qoderCheckinStatus, qoderCheckin, qoderClaim, qoderVerifyClaim,
  qoderCreditsSummary, qoderCreditsHeatmap, qoderProEligibility, qoderProClaim,
} from "./qoder-growth.ts";

export type ProviderAction = (
  body: Record<string, any>,
) => Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }>;

export const providerActions: Record<string, Record<string, ProviderAction>> = {
  dumate: { exchange: dumateExchange },
  qoder: {
    growth: qoderActionGrowth,
    userinfo: qoderActionUserinfo,
    plan: qoderActionPlan,
    quota: qoderActionQuota,
    campaigns: qoderActionCampaigns,
    checkin_status: qoderActionCheckinStatus,
    checkin: qoderActionCheckin,
    claim: qoderActionClaim,
    verify_claim: qoderActionVerifyClaim,
    credits_summary: qoderActionCreditsSummary,
    credits_heatmap: qoderActionCreditsHeatmap,
    pro_eligibility: qoderActionProEligibility,
    pro_claim: qoderActionProClaim,
  },
  trae: {
    growth: traeActionGrowth,
    checkin_status: traeActionCheckinStatus,
    checkin_claim: traeActionCheckinClaim,
    entitlement: traeActionEntitlement,
    pay_status: traeActionPayStatus,
  },
  codebuddy: {
    growth: buddyActionGrowth,
    resource: buddyActionResource,
    checkin: buddyActionCheckin,
    checkin_status: buddyActionCheckinStatus,
    claim_gift: buddyActionClaimGift,
    tasks: buddyActionTasks,
    task_claim: buddyActionTaskClaim,
    streak: buddyActionStreak,
    lottery_chances: buddyActionLotteryChances,
    lottery_draw: buddyActionLotteryDraw,
  },
};

// OAuth 登录动作放在最后合并（避免被同名模板定义覆盖）
for (const [tpl, acts] of Object.entries(oauthActions)) {
  providerActions[tpl] = { ...(providerActions[tpl] ?? {}), ...acts };
}

export async function runProviderAction(
  template: string,
  action: string,
  body: Record<string, any>,
): Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }> {
  const t = providerActions[template];
  if (!t?.[action]) return { ok: false, error: `未知动作：${template}.${action}` };
  return t[action](body);
}

/**
 * DuMate 换票：百度网页 cookie（含 BDUSS）→ 36 位 app token。
 *
 * 协议参考 wearetheone777/dumate2api（src/web-pool.js:204-215）：
 *   GET {host}/api/dumate/app/token/get   （Cookie: <cookie>）
 *   → { result: { token, expired_at } }
 * 401 = cookie 已失效；只有「域名本身不通」才换下一个候选域，
 * 凭证/参数/限流问题一律不换（避免同一份 Cookie 跨环境重放）。
 */
async function dumateExchange(body: Record<string, any>): Promise<{ ok: true; result: Record<string, any> } | { ok: false; error: string }> {
  const cookie = String(body.cookie ?? body.cookieHeader ?? "").trim();
  if (!cookie) return { ok: false, error: "需要先填百度网页 Cookie（含 BDUSS），实测缺它一律 401" };

  const hosts = ["https://www.dumate.cn", "https://console.bce.baidu.com"];
  for (const host of hosts) {
    try {
      const resp = await fetch(`${host}/api/dumate/app/token/get`, {
        method: "GET",
        headers: { cookie },
      });
      const text = await resp.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch { /* 被墙/跳登录页的非 JSON 响应 → 当域不通 */ }

      if (resp.status === 200 && data?.result?.token) {
        return { ok: true, result: { token: String(data.result.token), expired_at: String(data.result.expired_at ?? "") } };
      }
      if (resp.status === 401) return { ok: false, error: "Cookie 已失效（401），请重新登录后复制新的" };
      if (resp.status === 403) return { ok: false, error: "Cookie 被拒（403），确认是否含 BDUSS" };
      // 400/404/429/3xx：换域也不会变好，停止
      return { ok: false, error: `token/get 返回 ${resp.status}，换域无济于事，请检查 cookie` };
    } catch {
      // 网络错误（status 0 / 连接失败）→ 换下一个候选域
    }
  }
  return { ok: false, error: "所有候选域都无法换取 token，检查 cookie 与网络" };
}
/* ────────────────────────────────────────────────────────────────────────────
 * 成长中心动作（签到 / 积分 / 额度 / 任务领奖）
 *
 * 动作需要「一个具体实例」的凭据（access token），所以 body 里带 instanceId；
 * 没带时退化为「取该模板第一个启用的实例」。
 * ──────────────────────────────────────────────────────────────────────────── */

/** 按 instanceId（可选）+ template 找实例；找不到就抛错（调用方转成 error） */
function resolveInstance(template: string, body: Record<string, any>): InstanceConfig {
  const cfg = loadConfig();
  const wantedId = String(body.instanceId ?? body.id ?? "").trim();
  const pool = (cfg.instances ?? []).filter(i => i.template === template);
  if (!pool.length) throw new Error(`没有 ${template} 实例，先在面板添加并填 access token`);
  if (wantedId) {
    const hit = pool.find(i => i.id === wantedId);
    if (!hit) throw new Error(`找不到实例 ${wantedId}（模板 ${template}）`);
    return hit;
  }
  const enabled = pool.find(i => i.enabled);
  return enabled ?? pool[0];
}

/* ── Trae ─────────────────────────────────────────────────────────────────── */

async function traeActionCheckinStatus(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("trae", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await traeCheckinStatus(inst, cfg.templates?.trae?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function traeActionCheckinClaim(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("trae", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await traeCheckinClaim(inst, cfg.templates?.trae?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function traeActionEntitlement(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("trae", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await traeEntitlement(inst, cfg.templates?.trae?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function traeActionPayStatus(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("trae", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await traePayStatus(inst, cfg.templates?.trae?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

/* ── CodeBuddy / WorkBuddy ───────────────────────────────────────────────── */

async function buddyActionResource(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyResource(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionCheckin(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyCheckin(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionCheckinStatus(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyCheckinStatus(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionClaimGift(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyClaimGift(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionTasks(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyTasks(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionTaskClaim(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const code = String(body.taskCode ?? body.task_code ?? "").trim();
  const cfg = loadConfig();
  const r = await buddyTaskClaim(inst, code, body.mp === true || body.isMp === true, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionStreak(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyStreak(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionLotteryChances(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyLotteryChances(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

async function buddyActionLotteryDraw(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const r = await buddyLotteryDraw(inst, cfg.templates?.codebuddy?.realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}

/* ── 成长中心聚合面板：一次拉全部状态（面板渲染用） ─────────────────────── */

/** Trae 成长中心聚合：签到状态 + 权益 + 支付状态（各接口独立失败，不互相牵连） */
async function traeActionGrowth(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("trae", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const cfg = loadConfig();
  const realm = cfg.templates?.trae?.realm;
  const [status, ent, pay] = await Promise.all([
    traeCheckinStatus(inst, realm),
    traeEntitlement(inst, realm),
    traePayStatus(inst, realm),
  ]);
  return {
    ok: true,
    result: {
      instanceId: inst.id,
      template: "trae",
      realm: realm ?? "cn",
      checkin: status,
      entitlement: ent,
      pay_status: pay,
    },
  };
}

/** CodeBuddy 成长中心聚合：额度 + 签到状态 + 连登 + 任务 + 抽奖次数 */
async function buddyActionGrowth(body: Record<string, any>) {
  let inst: InstanceConfig;
  try { inst = resolveInstance("codebuddy", body); } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
  const [resource, checkin, streak, tasks, chances] = await Promise.all([
    buddyResource(inst),
    buddyCheckinStatus(inst),
    buddyStreak(inst),
    buddyTasks(inst),
    buddyLotteryChances(inst),
  ]);
  return {
    ok: true,
    result: {
      instanceId: inst.id,
      template: "codebuddy",
      resource,
      checkin,
      streak,
      tasks,
      lottery_chances: chances,
    },
  };
}

/* ── Qoder 成长中心 ──────────────────────────────────────────────────────── */

async function qoderInst(body: Record<string, any>) {
  const cfg = loadConfig();
  const wantedId = String(body.instanceId ?? body.id ?? "").trim();
  const pool = (cfg.instances ?? []).filter(i => i.template === "qoder");
  if (!pool.length) throw new Error("没有 qoder 实例，先在面板添加");
  const inst = wantedId ? pool.find(i => i.id === wantedId) : (pool.find(i => i.enabled) ?? pool[0]);
  if (!inst) throw new Error(wantedId ? `找不到实例 ${wantedId}` : "没有可用的 qoder 实例");
  return { inst, realm: cfg.templates?.qoder?.realm };
}

async function qoderActionGrowth(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderGrowth(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionUserinfo(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderUserinfo(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionPlan(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderPlan(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionQuota(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderQuota(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionCampaigns(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderCampaigns(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionCheckinStatus(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderCheckinStatus(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionCheckin(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderCheckin(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionClaim(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const cid = String(body.campaignId ?? body.campaign_id ?? "").trim();
  const r = await qoderClaim(inst, cid, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionVerifyClaim(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const cid = String(body.campaignId ?? body.campaign_id ?? "").trim();
  const r = await qoderVerifyClaim(inst, cid, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionCreditsSummary(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderCreditsSummary(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionCreditsHeatmap(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderCreditsHeatmap(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionProEligibility(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderProEligibility(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
async function qoderActionProClaim(body: Record<string, any>) {
  const { inst, realm } = await qoderInst(body);
  const r = await qoderProClaim(inst, realm);
  return r.ok ? { ok: true, result: r as Record<string, any> } : { ok: false, error: r.error ?? "未知错误" };
}
