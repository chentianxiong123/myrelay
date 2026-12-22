import { fetchVia } from "../net.ts";
import { logSystem } from "../monitor.ts";
import { generateKeyPairSync } from "node:crypto";

/**
 * Trae OAuth —— 授权码 + PKCE（浏览器网页登录，免下载桌面端）。
 *
 * 协议规格来自参考实现 shuishuipingan/trae2api-hub 的 trae_oauth.py / trae_client.py。
 *
 * 关键事实（照抄，别改）：
 *   - 授权页  GET https://www.trae.cn/authorization（cn）/ https://www.trae.ai/authorization（intl）
 *     24 个 query 参数，state 走 login_trace_id，PKCE challenge 走 code_challenge。
 *   - 换票    POST {host}/trae/api/v3/oauth/ExchangeToken
 *     body: {ClientID, AuthCode, CodeVerifier, DeviceInfo, IDEVersion}
 *     headers: Content-Type: application/json + x-cloudide-token: ""（空串，必须带）
 *   - 回调参数 loginTraceID / login_trace_id / state（三者任一，且必须一致），
 *     authCodeInfo 是 JSON 串：{"AuthCode": ..., "ExpireAt": ...}
 *   - DeviceInfo 是 14 字段对象，含 DevicePublicKey（SPKI PEM）——DeviceID 是
 *     纯数字串（cn 16 位 / intl 19 位，首位 1-9），MachineID 是 32 位小写 hex。
 *   - **poll 没有上游接口**：参考实现是本地会话状态机。
 *
 * 本实现的取舍：relay 跑在手机上、浏览器在 PC，127.0.0.1 回调监听**不可达**，
 * 所以主路径是「粘贴回调 URL」——浏览器跳到 127.0.0.1 打不开时，用户把地址栏
 * 那条 URL 粘回面板（dumate2api 同样保留这条路）。同时保留本机监听，
 * 浏览器恰好在 relay 同一台机器上时能自动完成。
 */

const CLIENT_ID = "ono9krqynydwx5";
const PLUGIN_VERSION = "2.3.83560";
const APP_VERSIONS: Record<string, string> = { cn: "3.3.100", intl: "3.5.51" };
const AUTH_URLS: Record<string, string> = {
  cn: "https://www.trae.cn/authorization",
  intl: "https://www.trae.ai/authorization",
};
const DEFAULT_API: Record<string, string> = {
  cn: "https://api.trae.cn",
  intl: "https://grow-normal.trae.ai",
};
const USER_INFO_HOST: Record<string, string> = {
  cn: "https://api.trae.com.cn",
  intl: "https://grow-normal.trae.ai",
};
const EXCHANGE_PATH = "/trae/api/v3/oauth/ExchangeToken";
const USER_INFO_PATH = "/cloudide/api/v3/trae/GetUserInfo";
const CALLBACK_PATH = "/authorize";
/** 本机回调端口（与 dumate2api 一致用 18080：端口被占就明确报错，不静默换） */
const CALLBACK_PORT = 18080;

const HOST_WHITELIST: Record<string, Set<string>> = {
  cn: new Set(["api.trae.cn", "api.trae.com.cn"]),
  intl: new Set([
    "api.trae.ai", "api-sg-central.trae.ai", "api-us-east.trae.ai",
    "grow-normal.trae.ai", "growsg-normal.trae.ai",
    "grow-normal.traeapi.us", "ug-normal.trae.ai", "ug-normal.us.trae.ai",
  ]),
};

export interface TraeOAuthSession {
  state: string;
  verifier: string;
  challenge: string;
  realm: string;
  deviceId: string;
  machineId: string;
  deviceInfo: Record<string, unknown>;
  privateKeyPem: string;
  appVersion: string;
  at: number;
  /** 本机监听命中时的结果 */
  result?: TraeOAuthResult;
  server?: { stop?: (close?: boolean) => void };
}

export interface TraeOAuthResult {
  ok: boolean;
  error?: string;
  accessToken?: string;
  refreshToken?: string;
  uid?: string;
  name?: string;
  expiresAt?: string;
  refreshExpiresAt?: string;
  host?: string;
  realm?: string;
  userRegion?: string;
  deviceId?: string;
  machineId?: string;
  privateKeyPem?: string;
  deviceInfo?: Record<string, unknown>;
}

