import { fetchVia } from "../net.ts";

/**
 * 统一 OAuth「浏览器登录」框架 —— 免下载桌面端。
 *
 * 设计目标（用户明确要求）：**不要下载任何桌面客户端**，只靠浏览器网页授权拿 token。
 * 因此这里只实现两类流程：
 *   ① device_code（设备码 / PKCE + 轮询）—— 最常见，授权后浏览器跳到自定义 scheme，
 *      凭证由上游服务端记账，**本机不用监听端口**；
 *   ② browser_callback（浏览器回调 + PKCE）—— 需要一个 redirect_uri，回调由本机
 *      回环监听接住（dumate2api 的 127.0.0.1:18080 方案）。
 *
 * 流程生命周期：
 *   start()  → 生成 PKCE + nonce，记在内存 pending 表 → 返回给用户打开的授权 URL
 *   poll()   → 用户点「完成」后调；查上游取票端点，pending/ok/error
 *   （浏览器回调型在 redirect 命中时直接换票，落盘到 pending 表，poll 立即返回 ok）
 *
 * pending 表**只放内存**：登录窗口 5 分钟，发起与轮询必然同一个服务进程；
 * 落盘反而要处理跨进程清理。
 */

export type OAuthFlowType = "device_code" | "browser_callback";

export interface OAuthProviderDef {
  /** provider 标识（如 qoder / codebuddy / trae） */
  id: string;
  flow: OAuthFlowType;
  /** 授权页地址（device_code 型会拼 PKCE 参数） */
  authorizeUrl?: string;
  /** 取票端点（轮询用） */
  tokenUrl?: string;
  /** 浏览器回调型：换票端点 */
  exchangeUrl?: string;
  /** 回调监听地址（browser_callback 型） */
  redirectUri?: string;
  /** 固定 client_id */
  clientId?: string;
  /** 固定 scope（空格分隔） */
  scope?: string;
  /** 额外固定参数 */
  params?: Record<string, string>;
  /** 上游业务错误码 → 友好提示（可选） */
  errorHints?: Record<string, string>;
}

export interface OAuthStartResult {
  ok: boolean;
  error?: string;
  /** 让用户打开的授权 URL */
  url?: string;
  /** 本次流程的句柄（nonce / state），poll 时带回来 */
  handle?: string;
  /** 提示文案 */
  hint?: string;
  expiresIn?: number;
}

export interface OAuthPollResult {
  status: "pending" | "ok" | "error";
  error?: string;
  /** 成功时：写回实例的凭据 */
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
  /** 其他补充字段（uid / machineId / region ...） */
  extra?: Record<string, unknown>;
  /** 授权 URL（回调型：首次 start 时也可返回） */
  url?: string;
  hint?: string;
}

interface PendingFlow {
  def: OAuthProviderDef;
  verifier: string;
  challenge: string;
  nonce: string;
  at: number;
  region?: string;
  /** 回调型：回调命中后暂存的结果 */
  result?: OAuthPollResult;
  /** 回调型：本地监听端口 */
  server?: unknown;
}

const FLOW_TIMEOUT_MS = 5 * 60 * 1000;
const pending = new Map<string, PendingFlow>();

function sweep() {
  const now = Date.now();
  for (const [k, v] of pending) {
    if (now - v.at > FLOW_TIMEOUT_MS) {
      try { (v.server as { close?: () => void })?.close?.(); } catch { /* ignore */ }
      pending.delete(k);
    }
  }
}

/** PKCE：43~128 个 unreserved 字符，S256 后 base64url 去 padding（长度与字符集都要对） */
export function generatePKCE(): { verifier: string; challenge: string } {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const len = 43 + Math.floor(Math.random() * 86);
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let verifier = "";
  for (let i = 0; i < len; i++) verifier += alphabet[bytes[i] % alphabet.length];
  const digest = new Uint8Array(awaitlessSha256(verifier));
  const challenge = base64Url(digest);
  return { verifier, challenge };
}

/** 同步 SHA-256（Bun/Node 的 crypto.subtle 是异步的，这里用同步实现避免 start 变 async） */
function awaitlessSha256(input: string): Uint8Array {
  // Bun 暴露同步哈希；Node 22+ 也有 createHash。此处优先 Bun API。
  const B = (globalThis as any).Bun;
  if (B?.CryptoHasher) {
    return new B.CryptoHasher("sha256").update(input).digest();
  }
  // 兜底：用 WebCrypto（异步）不可用时的纯 JS 实现 —— 只在极端环境触发
  return sha256Sync(input);
}

