/**
 * 监控（学 cpa）：成功/失败计数 + 按供应商的红黄绿状态。
 * 计数持久化到 logs/counters.json —— 进程重启后继续累计，不清零。
 * 只记成功/失败次数（不记 token）；非 200 额外落盘到 logs/errors.log。
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

export interface Overview {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}
/** 供应商级统计（cpa ProviderStat 风格，去掉 token 字段） */
export interface ProviderStat {
  name: string;
  status: "healthy" | "cooldown" | "error";
  total_requests: number;
  error_rate: number;
  errors: number;
}

/** 实例级统计（每个供应商实例自己的红绿灯） */
export interface InstanceStat {
  id: string;
  template: string;
  success: number;
  failure: number;
  total: number;
  error_rate: number;
  status: "healthy" | "degraded" | "error" | "idle";
}

/** 状态块参数（前端标题据此显示，不再写死） */
export const STATUS_BLOCK_COUNT = 20;
export const STATUS_BLOCK_MS = 10 * 60 * 1000;

/** 10 分钟桶 × 20 = 200 分钟滚动窗口（照 CPA recentRequests） */
const BLOCK_COUNT = 20;
const BLOCK_MS = 10 * 60 * 1000;
export type BlockState = "idle" | "success" | "failure" | "mixed";
export interface StatusBlock { state: BlockState; success: number; failure: number; start: number }

interface Persisted {
  overview: Overview;
  providers: Record<string, { total: number; errors: number }>;
  /** 实例级：id → {success, failure} */
  instances: Record<string, { success: number; failure: number; template: string }>;
  /** 按 10 分钟对齐的桶（时间戳 → {success, failed}） */
  blocks: Record<string, { success: number; failed: number }>;
}

const LOG_DIR = () => join(projectRoot(), "logs");
const COUNTERS = () => join(LOG_DIR(), "counters.json");
const ERROR_LOG = () => join(LOG_DIR(), "errors.log");

const emptyOverview = (): Overview => ({ total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 });
let overview: Overview = emptyOverview();
let byProvider = new Map<string, { total: number; errors: number }>();
let byInstance = new Map<string, { success: number; failure: number; template: string }>();
let blocks = new Map<number, { success: number; failed: number }>();
let dirReady = false;

/** 把时间戳对齐到 10 分钟桶的起点 */
function blockStart(ts: number): number { return Math.floor(ts / BLOCK_MS) * BLOCK_MS; }

function ensureDir(): void {
  if (dirReady) return;
  mkdirSync(LOG_DIR(), { recursive: true });
  dirReady = true;
}

/** 启动时载入历史计数（累计，不清零） */
export function loadCounters(): void {
  try {
    if (!existsSync(COUNTERS())) return;
    const d = JSON.parse(readFileSync(COUNTERS(), "utf8")) as Persisted;
    if (d.overview) overview = { ...emptyOverview(), ...d.overview };
    if (d.providers) byProvider = new Map(Object.entries(d.providers));
    if (d.instances) byInstance = new Map(Object.entries(d.instances));
    if (d.blocks) blocks = new Map(Object.entries(d.blocks).map(([k, v]) => [Number(k), v]));
  } catch { /* 损坏则从头计 */ }
}

/** 每次记数后写盘（文件很小，保证不丢） */
function persist(): void {
  try {
    ensureDir();
    const d: Persisted = {
      overview, providers: Object.fromEntries(byProvider),
      instances: Object.fromEntries(byInstance),
      blocks: Object.fromEntries([...blocks].map(([k, v]) => [String(k), v])),
    };
    writeFileSync(COUNTERS(), JSON.stringify(d, null, 2));
  } catch { /* 落盘失败不影响转发 */ }
}