const SESSION_TTL_MS = 10 * 60 * 1000;
const sessions = new Map<string, TraeOAuthSession>();

function sweep() {
  const now = Date.now();
  for (const [k, v] of sessions) {
    if (now - v.at > SESSION_TTL_MS) {
      try { v.server?.stop?.(true); } catch { /* ignore */ }
      sessions.delete(k);
    }
  }
}

/** base64url 无 padding */
function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomHex(n: number): string {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** device_id：纯数字串，首位 1-9（cn 16 位 / intl 19 位） */
function randomDeviceId(digits: number): string {
  let s = String(1 + Math.floor(Math.random() * 9));
  const bytes = new Uint8Array(digits - 1);
  crypto.getRandomValues(bytes);
  for (const b of bytes) s += String(b % 10);
  return s;
}

/** 生成 P-256 设备密钥对（只把公钥 SPKI PEM 发上游，私钥留本地签 DeviceProof） */
function generateDeviceKey(): { privateKeyPem: string; publicKeyPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" }) as any;
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { privateKeyPem, publicKeyPem };
}

export interface TraeStartResult {
  ok: boolean;
  error?: string;
  url?: string;
  state?: string;
  hint?: string;
  expiresIn?: number;
}

/** 发起登录：生成 PKCE + 设备身份，返回授权 URL */
export function traeOAuthStart(realm: string = "cn"): TraeStartResult {
  sweep();
  const r = realm === "intl" ? "intl" : "cn";
  const state = randomHex(16);                       // 32 hex
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32))); // 43 chars
  const challenge = b64url(new Uint8Array(sha256Bytes(verifier)));
  const { privateKeyPem, publicKeyPem } = generateDeviceKey();
  const machineId = randomHex(16);                   // 32 hex
  const deviceId = randomDeviceId(r === "cn" ? 16 : 19);
  const appVersion = APP_VERSIONS[r];
  const platform = "linux";

  const deviceInfo = {
    DeviceID: deviceId,
    MachineID: machineId,
    PlatformCode: "IDE_PC",
    DeviceType: "PC",
    ClientVersion: appVersion,
    DeviceName: "",
    DeviceModel: "",
    DeviceCPU: "",
    OSInfo: platform,
    DevicePublicKey: publicKeyPem,
    DeviceBrand: "PC",
    OSVersion: platform,
    AppType: "stable",
    ChannelName: "common",
  };

  const callbackUri = `http://127.0.0.1:${CALLBACK_PORT}${CALLBACK_PATH}`;
  const query: Record<string, string> = {
    client_id: CLIENT_ID,
    login_version: "1",
    auth_from: "trae",
    login_channel: "native_ide",
    plugin_version: PLUGIN_VERSION,
    auth_type: "local",
    hide_saas_login: "true",
    redirect: "0",
    login_trace_id: state,
    auth_callback_url: callbackUri,
    machine_id: machineId,
    device_id: deviceId,
    x_device_id: deviceId,
    x_machine_id: machineId,
    x_device_type: platform,
    x_device_brand: "PC",
    x_os_version: platform,
    x_env: "",
    x_app_version: appVersion,
    x_app_type: "stable",
    code_challenge: challenge,
    code_challenge_method: "S256",
    channel_name: "common",
  };
  const url = `${AUTH_URLS[r]}?${new URLSearchParams(query).toString()}`;

  sessions.set(state, {
    state, verifier, challenge, realm: r,
    deviceId, machineId, deviceInfo, privateKeyPem, appVersion,
    at: Date.now(),
  });

  return {
    ok: true,
    url,
    state,
    expiresIn: Math.floor(SESSION_TTL_MS / 1000),
    hint:
      "在浏览器打开授权页并登录。登录后浏览器会跳到 127.0.0.1 打不开（正常）——" +
      "把地址栏那条完整 URL 复制回来，粘到下面的输入框点「完成登录」。",
  };
}

/** 同步 SHA-256（复用 oauth.ts 的实现思路，这里本地放一份避免循环依赖） */
function sha256Bytes(input: string): Uint8Array {
  const B = (globalThis as any).Bun;
  if (B?.CryptoHasher) return new B.CryptoHasher("sha256").update(input).digest();
  throw new Error("缺少 SHA-256 实现");
}

