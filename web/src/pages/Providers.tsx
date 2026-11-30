import { useEffect, useState } from 'react'
import { Server, CheckCircle, XCircle, PauseCircle, RefreshCw, Settings2 } from 'lucide-react'
import { api } from '@/lib/api'
import type { ProviderInfo } from '@/lib/types'

/**
 * 供应商页 —— 排版照 9router 的 Provider 网格卡片：
 * 按类别分组 + 响应式卡片网格（图标 / 名称 / 状态 Badge / 启停 Toggle）。
 */
type Group = 'ready' | 'configured' | 'other'

function groupOf(p: ProviderInfo): Group {
  if (p.kind === 'zen' && !p.apiKey && !p.proxy) return 'ready' // 匿名直连，开箱可用
  if (p.proxy || (p.apiKey && !p.apiKey.includes('...'))) return 'configured'
  return 'other'
}

const GROUPS: Array<{ id: Group; label: string; desc: string }> = [
  { id: 'ready', label: '立即可用', desc: '匿名直连，无需配置' },
  { id: 'configured', label: '已配置', desc: '设置了专属代理或密钥' },
  { id: 'other', label: '其他供应商', desc: '按需配置' },
]

export default function Providers() {
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [msg, setMsg] = useState('')
  const [selected, setSelected] = useState<ProviderInfo | null>(null)
  const [draft, setDraft] = useState({ proxy: '', apiKey: '' })

  const load = () => api.getConfig().then(c => { setProviders(c.providers ?? []); setMsg('') })
    .catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const open = (p: ProviderInfo) => { setSelected(p); setDraft({ proxy: p.proxy, apiKey: p.apiKey }) }
  const save = async () => {
    if (!selected) return
    try {
      const r = await api.updateProvider(selected.name, draft)
      setMsg(`${selected.name}：${r.note}`); setSelected(null); load()
    } catch (e: any) { setMsg(`保存失败：${e.message}`) }
  }

  const StatusBadge = ({ p }: { p: ProviderInfo }) => {
    const g = groupOf(p)
    if (g === 'ready') return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-emerald-500/15 text-emerald-400"><CheckCircle className="w-3 h-3" />就绪</span>
    if (g === 'configured') return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-blue-500/15 text-blue-400"><CheckCircle className="w-3 h-3" />已配置</span>
    return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-gray-500/15 text-gray-400"><PauseCircle className="w-3 h-3" />未配置</span>
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">供应商</h1>
          <p className="text-sm text-gray-400 mt-1">每个供应商独立配置自己的代理和密钥。</p>
        </div>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
      </div>
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {GROUPS.map(g => {
        const items = providers.filter(p => groupOf(p) === g.id)
        if (!items.length) return null
        return (
          <section key={g.id} className="mb-8">
            <h2 className="text-lg font-semibold mb-1">{g.label}</h2>
            <p className="text-xs text-gray-500 mb-4">{g.desc}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {items.map(p => (
                <button key={p.name} onClick={() => open(p)}
                  className="group text-left bg-gray-900 border border-gray-800 hover:border-emerald-600 rounded-lg p-4 transition-colors">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 shrink-0 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
                        <Server className="w-5 h-5 text-emerald-400" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{p.name}</div>
                        <div className="text-xs text-gray-500 truncate">{p.kind} · {p.models.length} 个模型</div>
                      </div>
                    </div>
                    <Settings2 className="w-4 h-4 text-gray-600 group-hover:text-emerald-400 shrink-0" />
                  </div>
                  <div className="mt-3"><StatusBadge p={p} /></div>
                </button>
              ))}
            </div>
          </section>
        )
      })}
      {!providers.length && <div className="text-gray-500 text-center py-8">暂无供应商，在 config.json 的 providers 里添加。</div>}

      {selected && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setSelected(null)}>
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-6 w-full max-w-lg" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-bold mb-1">{selected.name}</h2>
            <div className="text-xs text-gray-500 font-mono mb-4">{selected.upstream}</div>
            <label className="text-xs text-gray-400 block mb-1">出口代理（空=直连，http/socks5，支持 ipv6）</label>
            <input value={draft.proxy} onChange={e => setDraft({ ...draft, proxy: e.target.value })}
              placeholder="http://user:pass@1.2.3.4:8080" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm font-mono mb-4" />
            <label className="text-xs text-gray-400 block mb-1">API 密钥（留空不改）</label>
            <input value={draft.apiKey} onChange={e => setDraft({ ...draft, apiKey: e.target.value })}
              placeholder={selected.apiKey || '无'} className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm font-mono mb-5" />
            <div className="flex gap-2 justify-end">
              <button onClick={() => setSelected(null)} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">取消</button>
              <button onClick={save} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-sm">保存</button>
            </div>
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-gray-600">保存写入 config.json，需重启服务生效。</p>
    </div>
  )
}