/** 记一次请求。provider = 供应商(模板)名；instanceId = 具体实例 id（可选，用于实例级红绿灯）。 */
export function record(status: number, provider: string, error?: string, instanceId?: string): void {
  const failed = status !== 200;
  overview.total_requests++;
  if (failed) overview.error_count++; else overview.success_count++;
  overview.success_rate = overview.total_requests
    ? Math.round((overview.success_count / overview.total_requests) * 10000) / 100 : 0;

  const p = byProvider.get(provider) ?? { total: 0, errors: 0 };
  p.total++;
  if (failed) p.errors++;
  byProvider.set(provider, p);

  // 实例级计数（每个实例自己的成功/失败）
  if (instanceId) {
    const inst = byInstance.get(instanceId) ?? { success: 0, failure: 0, template: provider };
    if (failed) inst.failure++; else inst.success++;
    inst.template = provider;
    byInstance.set(instanceId, inst);
  }

  // 10 分钟桶累计（滚动窗口）
  const bk = blockStart(Date.now());
  const b = blocks.get(bk) ?? { success: 0, failed: 0 };
  if (failed) b.failed++; else b.success++;
  blocks.set(bk, b);
  // 丢掉窗口外的旧桶
  const cutoff = bk - BLOCK_COUNT * BLOCK_MS;
  for (const k of blocks.keys()) if (k < cutoff) blocks.delete(k);

  persist();
  if (failed) {
    try {
      ensureDir();
      appendFileSync(ERROR_LOG(), `${new Date().toISOString()} status=${status} provider=${provider} error=${error ?? ""}\n`);
    } catch { /* ignore */ }
  }
}

export function getOverview(): Overview { return { ...overview }; }

/** 20 个 10 分钟块的状态（照 CPA statusBarDataFromRecentRequests） */
export function getStatusBlocks(): StatusBlock[] {
  const now = Date.now();
  const current = blockStart(now);
  const out: StatusBlock[] = [];
  for (let i = BLOCK_COUNT - 1; i >= 0; i--) {
    const start = current - i * BLOCK_MS;
    const b = blocks.get(start) ?? { success: 0, failed: 0 };
    const total = b.success + b.failed;
    const state: BlockState = total === 0 ? "idle"
      : b.failed === 0 ? "success"
      : b.success === 0 ? "failure" : "mixed";
    out.push({ state, success: b.success, failure: b.failed, start });
  }
  return out;
}

/** 按供应商聚合（cpa 规则：error_rate>10% 红，>0% 黄，=0% 绿） */
export function getProviderStats(): ProviderStat[] {
  return [...byProvider.entries()].map(([name, s]) => {
    const errorRate = s.total ? Math.round((s.errors / s.total) * 10000) / 100 : 0;
    const status: ProviderStat["status"] = errorRate > 10 ? "error" : errorRate > 0 ? "cooldown" : "healthy";
    return { name, status, total_requests: s.total, error_rate: errorRate, errors: s.errors };
  }).sort((a, b) => b.total_requests - a.total_requests);
}

/** 实例级红绿灯：每个实例的成功/失败计数 + 状态 */
export function getInstanceStats(): InstanceStat[] {
  return [...byInstance.entries()].map(([id, s]) => {
    const total = s.success + s.failure;
    const errorRate = total ? Math.round((s.failure / total) * 10000) / 100 : 0;
    const status: InstanceStat["status"] =
      total === 0 ? "idle" : errorRate > 10 ? "error" : errorRate > 0 ? "degraded" : "healthy";
    return { id, template: s.template, success: s.success, failure: s.failure, total, error_rate: errorRate, status };
  }).sort((a, b) => b.total - a.total);
}

/** 清空内存计数（模拟进程重启；不碰磁盘，loadCounters 会从磁盘读回） */
export function resetMonitor(): void {
  overview = emptyOverview();
  byProvider.clear();
  byInstance.clear();
  blocks.clear();
}

/** 彻底清空（内存 + 磁盘），面板“重置统计”用 */
export function wipeCounters(): void {
  overview = emptyOverview();
  byProvider.clear();
  byInstance.clear();
  blocks.clear();
  try { if (existsSync(COUNTERS())) writeFileSync(COUNTERS(), JSON.stringify({ overview, providers: {}, instances: {}, blocks: {} })); } catch { /* ignore */ }
}
