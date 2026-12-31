/**
 * 极简网络层：发一个请求，要么直连，要么走一个 HTTP/SOCKS5 代理。
 *
 * 这里不做选池、不做配置抽象 —— 每个 provider 自己决定用哪个代理。
 * opencode 需要 TLS 指纹伪装，所以代理走 wreq-js（自带 17 cipher，
 * 与 Bun ClientHello 的 cipher hash 5b57614c22b0 一致）。
 * 其他 provider 若不需要指纹，可直接用 Bun 原生 fetch + undici。
 */
import { resolve4, resolve6 } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createHash } from "node:crypto";
import { isEchProxy, readConfigFile } from "./config.ts";

const OPENCODE_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256", "TLS_AES_256_GCM_SHA384", "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256", "ECDHE-RSA-AES128-GCM-SHA256", "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384", "ECDHE-ECDSA-CHACHA20-POLY1305", "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA", "ECDHE-RSA-AES128-SHA", "ECDHE-ECDSA-AES256-SHA", "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256", "AES256-GCM-SHA384", "AES128-SHA", "AES256-SHA",
].join(":");

const sessionsByProxy = new Map<string, Promise<any>>();
/** 会话缓存上限（可配：config.json 的 sessionMax，热重载生效） */
let sessionsMax = 8;

export function setSessionCacheMax(n: number): void {
  const v = Number(n);
  sessionsMax = Number.isFinite(v) && v > 0 ? Math.max(1, Math.min(4096, Math.floor(v))) : 8;
  while (sessionsByProxy.size > sessionsMax) {
    const k = sessionsByProxy.keys().next().value as string;
    sessionsByProxy.get(k)?.then?.((s: any) => s?.close?.()).catch(() => {});
    sessionsByProxy.delete(k);
  }
}

function proxyKey(url: string): string {
  try {
    const p = new URL(url);
    // 必须带凭据：worker 出口（http://uN:pass@127.0.0.1:10030）共用 host:port，
    // 只用 host:port 当 key 会让 2763 个出口共用一个 wreq session（实际全走同一个节点）。
    const user = p.username ? decodeURIComponent(p.username) : "";
    const pass = p.password
      ? createHash("sha256").update(decodeURIComponent(p.password)).digest("hex").slice(0, 8)
      : "";
    const auth = user || pass ? `${user}${pass ? `:${pass}` : ""}@` : "";
    return `${p.protocol}//${auth}${p.hostname}${p.port ? `:${p.port}` : ""}`;
  } catch { return url; }
}

