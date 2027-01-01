import { fetchVia } from "../net.ts";
import type { OAuthProviderDef, OAuthPollResult } from "./oauth.ts";

/**
 * 标准 OAuth Device Code 流程（RFC 8628 风格）—— 覆盖 minimax / kimi / nous / github 这类。
 *
 * 通用形状：
 *   1) POST {deviceUrl}  form: client_id, scope, code_challenge, code_challenge_method=S256
 *      → { device_code, user_code, verification_uri(_complete), expires_in, interval }
 *   2) POST {tokenUrl}   form: grant_type=urn:ietf:params:oauth:grant-type:device_code,
 *                         device_code, client_id, code_verifier
 *      → 等待中：{error: "authorization_pending"} / {status: "pending"}
 *      → 成功：{ access_token, refresh_token, expires_in }
 *
 * 各家差异都收在下面的 provider 配置里（端点、client_id、scope、audience、额外头、
 * pending 的判据）。
 */

export interface DeviceCodeProvider extends OAuthProviderDef {
  /** 取设备码的端点（POST form） */
  deviceUrl: string;
  /** 授权页（当上游不在 device 响应里给 verification_uri 时用） */
  authorizeUrlFallback?: string;
  /** token 请求的 grant_type（默认标准 device_code） */
  grantType?: string;
  /** token 请求的额外 form 字段 */
  tokenExtra?: Record<string, string>;
  /** device 请求的额外 form 字段 */
  deviceExtra?: Record<string, string>;
  /** token 请求的额外头 */
  tokenHeaders?: Record<string, string>;
  /** device 请求的额外头 */
  deviceHeaders?: Record<string, string>;
  /** pending 判据（默认：error==="authorization_pending" 或 status==="pending"） */
  isPending?: (body: any) => boolean;
  /** 从 device 响应里取 device_code 的字段（默认 device_code） */
  deviceCodeField?: string;
  /** 是否用 user_code 代替 device_code 轮询（minimax 变体） */
  pollByUserCode?: boolean;
}

/** MiniMax Code（cn / global）—— 参考 9router minimax-code-shared.js */
const MINIMAX = {
  "minimax-code": {
    deviceUrl: "https://account.minimax.cn/oauth2/device/code",
    tokenUrl: "https://account.minimax.cn/oauth2/token",
    clientId: "mcode-public",
    scope: "agent.default",
    audience: "agent-backend",
  },
  "minimax-code-global": {
    deviceUrl: "https://account.minimax.io/oauth2/device/code",
    tokenUrl: "https://account.minimax.io/oauth2/token",
    clientId: "mcode-public",
    scope: "agent.default",
    audience: "agent-backend",
  },
} as const;

/** Kimi Code —— 参考 9router kimi.js + registry/kimi.js */
const KIMI = {
  deviceUrl: "https://auth.kimi.com/api/oauth/device_authorization",
  tokenUrl: "https://auth.kimi.com/api/oauth/token",
  authorizeUrlFallback: "https://www.kimi.com/code/authorize_device",
  clientId: "17e5f671-d194-4dfb-9706-5516cb48c098",
} as const;

/** Nous Research —— 参考 9router nous.js（免费账号，OAuth device code） */
const NOUS = {
  deviceUrl: "https://portal.nousresearch.com/api/oauth/device/code",
  tokenUrl: "https://portal.nousresearch.com/api/oauth/token",
  clientId: "hermes-cli",
  scope: "inference:invoke inference:mint_agent_key",
} as const;

/** GitHub device code（有免费额度：Copilot / Models） */
const GITHUB = {
  deviceUrl: "https://github.com/login/device/code",
  tokenUrl: "https://github.com/login/oauth/access_token",
  clientId: "Iv1.b507a08c87ecfe98",
} as const;

/** 设备码类 provider 表 */
export const DEVICE_CODE_PROVIDERS: Record<string, DeviceCodeProvider> = {
  "minimax-code": {
    id: "minimax-code",
    flow: "device_code",
    deviceUrl: MINIMAX["minimax-code"].deviceUrl,
    tokenUrl: MINIMAX["minimax-code"].tokenUrl,
    clientId: MINIMAX["minimax-code"].clientId,
    scope: MINIMAX["minimax-code"].scope,
    deviceExtra: { audience: MINIMAX["minimax-code"].audience },
    isPending: (b) => b?.status === "pending" || b?.status === "slow_down" || b?.error === "authorization_pending",
    // MiniMax 变体：可能只给 user_code，用它轮询
    pollByUserCode: true,
  },
  "minimax-code-global": {
    id: "minimax-code-global",
    flow: "device_code",
    deviceUrl: MINIMAX["minimax-code-global"].deviceUrl,
    tokenUrl: MINIMAX["minimax-code-global"].tokenUrl,
    clientId: MINIMAX["minimax-code-global"].clientId,
    scope: MINIMAX["minimax-code-global"].scope,
    deviceExtra: { audience: MINIMAX["minimax-code-global"].audience },
    isPending: (b) => b?.status === "pending" || b?.status === "slow_down" || b?.error === "authorization_pending",
    pollByUserCode: true,
  },
  kimi: {
    id: "kimi",
    flow: "device_code",
    deviceUrl: KIMI.deviceUrl,
    tokenUrl: KIMI.tokenUrl,
    clientId: KIMI.clientId,
    authorizeUrlFallback: KIMI.authorizeUrlFallback,
    tokenHeaders: kimiHeaders(),
    deviceHeaders: kimiHeaders(),
  },
  nous: {
    id: "nous",
    flow: "device_code",
    deviceUrl: NOUS.deviceUrl,
    tokenUrl: NOUS.tokenUrl,
    clientId: NOUS.clientId,
    scope: NOUS.scope,
  },
  github: {
    id: "github",
    flow: "device_code",
    deviceUrl: GITHUB.deviceUrl,
    tokenUrl: GITHUB.tokenUrl,
    clientId: GITHUB.clientId,
    tokenHeaders: { Accept: "application/json" },
    deviceHeaders: { Accept: "application/json" },
  },
  copilot: {
    id: "copilot",
    flow: "device_code",
    deviceUrl: GITHUB.deviceUrl,
    tokenUrl: GITHUB.tokenUrl,
    clientId: GITHUB.clientId,
    scope: "read:user",
    tokenHeaders: { Accept: "application/json" },
    deviceHeaders: { Accept: "application/json" },
  },
};

