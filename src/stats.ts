/**
 * 内存统计（对标 cpa 的 query_summary，但精简：只记成功/失败次数，不记 token 用量）。
 * 进程重启清零。
 */
export interface RequestLog {
  id: number;
  time: string;
  model: string;
  route: string;
  status: number;
  durationMs: number;
  error?: string;
}

const MAX_LOGS = 200;
let logs: RequestLog[] = [];
let seq = 0;

export function recordRequest(entry: Omit<RequestLog, "id" | "time"> & { time?: string }): number {
  const log: RequestLog = {
    id: ++seq,
    time: entry.time ?? new Date().toISOString(),
    model: entry.model,
    route: entry.route,
    status: entry.status,
    durationMs: entry.durationMs,
    error: entry.error,
  };
  logs.push(log);
  if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS);
  return log.id;
}

export function getLogs(limit = 100): RequestLog[] {
  return logs.slice(-Math.min(limit, MAX_LOGS)).reverse();
}

/** 总览：只返回总请求 / 成功 / 失败（cpa 风格命名）。 */
export interface StatsSummary {
  total_requests: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}

export function getSummary(): StatsSummary {
  const total = logs.length;
  const success = logs.filter(l => l.status === 200).length;
  const errors = total - success;
  return {
    total_requests: total,
    success_count: success,
    error_count: errors,
    success_rate: total ? Math.round((success / total) * 10000) / 100 : 0,
  };
}

export interface RouteStat {
  route: string;
  requests: number;
  success: number;
  errors: number;
}

export function getRouteStats(): RouteStat[] {
  const byRoute = new Map<string, RouteStat>();
  for (const l of logs) {
    const s = byRoute.get(l.route) ?? { route: l.route, requests: 0, success: 0, errors: 0 };
    s.requests++;
    if (l.status === 200) s.success++; else s.errors++;
    byRoute.set(l.route, s);
  }
  return [...byRoute.values()];
}

export function clearLogs(): void { logs = []; }
