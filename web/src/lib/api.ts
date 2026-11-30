import type { StatsSummary, RouteStat, RequestLog, ConfigResponse } from './types'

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
  getRouteStats: () => fetchJSON<RouteStat[]>('/api/stats/routes'),
  getLogs: (limit = 100) => fetchJSON<RequestLog[]>(`/api/logs?limit=${limit}`),
  getConfig: () => fetchJSON<ConfigResponse>('/api/config'),
  updateProvider: (name: string, fields: { proxy?: string; apiKey?: string }) =>
    postJSON<{ ok: boolean; note: string }>('/api/provider/update', { name, ...fields }),
  testProxy: (proxyUrl: string) =>
    postJSON<{ ok: boolean; status?: number; error?: string }>('/api/proxy/test', { proxyUrl }),
  clearLogs: () => postJSON<{ ok: boolean }>('/api/logs/clear', {}),
}
