/**
 * 监控（学 cpa）：内存态实时统计 + 按供应商(模板)的红黄绿状态 + 按分钟趋势。
 * 只记成功/失败次数（不记 token）；非 200 额外落盘到 logs/errors.log。
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.ts";

export interface Overview {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}
interface Bucket { minute: string; requests: number; success: number; errors: number }
/** 供应商级统计（cpa ProviderStat 风格，去掉 token 字段） */
export interface ProviderStat {
  name: string;           // 模板名（供应商）
  status: "healthy" | "cooldown" | "error";
  total_requests: number;
  error_rate: number;     // 0-100
  errors: number;
}

const MAX_BUCKETS = 120;
let buckets: Bucket[] = [];
let overview: Overview = { total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 };
const byProvider = new Map<string, { total: number; errors: number }>();

function minuteKey(d = new Date()): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 记一次请求。provider = 供应商(模板)名。 */
export function record(status: number, provider: string, error?: string): void {
  overview.total_requests++;
  if (status === 200) overview.success_count++; else overview.error_count++;
  overview.success_rate = overview.total_requests
    ? Math.round((overview.success_count / overview.total_requests) * 10000) / 100 : 0;

  const key = minuteKey();
  let b = buckets.at(-1);
  if (!b || b.minute !== key) {
    b = { minute: key, requests: 0, success: 0, errors: 0 };
    buckets.push(b);
    if (buckets.length > MAX_BUCKETS) buckets = buckets.slice(-MAX_BUCKETS);
  }
  b.requests++;
  const failed = status !== 200;
  if (failed) b.errors++; else b.success++;

  const p = byProvider.get(provider) ?? { total: 0, errors: 0 };
  p.total++;
  if (failed) p.errors++;
  byProvider.set(provider, p);

  if (failed) appendError(status, provider, error);
}

const ERROR_LOG = () => join(projectRoot(), "logs", "errors.log");
let logDirReady = false;
function appendError(status: number, provider: string, error?: string): void {
  try {
    if (!logDirReady) { mkdirSync(join(projectRoot(), "logs"), { recursive: true }); logDirReady = true; }
    appendFileSync(ERROR_LOG(), `${new Date().toISOString()} status=${status} provider=${provider} error=${error ?? ""}\n`);
  } catch { /* 日志失败不影响转发 */ }
}

export function getOverview(): Overview { return { ...overview }; }
export function getTrend(): Bucket[] { return buckets.map(b => ({ ...b })); }

/** 按供应商聚合（cpa 规则：error_rate>10% 红，>0% 黄，=0% 绿） */
export function getProviderStats(): ProviderStat[] {
  return [...byProvider.entries()].map(([name, s]) => {
    const errorRate = s.total ? Math.round((s.errors / s.total) * 10000) / 100 : 0;
    const status: ProviderStat["status"] = errorRate > 10 ? "error" : errorRate > 0 ? "cooldown" : "healthy";
    return { name, status, total_requests: s.total, error_rate: errorRate, errors: s.errors };
  }).sort((a, b) => b.total_requests - a.total_requests);
}

export function resetMonitor(): void {
  buckets = [];
  overview = { total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 };
  byProvider.clear();
}
