import { useEffect, useState } from 'react'
import { Layers, CheckCircle, XCircle, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import type { ModelState } from '@/lib/types'

/** 模型页（9router disabledModels 风格）：列出全部模型，开关控制对外暴露。 */
export default function Models() {
  const [models, setModels] = useState<ModelState[]>([])
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState('')

  const load = () => api.getConfig().then(c => { setModels(c.modelStates ?? []); setMsg('') })
    .catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const toggle = async (m: ModelState) => {
    try {
      const r = await api.toggleModel(m.id, !m.enabled)
      setModels(prev => prev.map(x => x.id === m.id ? { ...x, enabled: !m.enabled } : x))
      setMsg(`${m.id} 已${m.enabled ? '禁用' : '启用'}`)
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
  }

  const shown = models.filter(m => !filter || m.id.toLowerCase().includes(filter.toLowerCase()))
  const enabledCount = models.filter(m => m.enabled).length

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Layers className="w-6 h-6 text-emerald-400" /> 模型</h1>
          <p className="text-sm text-gray-400 mt-1">选择对外提供哪些模型。禁用的模型不出现在 /v1/models，请求返回 404。</p>
        </div>
        <div className="flex gap-2">
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="筛选模型"
            className="bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-sm w-40" />
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
        </div>
      </div>
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      <div className="mb-4 text-sm text-gray-400">
        已启用 <span className="text-emerald-400 font-semibold">{enabledCount}</span> / {models.length} 个模型
      </div>

      <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="text-xs text-gray-500 bg-gray-800/50">
            <tr>
              <th className="text-left px-4 py-2">模型 ID</th>
              <th className="text-right px-4 py-2">状态</th>
              <th className="text-right px-4 py-2">对外提供</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(m => (
              <tr key={m.id} className={`border-t border-gray-800 hover:bg-gray-800/30 ${!m.enabled ? 'opacity-50' : ''}`}>
                <td className="px-4 py-2 font-mono text-emerald-300">{m.id}</td>
                <td className="px-4 py-2 text-right">
                  {m.enabled
                    ? <span className="inline-flex items-center gap-1 text-emerald-400 text-xs"><CheckCircle className="w-3 h-3" />启用</span>
                    : <span className="inline-flex items-center gap-1 text-gray-500 text-xs"><XCircle className="w-3 h-3" />禁用</span>}
                </td>
                <td className="px-4 py-2 text-right">
                  <button onClick={() => toggle(m)}
                    className={`relative w-10 h-5 rounded-full transition-colors ${m.enabled ? 'bg-emerald-600' : 'bg-gray-700'}`}
                    title={m.enabled ? '点击禁用' : '点击启用'}>
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${m.enabled ? 'left-5' : 'left-0.5'}`} />
                  </button>
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={3} className="text-center text-gray-500 py-8">暂无模型</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-600">开关写入 config.json 的 disabledModels，需重启服务生效。</p>
    </div>
  )
}
