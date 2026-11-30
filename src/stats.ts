/**
 * 面板统计：请求日志与聚合数据（环形缓冲，内存，进程重启清零）。
 * 模仿 myapi 的 StatsSummary / ProviderStat / RequestLog 结构，供面板消费。
 */
export interface RequestLog {
  id: number;
  time: string;
  model: string;
  provider: string;
  route: string;
  status: number;
  durationMs: number;
  session: string;
  via: string;
  stream: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  error?: string;
}

const MAX_LOGS = 500;
let logs: RequestLog[] = [];
let seq = 0;

export function recordRequest(entry: Omit<RequestLog, "id" | "time"> & { time?: string }): number {
  const log: RequestLog = {
    id: ++seq,
    time: entry.time ?? new Date().toISOString(),
    model: entry.model,
    provider: entry.provider,
    route: entry.route,
    status: entry.status,
    durationMs: entry.durationMs,
    session: entry.session,
    via: entry.via,
    stream: entry.stream,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    cacheReadTokens: entry.cacheReadTokens,
    error: entry.error,
  };
  logs.push(log);
  if (logs.length > MAX_LOGS) logs = logs.slice(-MAX_LOGS);
  return log.id;
}

export function getLogs(limit = 100): RequestLog[] {
  return logs.slice(-Math.min(limit, MAX_LOGS)).reverse();
}

export interface StatsSummary {
  total_requests: number;
  success_requests: number;
  failed_requests: number;
  success_rate: number;
  avg_duration_ms: number;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cache_read_tokens: number;
}

export interface ProviderStat {
  name: string;
  requests: number;
  success: number;
  failed: number;
  avg_duration_ms: number;
}

export function getSummary(): StatsSummary {
  const total = logs.length;
  const ok = logs.filter(l => l.status === 200).length;
  const durations = logs.reduce((a, l) => a + l.durationMs, 0);
  return {
    total_requests: total,
    success_requests: ok,
    failed_requests: total - ok,
    success_rate: total ? Math.round((ok / total) * 1000) / 10 : 0,
    avg_duration_ms: total ? Math.round(durations / total) : 0,
    total_input_tokens: logs.reduce((a, l) => a + (l.inputTokens ?? 0), 0),
    total_output_tokens: logs.reduce((a, l) => a + (l.outputTokens ?? 0), 0),
    total_cache_read_tokens: logs.reduce((a, l) => a + (l.cacheReadTokens ?? 0), 0),
  };
}

export function getProviderStats(): ProviderStat[] {
  const byProvider = new Map<string, RequestLog[]>();
  for (const l of logs) {
    const arr = byProvider.get(l.provider) ?? [];
    arr.push(l);
    byProvider.set(l.provider, arr);
  }
  return [...byProvider.entries()].map(([name, arr]) => ({
    name,
    requests: arr.length,
    success: arr.filter(l => l.status === 200).length,
    failed: arr.filter(l => l.status !== 200).length,
    avg_duration_ms: arr.length ? Math.round(arr.reduce((a, l) => a + l.durationMs, 0) / arr.length) : 0,
  }));
}

export interface TrendPoint { time: string; requests: number; success: number; failed: number }
export function getTrend(): TrendPoint[] {
  // 按分钟聚合最近数据
  const byMin = new Map<string, TrendPoint>();
  for (const l of logs) {
    const min = l.time.slice(0, 16); // YYYY-MM-DDTHH:MM
    const p = byMin.get(min) ?? { time: min, requests: 0, success: 0, failed: 0 };
    p.requests++;
    if (l.status === 200) p.success++; else p.failed++;
    byMin.set(min, p);
  }
  return [...byMin.values()];
}

/** 流结束后回填 usage（token / 缓存命中）—— SSE 的 usage 在最后一个 chunk。 */
export function updateUsage(id: number, u: { prompt?: number; completion?: number; cacheRead?: number }): void {
  const log = logs.find(l => l.id === id);
  if (!log) return;
  if (u.prompt !== undefined) log.inputTokens = u.prompt;
  if (u.completion !== undefined) log.outputTokens = u.completion;
  if (u.cacheRead !== undefined) log.cacheReadTokens = u.cacheRead;
}

export function clearLogs(): void { logs = []; }
