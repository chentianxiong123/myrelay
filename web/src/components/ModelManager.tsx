import { useMemo, useState } from 'react'
import { Radar, Search, Loader2, Check, X, Plus, Trash2, FlaskConical, Save } from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import { api } from '@/lib/api'
import type { InstanceInfo } from '@/lib/types'

/**
 * 上游模型管理：维护「模板的模型清单」。
 *
 * 四种来源分开显示，避免模型在探测/保存之间凭空消失：
 *   已配置     —— 模板清单里已有，上游这轮也提供
 *   上游未提供 —— 模板清单里已有，但这轮探测没返回（可保留 / 可移除）
 *   上游新增   —— 上游提供了但模板清单里没有（勾上 = 增加）
 *   手动添加   —— 两边都没有，自己填的模型名（= 增加）
 *
 * 勾选框 = 加入 / 移出模板清单；垃圾箱 = 明确取消选择，保存后移除。
 */
type TestResult = { ok: boolean; status: number; elapsedMs: number; content: string; error: string }

export default function ModelManager({
  instance, onClose, onSaved, initialPrompt,
}: {
  instance: InstanceInfo
  onClose: () => void
  onSaved: (msg: string) => void
  initialPrompt: string
}) {
  const [draft, setDraft] = useState<Record<string, any>>({ ...instance })
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number; unsupported?: boolean } | null>(null)
  /** 最终要写入模板清单的模型集合 */
  const [selected, setSelected] = useState<string[]>(() => instance.templateModels ?? [])
  const [search, setSearch] = useState('')
  const [manual, setManual] = useState('')
  const [saving, setSaving] = useState(false)
  /** 模型测试：手配 prompt + 逐模型测试 */
  const [prompt, setPrompt] = useState(initialPrompt)
  const [savedPrompt, setSavedPrompt] = useState(initialPrompt)
  const [testingModel, setTestingModel] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<{ model: string; data: TestResult } | null>(null)
  const [testMsg, setTestMsg] = useState('')

  const savePrompt = async () => {
    try {
      const r = await api.saveTestPrompt(prompt)
      setSavedPrompt(r.prompt); setTestMsg('已保存为默认测试话术')
    } catch (e: any) { setTestMsg(`保存失败：${e.message}`) }
  }

  const testModel = async (m: string) => {
    if (testingModel) return
    setTestingModel(m); setTestResult(null); setTestMsg('')
    try {
      const r = await api.testModel(instance.id, m, prompt)
      setTestResult({ model: m, data: r })
    } catch (e: any) {
      setTestResult({ model: m, data: { ok: false, status: 0, elapsedMs: 0, content: '', error: e.message } })
    } finally { setTestingModel(null) }
  }

  /** 模板清单里已有的模型（保存前的基线，用来算增删） */
  const configured: string[] = useMemo(() => instance.templateModels ?? [], [instance])

  const fetchModels = async () => {
    setLoading(true); setResult(null)
    try {
      const r = await api.probeModels(instance.id, {
        apiKey: draft.apiKey ?? '',
        accountId: draft.accountId ?? '',
      })
      setResult(r)
      if (r.ok && r.models) {
        const probed: string[] = r.models
        // 探测结果加入待保存清单，不自动写入配置
        setSelected(s => [...new Set([...s, ...probed])])
      }
    } catch (e: any) {
      setResult({ ok: false, url: '', error: e.message })
    }
    setLoading(false)
  }

  /** 按来源分组，模型不重不漏 */
  const groups = useMemo(() => {
    const hasProbe = result?.ok === true && Array.isArray(result.models)
    const probed = new Set(result?.ok === true ? result.models ?? [] : [])
    const cfg = new Set(configured)
    const all = [...new Set([...configured, ...probed, ...selected])]

    const g = {
      configured: [] as string[],
      missing: [] as string[],
      fresh: [] as string[],
      manual: [] as string[],
    }
    for (const m of all) {
      if (cfg.has(m)) {
        if (!hasProbe || probed.has(m)) g.configured.push(m)
        else g.missing.push(m)
      } else if (probed.has(m)) g.fresh.push(m)
      else g.manual.push(m)
    }
    const order = [
      { name: '已配置', key: 'configured' as const, models: g.configured },
      { name: '上游新增', key: 'fresh' as const, models: g.fresh },
      { name: '手动添加', key: 'manual' as const, models: g.manual },
      { name: '上游未提供', key: 'missing' as const, models: g.missing },
    ]
    return order.filter(x => x.models.length > 0)
  }, [result, configured, selected])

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
    const allSel = models.every(m => selected.includes(m))
    setSelected(s => allSel ? s.filter(m => !models.includes(m)) : [...new Set([...s, ...models])])
  }

  /** 显式移除：把模型从模板清单里删掉 */
  const remove = (m: string) =>
    setSelected(s => s.filter(x => x !== m))

  const addManual = () => {
    const v = manual.trim()
    if (!v) return
    if (!selected.includes(v)) setSelected(s => [...s, v])
    setManual('')
  }

  const save = async () => {
    if (saving) return
    const before = new Set(configured)
    const after = new Set(selected)
    const added = selected.filter(m => !before.has(m)).length
    const removed = configured.filter(m => !after.has(m)).length
    setSaving(true)
    try {
      const r = await api.saveTemplateModels(instance.template, selected)
      onSaved(`${instance.template}：已保存 ${r.count} 个模型（新增 ${added} · 移除 ${removed}）`)
      onClose()
    } catch (e: any) {
      onSaved(`保存失败：${e.message}`)
    } finally {
      setSaving(false)
    }
  }

  const canSave = selected.length > 0 && !saving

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
        <span className="ml-auto text-xs text-gray-400 whitespace-nowrap" title={`模板原有 ${configured.length} 个模型`}>
          已选 {selected.length} 个
        </span>
      </div>

      {result && !result.ok && (
        <div className="mb-3 p-3 rounded bg-red-500/10 border border-red-500/30 text-sm text-red-300">
          {result.unsupported ? '提示：' : '探测失败：'}{result.error}
          {result.status ? <span className="text-gray-500 ml-2">HTTP {result.status}</span> : null}
        </div>
      )}

      {/* 测试话术（手配，保存后作为所有供应商默认） */}
      <div className="mb-3 rounded border border-gray-700 bg-gray-800/40 p-2">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-xs text-gray-400">测试话术（点模型旁的烧瓶图标即发送）</span>
          <button onClick={savePrompt} disabled={prompt === savedPrompt}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-gray-300 hover:bg-gray-700 disabled:opacity-40">
            <Save className="w-3 h-3" />{prompt === savedPrompt ? '已保存' : '存为默认'}
          </button>
        </div>
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={2}
          className="w-full resize-y rounded border border-gray-700 bg-gray-800 px-2 py-1 text-sm text-gray-200" />
        {testMsg && <div className="mt-1 text-[11px] text-gray-400">{testMsg}</div>}
      </div>

      {/* 手动添加 */}
      <div className="flex items-center gap-2 mb-3">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="搜索模型…"
            className="w-full bg-gray-800 border border-gray-700 rounded pl-8 pr-2 py-1.5 text-sm" />
        </div>
        <button onClick={() => setSelected(s => [...new Set([...s, ...(result?.models ?? [])])])} disabled={!result?.ok}
          title="选择上游探测到的全部模型"
          className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded">全选上游</button>
        <button onClick={() => setSelected([])} disabled={!selected.length}
          title="至少保留一个模型"
          className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded">清空</button>
      </div>

      <div className="flex items-center gap-2 mb-3">
        <input value={manual} onChange={e => setManual(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addManual() } }}
          placeholder="手动添加模型名（上游没列出的也能加）"
          className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
        <button onClick={addManual} disabled={!manual.trim()}
          className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 disabled:opacity-50 rounded flex items-center gap-1">
          <Plus className="w-4 h-4" />添加
        </button>
      </div>

      {/* 结果 */}
      <div className="max-h-80 overflow-y-auto space-y-3">
        {filtered.map(g => {
          const allSel = g.models.every(m => selected.includes(m))
          const isMissing = g.key === 'missing'
          return (
            <div key={g.name} className={`border rounded ${isMissing ? 'border-amber-900/60' : 'border-gray-700'}`}>
              <div className="flex items-center justify-between px-3 py-2 bg-gray-800/50">
                <span className={`text-sm font-semibold ${isMissing ? 'text-amber-300' : ''}`}>
                  {g.name} ({g.models.length})
                </span>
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
                {g.models.map(m => {
                  const on = selected.includes(m)
                  const removable = g.key === 'configured' || g.key === 'manual' || g.key === 'missing'
                  return (
                    <div key={m} className="flex items-center gap-1 min-w-0">
                      <button onClick={() => toggle(m)}
                        title={on ? '取消选择' : '加入模板清单'}
                        className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left font-mono min-w-0 flex-1 ${
                          on ? 'bg-emerald-600/20 text-emerald-300' : 'bg-gray-800/50 text-gray-400 hover:bg-gray-800'
                        }`}>
                        <span className={`w-3.5 h-3.5 shrink-0 rounded border flex items-center justify-center ${
                          on ? 'bg-emerald-500 border-emerald-500' : 'border-gray-600'
                        }`}>
                          {on && <Check className="w-2.5 h-2.5 text-gray-900" />}
                        </span>
                        <span className="truncate">{m}</span>
                      </button>
                      <button onClick={() => testModel(m)} disabled={!!testingModel}
                        title="用当前实例测试这个模型"
                        className="shrink-0 px-1 py-1 rounded text-gray-500 hover:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-40">
                        {testingModel === m ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                      </button>
                      {removable && (
                        <button onClick={() => remove(m)} title="从模板清单移除"
                          className="shrink-0 px-1 py-1 rounded text-gray-600 hover:text-red-400 hover:bg-red-500/10">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
        {filtered.length === 0 && (
          <div className="text-center text-gray-500 text-sm py-6">
            {configured.length === 0 ? '还没有模型，探测上游或手动添加。' : '没有匹配的模型'}
          </div>
        )}
      </div>

      {testResult && (
        <div className="mt-3 rounded border border-gray-700 bg-gray-800/60 p-3 text-xs">
          <div className="mb-1 flex flex-wrap items-center gap-3">
            <span className="font-mono text-emerald-300">{testResult.model}</span>
            <span className={testResult.data.ok ? 'text-emerald-400' : 'text-red-400'}>{testResult.data.ok ? '成功' : '失败'}</span>
            <span className="text-gray-400">HTTP {testResult.data.status}</span>
            <span className="text-gray-400">{testResult.data.elapsedMs} ms</span>
          </div>
          {testResult.data.error && <pre className="whitespace-pre-wrap break-all text-red-300">{testResult.data.error}</pre>}
          {testResult.data.content && <pre className="whitespace-pre-wrap break-all text-gray-200">{testResult.data.content}</pre>}
        </div>
      )}

      <div className="flex gap-2 justify-end mt-4 pt-4 border-t border-gray-800">
        <button onClick={onClose} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">取消</button>
        <button onClick={save} disabled={!canSave}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded text-sm">
          {saving ? '保存中…' : `保存 ${selected.length} 个模型`}
        </button>
      </div>
    </Dialog>
  )
}