/** 纯 JS SHA-256（同步兜底，标准实现） */
function sha256Sync(input: string): Uint8Array {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const withPad = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64);
  withPad.set(bytes);
  withPad[bytes.length] = 0x80;
  const dv = new DataView(withPad.buffer);
  dv.setUint32(withPad.length - 4, bitLen >>> 0, false);
  dv.setUint32(withPad.length - 8, Math.floor(bitLen / 0x100000000), false);
  const w = new Uint32Array(64);
  for (let off = 0; off < withPad.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  H.forEach((v, i) => odv.setUint32(i * 4, v, false));
  return out;
}

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

export function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 发起一次登录：返回授权 URL + 句柄 */
export function startOAuth(
  def: OAuthProviderDef,
  opts: { region?: string; proxy?: string } = {},
): OAuthStartResult {
  sweep();
  const { verifier, challenge } = generatePKCE();
  const nonce = crypto.randomUUID();
  const flow: PendingFlow = { def, verifier, challenge, nonce, at: Date.now(), region: opts.region };
  pending.set(nonce, flow);

  if (!def.authorizeUrl) return { ok: false, error: `provider ${def.id} 未配置 authorizeUrl` };

  const q = new URLSearchParams({
    nonce,
    challenge,
    challenge_method: "S256",
    client_id: def.clientId ?? "",
    ...(def.scope ? { scope: def.scope } : {}),
    ...(def.params ?? {}),
    ...(def.redirectUri ? { redirect_uri: def.redirectUri } : {}),
  });
  const url = def.authorizeUrl.includes("?")
    ? `${def.authorizeUrl}&${q.toString()}`
    : `${def.authorizeUrl}?${q.toString()}`;

  return {
    ok: true,
    url,
    handle: nonce,
    expiresIn: Math.floor(FLOW_TIMEOUT_MS / 1000),
    hint: def.flow === "device_code"
      ? "在浏览器里打开上面的地址并登录目标账号。登录完成后浏览器会跳到一个打不开的页面（正常），回到这里点「完成」即可。"
      : "在浏览器里打开上面的地址并登录。授权完成后会自动回到本页。",
  };
}

/** 轮询取票（device_code 型） */
export async function pollOAuth(
  handle: string,
  opts: { proxy?: string } = {},
): Promise<OAuthPollResult> {
  sweep();
  const flow = pending.get(String(handle ?? ""));
  if (!flow) return { status: "error", error: "登录已失效或不存在，请重新发起" };
  if (Date.now() - flow.at > FLOW_TIMEOUT_MS) {
    pending.delete(handle);
    return { status: "error", error: "登录超时（5 分钟），请重新发起" };
  }
  // 回调型：回调已经换好票了
  if (flow.result) {
    const r = flow.result;
    pending.delete(handle);
    return r;
  }
  if (flow.def.flow !== "device_code" || !flow.def.tokenUrl) {
    return { status: "pending", hint: "等待浏览器回调…" };
  }

  const q = new URLSearchParams({
    nonce: flow.nonce,
    verifier: flow.verifier,
    challenge_method: "S256",
  });
  const url = `${flow.def.tokenUrl}?${q.toString()}`;
  let resp;
  try {
    resp = await fetchVia(url, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": "Mozilla/5.0 (myrelay-oauth)" },
    }, opts.proxy ?? "");
  } catch (e) {
    return { status: "error", error: `取票请求失败：${String(e).slice(0, 120)}` };
  }
  const text = await resp.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON */ }

  // 404 = 还没授权（qoder 实测口径）；pending / authorization_pending 同义
  if (resp.status === 404 || data?.error === "authorization_pending" || data?.code === 11217) {
    return { status: "pending", hint: "还没完成授权，继续等…" };
  }
  if (!resp.ok) {
    return { status: "error", error: `取票失败 HTTP ${resp.status} ${text.slice(0, 160)}` };
  }

  const accessToken = data?.token ?? data?.access_token ?? data?.accessToken ?? data?.data?.accessToken ?? data?.data?.token;
  if (!accessToken) {
    return { status: "pending", hint: "还没完成授权，继续等…" };
  }
  pending.delete(handle);
  return {
    status: "ok",
    accessToken: String(accessToken),
    refreshToken: String(data?.refresh_token ?? data?.refreshToken ?? data?.data?.refreshToken ?? ""),
    expiresAt: data?.expires_at ?? data?.expiresAt ?? data?.data?.expiresAt ?? undefined,
    extra: { raw: data },
  };
}

/** 取消一次登录 */
export function cancelOAuth(handle: string): void {
  const flow = pending.get(String(handle ?? ""));
  if (flow) {
    try { (flow.server as { close?: () => void })?.close?.(); } catch { /* ignore */ }
    pending.delete(handle);
  }
}

/** 清掉所有过期流程（定时器不常驻，由 start/poll 时顺带清扫） */
export function sweepOAuth(): void {
  sweep();
}
