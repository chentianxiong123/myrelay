import { fetchVia } from "../net.ts";
import type { OAuthProviderDef } from "./oauth.ts";

/**
 * 各供应商的 OAuth（免下载桌面端）配置。
 *
 * 协议来源（参考库实测口径，照抄端点与参数）：
 *   - Qoder      dumate2api/src/qoder/{constants,login}.js
 *                设备码 + PKCE：授权页 qoder.com.cn/device/selectAccounts，
 *                取票 GET openapi.qoder.com.cn/api/v1/deviceToken/poll?nonce&verifier&challenge_method=S256
 *                （取票端点不需要 Authorization，持有 nonce+verifier 即可拿票 → 真正免客户端）
 *   - CodeBuddy  NookMux/Buddy-2API-Go/internal/{upstream/client.go,admin/admin.go}
 *                POST {base}/v2/plugin/auth/state?platform=CLI → {state, authUrl}
 *                轮询 GET {base}/v2/plugin/auth/token?state=...（code 11217=pending, 0=成功）
 *   - Trae       shuishuipingan/trae2api-hub（浏览器 OAuth → ExchangeToken 换票）
 *                设备码型：授权页 → 取票 POST {account_host}/cloudide/api/v3/trae/oauth/ExchangeToken
 */

/** Qoder 区域端点（cn / global 两套，账号不通用） */
const QODER_ENDPOINTS = {
  cn: {
    authorizeUrl: "https://qoder.com.cn/device/selectAccounts",
    tokenUrl: "https://openapi.qoder.com.cn/api/v1/deviceToken/poll",
    refreshUrl: "https://openapi.qoder.com.cn/api/v1/deviceToken/refresh",
  },
  global: {
    authorizeUrl: "https://qoder.com/device/selectAccounts",
    tokenUrl: "https://openapi.qoder.sh/api/v1/deviceToken/poll",
    refreshUrl: "https://openapi.qoder.sh/api/v1/deviceToken/refresh",
  },
} as const;

/** Qoder 桌面端 client_id（与千问办公同一套 COSY 协议栈的同一个 id） */
const QODER_CLIENT_ID = "e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb";

/** CodeBuddy 区域端点 */
const CODEBUDDY_ENDPOINTS = {
  cn: { base: "https://copilot.tencent.com" },
  intl: { base: "https://www.codebuddy.ai" },
} as const;

/** Trae 区域端点（账号 host：cn=api.trae.com.cn / intl=grow-normal.trae.ai） */
/** Trae 桌面端 client_id（trae2api-hub/trae_client.py: CLIENT_ID） */
const TRAE_CLIENT_ID = "ono9krqynydwx5";

const TRAE_ENDPOINTS = {
  cn: { accountHost: "https://api.trae.com.cn", authorizeUrl: "https://www.trae.cn/authorize" },
  intl: { accountHost: "https://grow-normal.trae.ai", authorizeUrl: "https://trae.ai/authorize" },
} as const;

export type OAuthProviderId = "qoder" | "codebuddy" | "trae";

/** 取某 provider 在某区域的 OAuth 配置 */
export function oauthDef(
  provider: string,
  region: string = "cn",
): OAuthProviderDef | null {
  switch (provider) {
    case "qoder": {
      const r = region === "cn" ? "cn" : "global";
      const ep = QODER_ENDPOINTS[r];
      return {
        id: "qoder",
        flow: "device_code",
        authorizeUrl: ep.authorizeUrl,
        tokenUrl: ep.tokenUrl,
        clientId: QODER_CLIENT_ID,
      };
    }
    case "codebuddy": {
      const r = region === "intl" ? "intl" : "cn";
      const ep = CODEBUDDY_ENDPOINTS[r];
      return {
        id: "codebuddy",
        flow: "device_code",
        // CodeBuddy 的「授权页」是 start 端点返回的 authUrl（动态），不在这里写死
        authorizeUrl: "",
        tokenUrl: `${ep.base}/v2/plugin/auth/token`,
        clientId: "",
      };
    }
    case "trae": {
      const r = region === "intl" ? "intl" : "cn";
      const ep = TRAE_ENDPOINTS[r];
      return {
        id: "trae",
        flow: "device_code",
        authorizeUrl: ep.authorizeUrl,
        // Trae 的 ExchangeToken 是「用 refreshToken 换 accessToken」（刷新语义），
        // 首次登录需要设备密钥对 + 本机回调，比 Qoder/CodeBuddy 复杂，暂走 PAT 导入。
        tokenUrl: `${ep.accountHost}/cloudide/api/v3/trae/oauth/ExchangeToken`,
        clientId: TRAE_CLIENT_ID,
      };
    }
    default:
      return null;
  }
}

/** CodeBuddy 的授权页是 start 时动态拿的：POST {base}/v2/plugin/auth/state?platform=CLI */
export async function codebuddyAuthStart(
  region: string,
  proxy: string,
): Promise<{ ok: boolean; error?: string; state?: string; authUrl?: string }> {
  const r = region === "intl" ? "intl" : "cn";
  const base = CODEBUDDY_ENDPOINTS[r].base;
  try {
    const resp = await fetchVia(`${base}/v2/plugin/auth/state?platform=CLI`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "CodeBuddy-CLI/2.109.2 (linux; arm64) node/22.18.0",
        "X-Requested-With": "XMLHttpRequest",
        "X-Domain": "copilot.tencent.com",
        "X-No-Authorization": "true",
        "X-No-User-Id": "true",
        "X-Product": "SaaS",
      },
      body: "{}",
    }, proxy);
    const text = await resp.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    if (!resp.ok) return { ok: false, error: `state 请求失败 HTTP ${resp.status} ${text.slice(0, 120)}` };
    if (data?.code !== 0 || !data?.data?.state || !data?.data?.authUrl) {
      return { ok: false, error: `state 响应异常：${data?.msg ?? "缺 state/authUrl"}` };
    }
    return { ok: true, state: String(data.data.state), authUrl: String(data.data.authUrl) };
  } catch (e) {
    return { ok: false, error: `state 请求失败：${String(e).slice(0, 120)}` };
  }
}

/** CodeBuddy 轮询取票：GET {base}/v2/plugin/auth/token?state=... */
export async function codebuddyAuthPoll(
  region: string,
  state: string,
  proxy: string = "",
): Promise<{
  status: "pending" | "ok" | "error";
  error?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
}> {
  const r = region === "intl" ? "intl" : "cn";
  const base = CODEBUDDY_ENDPOINTS[r].base;
  try {
    const resp = await fetchVia(`${base}/v2/plugin/auth/token?state=${encodeURIComponent(state)}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "CodeBuddy-CLI/2.109.2 (linux; arm64) node/22.18.0",
        "X-Requested-With": "XMLHttpRequest",
        "X-Domain": "copilot.tencent.com",
        "X-No-Authorization": "true",
        "X-No-User-Id": "true",
        "X-No-Enterprise-Id": "true",
        "X-No-Department-Info": "true",
        "X-Product": "SaaS",
      },
    }, "");
    const text = await resp.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    if (resp.ok && data?.code === 0 && data?.data?.accessToken) {
      return {
        status: "ok",
        accessToken: String(data.data.accessToken),
        refreshToken: String(data.data.refreshToken ?? ""),
        expiresIn: data.data.expiresIn,
      };
    }
    if (data?.code === 11217) return { status: "pending" };
    return { status: "error", error: `取票失败：${data?.msg ?? text.slice(0, 140)}` };
  } catch (e) {
    return { status: "error", error: `取票请求失败：${String(e).slice(0, 120)}` };
  }
}
