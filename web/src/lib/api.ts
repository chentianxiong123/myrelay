import type { StatsSummary, ProviderStat, TrendPoint, RequestLog, ConfigResponse, RouteConfig } from './types'

const BASE = ''

async function fetchJSON<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE}${path}`)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return res.json()
}

async function postJSON<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return res.json()
}

export const api = {
  getStats: () => fetchJSON<StatsSummary>('/api/stats/summary'),
  getProviderStats: () => fetchJSON<ProviderStat[]>('/api/stats/providers'),
  getTrend: () => fetchJSON<TrendPoint[]>('/api/stats/trend'),
  getLogs: (limit = 100) => fetchJSON<RequestLog[]>(`/api/logs?limit=${limit}`),
  getConfig: () => fetchJSON<ConfigResponse>('/api/config'),
  saveRoutes: (proxy: RouteConfig) => postJSON<{ ok: boolean; note: string }>('/api/config/routes', { proxy }),
  clearLogs: () => postJSON<{ ok: boolean }>('/api/logs/clear', {}),
}
