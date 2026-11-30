/**
 * 监控（学 cpa）：内存态实时统计 + red/yellow/green 状态 + 按分钟趋势。
 * 不记 token；错误（非 200）额外落盘到 logs/errors.log，方便事后排查。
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

const MAX_BUCKETS = 120;
let buckets: Bucket[] = [];
let overview: Overview = { total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 };

function minuteKey(d = new Date()): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 记一次请求。成功/失败进内存趋势；失败额外落盘。 */
export function record(status: number, route: string, model: string, error?: string): void {
  overview.total_requests++;
  if (status === 200) overview.success_count++;
  else overview.error_count++;
  overview.success_rate = overview.total_requests
    ? Math.round((overview.success_count / overview.total_requests) * 10000) / 100
    : 0;

  const key = minuteKey();
  let b = buckets.at(-1);
  if (!b || b.minute !== key) {
    b = { minute: key, requests: 0, success: 0, errors: 0 };
    buckets.push(b);
    if (buckets.length > MAX_BUCKETS) buckets = buckets.slice(-MAX_BUCKETS);
  }
  b.requests++;
  if (status === 200) b.success++; else b.errors++;

  if (status !== 200) appendError(status, route, model, error);
}

const ERROR_LOG = () => join(projectRoot(), "logs", "errors.log");
let logDirReady = false;
function appendError(status: number, route: string, model: string, error?: string): void {
  try {
    if (!logDirReady) { mkdirSync(join(projectRoot(), "logs"), { recursive: true }); logDirReady = true; }
    const line = `${new Date().toISOString()} status=${status} route=${route} model=${model} error=${error ?? ""}\n`;
    appendFileSync(ERROR_LOG(), line);
  } catch { /* 日志失败不影响转发 */ }
}

export function getOverview(): Overview { return { ...overview }; }
export function getTrend(): Bucket[] { return buckets.map(b => ({ ...b })); }

export function resetMonitor(): void {
  buckets = [];
  overview = { total_requests: 0, success_count: 0, error_count: 0, success_rate: 0 };
}
