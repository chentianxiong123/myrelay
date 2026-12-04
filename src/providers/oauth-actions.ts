import { loadConfig } from "../config.ts";
import type { InstanceConfig } from "../config.ts";
import { startOAuth, pollOAuth, cancelOAuth, type OAuthPollResult } from "./oauth.ts";
import { oauthDef, codebuddyAuthStart, codebuddyAuthPoll } from "./oauth-defs.ts";

/**
 * OAuth 登录动作（免下载桌面端）—— 浏览器网页授权 → 直接把 token 写回实例。
 *
 * 三个动作组成一次登录：
 *   oauth_start  → 返回授权 URL + handle（nonce / state）
 *   oauth_poll   → 轮询取票；成功时把 token 写进实例的 apiKey（并持久化）
 *   oauth_cancel → 放弃这次登录
 *
 * 写回实例由「面板点一下登录」触发，登录成功后实例立刻可用（热重载生效）。
 */

/** CodeBuddy 的 state 流程（授权页动态下发），单独存 pending */
const codebuddyPending = new Map<string, { state: string; region: string; proxy: string; at: number }>();
const CB_TIMEOUT_MS = 5 * 60 * 1000;

function sweepCodebuddy() {
  const now = Date.now();
  for (const [k, v] of codebuddyPending) if (now - v.at > CB_TIMEOUT_MS) codebuddyPending.delete(k);
}

/** 找实例（同 provider/action 的通用逻辑） */
function findInstance(template: string, body: Record<string, any>): InstanceConfig {
  const cfg = loadConfig();
  const wantedId = String(body.instanceId ?? body.id ?? "").trim();
  const pool = (cfg.instances ?? []).filter(i => i.template === template);
  if (!pool.length) throw new Error(`没有 ${template} 实例，先在面板添加`);
  if (wantedId) {
    const hit = pool.find(i => i.id === wantedId);
    if (!hit) throw new Error(`找不到实例 ${wantedId}`);
    return hit;
  }
  return pool.find(i => i.enabled) ?? pool[0];
}

/** 实例区域（cn / intl / global） */
function regionOf(inst: InstanceConfig, template: string, body: Record<string, any>): string {
  const raw = String(body.region ?? inst.realm ?? loadConfig().templates?.[template]?.realm ?? "cn").trim();
  if (raw === "intl") return "intl";
  if (raw === "global") return "global";
  return "cn";
}

/** 把取到的 token 写进实例并持久化 config.json（热重载由调用方或 reloadRuntime 触发） */
async function writeTokenToInstance(
  instanceId: string,
  token: string,
  extra: Record<string, any> = {},
): Promise<void> {
  const { projectRoot } = await import("../config.ts");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const cfgPath = join(projectRoot(), "config.json");
  const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
  const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
  if (!inst) throw new Error(`找不到实例 ${instanceId}`);
  inst.apiKey = token;
  if (extra.refreshToken) inst.refreshToken = extra.refreshToken;
  if (extra.expiresAt) inst.expiresAt = extra.expiresAt;
  if (extra.region) inst.realm = extra.region;
  for (const [k, v] of Object.entries(extra.extra ?? {})) {
    if (v !== undefined && v !== null) inst[k] = v;
  }
  writeFileSync(cfgPath, JSON.stringify(raw, null, 2));
}

async function oauthStartAction(provider: string, body: Record<string, any>) {
  sweepCodebuddy();
  const inst = findInstance(provider, body);
  const region = regionOf(inst, provider, body);
  const proxy = inst.proxy ?? "";

  // CodeBuddy：授权页是 start 端点动态下发的（authUrl），单独处理
  if (provider === "codebuddy") {
    const r = await codebuddyAuthStart(region, proxy);
    if (!r.ok || !r.state || !r.authUrl) {
      return { ok: false, error: r.error ?? "获取授权地址失败" };
    }
    const handle = crypto.randomUUID();
    codebuddyPending.set(handle, { state: r.state, region, proxy, at: Date.now() });
    return {
      ok: true,
      result: {
        handle,
        url: r.authUrl,
        region,
        instanceId: inst.id,
        hint: "在浏览器里打开上面的地址并登录。完成后回到这里点「完成」取票。",
      },
    };
  }

  const def = oauthDef(provider, region);
  if (!def) return { ok: false, error: `不支持的 provider：${provider}` };
  if (!def.authorizeUrl) return { ok: false, error: `provider ${provider} 未配置授权地址` };
  const r = startOAuth(def, { region, proxy });
  if (!r.ok) return { ok: false, error: r.error ?? "发起登录失败" };
  return {
    ok: true,
    result: {
      handle: r.handle,
      url: r.url,
      hint: r.hint,
      region,
      instanceId: inst.id,
      expiresIn: r.expiresIn,
    },
  };
}

async function oauthPollAction(provider: string, body: Record<string, any>) {
  sweepCodebuddy();
  const handle = String(body.handle ?? "").trim();
  if (!handle) return { ok: false, error: "缺少 handle" };

  let r: OAuthPollResult;
  if (provider === "codebuddy") {
    const pend = codebuddyPending.get(handle);
    if (!pend) return { ok: false, error: "登录已失效或不存在，请重新发起" };
    const cr = await codebuddyAuthPoll(pend.region, pend.state, pend.proxy);
    if (cr.status === "pending") {
      return { ok: true, result: { status: "pending", hint: "还没完成授权，继续等…" } };
    }
    if (cr.status === "error") {
      codebuddyPending.delete(handle);
      return { ok: false, error: cr.error ?? "取票失败" };
    }
    codebuddyPending.delete(handle);
    r = {
      status: "ok",
      accessToken: cr.accessToken,
      refreshToken: cr.refreshToken,
      extra: { expiresIn: cr.expiresIn, region: pend.region },
    };
  } else {
    r = await pollOAuth(handle, { proxy: String(body.proxy ?? "") });
    if (r.status === "pending") {
      return { ok: true, result: { status: "pending", hint: r.hint ?? "还没完成授权，继续等…" } };
    }
    if (r.status === "error") {
      return { ok: false, error: r.error ?? "取票失败" };
    }
  }

  // 成功：写回实例
  const instanceId = String(body.instanceId ?? "").trim();
  if (instanceId && r.accessToken) {
    try {
      await writeTokenToInstance(instanceId, r.accessToken, {
        refreshToken: r.refreshToken,
        expiresAt: r.expiresAt,
        extra: (r.extra?.region ? { region: r.extra.region } : {}) as any,
      });
    } catch (e) {
      return { ok: false, error: `写入实例失败：${String(e).slice(0, 140)}` };
    }
  }
  return {
    ok: true,
    result: {
      status: "ok",
      instanceId,
      tokenLen: r.accessToken?.length ?? 0,
      hasRefresh: !!r.refreshToken,
      hint: "登录成功，token 已写入实例（热重载后生效）",
    },
  };
}

async function oauthCancelAction(provider: string, body: Record<string, any>) {
  const handle = String(body.handle ?? "").trim();
  if (provider === "codebuddy") codebuddyPending.delete(handle);
  else cancelOAuth(handle);
  return { ok: true, result: { cancelled: true } };
}

/** 导出给 actions.ts 注册 */
export const oauthActions = {
  qoder: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("qoder", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("qoder", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("qoder", body),
  },
  codebuddy: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("codebuddy", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("codebuddy", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("codebuddy", body),
  },
  trae: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("trae", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("trae", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("trae", body),
  },
};
