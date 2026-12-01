import { useEffect, useMemo, useState } from 'react'
import { Radar, Search, Loader2, Check, X } from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import type { InstanceInfo } from '@/lib/types'

/**
 * 上游模型管理（对齐 new-api 的 fetch-models-dialog）：
 * 探测 → 搜索 → 分类勾选 → 保存回模板的 models 列表。
 * 支持用「未保存的凭据」先探测（先试再存）。
 */
export default function ModelManager({
  instance, onClose, onSaved,
}: {
  instance: InstanceInfo
  onClose: () => void
  onSaved: (msg: string) => void
}) {
  const [draft, setDraft] = useState<Record<string, any>>({ ...instance })
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number; unsupported?: boolean } | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [search, setSearch] = useState('')

  // 已配置的模型（来自模板清单），用来区分「新增」
  const configured: string[] = useMemo(() => {
    const t = instance.templateModels ?? []
    return t
  }, [instance])

  const fetchModels = async () => {
    setLoading(true); setResult(null)
    try {
      const r = await api.probeModels(instance.id, {
        apiKey: draft.apiKey ?? '',
        accountId: draft.accountId ?? '',
      })
      setResult(r)
      if (r.ok && r.models) {
        // 默认全选（跟 new-api 一致：拉到的默认都勾上）
        setSelected(r.models)
      }
    } catch (e: any) {
      setResult({ ok: false, url: '', error: e.message })
    }
    setLoading(false)
  }

  // 分组：已配置 / 新增
  const groups = useMemo(() => {
    const all = result?.models ?? []
    const cfgSet = new Set(configured)
    const existing = all.filter(m => cfgSet.has(m))
    const fresh = all.filter(m => !cfgSet.has(m))
    return [
      { name: '已配置', models: existing },
      { name: '新增', models: fresh },
    ].filter(g => g.models.length > 0)
  }, [result, configured])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return groups
    return groups
      .map(g => ({ ...g, models: g.models.filter(m => m.toLowerCase().includes(q)) }))
      .filter(g => g.models.length > 0)
  }, [groups, search])

  const toggle = (m: string) =>
    setSelected(s => s.includes(m) ? s.filter(x => x !== m) : [...s, m])

  const toggleGroup = (models: string[]) => {
    const all = models.every(m => selected.includes(m))
    setSelected(s => all ? s.filter(m => !models.includes(m)) : [...new Set([...s, ...models])])
  }

  const save = async () => {
    try {
      const r = await api.saveTemplateModels(instance.template, selected)
      onSaved(`${instance.template}：已保存 ${r.count} 个模型（${r.note}）`)
      onClose()
    } catch (e: any) {
      onSaved(`保存失败：${e.message}`)
    }
  }

  return (
    <Dialog open onClose={onClose} width="max-w-3xl" zIndex={60}>
      <div className="flex items-start justify-between mb-4">
        <div>
          <h2 className="text-lg font-bold">上游模型管理</h2>
          <div className="text-xs text-gray-500 mt-1">
            {instance.name || instance.id} · {instance.template}
          </div>
        </div>
        <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X className="w-4 h-4" /></button>
      </div>

      {/* 探测栏 */}
      <div className="flex items-center gap-2 mb-3">
        <button onClick={fetchModels} disabled={loading}
          className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded flex items-center gap-1.5">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radar className="w-4 h-4" />}
          {loading ? '探测中…' : result?.ok ? '重新探测' : '探测上游模型'}
        </button>
        {result?.url && (
          <span className="text-xs text-gray-500 font-mono truncate">{result.url}</span>
        )}
      </div>

      {result && !result.ok && (
        <div className="mb-3 p-3 rounded bg-red-500/10 border border-red-500/30 text-sm text-red-300">
          {result.unsupported ? '提示：' : '探测失败：'}{result.error}
          {result.status ? <span className="text-gray-500 ml-2">HTTP {result.status}</span> : null}
        </div>
      )}

      {/* 结果 */}
      {result?.ok && (
        <>
          <div className="flex items-center gap-2 mb-3">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
              <input value={search} onChange={e => setSearch(e.target.value)}
                placeholder="搜索模型…"
                className="w-full bg-gray-800 border border-gray-700 rounded pl-8 pr-2 py-1.5 text-sm" />
            </div>
            <span className="text-xs text-gray-400 whitespace-nowrap">
              已选 {selected.length} / {result.count}
            </span>
            <button onClick={() => setSelected(result.models ?? [])}
              className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 rounded">全选</button>
            <button onClick={() => setSelected([])}
              className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 rounded">清空</button>
          </div>

          <div className="max-h-80 overflow-y-auto space-y-3">
            {filtered.map(g => {
              const allSel = g.models.every(m => selected.includes(m))
              return (
                <div key={g.name} className="border border-gray-700 rounded">
                  <div className="flex items-center justify-between px-3 py-2 bg-gray-800/50">
                    <span className="text-sm font-semibold">{g.name} ({g.models.length})</span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-gray-500">
                        {g.models.filter(m => selected.includes(m)).length} / {g.models.length}
                      </span>
                      <button onClick={() => toggleGroup(g.models)}
                        className="px-2 py-0.5 text-xs bg-gray-700 hover:bg-gray-600 rounded">
                        {allSel ? '取消' : '全选'}
                      </button>
                    </div>
                  </div>
                  <div className="p-2 grid grid-cols-2 sm:grid-cols-3 gap-1">
                    {g.models.map(m => (
                      <button key={m} onClick={() => toggle(m)}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left font-mono ${
                          selected.includes(m) ? 'bg-emerald-600/20 text-emerald-300' : 'bg-gray-800/50 text-gray-400 hover:bg-gray-800'
                        }`}>
                        <span className={`w-3.5 h-3.5 shrink-0 rounded border flex items-center justify-center ${
                          selected.includes(m) ? 'bg-emerald-500 border-emerald-500' : 'border-gray-600'
                        }`}>
                          {selected.includes(m) && <Check className="w-2.5 h-2.5 text-gray-900" />}
                        </span>
                        <span className="truncate">{m}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
            {filtered.length === 0 && (
              <div className="text-center text-gray-500 text-sm py-6">没有匹配的模型</div>
            )}
          </div>

          <div className="flex gap-2 justify-end mt-4 pt-4 border-t border-gray-800">
            <button onClick={onClose} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">取消</button>
            <button onClick={save} disabled={!selected.length}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded text-sm">
              保存 {selected.length} 个模型
            </button>
          </div>
        </>
      )}
    </Dialog>
  )
}
