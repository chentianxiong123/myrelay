import { useEffect, useState } from 'react'
import { Server, RefreshCw, Save, Play, CheckCircle, XCircle } from 'lucide-react'
import { api } from '@/lib/api'
import type { ProviderInfo } from '@/lib/types'

export default function Upstreams() {
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [draft, setDraft] = useState<Record<string, { proxy: string; apiKey: string }>>({})
  const [msg, setMsg] = useState('')
  const [testing, setTesting] = useState<string | null>(null)

  const load = () => api.getConfig().then(c => {
    setProviders(c.providers ?? [])
    const d: Record<string, { proxy: string; apiKey: string }> = {}
    for (const p of c.providers ?? []) d[p.name] = { proxy: p.proxy, apiKey: p.apiKey }
    setDraft(d); setMsg('')
  }).catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const set = (name: string, field: 'proxy' | 'apiKey', value: string) =>
    setDraft(d => ({ ...d, [name]: { ...d[name], [field]: value } }))

  const save = async (p: ProviderInfo) => {
    try {
      const r = await api.updateProvider(p.name, draft[p.name])
      setMsg(`${p.name}：${r.note}`)
    } catch (e: any) { setMsg(`保存失败：${e.message}`) }
  }

  const test = async (p: ProviderInfo) => {
    const url = draft[p.name]?.proxy
    if (!url) { setMsg(`${p.name} 没配代理（当前直连）`); return }
    setTesting(p.name); setMsg('测试中...')
    try {
      const r = await api.testProxy(url)
      setMsg(r.ok ? `${p.name} 代理可用（HTTP ${r.status}）` : `${p.name} 代理不可用：${r.error ?? r.status}`)
    } catch (e: any) { setMsg(`测试失败：${e.message}`) }
    setTesting(null)
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Server className="w-6 h-6 text-emerald-400" /> 上游</h1>
          <p className="text-sm text-gray-400 mt-1">每个上游独立配置自己的代理和密钥。想反代谁就配谁。</p>
        </div>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
      </div>
      {msg && <div className={`mb-4 p-3 rounded text-sm ${msg.includes('失败') || msg.includes('不可用') ? 'bg-red-900/30 text-red-300' : 'bg-emerald-900/30 text-emerald-300'}`}>{msg}</div>}

      <div className="space-y-4">
        {providers.map(p => (
          <div key={p.name} className="bg-gray-900 border border-gray-800 rounded-lg p-5">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-3">
                <span className="font-bold text-emerald-300">{p.name}</span>
                <span className="text-xs text-gray-500 border border-gray-700 rounded px-2 py-0.5">{p.kind}</span>
                <span className="text-xs text-gray-600">{p.models.length} 个模型</span>
              </div>
              <div className="flex gap-2">
                <button onClick={() => test(p)} disabled={testing === p.name} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 disabled:opacity-40 rounded flex items-center gap-1"><Play className="w-4 h-4" />测试代理</button>
                <button onClick={() => save(p)} className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded flex items-center gap-1"><Save className="w-4 h-4" />保存</button>
              </div>
            </div>
            <div className="text-xs text-gray-500 mb-3 font-mono">{p.upstream}</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs text-gray-400 block mb-1">出口代理（空=直连，http/socks5，支持 ipv6）</label>
                <input value={draft[p.name]?.proxy ?? ''} onChange={e => set(p.name, 'proxy', e.target.value)}
                  placeholder="http://user:pass@1.2.3.4:8080" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
              </div>
              <div>
                <label className="text-xs text-gray-400 block mb-1">API 密钥（{p.apiKey ? '已配置' : '无'}）</label>
                <input value={draft[p.name]?.apiKey ?? ''} onChange={e => set(p.name, 'apiKey', e.target.value)}
                  placeholder={p.apiKey || '留空不改'} className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
              </div>
            </div>
          </div>
        ))}
        {!providers.length && <div className="text-gray-500 text-center py-8">暂无上游。在 config.json 的 providers 里添加。</div>}
      </div>
      <p className="mt-3 text-xs text-gray-600">保存写入 config.json，需重启服务生效。密钥显示为脱敏值，留空不修改。</p>
    </div>
  )
}
