import { useApp } from '@/ThemeProvider'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  AlertCircle, ArrowLeft, CheckCircle, ChevronRight, FlaskConical, Layers, MoreHorizontal,
  PauseCircle, Pencil, Plus, Radar, RefreshCw, Search, Server, Trash2, X, XCircle,
} from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import GrowthCenter from '@/components/GrowthCenter'
import OAuthLogin from '@/components/OAuthLogin'
import { PageHeader } from '@/components/PageHeader'
import ModelManager from '@/components/ModelManager'
import TemplateToggle from '@/components/TemplateToggle'
import { api } from '@/lib/api'
import {
  filterInstances, filterTemplateSummaries, isInstanceConfigured,
  isInstanceCooling, openModelCount, summarizeTemplates,
} from '@/lib/providers'
import type { InstanceFilter, TemplateFilter, TemplateSummary } from '@/lib/providers'
import type { ConfigResponse, InstanceInfo, TemplateInfo } from '@/lib/types'

/** 支持浏览器 OAuth 登录（免下载客户端）的模板类型 */
const OAUTH_PROVIDERS = ['qoder', 'codebuddy', 'trae', 'nous', 'minimax-code', 'minimax-code-global', 'kimi', 'codex', 'claude', 'copilot']

function Toggle({ on, disabled, label, onClick }: {
  on: boolean
  disabled?: boolean
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={e => { e.stopPropagation(); onClick() }}
      className={`relative inline-flex h-5 w-10 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        on ? 'bg-emerald-500' : 'bg-gray-700'
      }`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : 'translate-x-1'}`} />
    </button>
  )
}

function FilterChips<T extends string>({ value, options, onChange }: {
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1">
      {options.map(option => (
        <button
          key={option.value}
          onClick={() => onChange(option.value)}
          className={`rounded px-2.5 py-1 text-xs whitespace-nowrap transition ${
            value === option.value
              ? 'bg-emerald-600/20 text-emerald-300'
              : 'text-gray-500 hover:bg-gray-800 hover:text-gray-300'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/** 出口代理输入 + 「测试」按钮：测试走该代理的真实出口 IP，对照直连确认没泄 IP。 */
function ProxyField({ value, onChange, ipFamily, onIpFamilyChange, disabled }: {
  value: string
  onChange: (v: string) => void
  ipFamily?: string
  onIpFamilyChange?: (v: string) => void
  disabled?: boolean
}) {
  const { t } = useApp()
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.testProxy>> | null>(null)

  async function runTest() {
    setTesting(true)
    setResult(null)
    try {
      setResult(await api.testProxy(value, ipFamily))
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mb-1 flex items-center justify-between">
        <label className="block text-xs text-gray-400" title={t('空=直连，支持 http/socks5')}>{t('出口代理')}</label>
        {onIpFamilyChange && (
          <div className="flex items-center gap-1 text-xs" title={t('只作用于直连（无代理时）；有代理时由代理决定出口族')}>
            <span className="text-gray-500">{t('出口IP族')}</span>
            {['auto', 'ipv4', 'ipv6'].map(v => (
              <button
                key={v}
                type="button"
                onClick={() => onIpFamilyChange(v)}
                className={`rounded px-1.5 py-0.5 ${(ipFamily || 'auto') === v ? 'bg-emerald-600/30 text-emerald-300' : 'text-gray-500 hover:bg-gray-800'}`}
              >
                {v}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex gap-2">
        <input
          value={value}
          onChange={e => { onChange(e.target.value); setResult(null) }}
          placeholder={disabled ? t('使用命名代理池') : '[CONNECTION_STRING]'}
          disabled={disabled}
          className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-sm disabled:opacity-40"
        />
        <button
          type="button"
          onClick={runTest}
          disabled={testing || disabled}
          className="shrink-0 rounded border border-gray-700 bg-gray-800 px-3 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50"
        >
          {testing ? t('测试中…') : t('测试')}
        </button>
      </div>
      {result && (
        <div className={`mt-1.5 rounded border px-2 py-1.5 text-xs ${
          result.ok ? 'border-emerald-800 bg-emerald-900/20 text-emerald-300' : 'border-red-800 bg-red-900/20 text-red-300'
        }`}>
          {result.ok ? (
            <>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5">
                <span>{t('出口 IP:')}<b className="font-mono">{result.ip}</b></span>
                {result.via && <span className="font-mono text-gray-400">{result.via}</span>}
                {typeof result.latencyMs === 'number' && <span className="text-gray-400">{result.latencyMs}ms</span>}
              </div>
              {result.directIp && (
                <div className="mt-0.5 text-gray-400">{t('直连对照:')}<span className="font-mono">{result.directIp}</span></div>
              )}
              {result.warning && <div className="mt-0.5 text-amber-300">⚠ {result.warning}</div>}
            </>
          ) : (
            <div>✗ {result.error || t('测试失败')}</div>
          )}
        </div>
      )}
    </div>
  )
}

function SearchBox({ value, onChange, placeholder }: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500" />
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full rounded-lg border border-gray-800 bg-gray-900 py-2 pl-8 pr-2 text-sm outline-none transition focus:border-emerald-600/60"
      />
    </div>
  )
}

function StatusPill({ instance, template }: { instance: InstanceInfo; template: TemplateInfo | undefined }) {
  const { t } = useApp()
  if (isInstanceCooling(instance)) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] text-red-400">
        <XCircle className="h-3 w-3" />{t('冷却')}{Math.ceil((instance.health?.cooldownLeftMs ?? 0) / 1000)}s
      </span>
    )
  }
  if (instance.enabled !== true) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-gray-500/15 px-2 py-0.5 text-[11px] text-gray-400">
        <PauseCircle className="h-3 w-3" />{t('停用')}</span>
    )
  }
  if (!isInstanceConfigured(instance, template)) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-400">
        <AlertCircle className="h-3 w-3" />{t('待配置')}</span>
    )
  }
  const status = instance.stats?.status
  if (status === 'error') {
    return <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] text-red-400">{t('异常')}</span>
  }
  if (status === 'degraded') {
    return <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-400">{t('波动')}</span>
  }
  if (!instance.stats || instance.stats.total === 0) {
    return <span className="rounded-full bg-gray-500/15 px-2 py-0.5 text-[11px] text-gray-400">{t('就绪')}</span>
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-400">
      <CheckCircle className="h-3 w-3" />{t('正常')}</span>
  )
}

