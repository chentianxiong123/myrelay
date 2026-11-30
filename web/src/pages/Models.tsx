import { useEffect, useState } from 'react'
import { Layers, CheckCircle, XCircle, RefreshCw, Server } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConfigResponse } from '@/lib/types'

interface InstanceModels {
  instanceId: string
  instanceName: string
  template: string
  models: Array<{ id: string; enabled: boolean }>
}

/** 模型页（9router disabledModels 风格）：颗粒度在实例级，每个供应商实例独立勾选开放哪些模型。 */
export default function Models() {
  const [groups, setGroups] = useState<InstanceModels[]>([])
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState('')

  const load = () => api.getConfig().then(c => { setGroups(c.perInstance ?? []); setMsg('') })
    .catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const toggle = async (g: InstanceModels, modelId: string, enabled: boolean) => {
    try {
      await api.toggleModel(g.instanceId, modelId, enabled)
      setGroups(prev => prev.map(x => x.instanceId === g.instanceId
        ? { ...x, models: x.models.map(m => m.id === modelId ? { ...m, enabled } : m) }
        : x))
      setMsg(`${g.instanceName}：${modelId} 已${enabled ? '启用' : '禁用'}`)
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
  }

  const shownModels = (models: Array<{ id: string; enabled: boolean }>) =>
    models.filter(m => !filter || m.id.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><Layers className="w-6 h-6 text-emerald-400" /> 模型</h1>
          <p className="text-sm text-gray-400 mt-1">每个供应商实例独立选择开放哪些模型。禁用的模型该实例不提供。</p>
        </div>
        <div className="flex gap-2">
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="筛选模型"
            className="bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-sm w-40" />
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
        </div>
      </div>
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {groups.map(g => {
        const enabledCount = g.models.filter(m => m.enabled).length
        const models = shownModels(g.models)
        return (
          <section key={g.instanceId} className="mb-6 bg-gray-900 border border-gray-800 rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Server className="w-4 h-4 text-emerald-400" />{g.instanceName}
                <span className="text-xs text-gray-500 font-normal">{g.template}</span>
              </h2>
              <span className="text-xs text-gray-400">开放 <span className="text-emerald-400 font-semibold">{enabledCount}</span> / {g.models.length}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-gray-500">
                  <tr className="border-b border-gray-700">
                    <th className="text-left pb-2 font-medium">模型 ID</th>
                    <th className="text-right pb-2 font-medium">状态</th>
                    <th className="text-right pb-2 font-medium">开放</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map(m => (
                    <tr key={m.id} className={`border-b border-gray-800 ${!m.enabled ? 'opacity-50' : ''}`}>
                      <td className="py-2 font-mono text-emerald-300">{m.id}</td>
                      <td className="py-2 text-right">
                        {m.enabled
                          ? <span className="inline-flex items-center gap-1 text-emerald-400 text-xs"><CheckCircle className="w-3 h-3" />开放</span>
                          : <span className="inline-flex items-center gap-1 text-gray-500 text-xs"><XCircle className="w-3 h-3" />禁用</span>}
                      </td>
                      <td className="py-2 text-right">
                        <button onClick={() => toggle(g, m.id, !m.enabled)}
                          className={`relative w-10 h-5 rounded-full transition-colors ${m.enabled ? 'bg-emerald-600' : 'bg-gray-700'}`}
                          title={m.enabled ? '点击禁用' : '点击开放'}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-transform ${m.enabled ? 'left-5' : 'left-0.5'}`} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!models.length && <tr><td colSpan={3} className="text-center text-gray-500 py-4">无匹配模型</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )
      })}
      {!groups.length && <div className="text-gray-500 text-center py-8">暂无实例，请先在「供应商」页添加。</div>}
      <p className="mt-3 text-xs text-gray-600">开关写入 config.json 对应实例的 disabledModels，需重启服务生效。</p>
    </div>
  )
}
