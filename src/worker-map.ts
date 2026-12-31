/**
 * mihomo IN-USER worker 的映射表（由 scripts/worker-gen.ts 离线生成）。
 *
 * 背景：mihomo 的出口只能按端口指定（一个 listener = 一个节点）。
 * 想「按节点名发请求」只能为每个节点开端口。
 * 解法：1 个 worker listener + N 个用户名 + IN-USER 规则
 *   → 连接 http://uN:pass@127.0.0.1:10030 就等于「走第 N 个节点」。
 *
 * 这个文件是生成脚本写的产物：user → 节点名 / 订阅。
 * myrelay 读它，把 worker 节点当作「虚拟出口」注入 cfg.exits。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

export interface WorkerNode {
  user: string;
  provider: string;
  name: string;
}

export interface WorkerMap {
  port: number;
  password: string;
  updatedAt: number;
  nodes: WorkerNode[];
}

export function workerMapPath(): string {
  return join(projectRoot(), "worker-map.json");
}

export function loadWorkerMap(): WorkerMap | null {
  try {
    const p = workerMapPath();
    if (!existsSync(p)) return null;
    const raw = JSON.parse(readFileSync(p, "utf8"));
    if (!raw || !Array.isArray(raw.nodes)) return null;
    return raw as WorkerMap;
  } catch {
    return null;
  }
}

/** 用户名 + worker 端口 → 代理 URL */
export function workerUrl(wm: WorkerMap, user: string): string {
  return `http://${user}:${wm.password}@127.0.0.1:${wm.port}`;
}
