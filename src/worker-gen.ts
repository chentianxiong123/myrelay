/**
 * 生成 mihomo 的 IN-USER worker 配置。
 *
 * 背景：mihomo 的出口只能「按端口」指定（1 个 listener = 1 个节点）。
 * 订阅有几千个节点时，端口方案会爆 FD/端口。
 * 解法：1 个 worker listener + N 个用户名 + IN-USER 规则
 *   → 连接 http://uN:pass@127.0.0.1:10030 就等于「走第 N 个节点」。
 *
 * 本模块负责：
 *   1. 从 mihomo controller 读订阅节点
 *   2. 生成 proxy-groups（wN 单节点组）/ sub-rules.worker（IN-USER）/ listener（users）
 *   3. 写回 mihomo config.yaml
 *   4. 写 worker-map.json（myrelay 用它把节点变成「虚拟出口」）
 *   5. 热重载 mihomo
 *
 * 对应脚本 scripts/gen-worker.py（历史上先有 python 版，这里是 TS 移植）。
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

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
  const nodes: Array<{ provider: string; name: string }> = [];
  for (const [name, p] of Object.entries<any>(all)) {
    if (p?.vehicleType !== "HTTP") continue;
    if (!providers.has(name)) continue;
    for (const n of (p.proxies ?? [])) nodes.push({ provider: name, name: String(n.name) });
  }
  if (nodes.length === 0) throw new Error("没有找到任何节点");

  const cfg = Bun.YAML.parse(readFileSync(opts.configPath, "utf8")) as any;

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

/** 热重载 mihomo（PUT /configs?force=true） */
export async function reloadMihomo(controller: string, secret: string, configPath: string): Promise<void> {
  const res = await fetch(`${controllerBase(controller)}/configs?force=true`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
    },
    body: JSON.stringify({ path: configPath }),
  });
  if (!res.ok && res.status !== 204) throw new Error(`mihomo reload HTTP ${res.status}`);
}
