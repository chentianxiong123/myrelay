/**
 * 多元路由网关 —— 照 9router 的 connections × proxy pools 模型移植。
 *
 * 一条"路"(Connection) = 身份(auth) × 出口(egress) × session 种子 × 协议
 *   身份：匿名 public（可多个不同 session）/ 带 Zen key（多个）
 *   出口：直连 / http / https / socks5 / socks4（ipv4 / ipv6 均可）
 * 多条路并存，按策略（round-robin / random / sticky / health）选一条。
 *
 * 参考 decolua/9router：
 *   src/lib/network/connectionProxy.js  (pickProxyPoolId)
 *   open-sse/services/opencodeTlsClient.js (wreq-js TLS 指纹 + proxy session)
 *
 * 关键（踩坑）：undici ProxyAgent 在 Bun 下不生效且破坏 TLS 指纹；
 *   wreq-js 自带 17-cipher ClientHello（cipher hash 5b57614c22b0，与 Bun 一致），
 *   代理通过 createSession({proxy}) 在 transport 层隧道，指纹不被牺牲。
 */
const OPENCODE_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384", "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA", "ECDHE-RSA-AES128-SHA", "ECDHE-ECDSA-AES256-SHA", "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256", "AES256-GCM-SHA384", "AES128-SHA", "AES256-SHA",
].join(":");

export interface Connection {
  id: string;
  name?: string;
  isActive?: boolean;
  /** 身份：匿名 public 或带 key */
  auth?: { type: "public" | "key"; apiKey?: string };
  /** 该路固定使用的 session 种子（多 Anonymous 会话用不同种子区分） */
  sessionSeed?: string;
  /** 出口 */
  egress?: {
    type: "direct" | "proxy";
    /** 引用 proxy.pools 的池 id（优先于内联 proxyUrl） */
    poolId?: string;
    proxyUrl?: string;
    noProxy?: string;
    strictProxy?: boolean;
  };
  /** 模型白名单：该路只服务这些模型（空 = 所有） */
  models?: string[];
  /** 选路权重（random 时的相对权重，默认 1） */
  weight?: number;
}

export type RouteStrategy = "round-robin" | "random" | "sticky" | "health";

/** 代理池（9router 风格，独立可复用） */
export interface ProxyPool {
  id: string;
  name?: string;
  proxyUrl: string;
  noProxy?: string;
  isActive?: boolean;
  strictProxy?: boolean;
  testStatus?: string;
  lastTestedAt?: string;
}

export interface RouteConfig {
  connections: Connection[];
  pools?: ProxyPool[];
  strategy?: RouteStrategy;
  /** 健康冷却时长（毫秒），health 策略用 */
  cooldownMs?: number;
}

