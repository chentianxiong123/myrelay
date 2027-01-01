/**
 * 生成 mihomo 的 IN-USER worker 配置。
 *
 * 背景：mihomo 的出口只能「按端口」指定（1 个 listener = 1 个节点）。
 * 订阅有几千个节点时，端口方案会爆 FD/端口。
 * 解法：1 个 worker listener + N 个用户名 + IN-USER 规则
 *   → 连接 http://uN:pass@127.0.0.1:10030 就等于「走第 N 个节点」。
 *
 * 离线手动工具（不属于 myrelay 运行时，不会自动跑）：
 *   1. 从 mihomo controller 读订阅节点
 *   2. 生成 proxy-groups（wN 单节点组）/ sub-rules.worker（IN-USER）/ listener（users）
 *   3. 写回 mihomo config.yaml
 *   4. 写 worker-map.json（myrelay 只读它，把节点变成「虚拟出口」）
 *
 * 用法：bun run scripts/worker-gen.ts [provider ...]
 * 不会 reload mihomo —— 生成后请在 mihomo 侧手动重载。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { projectRoot, readConfigFile } from "../src/config.ts";

export interface WorkerGenOptions {
  /** mihomo config.yaml 路径 */
  configPath: string;
  /** controller 地址（host:port） */
  controller: string;
  secret: string;
  /** 要生成 worker 的订阅（provider）名 */
  providers: string[];
  port?: number;
  password?: string;
}

export interface WorkerGenResult {
  nodes: number;
  groups: number;
  users: number;
  rules: number;
  port: number;
  configPath: string;
  mapPath: string;
}

export interface WorkerGenError {
  ok: false;
  error: string;
}

function controllerBase(controller: string): string {
  const c = String(controller ?? "").trim().replace(/\/+$/, "") || "127.0.0.1:9090";
  return /^https?:\/\//i.test(c) ? c : `http://${c}`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function fetchProviders(controller: string, secret: string): Promise<Record<string, any>> {
  const res = await fetch(`${controllerBase(controller)}/providers/proxies`, {
    headers: { accept: "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
  });
  if (!res.ok) throw new Error(`mihomo /providers/proxies HTTP ${res.status}`);
  const data = (await res.json()) as any;
  return (data?.providers ?? {}) as Record<string, any>;
}

/** 明显广告 / 引流 / 占位节点名（provider 层 exclude-filter 之外再兜一层） */
const JUNK_NODE_RE =
  /防范境外势力渗透|广告拦截|Telegram|t\.me|vpnjey|v2rayng|tik7net|Join\s*->|https?:\/\/|剩余流量|流量：|到期：|重置剩余|建议：|放丢失/i;

export function isJunkNodeName(name: string): boolean {
  return JUNK_NODE_RE.test(String(name ?? ""));
}

/** 节点身份（同 type/server/port/凭据/传输参数视为同一个节点，跨 provider 也去重） */
export function nodeIdentity(n: any): string {
  const server = String(n?.server ?? "").trim().toLowerCase();
  const port = String(n?.port ?? "").trim();
  const type = String(n?.type ?? "").trim().toLowerCase();
  const cred = String(n?.uuid ?? n?.password ?? n?.auth ?? n?.auth_str ?? "").trim();
  const network = String(n?.network ?? "").trim().toLowerCase();
  const sni = String(n?.sni ?? n?.servername ?? n?.peer ?? "").trim().toLowerCase();
  const wsPath = String(n?.["ws-opts"]?.path ?? n?.["grpc-opts"]?.["grpc-service-name"] ?? "").trim();
  const host = String(n?.["ws-opts"]?.headers?.Host ?? n?.["ws-opts"]?.headers?.host ?? "").trim().toLowerCase();
  return [type, server, port, cred, network, sni, wsPath, host].join("|");
}

/**
 * 生成 worker 配置并写盘（不 reload；调用方决定何时 reload）。
 * 幂等：会先删掉旧的 wN 组 / sub-rules.worker / worker listener。
 */
export async function genWorker(opts: WorkerGenOptions): Promise<WorkerGenResult> {
  const port = opts.port ?? 10030;
  const password = opts.password ?? "pass";
  const providers = new Set(opts.providers ?? []);
  if (providers.size === 0) throw new Error("providers 为空");

  const all = await fetchProviders(opts.controller, opts.secret);
  const cfg = Bun.YAML.parse(readFileSync(opts.configPath, "utf8")) as any;
  const cfgDir = dirname(opts.configPath);
  /** controller /providers/proxies 的 proxies 只有 name/type，没有 server/port/凭据；
   *  身份去重必须回读 provider 缓存 yaml（path 相对 config 所在目录）。 */
  const identityMaps = new Map<string, Map<string, string>>();
  const identityOf = (provider: string, nodeName: string): string => {
    let map = identityMaps.get(provider);
    if (!map) {
      map = new Map();
      const rel = String(cfg?.["proxy-providers"]?.[provider]?.path ?? "");
      if (rel) {
        const file = isAbsolute(rel) ? rel : join(cfgDir, rel);
        if (existsSync(file)) {
          try {
            const d = Bun.YAML.parse(readFileSync(file, "utf8")) as any;
            for (const raw of (d?.proxies ?? [])) {
              const n = String(raw?.name ?? "");
              if (n) map.set(n, nodeIdentity(raw));
            }
          } catch { /* 缓存文件解析失败就退回按名字去重 */ }
        }
      }
      identityMaps.set(provider, map);
    }
    return map.get(nodeName) ?? `${provider}|${nodeName}`;
  };
  const nodes: Array<{ provider: string; name: string }> = [];
  const seen = new Set<string>();
  let skippedJunk = 0;
  let skippedDup = 0;
  for (const [name, p] of Object.entries<any>(all)) {
    if (p?.vehicleType !== "HTTP") continue;
    if (!providers.has(name)) continue;
    for (const n of (p.proxies ?? [])) {
      const nodeName = String(n?.name ?? "");
      if (!nodeName) continue;
      if (isJunkNodeName(nodeName)) { skippedJunk++; continue; }
      const id = identityOf(name, nodeName);
      if (seen.has(id)) { skippedDup++; continue; }
      seen.add(id);
      nodes.push({ provider: name, name: nodeName });
    }
  }
  if (skippedJunk || skippedDup) {
    console.log(`worker-gen 过滤：垃圾节点 ${skippedJunk} 个、重复节点 ${skippedDup} 个`);
  }
  if (nodes.length === 0) throw new Error("没有找到任何节点");

  // 清理旧的生成物
  cfg["proxy-groups"] = (cfg["proxy-groups"] ?? []).filter((g: any) => !String(g?.name ?? "").startsWith("w"));
  if (cfg["sub-rules"]) delete cfg["sub-rules"]["worker"];
  cfg["listeners"] = (cfg["listeners"] ?? []).filter((l: any) => l?.name !== "worker");

  const groups: any[] = [];
  const users: any[] = [];
  const rules: string[] = [];
  const mapNodes: Array<{ user: string; provider: string; name: string }> = [];

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const u = `u${i + 1}`;
    groups.push({
      name: `w${i + 1}`,
      type: "select",
      use: [n.provider],
      filter: `^${escapeRegex(n.name)}$`,
    });
    users.push({ username: u, password });
    rules.push(`IN-USER,${u},w${i + 1}`);
    mapNodes.push({ user: u, provider: n.provider, name: n.name });
  }

  cfg["proxy-groups"] = [...(cfg["proxy-groups"] ?? []), ...groups];
  cfg["sub-rules"] = { ...(cfg["sub-rules"] ?? {}), worker: [...rules, "MATCH,DIRECT"] };
  cfg["listeners"] = [
    ...(cfg["listeners"] ?? []),
    { name: "worker", type: "http", port, listen: "127.0.0.1", rule: "worker", users },
  ];
  cfg["mode"] = "rule";

  writeFileSync(opts.configPath, Bun.YAML.stringify(cfg, null, 2), "utf8");

  // 给 myrelay 的映射表
  const mapPath = join(projectRoot(), "worker-map.json");
  writeFileSync(mapPath, JSON.stringify({
    port, password, updatedAt: Date.now(), nodes: mapNodes,
  }), "utf8");

  return {
    nodes: nodes.length, groups: groups.length, users: users.length, rules: rules.length,
    port, configPath: opts.configPath, mapPath,
  };
}

