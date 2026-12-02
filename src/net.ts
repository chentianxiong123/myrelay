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
): Promise<{ response: Response; via: string | null }> {
  if (!proxyUrl) return { response: await fetch(url, init), via: null };
  const session = await getSession(proxyUrl);
  const headers: Record<string, string> = {};
  if (init.headers) {
    if (init.headers instanceof Headers) init.headers.forEach((v, k) => { headers[k] = v; });
    else Object.assign(headers, init.headers);
  }
  const opts: Record<string, unknown> = {
    method: init.method || "GET", headers, redirect: "follow", timeout: 120000,
  };
  if (init.body !== undefined) opts.body = init.body;
  const res: any = await session.fetch(url, opts);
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

/**
 * 通用 provider 出站：不带指纹、按代理协议分流。
 *  - 空代理      → Bun 原生 fetch（直连，行为与以前完全一致）
 *  - http/https  → Bun 原生 fetch + `proxy` 选项（Bun 支持，不改 TLS 指纹）
 *  - socks5/其它 → wreq-js（Bun 原生 fetch 的 proxy 选项只认 http/https）
 *
 * 只有 opencodezen 需要 opencode 指纹，所以它继续走 netFetch；这里供
 * openai/anthropic/cloudflare/codebuddy/qoder 等普通 provider 使用，
 * 让面板里填的出口代理真正生效（此前它们用裸 fetch 忽略了 instance.proxy）。
 */
export async function fetchVia(
  url: string,
  init: RequestInit,
  proxyUrl?: string,
): Promise<Response> {
  if (!proxyUrl) return fetch(url, init);
  const scheme = schemeOf(proxyUrl);
  if (scheme === "http:" || scheme === "https:") {
    return fetch(url, { ...init, proxy: proxyUrl });
  }
  // socks5 / socks5h / 其他 → wreq-js（自带 opencode 指纹，Bun proxy 选项不支持 socks）
  const { response } = await netFetch(url, init, proxyUrl);
  return response;
}

/** 测试一个代理是否可用（面板用） */
export async function testProxy(proxyUrl: string): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    const { response } = await netFetch("https://opencode.ai/inference/openai/v1/models",
      { headers: { Authorization: "Bearer public" } }, proxyUrl);
    return { ok: response.status === 200, status: response.status };
  } catch (e: any) {
    return { ok: false, error: String(e.message ?? e).slice(0, 120) };
  }
}

export const __test__ = { OPENCODE_CIPHER_LIST, proxyKey, sessionsByProxy, schemeOf };

export function resetNetState(): void {
  for (const p of sessionsByProxy.values()) p?.then?.((s: any) => s?.close?.()).catch(() => {});
  sessionsByProxy.clear();
}
