import type { StatsSummary, ProviderStat, StatusBlock, StatusBlocksResponse, ConfigResponse } from './types'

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
  getBlocks: () => fetchJSON<StatusBlocksResponse>('/api/stats/blocks'),
  getProviderStats: () => fetchJSON<ProviderStat[]>('/api/stats/providers'),
  getConfig: () => fetchJSON<ConfigResponse>('/api/config'),
  probeModels: (instanceId: string) =>
    postJSON<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number }>('/api/models/probe', { instanceId }),
  setGatewayKey: (action: 'generate' | 'set' | 'clear', token?: string) =>
    postJSON<{ ok: boolean; token?: string; note: string }>('/api/gateway/key', { action, token }),
  toggleProvider: (template: string, enabled: boolean) =>
    postJSON<{ ok: boolean; template: string; enabled: boolean; instances: number; note: string }>('/api/provider/toggle', { template, enabled }),
  updateInstance: (id: string, fields: { proxy?: string; apiKey?: string; enabled?: boolean; disabledModels?: string[] }) =>
    postJSON<{ ok: boolean; note: string }>('/api/instance/update', { id, ...fields }),
  addInstance: (fields: { template: string; name?: string; proxy?: string; apiKey?: string }) =>
    postJSON<{ ok: boolean; id?: string; note: string }>('/api/instance/add', fields),
  toggleModel: (instanceId: string, modelId: string, enabled: boolean) =>
    postJSON<{ ok: boolean; disabledModels: string[] }>('/api/models/toggle', { instanceId, modelId, enabled }),
  deleteInstance: (id: string) =>
    postJSON<{ ok: boolean; note: string }>('/api/instance/delete', { id }),
  testProxy: (proxyUrl: string) =>
    postJSON<{ ok: boolean; status?: number; error?: string }>('/api/proxy/test', { proxyUrl }),
}