/** 从回调 URL 解析参数 */
export function parseTraeCallbackUrl(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("回调 URL 格式不对"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("回调 URL 协议不对");
  u.searchParams.forEach((v, k) => { out[k] = v; });
  return out;
}

/** trace 提取：loginTraceID / login_trace_id / state（三者一致） */
function traceFrom(params: Record<string, string>): string {
  const primary = params.loginTraceID ?? "";
  const alias = params.login_trace_id ?? "";
  if (primary && alias && primary !== alias) throw new Error("回调参数里的 trace 不一致");
  const st = params.state ?? "";
  const trace = primary || alias || st;
  if (!trace) throw new Error("回调里没找到 trace（loginTraceID / state）");
  if (primary && st && primary !== st) throw new Error("回调参数里的 trace 不一致");
  return trace;
}

/** host 白名单校验 */
function validateHost(raw: string, realm: string): string {
  let h = raw.trim();
  if (!h) return DEFAULT_API[realm];
  if (!h.includes("://")) h = `https://${h}`;
  let u: URL;
  try { u = new URL(h); } catch { throw new Error("回调里的 host 格式不对"); }
  if (u.protocol !== "https:") throw new Error("回调里的 host 必须是 https");
  if (u.username || u.password) throw new Error("回调里的 host 不允许带凭据");
  if (u.pathname !== "" && u.pathname !== "/") throw new Error("回调里的 host 不允许带路径");
  if (u.search || u.hash) throw new Error("回调里的 host 不允许带查询/片段");
  if (u.port && u.port !== "443") throw new Error("回调里的 host 端口不合法");
  const host = u.hostname;
  if (!HOST_WHITELIST[realm].has(host)) throw new Error(`回调里的 host 不在白名单：${host}`);
  return `https://${host}`;
}

/** 从信封里取文本（多别名） */
function pickText(obj: any, keys: string[]): string {
  for (const k of keys) {
    const v = obj?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return "";
}

/** 剥掉 Result/Data 等信封 */
function unwrap(payload: any): any {
  let cur = payload;
  for (let i = 0; i < 5; i++) {
    if (!cur || typeof cur !== "object") break;
    const next = cur.Result ?? cur.result ?? cur.Data ?? cur.data ?? cur.UserInfo ?? cur.userInfo;
    if (next && typeof next === "object") { cur = next; continue; }
    break;
  }
  return cur;
}

/** 换票：AuthCode → token */
async function exchange(
  session: TraeOAuthSession,
  authCode: string,
  host: string,
): Promise<TraeOAuthResult> {
  const body = {
    ClientID: CLIENT_ID,
    AuthCode: authCode,
    CodeVerifier: session.verifier,
    DeviceInfo: session.deviceInfo,
    IDEVersion: session.appVersion,
  };
  const resp = await fetchVia(`${host}${EXCHANGE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-cloudide-token": "" },
    body: JSON.stringify(body),
  }, "");
  const text = await resp.text();
  if (!resp.ok) throw new Error(`换票失败 HTTP ${resp.status}：${text.slice(0, 200)}`);
  let payload: any;
  try { payload = JSON.parse(text); } catch { throw new Error("换票响应不是 JSON"); }
  const err = payload?.ResponseMetadata?.Error ?? payload?.Error ?? payload?.error;
  if (err) throw new Error(`上游报错：${String(err).slice(0, 160)}`);
  const code = payload?.Code ?? payload?.code;
  if (code !== undefined && code !== null && code !== 0 && code !== "0" && code !== "") {
    throw new Error(`上游业务错误 code=${code}`);
  }
  const data = unwrap(payload);
  const token = pickText(data, ["Token", "token", "AccessToken", "accessToken", "access_token"]);
  const refresh = pickText(data, ["RefreshToken", "refreshToken", "refresh_token"]);
  if (!token || !refresh) throw new Error("换票响应里缺 token/refreshToken");
  let uid = pickText(data, ["UserID", "userId", "user_id", "uid"]);
  const name = pickText(data, ["ScreenName", "screenName", "UserName", "userName", "name"]);
  if (!uid) {
    const info = await fetchUserInfo(host, token, session.appVersion);
    uid = info.uid;
  }
  const expiresAt = normalizeExpiry(pickText(data, ["ExpiredAt", "expiredAt", "TokenExpireAt", "tokenExpireAt", "expired_at"]));
  const refreshExpiresAt = normalizeExpiry(pickText(data, ["RefreshExpireAt", "refreshExpireAt", "RefreshExpiredAt", "refreshExpiredAt", "refresh_expired_at"]));
  return {
    ok: true,
    accessToken: token,
    refreshToken: refresh,
    uid,
    name,
    expiresAt,
    refreshExpiresAt,
    host,
    realm: session.realm,
    deviceId: session.deviceId,
    machineId: session.machineId,
    privateKeyPem: session.privateKeyPem,
    deviceInfo: session.deviceInfo,
  };
}

/** 取 UID（换票没给时兜底） */
async function fetchUserInfo(host: string, token: string, appVersion: string): Promise<{ uid: string; name: string }> {
  const resp = await fetchVia(`${host}${USER_INFO_PATH}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-cloudide-token": token,
      "X-Cloudide-Token": token,
      "Authorization": `Cloud-IDE-JWT ${token}`,
    },
    body: JSON.stringify({ ReqSource: "IDE", IDEVersion: appVersion }),
  }, "");
  const text = await resp.text();
  if (!resp.ok) throw new Error(`GetUserInfo 失败 HTTP ${resp.status}`);
  let payload: any;
  try { payload = JSON.parse(text); } catch { return { uid: "", name: "" }; }
  const data = unwrap(payload);
  return {
    uid: pickText(data, ["UserID", "userId", "user_id", "uid"]),
    name: pickText(data, ["ScreenName", "screenName", "UserName", "userName", "name"]),
  };
}

