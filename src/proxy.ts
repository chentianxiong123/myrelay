/**
 * 出口代理池 —— 照 9router 移植到 Bun/TS。
 *
 * 参考 decolua/9router：
 *   src/lib/network/connectionProxy.js  (pickProxyPoolId / resolveConnectionProxyConfig)
 *   open-sse/utils/proxyFetch.js        (strictProxy 防泄漏 / 回退)
 *   open-sse/services/opencodeTlsClient.js (wreq-js TLS 指纹 + proxy session)
 *   src/sse/services/auth.js             (池选择上下文)
 *
 * 关键（踩坑记录）：
 *   不要用 undici ProxyAgent —— Bun 下不生效，且破坏 free 层依赖的 TLS 指纹。
 *   wreq-js 自带 TCP+TLS 层（17 cipher 指纹，实测 200），代理通过
 *   createSession({ proxy }) 在 transport 层隧道，TLS 指纹不被牺牲。
 *   wreq session 创建时固定代理，所以按代理 URL 缓存 session（9router 同款）。
 */
const OPENCODE_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384", "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA", "ECDHE-RSA-AES128-SHA", "ECDHE-ECDSA-AES256-SHA", "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256", "AES256-GCM-SHA384", "AES128-SHA", "AES256-SHA",
].join(":");

export interface ProxyPool {
  id: string;
  name?: string;
  proxyUrl: string;
  noProxy?: string;
  isActive?: boolean;
  strictProxy?: boolean;
}

export type ProxyStrategy = "none" | "round-robin" | "random";

export interface ProxyConfig {
  pools: ProxyPool[];
  strategy?: ProxyStrategy;
  poolId?: string;
}

const rotateState = new Map<string, { index: number }>();
const sessionsByProxy = new Map<string, Promise<any>>();
const SESSIONS_MAX = 8;

/** 供测试重置 */
export function resetProxyState(): void {
  rotateState.clear();
  for (const p of sessionsByProxy.values()) p?.then?.((s: any) => s?.close?.()).catch(() => {});
  sessionsByProxy.clear();
}

/** 从池 id 列表按策略选一个（照 9router pickProxyPoolId） */
export function pickProxy(poolIds: string[], strategy: ProxyStrategy, providerId: string): string | null {
  if (!poolIds || poolIds.length === 0) return null;
  if (poolIds.length === 1) return poolIds[0];
  if (strategy === "round-robin") {
    const state = rotateState.get(providerId) || { index: -1 };
    state.index = (state.index + 1) % poolIds.length;
    rotateState.set(providerId, state);
    return poolIds[state.index];
  }
  if (strategy === "random") return poolIds[Math.floor(Math.random() * poolIds.length)];
  return poolIds[0];
}

