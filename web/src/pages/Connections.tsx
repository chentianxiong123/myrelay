import { useEffect, useState } from 'react'
import { Route, Plus, Trash2, Save, RefreshCw, Plug, Globe2, ShieldCheck } from 'lucide-react'
import { api } from '@/lib/api'
import type { RouteConfig, Connection, ConfigResponse } from '@/lib/types'

const emptyConn = (): Connection => ({
  id: `conn-${Date.now().toString(36)}`,
  name: '',
  isActive: true,
  auth: { type: 'public' },
  sessionSeed: '',
  egress: { type: 'direct' },
  weight: 1,
})

export default function Connections() {
  const [cfg, setCfg] = useState<RouteConfig>({ strategy: 'round-robin', connections: [] })
  const [original, setOriginal] = useState<RouteConfig>({ strategy: 'round-robin', connections: [] })
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const load = () => {
    api.getConfig()
      .then((c: ConfigResponse) => { setCfg(c.proxy); setOriginal(JSON.parse(JSON.stringify(c.proxy))); setMsg('') })
      .catch(e => setMsg(`加载失败: ${e.message}`))
  }
  useEffect(load, [])

  const dirty = JSON.stringify(cfg) !== JSON.stringify(original)

  const updateConn = (i: number, patch: Partial<Connection>) => {
    setCfg(c => ({ ...c, connections: c.connections.map((x, j) => i === j ? { ...x, ...patch } : x) }))
  }
  const updateEgress = (i: number, patch: Partial<NonNullable<Connection['egress']>>) => {
    const conn = cfg.connections[i]
    updateConn(i, { egress: { ...(conn.egress ?? { type: 'direct' }), ...patch } })
  }
  const updateAuth = (i: number, patch: Partial<NonNullable<Connection['auth']>>) => {
    const conn = cfg.connections[i]
    updateConn(i, { auth: { type: 'public', ...(conn.auth ?? {}), ...patch } as NonNullable<Connection['auth']> })
  }

  const save = async () => {
    setBusy(true)
    try {
      const r = await api.saveRoutes(cfg)
      setMsg(`已保存 ✓ ${r.note}`)
      setOriginal(JSON.parse(JSON.stringify(cfg)))
    } catch (e: any) { setMsg(`保存失败: ${e.message}`) }
    setBusy(false)
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Route className="w-6 h-6 text-emerald-400" /> 路由管理</h1>
          <p className="text-sm text-gray-400 mt-1">一条路 = 身份 × 出口 × 会话。多条并存，按策略选路。</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
          <button onClick={save} disabled={!dirty || busy}
            className="px-4 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded flex items-center gap-1">
            <Save className="w-4 h-4" />保存{dirty ? ' *' : ''}
          </button>
        </div>
      </div>

      {msg && <div className={`mb-4 p-3 rounded text-sm ${msg.includes('失败') ? 'bg-red-900/30 text-red-300' : 'bg-emerald-900/30 text-emerald-300'}`}>{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg p-4 mb-6">
        <h2 className="text-sm font-semibold text-gray-300 mb-4">选路策略</h2>
        <div className="flex flex-wrap gap-2">
          {([
            ['round-robin', '轮询'], ['random', '随机'], ['sticky', '会话黏性'], ['health', '健康优先'],
          ] as const).map(([s, label]) => (
            <button key={s} onClick={() => setCfg(c => ({ ...c, strategy: s }))}
              className={`px-4 py-2 rounded text-sm border ${cfg.strategy === s ? 'border-emerald-500 bg-emerald-600/20 text-emerald-300' : 'border-gray-700 text-gray-400 hover:border-gray-500'}`}>
              {label}
            </button>
          ))}
        </div>
        {cfg.strategy === 'health' && (
          <div className="mt-3 flex items-center gap-2 text-sm">
            <label className="text-gray-400">冷却时长(ms):</label>
            <input type="number" value={cfg.cooldownMs ?? 30000}
              onChange={e => setCfg(c => ({ ...c, cooldownMs: Number(e.target.value) }))}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 w-32" />
          </div>
        )}
      </div>

      <div className="space-y-4">
        {cfg.connections.map((c, i) => (
          <div key={c.id} className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <span className={`w-2 h-2 rounded-full ${c.isActive !== false ? 'bg-emerald-400' : 'bg-gray-600'}`} />
                <input value={c.name ?? ''} onChange={e => updateConn(i, { name: e.target.value })} placeholder="路名称"
                  className="bg-transparent border-b border-gray-700 focus:border-emerald-500 outline-none font-semibold px-1" />
                <code className="text-xs text-gray-500">{c.id}</code>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                  <input type="checkbox" checked={c.isActive !== false} onChange={e => updateConn(i, { isActive: e.target.checked })} />
                  启用
                </label>
                <button onClick={() => setCfg(cfg => ({ ...cfg, connections: cfg.connections.filter((_, j) => j !== i) }))}
                  className="p-1 text-gray-500 hover:text-red-400"><Trash2 className="w-4 h-4" /></button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* 身份 */}
              <div className="space-y-2">
                <div className="text-xs text-gray-500 flex items-center gap-1"><ShieldCheck className="w-3 h-3" />身份</div>
                <select value={c.auth?.type ?? 'public'} onChange={e => updateAuth(i, { type: e.target.value as any })}
                  className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm">
                  <option value="public">匿名（public）</option>
                  <option value="key">自己的密钥（Zen key）</option>
                </select>
                {c.auth?.type === 'key' && (
                  <input value={c.auth.apiKey?.includes('...') ? c.auth.apiKey : (c.auth.apiKey ?? '')}
                    onChange={e => updateAuth(i, { apiKey: e.target.value })} placeholder="oc_sk_..."
                    className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
                )}
                <input value={c.sessionSeed ?? ''} onChange={e => updateConn(i, { sessionSeed: e.target.value })}
                  placeholder="session 种子(可留空)" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
              </div>

              {/* 出口 */}
              <div className="space-y-2">
                <div className="text-xs text-gray-500 flex items-center gap-1"><Globe2 className="w-3 h-3" />出口</div>
                <select value={c.egress?.type ?? 'direct'} onChange={e => updateEgress(i, { type: e.target.value as any })}
                  className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm">
                  <option value="direct">直连</option>
                  <option value="proxy">代理（http / socks5 / ipv6）</option>
                </select>
                {c.egress?.type === 'proxy' && (
                  <>
                    <select value={c.egress.poolId ?? ''} onChange={e => updateEgress(i, { poolId: e.target.value || undefined })}
                      className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm">
                      <option value="">— 内联代理 URL —</option>
                      {(cfg.pools ?? []).map(p => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
                    </select>
                    {!c.egress.poolId && (
                      <input value={c.egress.proxyUrl ?? ''} onChange={e => updateEgress(i, { proxyUrl: e.target.value })}
                        placeholder="http:// / socks5:// (支持 ipv6)" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
                    )}
                    <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                      <input type="checkbox" checked={!!c.egress.strictProxy}
                        onChange={e => updateEgress(i, { strictProxy: e.target.checked })} />
                      strictProxy（失败不回退直连）
                    </label>
                  </>
                )}
              </div>

              {/* 权重 / 模型 */}
              <div className="space-y-2">
                <div className="text-xs text-gray-500 flex items-center gap-1"><Plug className="w-3 h-3" />权重 / 模型</div>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-gray-400">weight:</label>
                  <input type="number" min="1" value={c.weight ?? 1} onChange={e => updateConn(i, { weight: Number(e.target.value) })}
                    className="bg-gray-800 border border-gray-700 rounded px-2 py-1 w-20 text-sm" />
                </div>
                <input value={(c.models ?? []).join(',')}
                  onChange={e => updateConn(i, { models: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })}
                  placeholder="模型白名单(逗号分隔,空=全部)" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
              </div>
            </div>
          </div>
        ))}
        {!cfg.connections.length && <div className="text-gray-500 text-center py-8">暂无 Connection（不配则走默认直连 public）</div>}
      </div>

      <button onClick={() => setCfg(c => ({ ...c, connections: [...c.connections, emptyConn()] }))}
        className="mt-4 w-full py-3 border border-dashed border-gray-700 hover:border-emerald-500 text-gray-400 hover:text-emerald-300 rounded-lg flex items-center justify-center gap-2">
        <Plus className="w-4 h-4" /> 添加 Connection
      </button>
      <p className="mt-3 text-xs text-gray-600">保存后需重启服务使路由生效（配置写入 config.json）。apiKey 显示为脱敏值，保存时保留原 key。</p>
    </div>
  )
}
