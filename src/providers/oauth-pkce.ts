import { fetchVia } from "../net.ts";

/**
 * 通用 OAuth「授权码 + PKCE」流程（浏览器回调型）—— codex / claude / 等。
 *
 * 形状：
 *   1) start：生成 verifier/challenge/state → 拼授权 URL（redirect_uri 指向本机回环）
 *   2) 用户在浏览器登录 → 上游把浏览器重定向到 redirect_uri?code=...&state=...
 *      - 浏览器与 relay 同机 → 本机监听自动接住
 *      - 浏览器与 relay 异机 → 浏览器打不开 127.0.0.1，把地址栏 URL 粘回面板
 *   3) complete：拿 code + verifier 换 token（POST tokenUrl，grant_type=authorization_code）
 *
 * 参数来自 9router 的 oauth providers（codex.js / claude.js），端点与 client_id 照抄。
 */

export interface PkceProviderDef {
  id: string;
  authorizeUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
  /** 回调路径（默认 /auth/callback） */
  callbackPath?: string;
  /** 固定端口（0 = 随机） */
  fixedPort?: number;
  /** code_challenge_method（默认 S256） */
  codeChallengeMethod?: string;
  /** 额外授权参数 */
  extraParams?: Record<string, string>;
  /** 额外换票参数 */
  extraTokenParams?: Record<string, string>;
}

/** 已知 provider（9router registry 的值） */
export const PKCE_PROVIDERS: Record<string, PkceProviderDef> = {
  codex: {
    id: "codex",
    authorizeUrl: "https://auth.openai.com/oauth/authorize",
    tokenUrl: "https://auth.openai.com/oauth/token",
    clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
    scope: "openid profile email offline_access",
    callbackPath: "/auth/callback",
    fixedPort: 1455,
  },
  claude: {
    id: "claude",
    authorizeUrl: "https://claude.ai/oauth/authorize",
    tokenUrl: "https://api.anthropic.com/v1/oauth/token",
    clientId: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    scope: "org:create_api_key user:profile user:inference",
    callbackPath: "/callback",
  },
};

export interface PkceSession {
  def: PkceProviderDef;
  state: string;
  verifier: string;
  challenge: string;
  redirectUri: string;
  at: number;
  result?: PkceResult;
  server?: { stop?: (close?: boolean) => void };
}

export interface PkceResult {
  ok: boolean;
  error?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  extra?: Record<string, unknown>;
}

const SESSION_TTL_MS = 10 * 60 * 1000;
const sessions = new Map<string, PkceSession>();