const ALLOWED_SCHEMES = ["http:", "https:", "socks5:", "socks4:", "socks5h:", "socks4a:"];
export function validateProxyUrl(url: string): string | null {
  if (!url) return null;
  if (/[\n\r`$]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (!ALLOWED_SCHEMES.includes(parsed.protocol)) return null;
    return parsed.href;
  } catch { return null; }
}

function bypassNoProxy(targetUrl: string, noProxy: string): boolean {
  if (!noProxy) return false;
  let host: string;
  try { host = new URL(targetUrl).hostname; } catch { return false; }
  const lower = host.toLowerCase();
  return noProxy.split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
    .some(suffix => lower === suffix || lower.endsWith(`.${suffix}`) || lower.endsWith(suffix));
}

export interface ResolvedProxy {
  url: string | null;
  strict: boolean;
  source: "pool" | "none";
  poolId: string | null;
}

/** 解析本次请求要用的代理（照 9router resolveConnectionProxyConfig） */
export function resolveProxy(cfg: ProxyConfig | undefined, providerId: string, targetUrl: string): ResolvedProxy {
  const empty: ResolvedProxy = { url: null, strict: false, source: "none", poolId: null };
  if (!cfg || !cfg.pools || cfg.pools.length === 0) return empty;
  const active = cfg.pools.filter(p => p.isActive !== false && validateProxyUrl(p.proxyUrl));
  if (active.length === 0) return empty;

  let chosen: ProxyPool | undefined;
  if (cfg.strategy && cfg.strategy !== "none") {
    const id = pickProxy(active.map(p => p.id), cfg.strategy, providerId);
    chosen = active.find(p => p.id === id);
  } else if (cfg.poolId === "__none__") {
    return empty;
  } else if (cfg.poolId) {
    chosen = active.find(p => p.id === cfg.poolId);
  } else {
    chosen = active[0];
  }
  if (!chosen) return empty;

  const url = validateProxyUrl(chosen.proxyUrl)!;
  if (bypassNoProxy(targetUrl, chosen.noProxy || "")) {
    return { url: null, strict: !!chosen.strictProxy, source: "pool", poolId: chosen.id };
  }
  return { url, strict: !!chosen.strictProxy, source: "pool", poolId: chosen.id };
}

/** wreq session key：去掉凭据，只留 scheme://host:port（照 9router normalizeProxyKey） */
function proxyKey(url: string): string {
  if (!url) return "";
  try {
    const p = new URL(url);
    return `${p.protocol}//${p.hostname}${p.port ? `:${p.port}` : ""}`;
  } catch { return url; }
}

async function buildSession(proxyUrl: string): Promise<any> {
  const wreq: any = await import("wreq-js");
  if (typeof wreq.createSession !== "function") throw new Error("wreq-js 缺少 createSession");
  const session = await wreq.createSession({
    emulation: { tlsOptions: { cipherList: OPENCODE_CIPHER_LIST } },
    ...(proxyUrl ? { proxy: proxyUrl } : {}),
  });
  return Object.assign(session, { __proxyKey: proxyKey(proxyUrl) });
}

async function loadSession(proxyUrl: string): Promise<any> {
  const key = proxyKey(proxyUrl);
  if (!sessionsByProxy.has(key)) {
    if (sessionsByProxy.size >= SESSIONS_MAX) {
      const oldestKey = sessionsByProxy.keys().next().value as string;
      const oldest = sessionsByProxy.get(oldestKey);
      sessionsByProxy.delete(oldestKey);
      oldest?.then?.((s: any) => s?.close?.()).catch(() => {});
    }
    const promise = buildSession(proxyUrl).catch((e) => { sessionsByProxy.delete(key); throw e; });
    sessionsByProxy.set(key, promise);
  }
  return sessionsByProxy.get(key)!;
}

export interface ProxyFetchResult {
  response: Response;
  via: string | null;
}

/**
 * 发请求：无代理走 Bun 原生 fetch（指纹已验证可过）；
 * 有代理走 wreq-js session（TLS 指纹 + transport 层代理隧道，照 9router）。
 *
 * strictProxy=true 时代理不可用直接失败，禁止回退直连（防 IP 泄漏）。
 */
export async function proxyFetch(
  url: string,
  init: RequestInit,
  proxy: ResolvedProxy,
): Promise<ProxyFetchResult> {
  if (!proxy.url) {
    return { response: await fetch(url, init), via: null };
  }
  const session = await loadSession(proxy.url);
  const headers: Record<string, string> = {};
  if (init.headers) {
    if (init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = v; });
    else Object.assign(headers, init.headers);
  }
  const opts: Record<string, unknown> = {
    method: init.method || "GET",
    headers,
    redirect: "follow",
    timeout: 120000,
  };
  if (init.body !== undefined) opts.body = init.body;
  const res: any = await session.fetch(url, opts);
  const outHeaders: Record<string, string> = {};
  res.headers?.forEach?.((v: string, k: string) => { outHeaders[k] = v; });
  if (proxy.url) outHeaders["x-myrelay-proxy-via"] = session.__proxyKey || "wreq-proxy";
  return {
    response: new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders }),
    via: session.__proxyKey,
  };
}

export { proxyKey };
export const __test__ = { OPENCODE_CIPHER_LIST, proxyKey, sessionsByProxy, rotateState };