// ---------------------------------------------------------------------------
// 手动 CLI 入口：bun run scripts/worker-gen.ts [provider ...]
// 不带参数时自动选择「全部 HTTP 订阅 - 出口 listener 用到的订阅」。
// ---------------------------------------------------------------------------
if (import.meta.main) {
  const raw = readConfigFile() as any;
  const s = raw.mihomoSync ?? {};
  const configPath = String(s.path ?? "/etc/mihomo/config.yaml");
  const controller = String(s.controller ?? "127.0.0.1:9090");
  const secret = String(s.secret ?? "");
  const args = process.argv.slice(2).filter(a => !a.startsWith("-"));
  let providers = args;
  if (providers.length === 0) {
    const cfg = Bun.YAML.parse(readFileSync(configPath, "utf8")) as any;
    const usedByExits = new Set<string>();
    for (const l of (cfg.listeners ?? [])) {
      if (l?.name === "worker") continue;
      const g = (cfg["proxy-groups"] ?? []).find((x: any) => x?.name === l?.proxy);
      for (const u of (g?.use ?? [])) usedByExits.add(String(u));
    }
    const res = await fetch(`${controllerBase(controller)}/providers/proxies`, {
      headers: { accept: "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    });
    if (!res.ok) { console.error(`mihomo /providers/proxies HTTP ${res.status}`); process.exit(1); }
    const data = (await res.json()) as any;
    providers = Object.entries<any>(data?.providers ?? {})
      .filter(([n, p]) => p?.vehicleType === "HTTP" && !usedByExits.has(n))
      .map(([n]) => n);
  }
  try {
    const r = await genWorker({ configPath, controller, secret, providers });
    console.log(`worker 已生成：${r.nodes} 节点 / ${r.groups} 组 / ${r.users} 用户 / ${r.rules} 规则`);
    console.log(`config=${r.configPath} map=${r.mapPath}`);
    console.log("提示：本脚本不 reload mihomo，请自行在 mihomo 侧重载配置");
  } catch (e) {
    console.error(String((e as Error)?.message ?? e));
    process.exit(1);
  }
}
