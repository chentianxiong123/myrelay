import { useApp } from '@/ThemeProvider'
import { toast } from '@/components/Toast'
import { useMemo, useState } from 'react'
import { Radar, Search, Loader2, Check, X, Plus, FlaskConical, Save } from 'lucide-react'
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
 * 勾选框 = 加入 / 移出模板清单，保存后生效（无单独删除按钮）。
 */
type TestResult = { ok: boolean; status: number; elapsedMs: number; content: string; error: string }

export default function ModelManager({
  instance, onClose, onSaved, initialPrompt, pools,
}: {
  instance: InstanceInfo
  onClose: () => void
  onSaved: (msg: string) => void
  initialPrompt: string
  pools: Record<string, { url?: string; proxyUrl?: string; isActive?: boolean; exits?: string[] }>
}) {
  const { t } = useApp()
  const [draft, setDraft] = useState<Record<string, any>>({ ...instance })
  const [loading, setLoading] = useState(false)
  const [probeEgress, setProbeEgress] = useState('local:auto')
  const [result, setResult] = useState<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number; unsupported?: boolean; elapsedMs?: number } | null>(null)
  /** 最终要写入模板清单的模型集合 */
  const [selected, setSelected] = useState<string[]>(() => instance.templateModels ?? [])
  const [search, setSearch] = useState('')
  const [manual, setManual] = useState('')
  const [saving, setSaving] = useState(false)
  /** 模型测试：手配 prompt + 下拉选模型 */
  const [prompt, setPrompt] = useState(initialPrompt)
  const [savedPrompt, setSavedPrompt] = useState(initialPrompt)
  const [testModelId, setTestModelId] = useState('')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [testMsg, setTestMsg] = useState('')
  /** 测速：重复次数（1 = 单次测试，3 = 连测三次看最快/平均） */
  const [testRuns, setTestRuns] = useState(1)
  const [speed, setSpeed] = useState<{ fastest: number; avg: number } | null>(null)

  const savePrompt = async () => {
    try {
      const r = await api.saveTestPrompt(prompt)
      setSavedPrompt(r.prompt); setTestMsg('已保存为默认测试话术')
    } catch (e: any) { setTestMsg(`保存失败：${e.message}`) }
  }

  const runTest = async () => {
    if (!testModelId || testing) return
    setTesting(true); setTestResult(null); setTestMsg(''); setSpeed(null)
    const times: number[] = []
    let last: TestResult | null = null
    try {
      // 连测多次：只看成功的那几次，失败立即停（没必要把同一个错误重复三遍）
      for (let i = 0; i < testRuns; i++) {
        const r = await api.testModel(instance.id, testModelId, prompt)
        last = r
        times.push(r.elapsedMs)
        setTestResult(r)
        if (!r.ok) break
      }
      if (last?.ok && times.length > 1) {
        setSpeed({ fastest: Math.min(...times), avg: Math.round(times.reduce((a, b) => a + b, 0) / times.length) })
      }
    } catch (e: any) {
      setTestResult({ ok: false, status: 0, elapsedMs: 0, content: '', error: e.message })
    } finally { setTesting(false) }
  }

  /** 模板清单里已有的模型（保存前的基线，用来算增删） */
  const configured: string[] = useMemo(() => instance.templateModels ?? [], [instance])

  /**
   * 出口下拉 → 实际出站参数。
   * local:auto|ipv4|ipv6 是直连时钉扎的 IP 族（以前这三个选项都返回 undefined，
   * 等于三个选项完全等价，选了 IPv6 也不生效）。
   */
  const resolveEgress = (egress: string, pools: Record<string, any>): { proxyUrl?: string; egress?: string; ipFamily: 'auto' | 'ipv4' | 'ipv6' } => {
    if (egress.startsWith('local:')) {
      const fam = egress.slice('local:'.length)
      return { ipFamily: fam === 'ipv4' || fam === 'ipv6' ? fam : 'auto' }
    }
    if (egress === 'ech' || egress === 'exit:ech') return { proxyUrl: 'ECH', ipFamily: 'auto' }
    const name = egress.startsWith('exit:') ? egress.slice(5) : egress.startsWith('pool:') ? egress.slice(5) : egress
    return { egress: name, ipFamily: 'auto' }
  }

  const fetchModels = async () => {
    setLoading(true); setResult(null)
    try {
      const egress = resolveEgress(probeEgress, pools)
      const r = await api.probeModels(instance.id, {
        apiKey: draft.apiKey ?? '',
        accountId: draft.accountId ?? '',
        proxyUrl: egress.proxyUrl,
        egress: egress.egress,
        ipFamily: egress.ipFamily,
      })
      setResult(r)
      if (r.ok && r.models) {
        // 探测只展示，不自动勾选：自动勾选等于把上游全部模型默默加进模板清单，
        // 保存时才发现一次加了几百个。要全加请用「全选上游」。
        const probed: string[] = r.models
        const fresh = probed.filter(m => !configured.includes(m)).length
        toast('success', `${t('探测成功：上游')} ${probed.length} ${t('个模型')}（${t('新增')} ${fresh} · ${t('模板已有')} ${probed.length - fresh}）`)
      } else {
        toast('error', t('探测失败：') + (r.error || t('未知错误')))
      }
    } catch (e: any) {
      toast('error', t('探测失败：') + e.message)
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

  /** 测试下拉的可选模型 = 所有出现过的模型（去重，保持顺序） */
  const allModels = useMemo(() => [...new Set(groups.flatMap(g => g.models))], [groups])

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
    } finally { setSaving(false) }
  }

  const canSave = selected.length > 0 && !saving

  return (
    <Dialog open onClose={onClose} width="max-w-3xl" zIndex={60}>
      <div className="flex items-start justify-between mb-4">
        <div>
          <h2 className="text-lg font-bold">{t('上游模型管理')}</h2>
          <div className="text-xs text-gray-500 mt-1">
            {instance.name || instance.id} · {instance.template}
          </div>
        </div>
        <button onClick={onClose} className="text-gray-500 hover:text-gray-300"><X className="w-4 h-4" /></button>
      </div>

      {/* 探测栏 */}
      <div className="flex items-center gap-2 mb-3">
        <select
          value={probeEgress}
          onChange={e => setProbeEgress(e.target.value)}
          className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300"
          title={t('探测时使用的出口（默认本机直连）')}
        >
          <option value="local:ipv4">{t('本机直连（IPv4）')}</option>
          <option value="local:ipv6">{t('本机直连（IPv6）')}</option>
          <option value="local:auto">{t('本机直连（自动）')}</option>
          <option value="exit:ech">{t('ECH 直连（DoH）')}</option>
          {Object.entries(pools).map(([name, pool]: [string, any]) => (
            <option key={name} value={pool.exits ? `pool:${name}` : `exit:${name}`} disabled={pool.isActive === false}>
              {pool.exits ? `池 · ${name}` : `出口 · ${name}`}
            </option>
          ))}
        </select>
        <button onClick={fetchModels} disabled={loading}
          className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded flex items-center gap-1.5">
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radar className="w-4 h-4" />}
          {loading ? t('探测中…') : result?.ok ? t('重新探测') : t('探测上游模型')}
        </button>
        {result?.url && (
          <span className="text-xs text-gray-500 font-mono truncate">{result.url}</span>
        )}
        {typeof result?.elapsedMs === 'number' && (
          <span className="text-xs text-gray-600 whitespace-nowrap">{result.elapsedMs}ms</span>
        )}
        <span className="ml-auto text-xs text-gray-400 whitespace-nowrap" title={`${t('模板原有 ')}${configured.length}${t(' 个模型')}`}>{t('已选')}{selected.length}{t('个')}</span>
      </div>

      {result && !result.ok && (
        <div className="mb-3 p-3 rounded bg-red-500/10 border border-red-500/30 text-sm text-red-300">
          {result.unsupported ? t('提示：') : t('探测失败：')}{result.error}
          {result.status ? <span className="text-gray-500 ml-2">HTTP {result.status}</span> : null}
        </div>
      )}

      {/* 测试区：下拉选模型 + 手配话术 + 发送 */}
      <div className="mb-3 rounded border border-gray-700 bg-gray-800/40 p-3">
        <div className="mb-2 flex items-center gap-2">
          <FlaskConical className="w-4 h-4 text-emerald-400" />
          <span className="text-xs font-semibold text-gray-300">{t('测试模型')}</span>
          <span className="text-[11px] text-gray-600">{t('走真实链路 · 不记统计 / 不触发冷却')}</span>
          <button onClick={savePrompt} disabled={prompt === savedPrompt}
            className="ml-auto inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-gray-300 hover:bg-gray-700 disabled:opacity-40">
            <Save className="w-3 h-3" />{prompt === savedPrompt ? t('话术已存') : t('存为默认话术')}
          </button>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select value={testModelId} onChange={e => { setTestModelId(e.target.value); setTestResult(null) }}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-emerald-300 font-mono sm:w-64">
            <option value="">{t('选择要测试的模型…')}</option>
            {allModels.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <button onClick={runTest} disabled={!testModelId || testing}
            className="inline-flex items-center justify-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />}
            {testing ? t('测试中…') : t('发送测试')}
          </button>
          <select value={testRuns} onChange={e => setTestRuns(Number(e.target.value))}
            title={t('重复发送次数，用来看最快 / 平均延迟')}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs text-gray-300">
            <option value={1}>{t('单次')}</option>
            <option value={3}>{t('连测 3 次')}</option>
          </select>
        </div>
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} rows={2} placeholder={t('手配要发送的话…')}
          className="mt-2 w-full resize-y rounded border border-gray-700 bg-gray-800 px-2 py-1 text-sm text-gray-200" />
        {testMsg && <div className="mt-1 text-[11px] text-gray-400">{testMsg}</div>}
        {testResult && (
          <div className="mt-2 rounded border border-gray-700 bg-gray-900/60 p-2 text-xs">
            <div className="mb-1 flex flex-wrap items-center gap-3">
              <span className={testResult.ok ? 'text-emerald-400' : 'text-red-400'}>{testResult.ok ? t('成功') : t('失败')}</span>
              <span className="text-gray-400">HTTP {testResult.status}</span>
              <span className="text-gray-400">{testResult.elapsedMs} ms</span>
              {speed && (
                <span className="text-gray-500" title={t('多次测试的延迟')}>
                  {t('最快')} {speed.fastest}ms · {t('平均')} {speed.avg}ms
                </span>
              )}
              <span className="font-mono text-gray-500">{testModelId}</span>
            </div>
            {testResult.error && <pre className="whitespace-pre-wrap break-all text-red-300">{testResult.error}</pre>}
            {testResult.content && <pre className="whitespace-pre-wrap break-all text-gray-200">{testResult.content}</pre>}
          </div>
        )}
      </div>

      {/* 搜索 + 全选/清空 */}
      <div className="flex items-center gap-2 mb-3">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-500" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder={t('搜索模型…')}
            className="w-full bg-gray-800 border border-gray-700 rounded pl-8 pr-2 py-1.5 text-sm" />
        </div>
        <button onClick={() => setSelected(s => [...new Set([...s, ...(result?.models ?? [])])])} disabled={!result?.ok}
          title={t('选择上游探测到的全部模型')}
          className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded">{t('全选上游')}</button>
        <button onClick={() => setSelected([])} disabled={!selected.length}
          title={t('至少保留一个模型')}
          className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-50 rounded">{t('清空')}</button>
      </div>

      {/* 手动添加（无需删除按钮：取消勾选 + 保存即移除） */}
      <div className="flex items-center gap-2 mb-3">
        <input value={manual} onChange={e => setManual(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addManual() } }}
          placeholder={t('手动添加模型名（上游没列出的也能加）')}
          className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
        <button onClick={addManual} disabled={!manual.trim()}
          className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 disabled:opacity-50 rounded flex items-center gap-1">
          <Plus className="w-4 h-4" />{t('添加')}</button>
      </div>

      {/* 模型清单：勾选即增删，保存生效 */}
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
                    {allSel ? t('取消') : t('全选')}
                  </button>
                </div>
              </div>
              <div className="p-2 grid grid-cols-2 sm:grid-cols-3 gap-1">
                {g.models.map(m => {
                  const on = selected.includes(m)
                  return (
                    <button key={m} onClick={() => toggle(m)}
                      title={on ? t('取消勾选（保存后移出清单）') : t('勾选（保存后加入清单）')}
                      className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs text-left font-mono min-w-0 ${
                        on ? 'bg-emerald-600/20 text-emerald-300' : 'bg-gray-800/50 text-gray-400 hover:bg-gray-800'
                      }`}>
                      <span className={`w-3.5 h-3.5 shrink-0 rounded border flex items-center justify-center ${
                        on ? 'bg-emerald-500 border-emerald-500' : 'border-gray-600'
                      }`}>
                        {on && <Check className="w-2.5 h-2.5 text-gray-900" />}
                      </span>
                      <span className="truncate">{m}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
        {filtered.length === 0 && (
          <div className="text-center text-gray-500 text-sm py-6">
            {configured.length === 0 ? t('还没有模型，探测上游或手动添加。') : t('没有匹配的模型')}
          </div>
        )}
      </div>

      <div className="flex gap-2 justify-end mt-4 pt-4 border-t border-gray-800">
        <button onClick={onClose} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">{t('取消')}</button>
        <button onClick={save} disabled={!canSave}
          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded text-sm">
          {saving ? t('保存中…') : `${t('保存')} ${selected.length} ${t('个模型')}`}
        </button>
      </div>
    </Dialog>
  )
}
