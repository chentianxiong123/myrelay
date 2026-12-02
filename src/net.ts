/**
 * 极简网络层：发一个请求，要么直连，要么走一个 HTTP/SOCKS5 代理。
 *
 * 这里不做选池、不做配置抽象 —— 每个 provider 自己决定用哪个代理。
 * opencode 需要 TLS 指纹伪装，所以代理走 wreq-js（自带 17 cipher，
 * 与 Bun ClientHello 的 cipher hash 5b57614c22b0 一致）。
 * 其他 provider 若不需要指纹，可直接用 Bun 原生 fetch + undici。
 */
const OPENCODE_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384", "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA", "ECDHE-RSA-AES128-SHA", "ECDHE-ECDSA-AES256-SHA", "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256", "AES256-GCM-SHA384", "AES128-SHA", "AES256-SHA",
].join(":");

const sessionsByProxy = new Map<string, Promise<any>>();
const SESSIONS_MAX = 8;

function proxyKey(url: string): string {
  try { const p = new URL(url); return `${p.protocol}//${p.hostname}${p.port ? `:${p.port}` : ""}`; }
  catch { return url; }
}

async function getSession(proxyUrl: string): Promise<any> {
  const key = proxyKey(proxyUrl);
  if (!sessionsByProxy.has(key)) {
    if (sessionsByProxy.size >= SESSIONS_MAX) {
      const k = sessionsByProxy.keys().next().value as string;
      sessionsByProxy.get(k)?.then?.((s: any) => s?.close?.()).catch(() => {});
      sessionsByProxy.delete(k);
    }
    const p = buildSession(proxyUrl).catch(e => { sessionsByProxy.delete(key); throw e; });
    sessionsByProxy.set(key, p);
  }
  return sessionsByProxy.get(key)!;
}

async function buildSession(proxyUrl: string): Promise<any> {
  const wreq: any = await import("wreq-js");
  const session = await wreq.createSession({
    emulation: { tlsOptions: { cipherList: OPENCODE_CIPHER_LIST } },
    proxy: proxyUrl,
  });
  return Object.assign(session, { __proxyKey: proxyKey(proxyUrl) });
}

/** 发请求：proxyUrl 为空走 Bun 原生 fetch；否则走 wreq-js 指纹代理。 */
export async function netFetch(
  url: string,
  init: RequestInit,
  proxyUrl?: string,
  opts?: ProxyOpts,
): Promise<{ response: Response; via: string | null }> {
  const egress = resolveEgress(url, proxyUrl, opts);
  if (egress.mode === "direct") return { response: await fetch(url, init), via: null };
  const session = await getSession(egress.proxyUrl);
  const headers: Record<string, string> = {};
  if (init.headers) {
    if (init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = v; });
    else Object.assign(headers, init.headers);
  }
  const wreqOpts: Record<string, unknown> = {
    method: init.method || "GET", headers, redirect: "follow", timeout: 120000,
  };
  if (init.body !== undefined) wreqOpts.body = init.body;
  const res: any = await session.fetch(url, wreqOpts);
  const outHeaders: Record<string, string> = {};
  res.headers?.forEach?.((v: string, k: string) => { outHeaders[k] = v; });
  return {
    response: new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders }),
    via: session.__proxyKey,
  };
}

/** 取代理 URL 的协议（小写，含冒号）；解析失败返回空串。 */
function schemeOf(proxyUrl: string): string {
  try { return new URL(proxyUrl).protocol.toLowerCase(); } catch { return ""; }
}

/** 取 URL 的 hostname（小写）；解析失败返回空串。 */
function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}

/**
 * noProxy 匹配：`*` 全匹配；`.example.com` 匹配 example.com 及子域；
 * `example.com` 匹配自身及子域。空列表不匹配任何。
 */
export function noProxyMatch(host: string, list: string): boolean {
  const h = host.toLowerCase();
  for (const raw of list.split(/[\s,]+/)) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    if (p === "*") return true;
    if (p.startsWith(".")) {
      if (h === p.slice(1) || h.endsWith(p)) return true;
    } else {
      if (h === p || h.endsWith("." + p)) return true;
    }
  }
  return false;
}

export interface ProxyOpts {
  /** 严格代理：代理必须存在且必须成功，失败不回退直连 */
  strictProxy?: boolean;
  /** 直连白名单（逗号分隔），命中则绕过代理 */
  noProxy?: string;
}

/** 决定出站模式：直连 或 走代理。严格模式缺代理会抛错（不偷偷直连）。 */
function resolveEgress(
  url: string,
  proxyUrl: string | undefined,
  opts?: ProxyOpts,
): { mode: "direct" } | { mode: "proxy"; proxyUrl: string } {
  const host = hostOf(url);
  // 显式直连白名单：用户选择，不算泄 IP（即使 strictProxy=true）
  if (host && opts?.noProxy && noProxyMatch(host, opts.noProxy)) return { mode: "direct" };
  if (!proxyUrl) {
    // 严格模式要求代理，但没配 → 直接报错，绝不偷偷直连
    if (opts?.strictProxy) {
      throw new Error("proxy required but none configured (strictProxy=true)");
    }
    return { mode: "direct" };
  }
  return { mode: "proxy", proxyUrl };
}

