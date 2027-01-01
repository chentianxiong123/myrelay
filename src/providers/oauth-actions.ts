import { loadConfig } from "../config.ts";
import type { InstanceConfig } from "../config.ts";
import { startOAuth, pollOAuth, cancelOAuth, type OAuthPollResult } from "./oauth.ts";
import { oauthDef, codebuddyAuthStart, codebuddyAuthPoll } from "./oauth-defs.ts";
import { DEVICE_CODE_PROVIDERS, startDeviceCode, pollDeviceCode } from "./oauth-device.ts";
import { generatePKCE } from "./oauth.ts";
import { traeOAuthStart, traeOAuthComplete, traeOAuthStatus, traeOAuthCancel, traeOAuthListen } from "./trae-oauth.ts";
import { PKCE_PROVIDERS, pkceStart, pkceComplete, pkceStatus, pkceCancel, pkceListen } from "./oauth-pkce.ts";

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
/** 标准 device code 的 pending（minimax / kimi / nous / github） */
const devicePending = new Map<string, {
  def: (typeof DEVICE_CODE_PROVIDERS)[string];
  deviceCode: string;
  verifier: string;
  proxy: string;
  at: number;
}>();
const CB_TIMEOUT_MS = 5 * 60 * 1000;

function sweepCodebuddy() {
  const now = Date.now();
  for (const [k, v] of codebuddyPending) if (now - v.at > CB_TIMEOUT_MS) codebuddyPending.delete(k);
  for (const [k, v] of devicePending) if (now - v.at > CB_TIMEOUT_MS) devicePending.delete(k);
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
  const { readConfigFile, writeConfigFile } = await import("../config.ts");
  const raw = readConfigFile();
  const inst = (raw.instances ?? []).find((i: any) => i.id === instanceId);
  if (!inst) throw new Error(`找不到实例 ${instanceId}`);
  inst.apiKey = token;
  if (extra.refreshToken) inst.refreshToken = extra.refreshToken;
  if (extra.expiresAt) inst.expiresAt = extra.expiresAt;
  if (extra.region) inst.realm = extra.region;
  for (const [k, v] of Object.entries(extra.extra ?? {})) {
    if (v !== undefined && v !== null) inst[k] = v;
  }
  writeConfigFile(raw);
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

  // 标准授权码 + PKCE（codex / claude）
  const pkceDef = PKCE_PROVIDERS[provider];
  if (pkceDef) {
    const r = pkceStart(pkceDef);
    if (!r.ok || !r.state || !r.url) return { ok: false, error: r.error ?? "发起登录失败" };
    const listen = pkceListen(r.state);
    return {
      ok: true,
      result: {
        handle: r.state,
        state: r.state,
        url: r.url,
        hint: r.hint,
        region,
        instanceId: inst.id,
        localListener: listen.ok,
        pasteHint: "浏览器跳到 127.0.0.1 打不开时，把地址栏整条 URL 复制回来",
      },
    };
  }

  // Trae：授权码 + PKCE（专用实现，回调靠粘贴 URL 或本机监听）
  if (provider === "trae") {
    const r = traeOAuthStart(region);
    if (!r.ok || !r.state || !r.url) return { ok: false, error: r.error ?? "发起登录失败" };
    // 本机监听（浏览器与 relay 同机时自动完成；异机时忽略失败，走粘贴路径）
    const listen = traeOAuthListen(r.state);
    return {
      ok: true,
      result: {
        handle: r.state,
        state: r.state,
        url: r.url,
        hint: r.hint,
        region,
        instanceId: inst.id,
        expiresIn: r.expiresIn,
        localListener: listen.ok,
        pasteHint: "浏览器跳到 127.0.0.1 打不开时，把地址栏整条 URL 复制回来",
      },
    };
  }

  // 标准 device code provider（minimax / kimi / nous / github）
  const devDef = DEVICE_CODE_PROVIDERS[provider];
  if (devDef) {
    const { verifier, challenge } = generatePKCE();
    const r = await startDeviceCode(devDef, challenge, proxy);
    if (!r.ok || !r.deviceCode) return { ok: false, error: r.error ?? "获取设备码失败" };
    const handle = crypto.randomUUID();
    devicePending.set(handle, { def: devDef, deviceCode: r.deviceCode, verifier, proxy, at: Date.now() });
    return {
      ok: true,
      result: {
        handle,
        url: r.url,
        userCode: r.userCode,
        hint: r.hint,
        region,
        instanceId: inst.id,
        expiresIn: r.expiresIn,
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

  // 标准 PKCE（codex / claude）：先看本机监听，再看粘贴的回调 URL
  if (PKCE_PROVIDERS[provider]) {
    const st = pkceStatus(handle);
    let done = st.status === "ok" ? st.result : undefined;
    const pasted = String(body.callbackUrl ?? body.url ?? "").trim();
    if (!done && pasted) done = await pkceComplete(handle, pasted);
    if (!done) {
      return { ok: true, result: { status: "pending", hint: "还没收到回调：把浏览器地址栏那条 127.0.0.1 的 URL 粘回来再点「完成登录」" } };
    }
    if (!done.ok) return { ok: false, error: done.error ?? "回调处理失败" };
    const instanceId = String(body.instanceId ?? "").trim();
    if (instanceId && done.accessToken) {
      try {
        await writeTokenToInstance(instanceId, done.accessToken, {
          refreshToken: done.refreshToken,
          extra: done.extra ?? {},
        });
      } catch (e) {
        return { ok: false, error: `写入实例失败：${String(e).slice(0, 140)}` };
      }
    }
    return { ok: true, result: { status: "ok", instanceId, hint: "登录成功，token 已写入实例" } };
  }

  // Trae：先看本机监听有没有命中；没命中则看有没有粘贴回调 URL
  if (provider === "trae") {
    const st = traeOAuthStatus(handle);
    if (st.status === "ok" && st.result?.ok) {
      const res = st.result;
      const instanceId = String(body.instanceId ?? "").trim();
      if (instanceId && res.accessToken) {
        try {
          await writeTokenToInstance(instanceId, res.accessToken, {
            refreshToken: res.refreshToken,
            expiresAt: res.expiresAt,
            extra: {
              ...(res.uid ? { uid: res.uid } : {}),
              ...(res.name ? { accountName: res.name } : {}),
              ...(res.host ? { accountHost: res.host } : {}),
              ...(res.deviceId ? { deviceId: res.deviceId } : {}),
              ...(res.machineId ? { machineId: res.machineId } : {}),
              ...(res.privateKeyPem ? { privateKeyPEM: res.privateKeyPem } : {}),
              ...(res.deviceInfo ? { deviceInfo: res.deviceInfo } : {}),
              ...(res.userRegion ? { userRegion: res.userRegion } : {}),
            } as any,
          });
        } catch (e) {
          return { ok: false, error: `写入实例失败：${String(e).slice(0, 140)}` };
        }
      }
      return { ok: true, result: { status: "ok", instanceId, hint: "登录成功，token 已写入实例" } };
    }
    const pasted = String(body.callbackUrl ?? body.url ?? "").trim();
    if (pasted) {
      const done = await traeOAuthComplete(handle, pasted);
      if (!done.ok) return { ok: false, error: done.error ?? "回调处理失败" };
      const instanceId = String(body.instanceId ?? "").trim();
      if (instanceId && done.accessToken) {
        try {
          await writeTokenToInstance(instanceId, done.accessToken, {
            refreshToken: done.refreshToken,
            expiresAt: done.expiresAt,
            extra: {
              ...(done.uid ? { uid: done.uid } : {}),
              ...(done.name ? { accountName: done.name } : {}),
              ...(done.host ? { accountHost: done.host } : {}),
              ...(done.deviceId ? { deviceId: done.deviceId } : {}),
              ...(done.machineId ? { machineId: done.machineId } : {}),
              ...(done.privateKeyPem ? { privateKeyPEM: done.privateKeyPem } : {}),
              ...(done.deviceInfo ? { deviceInfo: done.deviceInfo } : {}),
              ...(done.userRegion ? { userRegion: done.userRegion } : {}),
            } as any,
          });
        } catch (e) {
          return { ok: false, error: `写入实例失败：${String(e).slice(0, 140)}` };
        }
      }
      return { ok: true, result: { status: "ok", instanceId, hint: "登录成功，token 已写入实例" } };
    }
    return {
      ok: true,
      result: {
        status: "pending",
        hint: "还没收到回调：把浏览器地址栏那条 127.0.0.1 的 URL 粘到输入框再点「完成登录」",
      },
    };
  }

  let r: OAuthPollResult;
  const devPend = devicePending.get(handle);
  if (devPend) {
    const dr = await pollDeviceCode(devPend.def, devPend.deviceCode, devPend.verifier, devPend.proxy);
    if (dr.status === "pending") {
      return { ok: true, result: { status: "pending", hint: dr.hint ?? "还没完成授权，继续等…" } };
    }
    if (dr.status === "error") {
      devicePending.delete(handle);
      return { ok: false, error: dr.error ?? "取票失败" };
    }
    devicePending.delete(handle);
    r = dr;
  } else if (provider === "codebuddy") {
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
  else if (provider === "trae") traeOAuthCancel(handle);
  else if (PKCE_PROVIDERS[provider]) pkceCancel(handle);
  else { devicePending.delete(handle); cancelOAuth(handle); }
  return { ok: true, result: { cancelled: true } };
}

/** 导出给 actions.ts 注册 */
export const oauthActions = {
  codex: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("codex", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("codex", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("codex", body),
  },
  claude: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("claude", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("claude", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("claude", body),
  },
  "minimax-code": {
    oauth_start: (body: Record<string, any>) => oauthStartAction("minimax-code", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("minimax-code", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("minimax-code", body),
  },
  "minimax-code-global": {
    oauth_start: (body: Record<string, any>) => oauthStartAction("minimax-code-global", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("minimax-code-global", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("minimax-code-global", body),
  },
  kimi: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("kimi", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("kimi", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("kimi", body),
  },
  nous: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("nous", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("nous", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("nous", body),
  },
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
  copilot: {
    oauth_start: (body: Record<string, any>) => oauthStartAction("copilot", body),
    oauth_poll: (body: Record<string, any>) => oauthPollAction("copilot", body),
    oauth_cancel: (body: Record<string, any>) => oauthCancelAction("copilot", body),
  },
};