/** 到期时间归一：>1e11 视为 ms；<1e8 视为时长；否则 epoch 秒 */
function normalizeExpiry(v: string): string | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  let sec: number;
  if (n > 1e11) sec = n / 1000;
  else if (n < 1e8) sec = Date.now() / 1000 + n;
  else sec = n;
  return new Date(sec * 1000).toISOString();
}

/** 用粘贴/回调 URL 完成登录 */
export async function traeOAuthComplete(
  state: string,
  callbackUrl: string,
): Promise<TraeOAuthResult> {
  sweep();
  const session = sessions.get(String(state ?? ""));
  if (!session) return { ok: false, error: "登录会话不存在或已过期，请重新发起" };
  let params: Record<string, string>;
  try { params = parseTraeCallbackUrl(callbackUrl); } catch (e) { return { ok: false, error: String(e).slice(0, 140) }; }

  if (params.error || (params.error_code && params.error_code !== "0")) {
    return { ok: false, error: `授权被拒绝：${params.error ?? params.error_code}` };
  }
  let trace: string;
  try { trace = traceFrom(params); } catch (e) { return { ok: false, error: String(e).slice(0, 140) }; }
  if (trace !== session.state) return { ok: false, error: "回调的 trace 与本次登录不匹配" };

  let host: string;
  try { host = validateHost(params.host ?? "", session.realm); } catch (e) { return { ok: false, error: String(e).slice(0, 140) }; }

  // 两种形态：authCodeInfo（换票）或直接 token 对
  const rawCode = params.authCodeInfo;
  if (rawCode) {
    let info: any;
    try { info = JSON.parse(rawCode); } catch { return { ok: false, error: "authCodeInfo 不是合法 JSON" }; }
    const code = pickText(info, ["AuthCode", "authCode", "code"]);
    if (!code) return { ok: false, error: "authCodeInfo 里没有 AuthCode" };
    const expire = info.ExpireAt ?? info.expireAt;
    if (expire !== undefined && expire !== null && expire !== "") {
      const n = Number(expire);
      if (Number.isFinite(n)) {
        const sec = n > 1e11 ? n / 1000 : n < 1e8 ? Date.now() / 1000 + n : n;
        if (sec * 1000 <= Date.now()) return { ok: false, error: "授权码已过期，请重新登录" };
      }
    }
    try {
      const r = await exchange(session, code, host);
      sessions.delete(session.state);
      return r;
    } catch (e) {
      return { ok: false, error: String(e).slice(0, 200) };
    }
  }

  const token = pickText(params, ["accessToken", "access_token", "userJwt", "user_jwt"]);
  const refresh = pickText(params, ["refreshToken", "refresh_token"]);
  if (!token || !refresh) {
    return { ok: false, error: "回调里既没有 authCodeInfo 也没有 token 对" };
  }
  let uid = "";
  let name = "";
  try {
    const info = await fetchUserInfo(host, token, session.appVersion);
    uid = info.uid;
    name = info.name;
  } catch (e) {
    // uid 留空可以接受（面板少显示一个 ID），但这次登录的用户信息没取到，
    // 必须留痕 —— 否则以后发现 uid 是空的时候，完全不知道是哪一步丢的
    logSystem("trae_userinfo_failed", `host=${host} ${String((e as Error)?.message ?? e).slice(0, 160)}`, "warn");
  }
  let userRegion = "";
  const rawUser = params.userInfo;
  if (rawUser) {
    try {
      const d = JSON.parse(rawUser);
      name = pickText(d, ["ScreenName", "screenName", "UserName", "userName"]) || name;
    } catch (e) {
      logSystem("trae_userinfo_parse_failed", `bytes=${String(rawUser).length} ${String((e as Error)?.message ?? e).slice(0, 120)}`, "warn");
    }
  }
  userRegion = params.userRegion ?? "";
  sessions.delete(session.state);
  return {
    ok: true,
    accessToken: token,
    refreshToken: refresh,
    uid,
    name,
    host,
    realm: session.realm,
    userRegion,
    deviceId: session.deviceId,
    machineId: session.machineId,
    privateKeyPem: session.privateKeyPem,
    deviceInfo: session.deviceInfo,
  };
}

