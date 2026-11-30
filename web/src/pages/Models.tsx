import { useEffect, useState } from 'react'
import { Boxes, RefreshCw, Search, CheckCircle } from 'lucide-react'
import { api } from '@/lib/api'

interface ModelItem { id: string; object: string; owned_by: string }

export default function Models() {
  const [models, setModels] = useState<ModelItem[]>([])
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')

  const load = () => api.getConfig()
    .then(c => { setModels(c.models ?? []); setMsg('') })
    .catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const shown = models.filter(m => !filter || m.id.toLowerCase().includes(filter.toLowerCase()))
  // 去重：同一个裸模型名可能有 provider 前缀和裸名两条
  const unique = [...new Map(shown.map(m => [m.id, m])).values()]

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Boxes className="w-6 h-6 text-emerald-400" /> 模型</h1>
          <p className="text-sm text-gray-400 mt-1">网关对外暴露的模型（来自 /v1/models）。</p>
        </div>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2 top-2.5 text-gray-500" />
            <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="搜索模型"
              className="bg-gray-800 border border-gray-700 rounded pl-8 pr-3 py-1.5 text-sm w-48" />
          </div>
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
        </div>
      </div>
      {msg && <div className="mb-4 p-3 bg-red-900/30 text-red-300 rounded text-sm">{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-hidden">
        <table className="w-full text-sm">
          <thead className="text-gray-500 text-xs bg-gray-800/50">
            <tr><th className="text-left px-4 py-2">模型 ID</th><th className="text-left px-4 py-2">来源</th><th className="text-left px-4 py-2">类型</th></tr>
          </thead>
          <tbody>
            {unique.map(m => (
              <tr key={m.id} className="border-t border-gray-800 hover:bg-gray-800/30">
                <td className="px-4 py-2 font-mono text-emerald-300">{m.id}</td>
                <td className="px-4 py-2 text-gray-400">{m.owned_by}</td>
                <td className="px-4 py-2"><span className="flex items-center gap-1 text-gray-500 text-xs"><CheckCircle className="w-3 h-3 text-emerald-500" />{m.object}</span></td>
              </tr>
            ))}
            {!unique.length && <tr><td colSpan={3} className="text-center text-gray-500 py-8">暂无模型</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-600">共 {unique.length} 个模型 · 在 config.json 的 providers 里配置</p>
    </div>
  )
}
