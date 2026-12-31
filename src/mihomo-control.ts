/**
 * mihomo controller API 客户端 —— myrelay 当 GUI 的控制面。
 *
 * 只读节点层：订阅（provider）与节点连通性（alive / delay）。
 * myrelay 不写 mihomo 配置、不触发 healthcheck、不 reload mihomo。
 * 出口层与额度层仍归 myrelay：`exits` 与 `pairHealth`，见 docs/mihomo-control-plane.md。
 */

export interface MihomoConn {
  /** `host:port` 或完整 URL */
  controller: string;
  secret: string;
}

export interface MihomoProviderInfo {
  name: string;
  vehicleType: string;
  nodeCount: number;
  aliveCount: number;
  updatedAt: string | null;
}

export interface MihomoNodeInfo {
  name: string;
  type: string;
  provider: string;
  alive: boolean;
  delay: number | null;
  updatedAt: string | null;
}

/** 把 `127.0.0.1:9090` 归一成 `http://127.0.0.1:9090`；已经是 URL 的原样返回。 */
export function controllerBase(controller: string): string {
  const c = String(controller ?? "").trim().replace(/\/+$/, "") || "127.0.0.1:9090";
  return /^https?:\/\//i.test(c) ? c : `http://${c}`;
}

export function mihomoHeaders(secret: string): Record<string, string> {
  const h: Record<string, string> = { accept: "application/json" };
  if (secret) h["authorization"] = `Bearer ${secret}`;
  return h;
}

async function call(conn: MihomoConn, path: string, init: RequestInit = {}, timeoutMs = 15000): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${controllerBase(conn.controller)}${path}`, {
      ...init,
      headers: { ...mihomoHeaders(conn.secret), ...(init.headers as Record<string, string> ?? {}) },
      signal: ctl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`mihomo ${path} HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    }
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

function lastDelay(history: unknown): number | null {
  if (!Array.isArray(history) || !history.length) return null;
  const d = (history[history.length - 1] as any)?.delay;
  return typeof d === "number" && d > 0 ? d : null;
}

function lastTime(history: unknown): string | null {
  if (!Array.isArray(history) || !history.length) return null;
  return (history[history.length - 1] as any)?.time ?? null;
}

/** 订阅列表：只算 HTTP 订阅（`vehicleType: HTTP`），内置组不算。 */
export async function listProviders(conn: MihomoConn): Promise<MihomoProviderInfo[]> {
  const data = await call(conn, "/providers/proxies");
  const ps = (data?.providers ?? {}) as Record<string, any>;
  const out: MihomoProviderInfo[] = [];
  for (const [name, p] of Object.entries(ps)) {
    if (p?.vehicleType !== "HTTP") continue;
    const nodes = Array.isArray(p.proxies) ? p.proxies : [];
    out.push({
      name,
      vehicleType: String(p.vehicleType ?? ""),
      nodeCount: nodes.length,
      aliveCount: nodes.filter((n: any) => n?.alive === true).length,
      updatedAt: p.updatedAt ?? null,
    });
  }
  return out.sort((a, b) => b.nodeCount - a.nodeCount);
}

export interface NodeFilter {
  provider?: string;
  alive?: boolean;
  q?: string;
  maxDelay?: number;
}

/** 节点列表 + 连通性（alive / delay）。过滤在服务端做，避免把 2763 条全丢给前端。 */
export async function listNodes(conn: MihomoConn, opts: NodeFilter = {}): Promise<MihomoNodeInfo[]> {
  const data = await call(conn, "/providers/proxies");
  const ps = (data?.providers ?? {}) as Record<string, any>;
  const out: MihomoNodeInfo[] = [];
  const q = (opts.q ?? "").trim().toLowerCase();
  for (const [pname, p] of Object.entries(ps)) {
    if (p?.vehicleType !== "HTTP") continue;
    if (opts.provider && pname !== opts.provider) continue;
    for (const n of (p.proxies ?? [])) {
      const node: MihomoNodeInfo = {
        name: String(n?.name ?? ""),
        type: String(n?.type ?? ""),
        provider: pname,
        alive: n?.alive === true,
        delay: lastDelay(n?.history),
        updatedAt: lastTime(n?.history),
      };
      if (opts.alive !== undefined && node.alive !== opts.alive) continue;
      if (opts.maxDelay !== undefined && (node.delay === null || node.delay > opts.maxDelay)) continue;
      if (q && !node.name.toLowerCase().includes(q)) continue;
      out.push(node);
    }
  }
  return out;
}