function TemplateRow({ summary, onOpen }: { summary: TemplateSummary; onOpen: () => void }) {
  const { t } = useApp()
  const { template, enabled, ready, attention, disabled, modelCount, status } = summary
  const statusText = status === 'attention' ? t('需关注') : status === 'healthy' ? t('正常') : t('未启用')
  const statusTone = status === 'attention'
    ? 'bg-amber-400'
    : status === 'healthy'
      ? 'bg-emerald-400'
      : 'bg-gray-600'

  return (
    <button
      onClick={onOpen}
      className="w-full rounded-xl border border-gray-800 bg-gray-900 p-3 text-left transition hover:border-emerald-700/60 hover:bg-gray-900/60 sm:p-4"
    >
      <div className="flex items-center gap-3">
        <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/20 bg-emerald-500/10 sm:flex">
          <Layers className="h-4 w-4 text-emerald-400" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-semibold text-gray-100">{template.name}</span>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-gray-500">
              <span className={`h-1.5 w-1.5 rounded-full ${statusTone}`} />{statusText}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[11px] text-gray-600" title={template.upstream}>
            {template.upstream || template.type}
          </div>
        </div>

        <div className="hidden shrink-0 grid-cols-4 gap-5 text-center md:grid">
          <div>
            <div className="text-[10px] text-gray-600">{t('启用')}</div>
            <div className="mt-0.5 text-sm text-gray-300">{enabled.length}<span className="text-gray-600">/{enabled.length + disabled}</span></div>
          </div>
          <div>
            <div className="text-[10px] text-gray-600">{t('就绪')}</div>
            <div className="mt-0.5 text-sm text-emerald-400">{ready}</div>
          </div>
          <div>
            <div className="text-[10px] text-gray-600">{t('异常')}</div>
            <div className={`mt-0.5 text-sm ${attention ? 'text-amber-400' : 'text-gray-500'}`}>{attention}</div>
          </div>
          <div>
            <div className="text-[10px] text-gray-600">{t('模型')}</div>
            <div className="mt-0.5 text-sm text-gray-300">{modelCount}</div>
          </div>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-gray-600" />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500 md:hidden">
        <span>{t('启用')}{enabled.length}/{enabled.length + disabled}</span>
        <span>{t('就绪')}{ready}</span>
        <span className={attention ? 'text-amber-400' : ''}>{t('异常')}{attention}</span>
        <span>{t('模型')}{modelCount}</span>
      </div>
    </button>
  )
}