/** 本机回调监听（浏览器与 relay 同机时自动完成；异机时用粘贴路径） */
export function traeOAuthListen(state: string): { ok: boolean; error?: string; port?: number } {
  const session = sessions.get(String(state ?? ""));
  if (!session) return { ok: false, error: "登录会话不存在" };
  if (session.server) return { ok: true, port: CALLBACK_PORT };
  try {
    const server = Bun.serve({
      port: CALLBACK_PORT,
      hostname: "127.0.0.1",
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname !== CALLBACK_PATH) return new Response("not found", { status: 404 });
        const hostHeader = req.headers.get("host") ?? "";
        if (hostHeader.toLowerCase() !== `127.0.0.1:${CALLBACK_PORT}`) {
          return new Response("misdirected", { status: 421 });
        }
        const params: Record<string, string> = {};
        u.searchParams.forEach((v, k) => { params[k] = v; });
        const r = await traeOAuthComplete(session.state, u.toString());
        session.result = r;
        const body = r.ok
          ? "<!doctype html><meta charset=utf-8><title>Trae 登录</title><p style='font:16px sans-serif;padding:2rem'>✅ 授权已完成，可以关闭本页。</p>"
          : `<!doctype html><meta charset=utf-8><title>Trae 登录</title><p style='font:16px sans-serif;padding:2rem'>❌ ${escapeHtml(r.error ?? "失败")}</p>`;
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
    return { ok: true, port: CALLBACK_PORT };
  } catch (e) {
    return { ok: false, error: `本机回调监听启动失败（端口 ${CALLBACK_PORT} 可能被占）：${String(e).slice(0, 120)}` };
  }
}

function escapeHtml(s: string): string {
  const map: Record<string, string> = {
    "&": "&",
    "<": "<",
    ">": ">",
    '"': "'",
    "'": "'",
  };
  return s.replace(/[&<>"']/g, c => map[c] ?? c);
}

/** 查询登录状态（本机监听命中时） */
export function traeOAuthStatus(state: string): {
  status: "pending" | "ok" | "error" | "not_found";
  result?: TraeOAuthResult;
} {
  sweep();
  const session = sessions.get(String(state ?? ""));
  if (!session) return { status: "not_found" };
  if (session.result) return { status: session.result.ok ? "ok" : "error", result: session.result };
  return { status: "pending" };
}

/** 取消登录 */
export function traeOAuthCancel(state: string): void {
  const s = sessions.get(String(state ?? ""));
  if (s) {
    try { s.server?.stop?.(true); } catch { /* ignore */ }
    sessions.delete(String(state));
  }
}