async function getSession(proxyUrl: string): Promise<any> {
  const key = proxyKey(proxyUrl);
  if (!sessionsByProxy.has(key)) {
    if (sessionsByProxy.size >= sessionsMax) {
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
  if (egress.mode === "direct") {
    return { response: await pinFetch(url, init, opts?.ipFamily ?? "auto"), via: null };
  }
  if (egress.mode === "ech") {
    return { response: await echFetch(url, init), via: "ech" };
  }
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


/** ECH 出口配置：通过本机 echproxy 的绝对 URI 正向代理发请求（DoH + ECH 由 echproxy 完成）。 */
function echCfg(): { proxyUrl: string; timeoutMs: number } {
  const cfg = readConfigFile() as { ech?: { proxyUrl?: string; timeoutMs?: number } } | null;
  const rawTimeout = Number(cfg?.ech?.timeoutMs);
  return {
    proxyUrl: process.env.ECH_PROXY_URL ?? cfg?.ech?.proxyUrl ?? "http://127.0.0.1:10090",
    timeoutMs: Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.min(120000, Math.max(1000, Math.floor(rawTimeout))) : 35000,
  };
}

/** 把 fetch body 统一成 Buffer；无 body 返回 null。 */
async function bodyToBuffer(body: RequestInit["body"]): Promise<Buffer | null> {
  if (body == null) return null;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (typeof Blob !== "undefined" && body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  return Buffer.from(String(body));
}

export async function echFetch(url: string, init: RequestInit): Promise<Response> {
  const { proxyUrl, timeoutMs } = echCfg();
  let proxy: URL;
  let target: URL;
  try {
    proxy = new URL(proxyUrl);
    target = new URL(url);
  } catch (e) {
    throw new Error(`ECH proxy config error: ${String((e as Error)?.message ?? e)}`);
  }
  if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
    throw new Error(`ECH proxy URL must be http/https: ${proxyUrl}`);
  }

  const method = (init.method || "GET").toUpperCase();
  const headers: Record<string, string> = {};
  let hasUA = false;
  let hasContentLength = false;
  if (init.headers) {
    const entries = init.headers instanceof Headers
      ? Array.from(init.headers.entries())
      : (Array.isArray(init.headers) ? init.headers : Object.entries(init.headers as Record<string, string>));
    for (const [k, v] of entries) {
      const lk = k.toLowerCase();
      if (lk === "host") continue;
      if (lk === "user-agent") hasUA = true;
      if (lk === "content-length") hasContentLength = true;
      headers[k] = String(v);
    }
  }
  if (!hasUA) headers["User-Agent"] = "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36";
  headers["Host"] = target.host;
  headers["Connection"] = "close";

  const bodyBuf = await bodyToBuffer(init.body);
  if (bodyBuf && !hasContentLength) headers["Content-Length"] = String(bodyBuf.length);

  const isHttpsProxy = proxy.protocol === "https:";
  const port = proxy.port ? Number(proxy.port) : isHttpsProxy ? 443 : 80;
  const requester = isHttpsProxy ? httpsRequest : httpRequest;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (fn: (v: any) => void, value: any): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    target.hash = "";
    const req = requester({
      hostname: proxy.hostname,
      port,
      method,
      // 绝对 URI 正向代理：请求行必须是 `GET https://target/path HTTP/1.1`
      path: target.toString(),
      headers,
      agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer | string) => {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      });
      res.on("error", (e) => finish(reject, new Error(`ECH proxy failed: ${String(e?.message ?? e)}`)));
      res.on("end", () => {
        const resHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) for (const item of v) resHeaders.append(k, item);
          else resHeaders.append(k, v);
        }
        const body = new Uint8Array(Buffer.concat(chunks));
        finish(resolve, new Response(body, {
          status: res.statusCode ?? 200,
          statusText: res.statusMessage ?? "",
          headers: resHeaders,
        }));
      });
    });
    timer = setTimeout(() => {
      req.destroy(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    req.on("error", (e) => finish(reject, new Error(`ECH proxy failed: ${String(e?.message ?? e)}`)));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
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
  /** 直连白名单（逗号分隔），命中则绕过代理 */
  noProxy?: string;
  /**
   * 直连时的出口 IP 族：auto(默认)|ipv4|ipv6。只作用于直连（无代理）；
   * 有代理时出口族由代理决定，这里忽略。ipv4/ipv6 会自解析 A/AAAA 并
   * 钉扎到 IP 字面量（Bun fetch 无 family 选项），无对应记录则抛错。
   */
  ipFamily?: "auto" | "ipv4" | "ipv6";
}

/** 解析 host 到指定 IP 族的第一个地址；auto 原样返回 host。 */
async function resolveHostToIp(host: string, family: "auto" | "ipv4" | "ipv6"): Promise<string> {
  if (family === "auto") return host;
  if (family === "ipv4") {
    const ips = await resolve4(host);
    if (!ips.length) throw new Error(`no A record for ${host} (ipFamily=ipv4)`);
    return ips[0];
  }
  const ips = await resolve6(host);
  if (!ips.length) throw new Error(`no AAAA record for ${host} (ipFamily=ipv6)`);
  return ips[0];
}

/**
 * 按 IP 族钉扎的 fetch（仅直连）。Bun 原生 fetch 没有 family/lookup 选项，
 * 所以自解析并改用 IP 字面量 URL，同时带上 Host 头 + tls.serverName 保证
 * SNI 与证书校验按真实主机名走。手动跟随重定向（每跳重新解析钉扎）。
 * family 为 auto 时等价于裸 fetch。
 */
async function pinFetch(
  url: string,
  init: RequestInit,
  family: "auto" | "ipv4" | "ipv6",
  remaining = 5,
): Promise<Response> {
  if (family === "auto") return fetch(url, init);
  const u = new URL(url);
  const host = u.hostname;
  const ip = await resolveHostToIp(host, family);
  // IPv6 字面量需要方括号
  u.hostname = ip.includes(":") ? `[${ip}]` : ip;
  const headers = new Headers(init.headers ?? {});
  if (!headers.has("Host")) headers.set("Host", host);
  const resp = await fetch(u.toString(), {
    ...init,
    headers,
    tls: { serverName: host },
    proxy: false,
    redirect: "manual",
  });
  if (remaining > 0 && [301, 302, 303, 307, 308].includes(resp.status)) {
    const loc = resp.headers.get("location");
    if (loc) {
      // 303 按规范转 GET，其余保持原方法
      const next = new URL(loc, url).toString();
      const nextInit: RequestInit =
        resp.status === 303
          ? { ...init, method: "GET", body: undefined }
          : init;
      return pinFetch(next, nextInit, family, remaining - 1);
    }
  }
  return resp;
}

/** 决定出站模式：直连 或 走代理。配了代理失败一律不回退直连（在 fetchVia 层保证）。 */
function resolveEgress(
  url: string,
  proxyUrl: string | undefined,
  opts?: ProxyOpts,
): { mode: "direct" } | { mode: "proxy"; proxyUrl: string } | { mode: "ech" } {
  const host = hostOf(url);
  // 显式直连白名单：用户选择，不算泄 IP
  if (host && opts?.noProxy && noProxyMatch(host, opts.noProxy)) return { mode: "direct" };
  if (!proxyUrl) return { mode: "direct" };
  if (isEchProxy(proxyUrl)) return { mode: "ech" };
  return { mode: "proxy", proxyUrl };
}

/**
 * 通用 provider 出站：不带指纹、按代理协议分流。
 *  - 空代理      → Bun 原生 fetch（直连；这是用户显式选择）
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
  if (egress.mode === "direct") return pinFetch(url, init, opts?.ipFamily ?? "auto");
  if (egress.mode === "ech") return echFetch(url, init);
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
/** 存活探测端点：与 mihomo health-check 同源，204 空响应。 */
const HEALTH_ENDPOINT = "http://www.gstatic.com/generate_204";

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

/** 通过指定出口（空=直连）查询公网 IP。 */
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

/**
 * 批量解析代理列表文本（每行一个）。每行两种格式：
 *  - 自带 scheme（如 `http://user:pass@1.2.3.4:8080`、`socks5://...`）→ 原样保留并校验
 *  - 裸 `host:port[:user:pass]` → 用默认 scheme 补全（默认 http）
 * 非法/空行跳过。返回去重后的连接串列表。
 */
export function parseProxyBatch(text: string, scheme = "http"): string[] {
  const defaultScheme = (scheme || "http").replace(/:$/, "").toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    let conn: string;
    if (s.includes("://")) {
      try {
        const u = new URL(s);
        if (!u.hostname) continue;
        conn = s;
      } catch { continue; }
    } else {
      // host:port[:user:pass]（pass 可含冒号）
      const m = s.match(/^([^:\s]+):(\d{1,5})(?::(.+))?$/);
      if (!m) continue;
      const host = m[1], port = m[2], rest = m[3];
      let auth = "";
      if (rest) {
        const at = rest.split(":");
        const user = at[0];
        const pass = at.slice(1).join(":");
        auth = `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@`;
      }
      conn = `${defaultScheme}://${auth}${host}:${port}`;
    }
    if (!seen.has(conn)) { seen.add(conn); out.push(conn); }
  }
  return out;
}

/**
 * 轻量存活探测：只问「通不通」，不问「从哪出」。
 * 用与 mihomo health-check 相同的 204 端点——响应零 body，批量测试不费流量。
 */
export async function probeAlive(
  proxyUrl: string,
): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
  const raw = String(proxyUrl ?? "").trim();
  const local = raw === "" || /^(本机|direct|local)$/i.test(raw);
  const url = local ? "" : raw;
  try {
    const t0 = Date.now();
    const resp = await fetchVia(HEALTH_ENDPOINT, { method: "GET" }, url);
    const latencyMs = Date.now() - t0;
    if (resp.status === 204 || resp.ok) return { ok: true, latencyMs };
    return { ok: false, latencyMs, error: `status ${resp.status}` };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e).slice(0, 160) };
  }
}

/** 测试一个代理：返回出口公网 IP，并直连对照，确认真走了代理没泄真实 IP。 */
export async function testProxy(
  proxyUrl: string,
  ipFamily: "auto" | "ipv4" | "ipv6" = "auto",
): Promise<ProxyTestResult> {
  const raw = String(proxyUrl ?? "").trim();
  // 「本机」/direct/local = 直连探针（不走代理）
  const local = raw === "" || /^(本机|direct|local)$/i.test(raw);
  const url = local ? "" : raw;
  const family = ipFamily || "auto";
  try {
    const via = url ? proxyKey(url) : null;
    const proxied = await probeEgressIp(url, { ipFamily: family });
    let directIp: string | undefined;
    if (url) {
      try { directIp = (await probeEgressIp("", { ipFamily: family })).ip; } catch { /* 直连失败不算测试失败 */ }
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

export const __test__ = { OPENCODE_CIPHER_LIST, proxyKey, sessionsByProxy, schemeOf, noProxyMatch, parseEgressIp, parseProxyBatch };