/** Kimi 的设备头（X-Msh-* 族，参考 buildKimiHeaders） */
function kimiHeaders(): Record<string, string> {
  return {
    "X-Msh-Platform": "myrelay",
    "X-Msh-Version": "1.0.0",
    "X-Msh-Device-Name": "myrelay",
    "X-Msh-Device-Model": "Linux arm64",
    "X-Msh-Device-Id": crypto.randomUUID(),
  };
}

export interface DeviceCodeStart {
  ok: boolean;
  error?: string;
  url?: string;
  deviceCode?: string;
  userCode?: string;
  interval?: number;
  expiresIn?: number;
  hint?: string;
}

/** 第一步：换设备码 */
export async function startDeviceCode(
  def: DeviceCodeProvider,
  challenge: string,
  proxy: string = "",
): Promise<DeviceCodeStart> {
  const fields: Record<string, string> = {
    client_id: def.clientId ?? "",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(def.scope ? { scope: def.scope } : {}),
    ...(def.deviceExtra ?? {}),
  };
  try {
    const resp = await fetchVia(def.deviceUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...(def.deviceHeaders ?? {}),
      },
      body: new URLSearchParams(fields).toString(),
    }, proxy);
    const text = await resp.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    if (!resp.ok) {
      return { ok: false, error: `设备码请求失败 HTTP ${resp.status}：${(data?.error_description ?? text).toString().slice(0, 160)}` };
    }
    const deviceCode = data?.[def.deviceCodeField ?? "device_code"] ?? data?.device_code;
    const userCode = data?.user_code;
    let uri = data?.verification_uri_complete ?? data?.verification_uri ?? data?.verification_url;
    if (!uri && def.authorizeUrlFallback && userCode) {
      uri = `${def.authorizeUrlFallback}?user_code=${encodeURIComponent(userCode)}`;
    }
    if (!uri) return { ok: false, error: "上游没给授权地址（缺 verification_uri）" };
    return {
      ok: true,
      url: uri,
      deviceCode: deviceCode ?? userCode,
      userCode,
      interval: typeof data?.interval === "number" ? data.interval : 5,
      expiresIn: typeof data?.expires_in === "number" ? data.expires_in : 600,
      hint: `在浏览器打开授权页${userCode ? `，输入用户码 ${userCode}` : ""}，完成后回来点「完成取票」`,
    };
  } catch (e) {
    return { ok: false, error: `设备码请求失败：${String(e).slice(0, 140)}` };
  }
}

/** 第二步：轮询换 token */
export async function pollDeviceCode(
  def: DeviceCodeProvider,
  deviceCode: string,
  verifier: string,
  proxy: string = "",
): Promise<OAuthPollResult> {
  const grantType = def.grantType ?? "urn:ietf:params:oauth:grant-type:device_code";
  const fields: Record<string, string> = {
    grant_type: grantType,
    client_id: def.clientId ?? "",
    code_verifier: verifier,
    ...(def.pollByUserCode ? { user_code: deviceCode } : { device_code: deviceCode }),
    ...(def.tokenExtra ?? {}),
  };
  try {
    const resp = await fetchVia(def.tokenUrl ?? "", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...(def.tokenHeaders ?? {}),
      },
      body: new URLSearchParams(fields).toString(),
    }, proxy);
    const text = await resp.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }

    const pending = def.isPending
      ? def.isPending(data)
      : data?.error === "authorization_pending" || data?.error === "slow_down" || data?.status === "pending";
    if (pending) return { status: "pending", hint: "还没完成授权，继续等…" };

    const accessToken = data?.access_token ?? data?.accessToken;
    if (accessToken) {
      return {
        status: "ok",
        accessToken: String(accessToken),
        refreshToken: String(data?.refresh_token ?? data?.refreshToken ?? ""),
        expiresAt: data?.expires_in ? new Date(Date.now() + Number(data.expires_in) * 1000).toISOString() : undefined,
        extra: { scope: data?.scope, raw: data },
      };
    }
    const err = data?.error_description ?? data?.error ?? data?.message ?? text;
    return { status: "error", error: `取票失败：${String(err).slice(0, 160)}` };
  } catch (e) {
    return { status: "error", error: `取票请求失败：${String(e).slice(0, 140)}` };
  }
}