/**
 * 通用 provider 出站：不带指纹、按代理协议分流。
 *  - 空代理      → Bun 原生 fetch（直连；strictProxy=true 时抛错）
 *  - noProxy 命中 → 直连（用户显式白名单）
 *  - http/https  → Bun 原生 fetch + `proxy` 选项（不改 TLS 指纹；强制 respectNoProxy:false，
 *                  防止机器 NO_PROXY 环境变量绕过我们显式配置的代理而泄真实 IP）
 *  - socks5/其它 → wreq-js（Bun 原生 fetch 的 proxy 选项只认 http/https）
 *
 * 代理配置了但失败 → 抛错（provider 捕获后返回 502），**绝不回退直连**（防泄 IP）。
 * 只有 opencodezen 需要 opencode 指纹，所以它继续走 netFetch；这里供
 * openai/anthropic/cloudflare/codebuddy/qoder 等普通 provider 使用，
 * 让面板里填的出口代理真正生效（此前它们用裸 fetch 忽略了 instance.proxy）。
 */
export async function fetchVia(
  url: string,
  init: RequestInit,
  proxyUrl?: string,
  opts?: ProxyOpts,
): Promise<Response> {
  const egress = resolveEgress(url, proxyUrl, opts);
  if (egress.mode === "direct") return fetch(url, init);
  const scheme = schemeOf(egress.proxyUrl);
  if (scheme === "http:" || scheme === "https:") {
    // 对象形式 + respectNoProxy:false：机器 NO_PROXY 不能绕过显式代理（否则泄 IP）
    return fetch(url, { ...init, proxy: { url: egress.proxyUrl, respectNoProxy: false } });
  }
  // socks5 / socks5h / 其他 → wreq-js（自带 opencode 指纹，Bun proxy 选项不支持 socks）
  const { response } = await netFetch(url, init, egress.proxyUrl, opts);
  return response;
}

/** 测试一个代理是否可用（面板用） */
/** IP 回显端点（按顺序尝试，全部 HTTPS）。 */
const ECHO_ENDPOINTS = [
  "https://www.cloudflare.com/cdn-cgi/trace",
  "https://api.ipify.org",
  "https://ifconfig.me/ip",
];

/** 从回显响应文本里提取公网 IP（支持 Cloudflare trace 的 ip= 行和纯文本）。 */
function parseEgressIp(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*ip=(\S+)/);
    if (m) return m[1];
  }
  const t = text.trim();
  if (t.length > 3 && /^[0-9a-fA-F:.\[\]]+$/.test(t) && (t.includes(".") || t.includes(":"))) {
    return t;
  }
  return "";
}

/** 通过指定出口（空=直连）查询公网 IP；strictProxy 强制走代理。 */
async function probeEgressIp(
  proxyUrl: string,
  opts?: ProxyOpts,
): Promise<{ ip: string; status: number; latencyMs: number }> {
  let lastErr: unknown;
  for (const ep of ECHO_ENDPOINTS) {
    try {
      const t0 = Date.now();
      // 走与真实请求相同的出口：fetchVia（http/https→Bun 原生，socks→wreq）
      const resp = await fetchVia(ep, { method: "GET" }, proxyUrl, opts);
      const latencyMs = Date.now() - t0;
      if (!resp.ok) { lastErr = new Error(`egress probe status ${resp.status}`); continue; }
      const ip = parseEgressIp(await resp.text());
      if (ip) return { ip, status: resp.status, latencyMs };
      lastErr = new Error("egress probe returned no IP");
    } catch (e) { lastErr = e; }
  }
  throw lastErr ?? new Error("all egress IP probes failed");
}

export interface ProxyTestResult {
  ok: boolean;
  status?: number;
  /** 走该出口观察到的公网 IP */
  ip?: string;
  /** 直连（无代理）的公网 IP，用于对照是否走了代理 */
  directIp?: string;
  /** 使用的代理标识（scheme://host:port，不含凭据）；直连为 null */
  via?: string | null;
  /** 出口延迟 */
  latencyMs?: number;
  /** 出口 IP 与直连一致：代理可能未生效或透明 */
  warning?: string;
  error?: string;
}

/** 测试一个代理：返回出口公网 IP，并直连对照，确认真走了代理没泄真实 IP。 */
export async function testProxy(proxyUrl: string): Promise<ProxyTestResult> {
  const url = String(proxyUrl ?? "").trim();
  try {
    const via = url ? proxyKey(url) : null;
    const proxied = await probeEgressIp(url, url ? { strictProxy: true } : undefined);
    let directIp: string | undefined;
    if (url) {
      try { directIp = (await probeEgressIp("")).ip; } catch { /* 直连失败不算测试失败 */ }
    }
    const leak = url && directIp !== undefined && directIp === proxied.ip;
    return {
      ok: true,
      status: proxied.status,
      ip: proxied.ip,
      directIp,
      via,
      latencyMs: proxied.latencyMs,
      ...(leak ? { warning: "出口 IP 与直连一致：代理可能未生效或为透明代理" } : {}),
    };
  } catch (e: any) {
    return { ok: false, error: String(e.message ?? e).slice(0, 160) };
  }
}

export const __test__ = { OPENCODE_CIPHER_LIST, proxyKey, sessionsByProxy, schemeOf, noProxyMatch, parseEgressIp };

export function resetNetState(): void {
  for (const p of sessionsByProxy.values()) p?.then?.((s: any) => s?.close?.()).catch(() => {});
  sessionsByProxy.clear();
}