/** 选中一条路后解析出的发送参数 */
export interface SelectedRoute {
  connection: Connection;
  auth: string;
  sessionSeed: string | null;
  proxyUrl: string | null;
  strict: boolean;
  /** 响应头里的代理标记 */
  via: string | null;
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

/** 轮转 / 冷却 状态（内存，进程重启归零 —— 9router 同款） */
const rotateState = new Map<string, { index: number }>();
const cooldownUntil = new Map<string, number>(); // id -> 冷却到期时间戳

export function resetProxyState(): void {
  rotateState.clear();
  cooldownUntil.clear();
  for (const p of sessionsByProxy.values()) p?.then?.((s: any) => s?.close?.()).catch(() => {});
  sessionsByProxy.clear();
}

/** 标记一条路失败，health 策略下暂时冷却它 */
export function markRouteFailed(id: string, cooldownMs = 30000): void {
  cooldownUntil.set(id, Date.now() + cooldownMs);
}

/** 过滤出可用的路（active + 模型匹配 + 未冷却） */
export function availableRoutes(cfg: RouteConfig | undefined, model: string): Connection[] {
  if (!cfg || !cfg.connections || cfg.connections.length === 0) return [];
  const now = Date.now();
  return cfg.connections.filter(c => {
    if (c.isActive === false) return false;
    if (c.models && c.models.length > 0 && !c.models.includes(model)) return false;
    const until = cooldownUntil.get(c.id) ?? 0;
    return until <= now;
  });
}

/** 按策略选一条路。providerId 用于 sticky/round-robin 独立状态。 */
export function selectRoute(
  cfg: RouteConfig | undefined,
  model: string,
  providerId: string,
  sessionKey: string,
): SelectedRoute | null {
  const routes = availableRoutes(cfg, model);
  if (routes.length === 0) return null;

  let chosen: Connection;
  const strategy = cfg!.strategy ?? "round-robin";
  if (strategy === "sticky") {
    // 同一 session 固定走同一条路（按 id hash 映射）
    const idx = hashString(sessionKey) % routes.length;
    chosen = routes[idx];
  } else if (strategy === "random") {
    // 带权随机
    const weights = routes.map(r => Math.max(1, r.weight ?? 1));
    const total = weights.reduce((a, b) => a + b, 0);
    let pick = Math.random() * total;
    chosen = routes[routes.length - 1];
    for (let i = 0; i < routes.length; i++) {
      pick -= weights[i];
      if (pick <= 0) { chosen = routes[i]; break; }
    }
  } else {
    // round-robin / health 都走轮转（health 额外做了冷却过滤）
    const state = rotateState.get(providerId) || { index: -1 };
    state.index = (state.index + 1) % routes.length;
    rotateState.set(providerId, state);
    chosen = routes[state.index];
  }

  const authType = chosen.auth?.type ?? "public";
  const auth = authType === "key" && chosen.auth?.apiKey
    ? chosen.auth.apiKey
    : "public";
  const egress = chosen.egress;
  let proxyUrl: string | null = null;
  let strict = false;
  let noProxy = egress?.noProxy || "";
  // 优先：egress.poolId 引用 proxy.pools（9router 风格）
  if (egress?.type === "proxy" && egress.poolId) {
    const pool = cfg!.pools?.find(p => p.id === egress.poolId && p.isActive !== false);
    if (pool) {
      const v = validateProxyUrl(pool.proxyUrl);
      if (v) { proxyUrl = v; noProxy = pool.noProxy || ""; strict = !!pool.strictProxy; }
    }
  }
  // 回退：内联 proxyUrl
  if (!proxyUrl && egress?.type === "proxy" && egress.proxyUrl) {
    const v = validateProxyUrl(egress.proxyUrl);
    if (v) { proxyUrl = v; strict = !!egress.strictProxy; }
  }
  if (proxyUrl && bypassNoProxy(proxyUrl, noProxy)) proxyUrl = null;
  return {
    connection: chosen,
    auth,
    sessionSeed: chosen.sessionSeed ?? null,
    proxyUrl,
    strict,
    via: proxyUrl ? proxyKey(proxyUrl) : null,
  };
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function bypassNoProxy(targetUrl: string, noProxy: string): boolean {
  if (!noProxy) return false;
  let host: string;
  try { host = new URL(targetUrl).hostname; } catch { return false; }
  const lower = host.toLowerCase();
  return noProxy.split(",").map(s => s.trim().toLowerCase()).filter(Boolean)
    .some(suffix => lower === suffix || lower.endsWith(`.${suffix}`) || lower.endsWith(suffix));
}

export function proxyKey(url: string): string {
  if (!url) return "";
  try {
    const p = new URL(url);
    return `${p.protocol}//${p.hostname}${p.port ? `:${p.port}` : ""}`;
  } catch { return url; }
}

/** wreq session 按代理 URL 缓存（wreq session 创建时固定代理） */
const sessionsByProxy = new Map<string, Promise<any>>();
const SESSIONS_MAX = 8;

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
      sessionsByProxy.get(oldestKey)?.then?.((s: any) => s?.close?.()).catch(() => {});
      sessionsByProxy.delete(oldestKey);
    }
    const promise = buildSession(proxyUrl).catch((e) => { sessionsByProxy.delete(key); throw e; });
    sessionsByProxy.set(key, promise);
  }
  return sessionsByProxy.get(key)!;
}

export interface ProxyFetchResult { response: Response; via: string | null }

/**
 * 发送：无代理走 Bun 原生 fetch（真指纹）；有代理走 wreq-js session（贴 Bun cipher hash + transport 隧道）。
 */
export async function fetchViaRoute(
  url: string,
  init: RequestInit,
  route: SelectedRoute,
): Promise<ProxyFetchResult> {
  if (!route.proxyUrl) {
    return { response: await fetch(url, init), via: null };
  }
  const session = await loadSession(route.proxyUrl);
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
  outHeaders["x-myrelay-route"] = route.connection.id;
  if (route.via) outHeaders["x-myrelay-proxy-via"] = route.via;
  return {
    response: new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders }),
    via: route.via,
  };
}

export const __test__ = { OPENCODE_CIPHER_LIST, proxyKey, hashString, sessionsByProxy, rotateState, cooldownUntil };
