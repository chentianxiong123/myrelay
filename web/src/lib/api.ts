import type { StatsSummary, ProviderStat, StatusBlock, StatusBlocksResponse, ConfigResponse, SettingsStats } from './types'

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

/**
 * 流式 POST（SSE）：批量测试/测速逐条回，前端能边测边显示。
 * 用 fetch + ReadableStream 而不是 EventSource（后者只能 GET，带不了 body）。
 * 服务端约定：`data: {...}\n\n`，结束标记 `data: [DONE]`。
 */
async function postSSE(
  path: string,
  body: unknown,
  onEvent: (ev: Record<string, any>) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  if (!res.body) throw new Error('stream unavailable')
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let idx = buf.indexOf('\n\n')
    while (idx >= 0) {
      const chunk = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      for (const line of chunk.split('\n')) {
        const s = line.trim()
        if (!s.startsWith('data:')) continue
        const payload = s.slice(5).trim()
        if (payload === '[DONE]') return
        try { onEvent(JSON.parse(payload)) } catch { /* 坏行直接跳过，不让它打断整批 */ }
      }
      idx = buf.indexOf('\n\n')
    }
  }
}

export const api = {
  getStats: () => fetchJSON<StatsSummary>('/api/stats/summary'),
  getBlocks: () => fetchJSON<StatusBlocksResponse>('/api/stats/blocks'),
  getProviderStats: () => fetchJSON<ProviderStat[]>('/api/stats/providers'),
  getLogs: (file: 'requests' | 'system', lines = 200, startDate?: string, endDate?: string) =>
    fetchJSON<{ file: string; lines: string[]; truncated: boolean; level: string }>(`/api/logs?file=${file}&lines=${lines}${startDate ? '&start=' + startDate : ''}${endDate ? '&end=' + endDate : ''}`),
  clearLogs: (kind: 'requests' | 'system' = 'requests') => postJSON<{ cleared: string[] }>('/api/logs/clear', { kind }),
  setLogLevel: (level: string) => postJSON<{ ok: boolean; level: string }>('/api/config/log-level', { level }),
  saveCooldown: (data: Record<string, any>) => postJSON<{ ok: boolean }>('/api/config/cooldown', data),
  saveRuntimeSettings: (data: { stickyPersist?: boolean; dailyTest?: { enabled?: boolean; hour?: number; minute?: number; concurrency?: number } }) =>
    postJSON<{ ok: boolean; sticky?: any; dailyTest?: any; dailyTestEnabledTemplates?: string[]; nextRunAt?: number | null }>('/api/settings/runtime', data),
  unbanInstance: (instanceId: string) => postJSON<{ ok: boolean }>('/api/instance/unban', { instanceId }),
  /** 每日任务现状（全局默认 + 每模板生效调度与上次结果） */
  getDailyTest: () => fetchJSON<{
    ok: boolean; global: any; running: boolean;
    templates: Record<string, { schedule: { enabled: boolean; hour: number; minute: number; concurrency: number }; lastRunAt: number; last: any }>;
  }>('/api/daily-test'),
  /** 写模板级每日任务（enabled/hour/minute） */
  saveTemplateDailyTest: (template: string, patch: { enabled?: boolean; hour?: number; minute?: number; concurrency?: number }) =>
    postJSON<{ ok: boolean; template: string; schedule: any }>('/api/template/daily-test', { template, ...patch }),
  /** 立即跑一次（与定时任务同一条路径） */
  runDailyTestNow: (template: string) =>
    postJSON<{ ok: boolean; summary: { total: number; ok: number; cooled: number; failed: string[] } }>('/api/daily-test/run', { template }),

  /** 把一批失败结果喂给现有冷却机制（时长由 cooldownRules 决定） */
  cooldownInstances: (results: Array<{ id: string; status: number; error?: string }>) =>
    postJSON<{ ok: boolean; count: number; applied: Array<{ id: string; status: number; cooldownLeftMs: number; banned: boolean }>; note: string }>(
      '/api/instance/cooldown', { results }),
  getSession: () => fetchJSON<{ loginEnabled: boolean; authed: boolean }>('/api/session'),
  login: (password: string) => postJSON<{ ok: boolean; error?: string }>('/api/login', { password }),
  logout: () => postJSON<{ ok: boolean }>('/api/logout', {}),
  setPanelAuth: (enabled: boolean, password: string) =>
    postJSON<{ ok: boolean; enabled: boolean; note: string; error?: string }>('/api/panel-auth', { enabled, password }),
  getVersion: () => fetchJSON<{ version: string; commit: string; autoCheck: boolean }>('/api/version'),
  checkUpgrade: () =>
    fetchJSON<{ version: string; commit: string; latest: string; updateAvailable: boolean; autoCheck: boolean }>('/api/upgrade/check'),
  setCheckUpgradeToggle: (enabled: boolean) =>
    postJSON<{ ok: boolean; enabled: boolean; note: string; error?: string }>('/api/upgrade-check-toggle', { enabled }),
  getConfig: () => fetchJSON<ConfigResponse>('/api/config'),
  updateStats: (stats: { blockCount: number; blockMinutes: number }) =>
    postJSON<{ ok: boolean; stats: SettingsStats; note: string }>('/api/settings/stats', stats),

  /** 热重载：读 config.json 并重建路由，不重启进程 */
  reloadServer: () =>
    postJSON<{ ok: boolean; note: string; templates?: number; instances?: number; models?: number }>('/api/server/reload', {}),

  /** 完整重启：退出进程，由 Supervisor / 启动脚本拉起 */
  restartServer: () =>
    postJSON<{ ok: boolean; note: string }>('/api/server/restart', {}),
  probeModels: (instanceId: string, creds?: { apiKey?: string; accountId?: string; proxyUrl?: string; egress?: string; ipFamily?: string }) =>
    postJSON<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number; unsupported?: boolean; elapsedMs?: number }>(
      '/api/models/probe', { instanceId, ...(creds ?? {}) }),
  /** 批量探测某模板下所有实例（template 空 = 全部实例） */
  probeAllModels: (template?: string) =>
    postJSON<{ ok: boolean; total: number; reachable: number; results: Record<string, { ok: boolean; url: string; count?: number; error?: string; status?: number; unsupported?: boolean; elapsedMs?: number }> }>(
      '/api/models/probe-all', { template: template ?? '' }),
  /** 批量探测（流式）：逐条回调，界面能边测边显示 */
  probeAllModelsStream: (template: string | undefined, onEvent: (ev: Record<string, any>) => void, signal?: AbortSignal) =>
    postSSE('/api/models/probe-all', { template: template ?? '', stream: true }, onEvent, signal),
  /**
   * 一键测试示例（流式）：对模板下实例真跑一次对话。
   * 走真实链路但 silent：不记统计、不触发冷却。
   */
  testAllModelsStream: (
    opts: { template?: string; instanceId?: string; model?: string; prompt?: string; maxTokens?: number; onlyEnabled?: boolean; concurrency?: number; recordCooldown?: boolean },
    onEvent: (ev: Record<string, any>) => void,
    signal?: AbortSignal,
  ) => postSSE('/api/models/test-all', { ...opts, stream: true }, onEvent, signal),
  /** 一键测试示例（搜索，流式）：每个实例真跑一次搜索，回命中数 + 耗时 */
  searchTestAllStream: (
    opts: { template: string; query?: string; onlyEnabled?: boolean },
    onEvent: (ev: Record<string, any>) => void,
    signal?: AbortSignal,
  ) => postSSE('/api/search/test-all', { ...opts, stream: true }, onEvent, signal),
  saveTemplateModels: (template: string, models: string[]) =>
    postJSON<{ ok: boolean; template: string; count: number; added?: number; removed?: number; note: string }>('/api/template/models', { template, models }),
  getTestPrompt: () => fetchJSON<{ prompt: string }>('/api/test-prompt'),
  saveTestPrompt: (prompt: string) =>
    postJSON<{ ok: boolean; prompt: string; note: string }>('/api/test-prompt', { prompt }),
  testModel: (instanceId: string, model: string, prompt: string, maxTokens?: number) =>
    postJSON<{ ok: boolean; status: number; elapsedMs: number; model: string; instanceId: string; content: string; error: string }>(
      '/api/models/test', { instanceId, model, prompt, maxTokens }),
  setGatewayKey: (action: 'generate' | 'set' | 'clear', token?: string) =>
    postJSON<{ ok: boolean; token?: string; note: string }>('/api/gateway/key', { action, token }),
  getGatewayKey: () =>
    fetchJSON<{ ok: boolean; token: string; enabled: boolean; note: string }>('/api/gateway/key'),
  toggleProvider: (template: string, enabled: boolean) =>
    postJSON<{ ok: boolean; template: string; enabled: boolean; instances: number; note: string }>('/api/provider/toggle', { template, enabled }),
  updateInstance: (id: string, fields: { name?: string; proxy?: string; apiKey?: string; enabled?: boolean; disabledModels?: string[]; [key: string]: unknown }) =>
    postJSON<{ ok: boolean; note: string }>('/api/instance/update', { id, ...fields }),
  addInstance: (fields: { template: string; name?: string; proxy?: string; apiKey?: string; enabled?: boolean; [key: string]: unknown }) =>
    postJSON<{ ok: boolean; id?: string; note: string }>('/api/instance/add', fields),
  toggleModel: (instanceId: string, modelId: string, enabled: boolean) =>
    postJSON<{ ok: boolean; disabledModels: string[] }>('/api/models/toggle', { instanceId, modelId, enabled }),
  deleteInstance: (id: string) =>
    postJSON<{ ok: boolean; note: string }>('/api/instance/delete', { id }),
  testProxy: (proxyUrl: string, ipFamily?: string) =>
    postJSON<{ ok: boolean; status?: number; ip?: string; directIp?: string; via?: string | null; latencyMs?: number; warning?: string; error?: string }>('/api/proxy/test', { proxyUrl, ipFamily }),
  // ---- 出口（Exit）：1:1 连接串 ----
  getExits: () =>
    fetchJSON<{ exits: Record<string, { url: string; type: string; isActive: boolean; noProxy: string; bound: number; pools: string[]; health: { cooldownLeftMs: number; fails: number } | null }> }>('/api/exits'),
  saveExit: (name: string, cfg: { url: string; type?: string; isActive?: boolean; noProxy?: string }) =>
    postJSON<{ ok: boolean; name: string }>('/api/exit/save', { name, ...cfg }),
  deleteExit: (name: string) =>
    postJSON<{ ok: boolean; name: string }>('/api/exit/delete', { name }),
  testExit: (opts: { name?: string; url?: string; ipFamily?: string }) =>
    postJSON<{ ok: boolean; status?: number; ip?: string; directIp?: string; via?: string | null; latencyMs?: number; warning?: string; error?: string }>('/api/exit/test', opts),
  importExits: (prefix: string, text: string, scheme?: string) =>
    postJSON<{ ok: boolean; created: number; total: number }>('/api/exit/import', { prefix, text, scheme }),

  // ---- 代理池（Pool）：一批出口 + 内部测试 ----
  getProxyPools: () =>
    fetchJSON<{ pools: Record<string, {
      exits: string[]; isActive: boolean; strategy: string; retryAttempts: number; noProxy: string; bound: number;
      members: Array<{ name: string; url: string; isActive: boolean; health: { cooldownLeftMs: number; fails: number } | null }>;
    }> }>('/api/proxy-pools'),
  saveProxyPool: (name: string, cfg: { exits?: string[]; strategy?: string; retryAttempts?: number; isActive?: boolean; noProxy?: string; proxyUrl?: string; type?: string }) =>
    postJSON<{ ok: boolean; name: string }>('/api/proxy-pool/save', { name, ...cfg }),
  deleteProxyPool: (name: string) =>
    postJSON<{ ok: boolean; name: string }>('/api/proxy-pool/delete', { name }),
  injectProxyPool: (pool: string, opts: { exits?: string[]; urls?: string; scheme?: string }) =>
    postJSON<{ ok: boolean; name: string; added: number; created: number }>('/api/proxy-pool/inject', { pool, ...opts }),
  testPoolConnectivityStream: (pool: string, onEvent: (ev: Record<string, any>) => void, signal?: AbortSignal) =>
    postSSE('/api/proxy-pool/test-connectivity', { pool, stream: true }, onEvent, signal),
  testPoolInstanceStream: (pool: string, instanceId: string, opts: { model?: string; prompt?: string; concurrency?: number } | undefined, onEvent: (ev: Record<string, any>) => void, signal?: AbortSignal) =>
    postSSE('/api/proxy-pool/test-instance', { pool, instanceId, ...(opts ?? {}), stream: true }, onEvent, signal),
  syncMihomo: (cfg?: Record<string, any>) =>
    postJSON<{ ok: boolean; created: number; updated: number; unchanged: number; total: number; exits?: number; mode: string; error?: string }>('/api/proxy-pool/sync-mihomo', cfg ?? {}),
  mihomoStatus: () =>
    fetchJSON<{ ok: boolean; controller: string; providers: Array<{ name: string; nodeCount: number; aliveCount: number; updatedAt: string | null }>; error?: string }>('/api/mihomo/status'),
  mihomoNodes: (params: { provider?: string; alive?: boolean; q?: string; maxDelay?: number }) => {
    const sp = new URLSearchParams()
    if (params.provider) sp.set('provider', params.provider)
    if (params.alive !== undefined) sp.set('alive', params.alive ? '1' : '0')
    if (params.q) sp.set('q', params.q)
    if (params.maxDelay !== undefined) sp.set('maxDelay', String(params.maxDelay))
    return fetchJSON<{ ok: boolean; nodes: Array<{ name: string; type: string; provider: string; alive: boolean; delay: number | null }>; total: number }>(`/api/mihomo/nodes?${sp.toString()}`)
  },
  mihomoHealthCheck: (provider: string) =>
    postJSON<{ ok: boolean; provider?: string }>('/api/mihomo/healthcheck', { provider }),
  mihomoWorker: () =>
    fetchJSON<{ ok: boolean; port: number | null; users: number; updatedAt: number | null; providers: Record<string, number>; mapPath: string }>('/api/mihomo/worker'),
  mihomoWorkerSync: (body?: Record<string, any>) =>
    postJSON<{ ok: boolean; nodes: number; groups: number; users: number; rules: number; port: number; configPath: string; mapPath: string; error?: string }>('/api/mihomo/worker/sync', body ?? {}),
  mihomoReload: () =>
    postJSON<{ ok: boolean }>('/api/mihomo/reload', {}),
  getMihomoSync: () =>
    fetchJSON<{ mode: string; path: string; url: string; controller: string; secret: string; host: string; prefix: string; overwrite: boolean }>('/api/proxy-pool/sync-mihomo'),
  testProxyPool: (proxyUrl: string, type?: string) =>
    postJSON<{ ok: boolean; status?: number; ip?: string; directIp?: string; via?: string | null; latencyMs?: number; warning?: string; error?: string }>('/api/proxy-pool/test', { proxyUrl, type }),
  testAllPools: () =>
    postJSON<{ ok: boolean; total: number; reachable: number; results: Record<string, { ok: boolean; latencyMs?: number; error?: string }> }>('/api/proxy-pool/test-all', {}),
  testAllPoolsStream: (onEvent: (ev: Record<string, any>) => void, signal?: AbortSignal) =>
    postSSE('/api/proxy-pool/test-all', { stream: true }, onEvent, signal),
  applyProxyPool: (pool: string, templates: string[]) =>
    postJSON<{ ok: boolean; pool: string; applied: number }>('/api/proxy-pool/apply', { pool, templates }),
  providerAction: (template: string, action: string, body: Record<string, any>) =>
    postJSON<{ ok: boolean; result?: Record<string, any>; error?: string }>('/api/provider/action', { template, action, body }),
  resetConfig: () =>
    postJSON<{ ok: boolean; backup: string; templates: number; preserved: string[]; dropped: string[]; error?: string }>('/api/config/reset', {}),
}