function sweep() {
  const now = Date.now();
  for (const [k, v] of sessions) {
    if (now - v.at > SESSION_TTL_MS) {
      try { v.server?.stop?.(true); } catch { /* ignore */ }
      sessions.delete(k);
    }
  }
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sha256b64url(input: string): string {
  const B = (globalThis as any).Bun;
  const digest = B?.CryptoHasher
    ? new B.CryptoHasher("sha256").update(input).digest()
    : new Uint8Array(
        (require("node:crypto") as typeof import("node:crypto")).createHash("sha256").update(input).digest(),
      );
  return b64url(digest as Uint8Array);
}

function randomHex(n: number): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** 发起登录 */
export function pkceStart(def: PkceProviderDef): {
  ok: boolean; error?: string; url?: string; state?: string; redirectUri?: string; hint?: string;
} {
  sweep();
  const state = randomHex(16);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = sha256b64url(verifier);
  const port = def.fixedPort ?? 0;
  const path = def.callbackPath ?? "/auth/callback";
  const redirectUri = `http://127.0.0.1:${port}${path}`;
  const params: Record<string, string> = {
    response_type: "code",
    client_id: def.clientId,
    redirect_uri: redirectUri,
    ...(def.scope ? { scope: def.scope } : {}),
    code_challenge: challenge,
    code_challenge_method: def.codeChallengeMethod ?? "S256",
    ...(def.extraParams ?? {}),
    state,
  };
  const url = `${def.authorizeUrl}?${new URLSearchParams(params).toString()}`;
  sessions.set(state, { def, state, verifier, challenge, redirectUri, at: Date.now() });
  return {
    ok: true,
    url,
    state,
    redirectUri,
    hint:
      "在浏览器打开授权页并登录。登录后浏览器会跳到 127.0.0.1（打不开是正常的）——" +
      "把地址栏整条 URL 复制回来粘到面板，点「完成登录」。",
  };
}

/** 用回调 URL 完成登录（换 token） */
export async function pkceComplete(state: string, callbackUrl: string): Promise<PkceResult> {
  sweep();
  const session = sessions.get(String(state ?? ""));
  if (!session) return { ok: false, error: "登录会话不存在或已过期，请重新发起" };
  let u: URL;
  try { u = new URL(callbackUrl); } catch { return { ok: false, error: "回调 URL 格式不对" }; }
  const params: Record<string, string> = {};
  u.searchParams.forEach((v, k) => { params[k] = v; });
  if (params.error) return { ok: false, error: `授权被拒绝：${params.error}` };
  if (params.state && params.state !== session.state) {
    return { ok: false, error: "回调的 state 与本次登录不匹配" };
  }
  const code = params.code ?? params.authCode ?? "";
  if (!code) return { ok: false, error: "回调里没有 code" };

  const fields: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: session.def.clientId,
    code,
    redirect_uri: session.redirectUri,
    code_verifier: session.verifier,
    ...(session.def.extraTokenParams ?? {}),
  };
  try {
    const resp = await fetchVia(session.def.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
    }, "");
    const text = await resp.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    if (!resp.ok) {
      const err = data?.error_description ?? data?.error ?? text;
      return { ok: false, error: `换票失败 HTTP ${resp.status}：${String(err).slice(0, 160)}` };
    }
    const accessToken = data?.access_token ?? data?.accessToken;
    if (!accessToken) return { ok: false, error: "换票响应里没有 access_token" };
    sessions.delete(session.state);
    return {
      ok: true,
      accessToken: String(accessToken),
      refreshToken: String(data?.refresh_token ?? data?.refreshToken ?? ""),
      expiresIn: data?.expires_in,
      extra: { scope: data?.scope, raw: data },
    };
  } catch (e) {
    return { ok: false, error: `换票请求失败：${String(e).slice(0, 140)}` };
  }
}

/** 本机回调监听（浏览器与 relay 同机时自动完成） */
export function pkceListen(state: string): { ok: boolean; error?: string; port?: number } {
  const session = sessions.get(String(state ?? ""));
  if (!session) return { ok: false, error: "登录会话不存在" };
  if (session.server) return { ok: true, port: new URL(session.redirectUri).port ? Number(new URL(session.redirectUri).port) : 0 };
  const path = session.def.callbackPath ?? "/auth/callback";
  const port = session.def.fixedPort ?? 0;
  try {
    const server = Bun.serve({
      port,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname !== path) return new Response("not found", { status: 404 });
        const r = await pkceComplete(session.state, u.toString());
        session.result = r;
        const body = r.ok
          ? "<!doctype html><meta charset=utf-8><p style='font:16px sans-serif;padding:2rem'>✅ 授权已完成，可以关闭本页。</p>"
          : `<!doctype html><meta charset=utf-8><p style='font:16px sans-serif;padding:2rem'>❌ ${r.error ?? "失败"}</p>`;
        return new Response(body, {
          status: r.ok ? 200 : 400,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            Pragma: "no-cache",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            Connection: "close",
          },
        });
      },
    });
    session.server = server as any;
    const actualPort = (server as any).port ?? port;
    session.redirectUri = `http://127.0.0.1:${actualPort}${path}`;
    return { ok: true, port: actualPort };
  } catch (e) {
    return { ok: false, error: `本机回调监听启动失败：${String(e).slice(0, 120)}` };
  }
}

/** 查询状态 */
export function pkceStatus(state: string): { status: "pending" | "ok" | "error" | "not_found"; result?: PkceResult } {
  sweep();
  const session = sessions.get(String(state ?? ""));
  if (!session) return { status: "not_found" };
  if (session.result) return { status: session.result.ok ? "ok" : "error", result: session.result };
  return { status: "pending" };
}

/** 取消 */
export function pkceCancel(state: string): void {
  const s = sessions.get(String(state ?? ""));
  if (s) {
    try { s.server?.stop?.(true); } catch { /* ignore */ }
    sessions.delete(String(state));
  }
}
