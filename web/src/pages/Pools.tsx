import { useEffect, useState } from 'react'
import { Globe2, RefreshCw, Plus, Trash2, Save, Play, Upload, CheckCircle, XCircle, Clock } from 'lucide-react'
import { api } from '@/lib/api'
import type { RouteConfig, ProxyPool } from '@/lib/types'

const emptyPool = (): ProxyPool => ({
  id: `pool-${Date.now().toString(36)}`,
  name: '',
  proxyUrl: '',
  noProxy: '',
  isActive: true,
  strictProxy: false,
  testStatus: 'untested',
})

export default function Pools() {
  const [cfg, setCfg] = useState<RouteConfig>({ strategy: 'round-robin', pools: [], connections: [] })
  const [original, setOriginal] = useState('')
  const [msg, setMsg] = useState('')
  const [testing, setTesting] = useState<string | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchText, setBatchText] = useState('')

  const load = () => api.getConfig()
    .then(c => { setCfg(c.proxy); setOriginal(JSON.stringify(c.proxy)); setMsg('') })
    .catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])
  const dirty = JSON.stringify(cfg) !== original

  const update = (i: number, patch: Partial<ProxyPool>) => {
    setCfg(c => ({ ...c, pools: (c.pools ?? []).map((p, j) => i === j ? { ...p, ...patch } : p) }))
  }
  const test = async (i: number) => {
    const p = cfg.pools![i]
    if (!p.proxyUrl) return
    setTesting(p.id); setMsg('测试中...')
    try {
      const r = await api.testPool(p.proxyUrl)
      update(i, { testStatus: r.ok ? 'ok' : 'error', lastTestedAt: new Date().toISOString() })
      setMsg(r.ok ? `✓ 代理可用（HTTP ${r.status}）` : `✗ 代理不可用：${r.error ?? r.status}`)
    } catch (e: any) { update(i, { testStatus: 'error' }); setMsg(`✗ 测试失败：${e.message}`) }
    setTesting(null)
  }
  const save = async () => {
    try { await api.saveRoutes(cfg); setOriginal(JSON.stringify(cfg)); setMsg('已保存 ✓ 需重启生效') }
    catch (e: any) { setMsg(`保存失败：${e.message}`) }
  }
  const importBatch = () => {
    const urls = batchText.split('\n').map(s => s.trim()).filter(Boolean)
    const added = urls.map((u, i) => ({ ...emptyPool(), id: `pool-${Date.now().toString(36)}-${i}`, proxyUrl: u, name: `代理 ${(cfg.pools?.length ?? 0) + i + 1}` }))
    setCfg(c => ({ ...c, pools: [...(c.pools ?? []), ...added] }))
    setBatchText(''); setBatchOpen(false); setMsg(`已导入 ${added.length} 个代理，记得保存`)
  }

  const statusBadge = (s?: string) => {
    if (s === 'ok') return <span className="flex items-center gap-1 text-emerald-400 text-xs"><CheckCircle className="w-3 h-3" />可用</span>
    if (s === 'error') return <span className="flex items-center gap-1 text-red-400 text-xs"><XCircle className="w-3 h-3" />不可用</span>
    return <span className="flex items-center gap-1 text-gray-500 text-xs"><Clock className="w-3 h-3" />未测试</span>
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Globe2 className="w-6 h-6 text-emerald-400" /> 代理池</h1>
          <p className="text-sm text-gray-400 mt-1">管理可复用的代理，路由页的 Connection 可引用这里的池。</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setBatchOpen(!batchOpen)} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><Upload className="w-4 h-4" />批量导入</button>
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
          <button onClick={save} disabled={!dirty} className="px-4 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 rounded flex items-center gap-1"><Save className="w-4 h-4" />保存{dirty ? ' *' : ''}</button>
        </div>
      </div>
      {msg && <div className={`mb-4 p-3 rounded text-sm ${msg.includes('失败') || msg.includes('✗') ? 'bg-red-900/30 text-red-300' : 'bg-emerald-900/30 text-emerald-300'}`}>{msg}</div>}
      {batchOpen && (
        <div className="mb-4 bg-gray-900 border border-gray-800 rounded-lg p-4">
          <p className="text-xs text-gray-400 mb-2">每行一个代理 URL（http:// / socks5://，支持 ipv6）：</p>
          <textarea value={batchText} onChange={e => setBatchText(e.target.value)} rows={4}
            className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-sm font-mono" placeholder={'http://user:pass@1.2.3.4:8080\nsocks5://5.6.7.8:1080'} />
          <button onClick={importBatch} className="mt-2 px-4 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded">导入</button>
        </div>
      )}

      <div className="space-y-3">
        {(cfg.pools ?? []).map((p, i) => (
          <div key={p.id} className="bg-gray-900 border border-gray-800 rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-3">
                <span className={`w-2 h-2 rounded-full ${p.isActive !== false ? 'bg-emerald-400' : 'bg-gray-600'}`} />
                <input value={p.name ?? ''} onChange={e => update(i, { name: e.target.value })} placeholder="代理名称"
                  className="bg-transparent border-b border-gray-700 focus:border-emerald-500 outline-none font-semibold px-1" />
                {statusBadge(p.testStatus)}
                <code className="text-xs text-gray-600">{p.id}</code>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer">
                  <input type="checkbox" checked={p.isActive !== false} onChange={e => update(i, { isActive: e.target.checked })} />启用
                </label>
                <button onClick={() => test(i)} disabled={testing === p.id}
                  className="p-1 text-gray-400 hover:text-emerald-400 disabled:opacity-40" title="测试"><Play className="w-4 h-4" /></button>
                <button onClick={() => setCfg(c => ({ ...c, pools: (c.pools ?? []).filter((_, j) => j !== i) }))}
                  className="p-1 text-gray-500 hover:text-red-400" title="删除"><Trash2 className="w-4 h-4" /></button>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input value={p.proxyUrl} onChange={e => update(i, { proxyUrl: e.target.value })} placeholder="代理 URL (http/socks5)"
                className="col-span-1 md:col-span-2 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
              <input value={p.noProxy ?? ''} onChange={e => update(i, { noProxy: e.target.value })} placeholder="绕过 host (逗号分隔)"
                className="bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
            </div>
            <label className="flex items-center gap-1 text-xs text-gray-400 cursor-pointer mt-2">
              <input type="checkbox" checked={!!p.strictProxy} onChange={e => update(i, { strictProxy: e.target.checked })} />
              strictProxy（代理失败不回退直连，防真实 IP 泄漏）
            </label>
          </div>
        ))}
        {!cfg.pools?.length && <div className="text-gray-500 text-center py-8">暂无代理池。添加后可在「路由管理」里引用。</div>}
      </div>
      <button onClick={() => setCfg(c => ({ ...c, pools: [...(c.pools ?? []), emptyPool()] }))}
        className="mt-4 w-full py-3 border border-dashed border-gray-700 hover:border-emerald-500 text-gray-400 hover:text-emerald-300 rounded-lg flex items-center justify-center gap-2">
        <Plus className="w-4 h-4" /> 添加代理池
      </button>
      <p className="mt-3 text-xs text-gray-600">测试功能会经该代理请求 opencode.ai 验证连通性。保存后需重启服务生效。</p>
    </div>
  )
}