function InstanceRow({ instance, template, pending, onOpen, onToggle, onModels, onDelete, test }: {
  instance: InstanceInfo
  template: TemplateInfo
  pending: boolean
  onOpen: () => void
  onToggle: () => void
  onModels: () => void
  onDelete: () => void
  test?: { ok: boolean; hits?: number; totalResults?: number | null; elapsedMs: number; error?: string }
}) {
  const { t } = useApp()
  const models = openModelCount(instance, template)
  const totalModels = template.models.length
  const stats = instance.stats
  const rate = stats && stats.total > 0 ? (100 - stats.error_rate).toFixed(1) : '—'
  const closeMenu = (e: MouseEvent<HTMLButtonElement>) => e.currentTarget.closest('details')?.removeAttribute('open')

  return (
    <div className={`rounded-xl border bg-gray-900 transition ${
      instance.enabled === true ? 'border-gray-800' : 'border-gray-800/60 opacity-70'
    }`}>
      <div className="flex items-center gap-2 p-3 sm:gap-3">
        <button onClick={onOpen} className="min-w-0 flex-1 text-left">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium text-gray-100">{instance.name || instance.id}</span>
            <StatusPill instance={instance} template={template} />
            {test && (
              <span
                title={test.ok
                  ? `${t('命中')} ${test.hits ?? 0}${test.totalResults ? ` / ${test.totalResults}` : ''} · ${test.elapsedMs}ms`
                  : `${test.elapsedMs}ms\n${test.error || t('搜索失败')}`}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  test.ok ? 'bg-sky-900/40 text-sky-300' : 'bg-red-900/40 text-red-300'
                }`}
              >
                {test.ok ? `测试 ✓ ${test.hits ?? 0} · ${test.elapsedMs}ms` : '测试 ✗'}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500">
            <span className="max-w-40 truncate font-mono" title={instance.proxy || t('直连')}>{instance.proxy || t('直连')}</span>
            <span>{totalModels ? `${models}/${totalModels}${t(' 模型')}` : instance.apiKey ? t('密钥已配置') : t('免密钥')}</span>
            <span>{rate === '—' ? t('暂无请求') : `${rate}% · ${stats?.total ?? 0}${t(' 次')}`}</span>
            {stats && stats.total > 0 && <span>{stats.success}{t('成功 /')}{stats.failure}{t('失败')}</span>}
          </div>
        </button>

        <Toggle
          on={instance.enabled === true}
          disabled={pending}
          label={`${instance.name || instance.id} ${instance.enabled === true ? t('已启用') : t('已停用')}`}
          onClick={onToggle}
        />

        <details className="relative shrink-0">
          <summary className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg text-gray-500 transition hover:bg-gray-800 hover:text-gray-200 [&::-webkit-details-marker]:hidden">
            <MoreHorizontal className="h-4 w-4" />
          </summary>
          <div className="absolute right-0 top-9 z-20 w-36 rounded-lg border border-gray-700 bg-gray-800 p-1 shadow-xl">
            <button onClick={e => { closeMenu(e); onOpen() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-gray-300 hover:bg-gray-700">
              <Pencil className="h-3.5 w-3.5" />{t('编辑')}</button>
            <button onClick={e => { closeMenu(e); onModels() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-gray-300 hover:bg-gray-700">
              <Radar className="h-3.5 w-3.5" />{t('模型管理')}</button>
            <button onClick={e => { closeMenu(e); onDelete() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-red-400 hover:bg-red-500/10">
              <Trash2 className="h-3.5 w-3.5" />{t('删除')}</button>
          </div>
        </details>
      </div>
    </div>
  )
}

export default function SearchPage() {
  const { t } = useApp()
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [activeTemplate, setActiveTemplate] = useState<string | null>(null)
  const [templateQuery, setTemplateQuery] = useState('')
  const [templateFilter, setTemplateFilter] = useState<TemplateFilter>('all')
  const [instanceQuery, setInstanceQuery] = useState('')
  const [instanceFilter, setInstanceFilter] = useState<InstanceFilter>('all')
  const [selected, setSelected] = useState<InstanceInfo | null>(null)
  const [draft, setDraft] = useState<Record<string, any>>({ proxy: '', apiKey: '', enabled: false, disabledModels: [] as string[] })
  const [showKey, setShowKey] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const runFieldAction = async (field: { key: string; action?: { name: string; label: string; targetField?: string; uses?: string[] } }) => {
    if (!field.action || !selectedTemplate) return
    setActionBusy(true); setActionError('')
    try {
      const body: Record<string, any> = {}
      const uses = field.action.uses ?? []
      if (uses.length) { for (const k of uses) body[k] = draft[k] }
      else { for (const [k, v] of Object.entries(draft)) if (v !== undefined && v !== '' && !['name', 'proxy', 'proxyPool', 'template', 'enabled', 'disabledModels'].includes(k)) body[k] = v }
      const r = await api.providerAction(selectedTemplate.type, field.action.name, body)
      if (!r.ok) { setActionError(r.error ?? '动作失败'); return }
      const target = field.action.targetField ?? field.key
      if (r.result && r.result[target] !== undefined) setDraft(d => ({ ...d, [target]: r.result![target] }))
      setActionError('')
    } catch (e) {
      setActionError(String(e).slice(0, 120))
    } finally {
      setActionBusy(false)
    }
  }
  const [modelMgr, setModelMgr] = useState<InstanceInfo | null>(null)
  const [adding, setAdding] = useState(false)
  const [addTemplate, setAddTemplate] = useState('')
  const [newDraft, setNewDraft] = useState<Record<string, any>>({ name: '', proxy: '', apiKey: '', enabled: false })
  const [pendingToggle, setPendingToggle] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  /** 一键测试示例（搜索）：逐实例真跑一次搜索，流式回命中数 + 耗时 */
  const [batchTest, setBatchTest] = useState<Record<string, { ok: boolean; hits?: number; totalResults?: number | null; elapsedMs: number; error?: string }> | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  // 出口 / 代理池（供实例绑定选择）
  const [exitNames, setExitNames] = useState<string[]>([])
  const [poolNames, setPoolNames] = useState<string[]>([])
  const [egressMap, setEgressMap] = useState<Record<string, any>>({})

  const loadPools = async () => {
    try {
      const [er, pr] = await Promise.all([api.getExits(), api.getProxyPools()])
      const ex = er.exits ?? {}
      const po = pr.pools ?? {}
      setExitNames(Object.keys(ex))
      setPoolNames(Object.keys(po))
      setEgressMap({
        ...Object.fromEntries(Object.entries(ex).map(([n, e]: [string, any]) => [n, { url: e.url, isActive: e.isActive }])),
        ...Object.fromEntries(Object.entries(po).map(([n, p]: [string, any]) => [n, { isActive: p.isActive, exits: p.exits }])),
      })
    } catch { /* 池读取失败不阻塞页面 */ }
  }

  const load = async () => {
    try {
      const next = await api.getConfig()
      setCfg(next)
      return next
    } catch (e: any) {
      setMsg(`加载失败：${e.message}`)
      return null
    }
  }

  useEffect(() => { load(); loadPools() }, [])

  const summaries = useMemo(() => cfg ? summarizeTemplates({ ...cfg, templates: cfg.templates.filter(t => t.type === 'search'), instances: cfg.instances.filter(i => cfg.templates.some(t => t.type === 'search' && t.name === i.template)) }) : [], [cfg])
  const shownTemplates = useMemo(
    () => filterTemplateSummaries(summaries, templateQuery, templateFilter),
    [summaries, templateQuery, templateFilter],
  )
  const activeSummary = summaries.find(s => s.template.name === activeTemplate)
  const activeTemplateInfo = activeSummary?.template
  const shownInstances = useMemo(
    () => filterInstances(activeSummary?.instances ?? [], activeTemplateInfo, instanceQuery, instanceFilter),
    [activeSummary, activeTemplateInfo, instanceQuery, instanceFilter],
  )

  const openTemplate = (name: string) => {
    setActiveTemplate(name)
    setInstanceQuery('')
    setInstanceFilter('all')
  }

  const open = (instance: InstanceInfo) => {
    setSelected(instance)
    setDraft({
      ...instance,
      proxy: instance.proxy ?? '',
      apiKey: instance.apiKey ?? '',
      enabled: instance.enabled === true,
      disabledModels: instance.disabledModels ?? [],
    })
    setShowKey(false)
  }

  const save = async () => {
    if (!selected || saving) return
    setSaving(true)
    try {
      const result = await api.updateInstance(selected.id, draft)
      setMsg(`${selected.name || selected.id}：${result.note}`)
      setSelected(null)
      await load()
    } catch (e: any) {
      setMsg(`保存失败：${e.message}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (instance: InstanceInfo) => {
    if (!confirm(`删除实例 ${instance.name || instance.id}？`)) return
    try {
      await api.deleteInstance(instance.id)
      if (selected?.id === instance.id) setSelected(null)
      setMsg('已删除实例')
      await load()
    } catch (e: any) {
      setMsg(`删除失败：${e.message}`)
    }
  }

  const toggleInstance = async (instance: InstanceInfo, next: boolean) => {
    const previous = pendingToggle[instance.id] ?? instance.enabled === true
    setPendingToggle(current => ({ ...current, [instance.id]: next }))
    setCfg(current => current ? {
      ...current,
      instances: current.instances.map(i => i.id === instance.id ? { ...i, enabled: next } : i),
    } : current)
    try {
      const result = await api.updateInstance(instance.id, { enabled: next })
      setMsg(`${instance.name || instance.id} 已${next ? '启用' : '停用'}（${result.note}）`)
      await load()
    } catch (e: any) {
      setCfg(current => current ? {
        ...current,
        instances: current.instances.map(i => i.id === instance.id ? { ...i, enabled: previous } : i),
      } : current)
      setMsg(`${instance.name || instance.id} 开关失败，已回滚：${e.message}`)
    } finally {
      setPendingToggle(current => {
        const { [instance.id]: _, ...rest } = current
        return rest
      })
    }
  }

  /**
   * 一键测试示例：每个启用实例真跑一次搜索（走真实出口 + key），流式逐条回。
   * 搜索供应商没有 /models 清单，所以「测试」= 真搜一把、看命中数。
   */
  const runBatchTest = async () => {
    const tplName = activeTemplateInfo?.name
    if (!tplName || batchBusy) return
    const ac = new AbortController()
    abortRef.current = ac
    setBatchBusy(true)
    setBatchTest({})
    setProgress(null)
    setMsg('')
    try {
      await api.searchTestAllStream({ template: tplName, query: 'myrelay', onlyEnabled: (activeSummary?.enabled.length ?? 0) > 0 }, ev => {
        if (ev.type === 'start') {
          setProgress({ done: 0, total: Number(ev.total) || 0 })
        } else if (ev.type === 'result') {
          setBatchTest(prev => ({ ...(prev ?? {}), [String(ev.instanceId)]: {
            ok: !!ev.ok, hits: ev.hits, totalResults: ev.totalResults, elapsedMs: Number(ev.elapsedMs) || 0, error: ev.error,
          } }))
          setProgress(p => p ? { ...p, done: p.done + 1 } : p)
        } else if (ev.type === 'done') {
          setMsg(`测试示例完成：${ev.ok}/${ev.total} 个实例能出结果`)
        } else if (ev.type === 'error') {
          setMsg(`测试示例失败：${ev.error}`)
        }
      }, ac.signal)
    } catch (e: unknown) {
      const name = (e as { name?: string })?.name
      setMsg(name === 'AbortError' ? '已停止（已出的结果保留）' : `测试示例失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBatchBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  const openAdd = (template?: string) => {
    const name = template ?? activeTemplate ?? summaries[0]?.template.name ?? ''
    if (!name) return
    setAddTemplate(name)
    setNewDraft({ name: '', proxy: '', apiKey: '', enabled: false, ipFamily: 'ipv4' })
    setShowKey(false)
    setAdding(true)
  }

  const add = async () => {
    if (!addTemplate || saving) return
    setSaving(true)
    try {
      const result = await api.addInstance({ template: addTemplate, ...newDraft })
      setMsg(`已添加实例 ${result.id}：${result.note}`)
      setAdding(false)
      setNewDraft({ name: '', proxy: '', apiKey: '', enabled: false, ipFamily: 'ipv4' })
      await load()
    } catch (e: any) {
      setMsg(`添加失败：${e.message}`)
    } finally {
      setSaving(false)
    }
  }

  const addTemplateInfo = cfg?.templates.find(t => t.name === addTemplate)
  const selectedTemplate = selected ? cfg?.templates.find(t => t.name === selected.template) : undefined
  const selectedKeyUrl = selectedTemplate?.keyUrl ?? ''
  const selectedDisabled: string[] = draft.disabledModels ?? []
  const selectedModels = selectedTemplate?.models ?? []

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl">
      {activeTemplateInfo && activeSummary ? (
        <>
          <button onClick={() => setActiveTemplate(null)} className="mb-3 inline-flex items-center gap-1 text-xs text-gray-500 transition hover:text-emerald-300">
            <ArrowLeft className="h-3.5 w-3.5" />{t('模板总览')}</button>
          <PageHeader
            icon={Layers}
            title={activeTemplateInfo.name}
            subtitle={activeTemplateInfo.upstream || t('Web 搜索 · ') + activeTemplateInfo.name}
            hint={t('实例独立配置代理与密钥；开关立即生效。')}
            actions={
              <>
                <TemplateToggle
                  template={activeTemplateInfo.name}
                  total={activeSummary.instances.length}
                  enabled={activeSummary.enabled.length}
                  onDone={m => { setMsg(m); load() }}
                />
                <button onClick={load} className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700">
                  <RefreshCw className="h-4 w-4" />{t('刷新')}</button>
                <button
                  onClick={runBatchTest}
                  disabled={batchBusy || !activeSummary.instances.length}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-sm text-white transition hover:bg-emerald-600 disabled:opacity-50"
                  title={t('对每个启用实例真搜一次（query=myrelay），看命中数 + 耗时；没有启用的实例就测全部')}
                >
                  <FlaskConical className="h-4 w-4" />{batchBusy
                    ? (progress ? `${t('测试中')} ${progress.done}/${progress.total}` : t('测试中…'))
                    : t('一键测试示例')}</button>
                {batchBusy && (
                  <button
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-red-300 transition hover:bg-red-900/40"
                  >
                    <X className="h-4 w-4" />{t('停止')}</button>
                )}
                <button onClick={() => openAdd(activeTemplateInfo.name)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm text-white transition hover:bg-emerald-500">
                  <Plus className="h-4 w-4" />{t('实例')}</button>
              </>
            }
          />
        </>
      ) : (
        <PageHeader
          icon={Server}
          title={t('搜索供应商')}
          subtitle={t('Web 搜索供应商总览')}
          hint={t('搜索供应商与主模型供应商相互独立；点击管理搜索实例。POST /v1/search 的 provider 即模板名。')}
          actions={
            <>
              <button onClick={load} className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700">
                <RefreshCw className="h-4 w-4" />{t('刷新')}</button>
              <button onClick={() => openAdd()} disabled={!summaries.length} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm text-white transition hover:bg-emerald-500 disabled:opacity-50">
                <Plus className="h-4 w-4" />{t('实例')}</button>
            </>
          }
        />
      )}

      {msg && <div className="mb-4 rounded-lg bg-emerald-900/30 px-3 py-2 text-sm text-emerald-300">{msg}</div>}

      {activeTemplateInfo && activeSummary ? (
        <>
          <div className="mb-4 flex flex-col gap-2 lg:flex-row lg:items-center">
            <SearchBox value={instanceQuery} onChange={setInstanceQuery} placeholder={t('搜索实例、ID 或代理…')} />
            <FilterChips
              value={instanceFilter}
              onChange={setInstanceFilter}
              options={[
                { value: 'all', label: t('全部') },
                { value: 'enabled', label: t('启用') },
                { value: 'disabled', label: t('停用') },
                { value: 'attention', label: t('异常') },
              ]}
            />
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
            <span>{t('启用')}{activeSummary.enabled.length}</span>
            <span>{t('就绪')}{activeSummary.ready}</span>
            <span className={activeSummary.attention ? 'text-amber-400' : ''}>{t('异常')}{activeSummary.attention}</span>
            <span>{t('停用')}{activeSummary.disabled}</span>
            <span>{t('模型')}{activeSummary.modelCount}</span>
            <span className="ml-auto text-gray-600">{t('显示')}{shownInstances.length} / {activeSummary.instances.length}</span>
          </div>
          <div className="space-y-2">
            {shownInstances.map(instance => (
              <InstanceRow
                key={instance.id}
                instance={instance}
                template={activeTemplateInfo}
                pending={pendingToggle[instance.id] === true || pendingToggle[instance.id] === false}
                onOpen={() => open(instance)}
                onToggle={() => toggleInstance(instance, instance.enabled !== true)}
                onModels={() => setModelMgr(instance)}
                onDelete={() => remove(instance)}
                test={batchTest?.[instance.id]}
              />
            ))}
          </div>
          {!shownInstances.length && (
            <div className="rounded-xl border border-dashed border-gray-800 py-12 text-center">
              <div className="text-sm text-gray-400">{activeSummary.instances.length ? t('没有匹配的实例') : t('这个模板还没有实例')}</div>
              {!activeSummary.instances.length && (
                <button onClick={() => openAdd(activeTemplateInfo.name)} className="mt-3 inline-flex items-center gap-1 text-sm text-emerald-400 hover:text-emerald-300">
                  <Plus className="h-4 w-4" />{t('添加第一个实例')}</button>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-2 lg:flex-row lg:items-center">
            <SearchBox value={templateQuery} onChange={setTemplateQuery} placeholder={t('搜索模板、上游或实例…')} />
            <FilterChips
              value={templateFilter}
              onChange={setTemplateFilter}
              options={[
                { value: 'all', label: t('全部') },
                { value: 'active', label: t('已启用') },
                { value: 'attention', label: t('异常') },
              ]}
            />
          </div>
          <div className="mb-3 text-xs text-gray-600">{t('显示')}{shownTemplates.length} / {summaries.length}{t('个模板')}<span className="ml-2">{t('异常 = 有实例已启用但未配密钥 / 冷却中 / 统计报错')}</span>
          </div>
          <div className="space-y-2">
            {shownTemplates.map(summary => (
              <TemplateRow key={summary.template.name} summary={summary} onOpen={() => openTemplate(summary.template.name)} />
            ))}
          </div>
          {!shownTemplates.length && (
            <div className="rounded-xl border border-dashed border-gray-800 py-12 text-center">
              <div className="text-sm text-gray-400">
                {templateQuery ? t('没有匹配的模板')
                  : templateFilter === 'active' ? t('还没有启用的供应商')
                  : templateFilter === 'attention' ? t('没有异常的模板')
                  : t('还没有模板')}
              </div>
              {!templateQuery && templateFilter === 'active' && (
                <button onClick={() => setTemplateFilter('all')} className="mt-3 text-sm text-emerald-400 hover:text-emerald-300">{t('查看全部模板')}</button>
              )}
              {!templateQuery && templateFilter === 'attention' && (
                <div className="mt-3 text-xs text-gray-600">{t('异常指实例已启用但没配密钥、正在冷却或统计报错；这里为空说明没有这类问题。')}</div>
              )}
            </div>
          )}
        </>
      )}

      {modelMgr && (
        <ModelManager
          instance={modelMgr}
          initialPrompt={cfg?.testPrompt ?? ''}
          onClose={() => setModelMgr(null)}
          onSaved={message => { setMsg(message); load() }}
          pools={egressMap}
        />
      )}

      {selected && selectedTemplate && (
        <Dialog open onClose={() => setSelected(null)} title={selected.name || selected.id} width="max-w-lg">
          <div className="space-y-4">
            {(selectedTemplate as any)?.help && <div className="rounded border border-emerald-900/40 bg-emerald-900/10 px-2 py-1.5 text-[11px] leading-tight text-emerald-300">{(selectedTemplate as any).help}</div>}
            <div>
              <label className="mb-1 block text-xs text-gray-400">{t('实例名称')}</label>
              <input
                value={draft.name ?? ''}
                onChange={e => setDraft({ ...draft, name: e.target.value })}
                placeholder={t('如 主力 / 备用')}
                className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-gray-800 bg-gray-800/40 px-3 py-2 text-sm">
              <span>{t('启用此实例')}</span>
              <input type="checkbox" checked={draft.enabled === true} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
            </label>

            {(selectedTemplate.fields ?? [{ key: 'apiKey', label: t('API 密钥'), secret: true }]).map(field => (
              <div key={field.key}>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs text-gray-400">
                    {field.label}{field.required && <span className="ml-0.5 text-red-400">*</span>}
                  </label>
                  <div className="flex items-center gap-2">
                    {field.key === 'apiKey' && selectedKeyUrl && (
                      <a href={selectedKeyUrl} target="_blank" rel="noreferrer" className="text-xs text-emerald-400 hover:underline">{t('获取密钥 ↗')}</a>
                    )}
                    {field.action && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => runFieldAction(field)}
                        className="rounded bg-emerald-700 px-2 py-0.5 text-xs text-white hover:bg-emerald-600 disabled:opacity-50"
                      >
                        {actionBusy ? t('处理中…') : field.action.label}
                      </button>
                    )}
                  </div>
                </div>
                {field.type === 'boolean' ? (
                  <label className="flex cursor-pointer items-center justify-between rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm">
                    <span className="text-xs text-gray-400">{field.help ?? ''}</span>
                    <input type="checkbox" checked={draft[field.key] === true || draft[field.key] === 'true'} onChange={e => setDraft({ ...draft, [field.key]: e.target.checked })} />
                  </label>
                ) : field.type === 'select' ? (
                  <select
                    value={draft[field.key] ?? ''}
                    onChange={e => setDraft({ ...draft, [field.key]: e.target.value })}
                    className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
                  >
                    {(field.options ?? []).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                ) : (field.secret || field.type === 'password') ? (
                  <div className="relative">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={draft[field.key] ?? ''}
                      onChange={e => setDraft({ ...draft, [field.key]: e.target.value })}
                      placeholder={field.placeholder}
                      className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 pr-14 font-mono text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey(value => !value)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-gray-700 px-1.5 py-0.5 text-xs text-gray-300 hover:bg-gray-600"
                    >
                      {showKey ? t('隐藏') : t('显示')}
                    </button>
                  </div>
                ) : (
                  <input
                    value={draft[field.key] ?? ''}
                    onChange={e => setDraft({ ...draft, [field.key]: e.target.value })}
                    placeholder={field.placeholder}
                    className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-sm"
                  />
                )}
                {field.type !== 'boolean' && field.help && (
                  <div className="mt-1 text-[11px] leading-tight text-gray-500">{field.help}</div>
                )}
                {actionError && <div className="mt-1 text-[11px] text-red-400">{actionError}</div>}
              </div>
            ))}

            {OAUTH_PROVIDERS.includes(selectedTemplate.type) && (
              <OAuthLogin
                templateType={selectedTemplate.type}
                instanceId={selected.id}
                region={draft.realm}
              />
            )}

            {(selectedTemplate.actions?.length ?? 0) > 0 && (
              <GrowthCenter
                templateType={selectedTemplate.type}
                instanceId={selected.id}
                actions={selectedTemplate.actions ?? []}
              />
            )}

            <div>
              <label className="mb-1 block text-xs text-gray-400" title={t('本机出口=直连（选 IP 族）；代理池=走该池代理')}>{t('出口')}</label>
              <select
                value={draft.exit ? `exit:${draft.exit}` : (draft.proxyPool ? `pool:${draft.proxyPool}` : `local:${draft.ipFamily || 'ipv4'}`)}
                onChange={e => {
                  const v = e.target.value
                  if (v.startsWith('local:')) setDraft({ ...draft, exit: '', proxyPool: '', ipFamily: v.slice(6) })
                  else if (v.startsWith('exit:')) setDraft({ ...draft, exit: v.slice(5), proxyPool: '' })
                  else if (v.startsWith('pool:')) setDraft({ ...draft, proxyPool: v.slice(5), exit: '' })
                }}
                className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
              >
                {['ipv4', 'ipv6', 'auto'].map(f => <option key={f} value={`local:${f}`}>{t('本机出口（')}{f}）</option>)}
                <option value="exit:ech">ECH 直连</option>
                {exitNames.filter(n => n !== 'ech' && n !== 'ECH').length > 0 && (
                  <optgroup label={t('出口（1:1）')}>
                    {exitNames.filter(n => n !== 'ech' && n !== 'ECH').map(n => <option key={`e-${n}`} value={`exit:${n}`}>{n}</option>)}
                  </optgroup>
                )}
                {poolNames.length > 0 && (
                  <optgroup label={t('代理池（多出口）')}>
                    {poolNames.map(n => <option key={`p-${n}`} value={`pool:${n}`}>{n}</option>)}
                  </optgroup>
                )}
              </select>
            </div>
            <ProxyField
              value={draft.proxy ?? ''}
              onChange={v => setDraft({ ...draft, proxy: v })}
              ipFamily={draft.ipFamily}
              disabled={!!(draft.exit || draft.proxyPool)}
            />

            {selectedModels.length > 0 && <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="text-xs text-gray-400">{t('模型清单')}</div>
                <button onClick={() => setModelMgr(selected)} className="inline-flex items-center gap-1 rounded bg-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-600">
                  <Radar className="h-3.5 w-3.5" />{t('管理上游模型')}</button>
              </div>
              <div className="mb-2 flex items-center justify-between text-xs text-gray-500">
                <span title={t('只影响此实例对外暴露的模型')}>{t('开放模型')}</span>
                <span>{selectedModels.filter(model => !selectedDisabled.includes(model)).length} / {selectedModels.length}</span>
              </div>
              <div className="max-h-56 divide-y divide-gray-800 overflow-y-auto rounded-lg border border-gray-700">
                {selectedModels.map(model => {
                  const on = !selectedDisabled.includes(model)
                  return (
                    <label key={model} className="flex cursor-pointer items-center justify-between px-3 py-1.5 text-sm hover:bg-gray-800/50">
                      <span className="truncate pr-2 font-mono text-emerald-300">{model}</span>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={e => setDraft(current => ({
                          ...current,
                          disabledModels: e.target.checked
                            ? (current.disabledModels ?? []).filter((value: string) => value !== model)
                            : [...(current.disabledModels ?? []), model],
                        }))}
                      />
                    </label>
                  )
                })}
                {!selectedModels.length && <div className="px-3 py-4 text-center text-xs text-gray-500">{t('暂无模型')}</div>}
              </div>
            </div>}

            <div className="flex justify-end gap-2 border-t border-gray-800 pt-4">
              <button onClick={() => setSelected(null)} className="rounded-lg bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('取消')}</button>
              <button onClick={save} disabled={saving} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">
                {saving ? t('保存中…') : t('保存')}
              </button>
            </div>
          </div>
        </Dialog>
      )}

      <Dialog open={adding} onClose={() => setAdding(false)} title={t('添加实例')} width="max-w-lg">
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs text-gray-400">{t('模板')}</label>
            <select
              value={addTemplate}
              aria-label={t('模板')}
              onChange={e => {
                setAddTemplate(e.target.value)
                setNewDraft({ name: '', proxy: '', apiKey: '', enabled: false, ipFamily: 'ipv4' })
              }}
              className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
            >
              {cfg?.templates.filter(t => t.type === 'search').map(template => (
                <option key={template.name} value={template.name}>{template.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs text-gray-400">{t('名称')}</label>
            <input
              value={newDraft.name ?? ''}
              onChange={e => setNewDraft({ ...newDraft, name: e.target.value })}
              placeholder={t('如 主力 / 备用')}
              className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
            />
          </div>

          {(addTemplateInfo?.fields ?? [{ key: 'apiKey', label: t('API 密钥'), secret: true }]).map(field => (
            <div key={field.key}>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs text-gray-400">
                  {field.label}{field.required && <span className="ml-0.5 text-red-400">*</span>}
                </label>
                {field.key === 'apiKey' && addTemplateInfo?.keyUrl && (
                  <a href={addTemplateInfo.keyUrl} target="_blank" rel="noreferrer" className="text-xs text-emerald-400 hover:underline">{t('获取密钥 ↗')}</a>
                )}
              </div>
              {field.secret ? (
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={newDraft[field.key] ?? ''}
                    onChange={e => setNewDraft({ ...newDraft, [field.key]: e.target.value })}
                    placeholder={field.placeholder}
                    className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 pr-14 font-mono text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey(value => !value)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-gray-700 px-1.5 py-0.5 text-xs text-gray-300 hover:bg-gray-600"
                  >
                    {showKey ? t('隐藏') : t('显示')}
                  </button>
                </div>
              ) : (
                <input
                  value={newDraft[field.key] ?? ''}
                  onChange={e => setNewDraft({ ...newDraft, [field.key]: e.target.value })}
                  placeholder={field.placeholder}
                  className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-sm"
                />
              )}
            </div>
          ))}

          <div>
            <label className="mb-1 block text-xs text-gray-400" title={t('本机出口=直连（选 IP 族）；代理池=走该池代理')}>{t('出口')}</label>
            <select
              value={newDraft.exit ? `exit:${newDraft.exit}` : (newDraft.proxyPool ? `pool:${newDraft.proxyPool}` : `local:${newDraft.ipFamily || 'ipv4'}`)}
              onChange={e => {
                const v = e.target.value
                if (v.startsWith('local:')) setNewDraft({ ...newDraft, exit: '', proxyPool: '', ipFamily: v.slice(6) })
                else if (v.startsWith('exit:')) setNewDraft({ ...newDraft, exit: v.slice(5), proxyPool: '' })
                else if (v.startsWith('pool:')) setNewDraft({ ...newDraft, proxyPool: v.slice(5), exit: '' })
              }}
              className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 text-sm"
            >
              {['ipv4', 'ipv6', 'auto'].map(f => <option key={f} value={`local:${f}`}>{t('本机出口（')}{f}）</option>)}
              <option value="exit:ech">ECH 直连</option>
              {exitNames.filter(n => n !== 'ech' && n !== 'ECH').length > 0 && (
                <optgroup label={t('出口（1:1）')}>
                  {exitNames.filter(n => n !== 'ech' && n !== 'ECH').map(n => <option key={`e-${n}`} value={`exit:${n}`}>{n}</option>)}
                </optgroup>
              )}
              {poolNames.length > 0 && (
                <optgroup label={t('代理池（多出口）')}>
                  {poolNames.map(n => <option key={`p-${n}`} value={`pool:${n}`}>{n}</option>)}
                </optgroup>
              )}
            </select>
          </div>
          <ProxyField
            value={newDraft.proxy ?? ''}
            onChange={v => setNewDraft({ ...newDraft, proxy: v })}
            ipFamily={newDraft.ipFamily}
            disabled={!!(newDraft.exit || newDraft.proxyPool)}
          />

          <label className="flex cursor-pointer items-center justify-between rounded-lg border border-gray-800 bg-gray-800/40 px-3 py-2 text-sm">
            <span>{t('添加后启用')}</span>
            <input type="checkbox" checked={newDraft.enabled === true} onChange={e => setNewDraft({ ...newDraft, enabled: e.target.checked })} />
          </label>

          <div className="flex justify-end gap-2 border-t border-gray-800 pt-4">
            <button onClick={() => setAdding(false)} className="rounded-lg bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('取消')}</button>
            <button onClick={add} disabled={saving || !addTemplate} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">
              {saving ? t('添加中…') : t('添加')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
      </div>
  )
}
