import { useEffect, useState } from 'react'
import { Layers, Server, CheckCircle, XCircle, PauseCircle, RefreshCw, Settings2, Plus } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConfigResponse, InstanceInfo, TemplateInfo } from '@/lib/types'

/**
 * 供应商页（9router 风格模板→实例卡片网格）：
 * 每个模板一组，组内是该模板的实例卡片（可开多个），点卡片配置自己的代理/密钥。
 */
export default function Providers() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [selected, setSelected] = useState<InstanceInfo | null>(null)
  const [draft, setDraft] = useState({ proxy: '', apiKey: '', enabled: true })

  const load = () => api.getConfig().then(setCfg).catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const open = (i: InstanceInfo) => {
    setSelected(i)
    setDraft({ proxy: i.proxy, apiKey: i.apiKey, enabled: i.enabled })
  }
  const save = async () => {
    if (!selected) return
    try {
      const r = await api.updateInstance(selected.id, draft)
      setMsg(`${selected.name || selected.id}：${r.note}`); setSelected(null); load()
    } catch (e: any) { setMsg(`保存失败：${e.message}`) }
  }

  const Badge = ({ i }: { i: InstanceInfo }) => {
    if (i.health && i.health.cooldownLeftMs > 0)
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-red-500/15 text-red-400"><XCircle className="w-3 h-3" />冷却中 {Math.ceil(i.health.cooldownLeftMs / 1000)}s</span>
    if (!i.enabled)
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-gray-500/15 text-gray-400"><PauseCircle className="w-3 h-3" />停用</span>
    if (i.proxy || (i.apiKey && !i.apiKey.includes('...')))
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-blue-500/15 text-blue-400"><CheckCircle className="w-3 h-3" />已配置</span>
    return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-emerald-500/15 text-emerald-400"><CheckCircle className="w-3 h-3" />就绪</span>
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold">供应商</h1>
          <p className="text-sm text-gray-400 mt-1">每种模板可开多个实例，各自独立代理与密钥。同一会话固定用一个实例。</p>
        </div>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
      </div>
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}
      {cfg && cfg.templates.map((t: TemplateInfo) => {
        const insts = cfg.instances.filter(i => i.template === t.name)
        return (
          <section key={t.name} className="mb-8">
            <h2 className="text-lg font-semibold flex items-center gap-2 mb-1">
              <Layers className="w-5 h-5 text-emerald-400" />{t.name}
              <span className="text-xs text-gray-500 font-normal">{t.type}</span>
            </h2>
            <p className="text-xs text-gray-500 font-mono mb-4">{t.upstream}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {insts.map(i => (
                <button key={i.id} onClick={() => open(i)}
                  className={`group text-left bg-gray-900 border border-gray-800 hover:border-emerald-600 rounded-lg p-4 transition-colors ${i.enabled === false ? 'opacity-50' : ''}`}>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 shrink-0 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center">
                        <Server className="w-4 h-4 text-emerald-400" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold truncate">{i.name || i.id}</div>
                        <div className="text-xs text-gray-500 truncate">{i.id}</div>
                      </div>
                    </div>
                    <Settings2 className="w-4 h-4 text-gray-600 group-hover:text-emerald-400 shrink-0" />
                  </div>
                  <div className="mt-3"><Badge i={i} /></div>
                </button>
              ))}
            </div>
          </section>
        )
      })}
      {!cfg?.instances.length && <div className="text-gray-500 text-center py-8">暂无实例，在 config.json 的 instances 里添加。</div>}
      <p className="mt-3 text-xs text-gray-600">
        黏性会话数：{cfg?.stickyCount ?? 0} · 保存写入 config.json，需重启服务生效。健康检查由网关自身管理（失败自动冷却）。
      </p>

      {selected && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setSelected(null)}>
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-6 w-full max-w-lg" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-bold mb-1">{selected.name || selected.id}</h2>
            <div className="text-xs text-gray-500 font-mono mb-4">{selected.template} · {selected.id}</div>
            <label className="flex items-center gap-2 text-sm mb-4 cursor-pointer">
              <input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />启用此实例
            </label>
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
    </div>
  )
}
