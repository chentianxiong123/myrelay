import { useApp } from '@/ThemeProvider'
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  AlertCircle, ArrowLeft, Ban, CheckCircle, ChevronRight, Layers, MoreHorizontal,
  Clock, FlaskConical, PauseCircle, Pencil, Plus, Radar, RefreshCw, Search, Server, Trash2, X, XCircle, Zap,
} from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import GrowthCenter from '@/components/GrowthCenter'
import OAuthLogin from '@/components/OAuthLogin'
import { PageHeader } from '@/components/PageHeader'
import ModelManager from '@/components/ModelManager'
import TemplateToggle from '@/components/TemplateToggle'
import { api } from '@/lib/api'
import { fmtCooldown } from '@/lib/utils'
import {
  filterInstances, filterTemplateSummaries, isInstanceConfigured,
  isInstanceCooling, summarizeTemplates,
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
    <div>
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
  // 永久隔离优先于其它状态：被隔离的实例不参与路由，无论冷却/停用/统计如何
  if (instance.banned || instance.health?.banned) {
    const rule = instance.banRule ?? instance.health?.banRule
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2 py-0.5 text-[11px] text-red-300"
        title={rule ? `${t('永久隔离')}：${rule}` : t('永久隔离')}>
        <Ban className="h-3 w-3" />{t('已隔离')}{rule ? `· ${rule}` : ''}
      </span>
    )
  }
  if (isInstanceCooling(instance)) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] text-red-400">
        <XCircle className="h-3 w-3" />{t('冷却')}{fmtCooldown(instance.health?.cooldownLeftMs ?? 0)}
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

function InstanceRow({ instance, template, pending, onOpen, onToggle, onDelete, onUnban, probe, test, pairHealth, onTestQuota }: {
  instance: InstanceInfo
  template: TemplateInfo
  pending: boolean
  onOpen: () => void
  onToggle: () => void
  onDelete: () => void
  onUnban?: () => void
  probe?: { ok: boolean; count?: number; error?: string; elapsedMs?: number }
  test?: { ok: boolean; status: number; elapsedMs: number; model: string; content: string; error: string }
  pairHealth?: Record<string, { cooldownLeftMs: number; fails: number }>
  onTestQuota?: () => void
}) {
  const { t } = useApp()
  // 绑池实例：哪些出口的额度还在冷却（pairHealth key = `${instanceId}\0${exitName}`）
  const quotaCooled = instance.proxyPool && pairHealth
    ? Object.entries(pairHealth)
        .filter(([k, h]) => k.startsWith(`${instance.id}\u0000`) && h.cooldownLeftMs > 0)
        .map(([k, h]) => ({ name: k.slice(k.indexOf('\u0000') + 1), ms: h.cooldownLeftMs }))
    : []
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
            {quotaCooled.length > 0 && (
              <span
                title={quotaCooled.map(q => `${q.name} · ${fmtCooldown(q.ms)}`).join('\n')}
                className="shrink-0 rounded bg-amber-900/40 px-1.5 py-0.5 text-[10px] text-amber-300"
              >
                {t('额度冷却')} {quotaCooled.length}
              </span>
            )}
            {probe && (
              <span
                title={probe.ok ? t('上游可达') : (probe.error || t('上游不可达'))}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  probe.ok ? 'bg-emerald-900/40 text-emerald-300' : 'bg-red-900/40 text-red-300'
                }`}
              >
                {probe.ok ? `✓ ${probe.count ?? 0}` : '✗'}{typeof probe.elapsedMs === 'number' ? ` · ${probe.elapsedMs}ms` : ''}
              </span>
            )}
            {test && (
              <span
                title={test.ok
                  ? `${test.model} · HTTP ${test.status} · ${test.elapsedMs}ms\n${test.content || t('（空回复）')}`
                  : `${test.model || t('未选模型')}${test.status ? ` · HTTP ${test.status}` : ''}\n${test.error || t('测试失败')}`}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                  test.ok ? 'bg-sky-900/40 text-sky-300' : 'bg-red-900/40 text-red-300'
                }`}
              >
                {test.ok ? `测试 ✓ ${test.elapsedMs}ms` : '测试 ✗'}
              </span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gray-500">
            <span className="max-w-40 truncate font-mono" title={getEgressLabel(instance)}>{getEgressLabel(instance)}</span>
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
            {onUnban && (
              <button onClick={e => { closeMenu(e); onUnban() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-emerald-400 hover:bg-emerald-500/10">
                <Ban className="h-3.5 w-3.5" />{t('解除隔离')}</button>
            )}

            {onTestQuota && (
              <button onClick={e => { closeMenu(e); onTestQuota() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-gray-300 hover:bg-gray-700">
                <FlaskConical className="h-3.5 w-3.5" />{t('测试额度')}</button>
            )}
            <button onClick={e => { closeMenu(e); onDelete() }} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-red-400 hover:bg-red-500/10">
              <Trash2 className="h-3.5 w-3.5" />{t('删除')}</button>
          </div>
        </details>
      </div>
    </div>
  )
}

function getEgressLabel(instance: any): string {
  if (instance.exit === 'ech' || instance.exit === 'ECH' || instance.proxyPool === 'ech' || instance.proxyPool === 'ECH') return 'ECH 直连'
  if (instance.exit) return `出口 · ${instance.exit}`
  if (instance.proxyPool) return `池 · ${instance.proxyPool}`
  if (instance.proxy) return instance.proxy
  return `本机(${instance.ipFamily || 'auto'})`
}

export default function Providers() {
  const { t } = useApp()
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [activeTemplate, setActiveTemplate] = useState<string | null>(null)
  const [tplCfgOpen, setTplCfgOpen] = useState(false)
  const [tplCfgDraft, setTplCfgDraft] = useState<{ cooldownMs: string; quotaCooldownMs: string; cooldownStrategy: string }>({ cooldownMs: "", quotaCooldownMs: "", cooldownStrategy: "fixed" })
  const [templateQuery, setTemplateQuery] = useState('')
  const [templateFilter, setTemplateFilter] = useState<TemplateFilter>('active')
  const [instanceQuery, setInstanceQuery] = useState('')
  const [instanceFilter, setInstanceFilter] = useState<InstanceFilter>('enabled')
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
      else { for (const [k, v] of Object.entries(draft)) if (v !== undefined && v !== '' && !['name', 'proxy', 'proxyPool', 'exit', 'template', 'enabled', 'disabledModels'].includes(k)) body[k] = v }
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
  /** 批量探测结果：instanceId -> { ok, count?, error? } */
  const [batchProbe, setBatchProbe] = useState<Record<string, { ok: boolean; count?: number; error?: string; elapsedMs?: number }> | null>(null)
  /** 一键测试示例（真实对话）结果：成功 / HTTP / 耗时 / 回复摘要 */
  const [batchTest, setBatchTest] = useState<Record<string, { ok: boolean; status: number; elapsedMs: number; model: string; content: string; error: string }> | null>(null)
  const [batchBusy, setBatchBusy] = useState<false | 'probe' | 'test'>(false)
  /** 一键测试示例：测试不过的实例按真实失败处理（走 cooldownRules，时长由规则决定） */
  const [cooldownOn, setCooldownOn] = useState(true)
  /** 每日任务：每个模板的生效调度 + 上次结果（后端定时器状态） */
  const [daily, setDaily] = useState<{ templates: Record<string, any> } | null>(null)
  const [dailyOpen, setDailyOpen] = useState(false)
  const [dailyDraft, setDailyDraft] = useState({ enabled: false, hour: 4, minute: 0 })
  const [dailyBusy, setDailyBusy] = useState(false)
  /** 流式进度：边测边出结果，不阻塞成一片空白 */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [adding, setAdding] = useState(false)
  const [addTemplate, setAddTemplate] = useState('')
  const [newDraft, setNewDraft] = useState<Record<string, any>>({ name: '', proxy: '', apiKey: '', enabled: false })
  const [pendingToggle, setPendingToggle] = useState<Record<string, boolean>>({})
  const [saving, setSaving] = useState(false)
  // 出口 / 代理池（供实例绑定选择）
  const [exitNames, setExitNames] = useState<string[]>([])
  const [poolNames, setPoolNames] = useState<string[]>([])
  const [egressMap, setEgressMap] = useState<Record<string, any>>({})
  const [echInstalled, setEchInstalled] = useState(true)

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
    } catch { /* 读取失败不阻塞页面 */ }
  }

  const load = async () => {
    try {
      const next = await api.getConfig()
      setCfg(next)
      // 每日任务状态拿不到不影响主流程
      api.getDailyTest().then(setDaily).catch(() => { /* 忽略：只是状态展示 */ })
      return next
    } catch (e: any) {
      setMsg(`加载失败：${e.message}`)
      return null
    }
  }

  useEffect(() => { load(); loadPools() }, [])

  const summaries = useMemo(() => cfg ? summarizeTemplates({ ...cfg, templates: cfg.templates.filter(t => t.type !== 'search'), instances: cfg.instances.filter(i => cfg.templates.some(t => t.type !== 'search' && t.name === i.template)) }) : [], [cfg])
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

  /** 批量探测该模板下所有实例（模型清单）：流式逐条回，测一个显示一个 */
  const runBatchProbe = async () => {
    const tplName = activeTemplateInfo?.name
    if (!tplName || batchBusy) return
    const ac = new AbortController()
    abortRef.current = ac
    setBatchBusy('probe')
    setBatchProbe({})
    setProgress(null)
    setMsg('')
    try {
      await api.probeAllModelsStream(tplName, ev => {
        if (ev.type === 'start') {
          setProgress({ done: 0, total: Number(ev.total) || 0 })
        } else if (ev.type === 'result') {
          setBatchProbe(prev => ({ ...(prev ?? {}), [String(ev.instanceId)]: { ok: !!ev.ok, count: ev.count, error: ev.error, elapsedMs: ev.elapsedMs } }))
          setProgress(p => p ? { ...p, done: p.done + 1 } : p)
        } else if (ev.type === 'done') {
          setMsg(`模型清单探测完成：${ev.reachable}/${ev.total} 个实例可达`)
        } else if (ev.type === 'error') {
          setMsg(`批量测试失败：${ev.error}`)
        }
      }, ac.signal)
    } catch (e: unknown) {
      const name = (e as { name?: string })?.name
      setMsg(name === 'AbortError' ? '已停止（已出的结果保留）' : `批量测试失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBatchBusy(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  /**
   * 一键测试示例：对模板下每个启用实例**真跑一次对话**（不只是问 /models 列清单）。
   * 流式返回，测一个显示一个；silent 不记统计、不触发冷却。
   */
  const runBatchTest = async () => {
    const tplName = activeTemplateInfo?.name
    if (!tplName || batchBusy) return
    const ac = new AbortController()
    abortRef.current = ac
    setBatchBusy('test')
    setBatchTest({})
    setProgress(null)
    setMsg('')
    const recordCooldown = cooldownOn
    try {
      await api.testAllModelsStream({ template: tplName, prompt: cfg?.testPrompt ?? '请只回复：OK', onlyEnabled: (activeSummary?.enabled.length ?? 0) > 0, recordCooldown }, ev => {
        if (ev.type === 'start') {
          setProgress({ done: 0, total: Number(ev.total) || 0 })
        } else if (ev.type === 'result') {
          setBatchTest(prev => ({ ...(prev ?? {}), [String(ev.instanceId)]: {
            ok: !!ev.ok, status: Number(ev.status) || 0, elapsedMs: Number(ev.elapsedMs) || 0,
            model: String(ev.model ?? ''), content: String(ev.content ?? ''), error: String(ev.error ?? ''),
          } }))
          setProgress(p => p ? { ...p, done: p.done + 1 } : p)
        } else if (ev.type === 'done') {
          const cooled = Object.values(ev.health ?? {}).filter((h: any) => (h?.cooldownLeftMs ?? 0) > 0).length
          setMsg(`测试示例完成：${ev.ok}/${ev.total} 个实例可用`
            + (recordCooldown && cooled ? ` · 当前 ${cooled} 个在冷却（时长按冷却规则）` : ''))
          // 冷却进了运行态，重拉一次让状态灯变「冷却」
          if (recordCooldown) void load()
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
      exit: instance.exit ?? '',
      proxyPool: instance.proxyPool ?? '',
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

  /** 解除永久隔离：清配置里的 banned 标记 + 内存态 */
  const unbanInstance = async (instanceId: string) => {
    try {
      await api.unbanInstance(instanceId)
      setMsg(`已解除隔离：${instanceId}`)
      await load()
    } catch (e: any) {
      setMsg(`解除隔离失败：${e.message}`)
    }
  }

  /** 绑池实例：用它的身份对池内每个出口发真实请求，筛掉额度耗尽的出口（写 pairHealth） */
  const testInstanceQuota = async (instance: InstanceInfo) => {
    if (!instance.proxyPool) return
    const label = instance.name || instance.id
    setMsg(`${label} 额度测试中…`)
    try {
      await api.testPoolInstanceStream(instance.proxyPool, instance.id, undefined, ev => {
        if (ev.type === 'start') setMsg(`${label} 额度测试中… 0/${ev.total ?? 0}`)
        else if (ev.type === 'done') setMsg(`${label} 额度测试：${ev.usable}/${ev.total} 可用`)
      })
      await load()
    } catch (e: any) {
      setMsg(e?.name === 'AbortError' ? '已取消' : `额度测试失败：${e.message}`)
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
            subtitle={activeTemplateInfo.upstream || activeTemplateInfo.type}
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
                  onClick={() => setModelMgr(activeSummary.instances.find(i => i.enabled) ?? activeSummary.instances[0] ?? null)}
                  disabled={!activeSummary.instances.length}
                  className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700 disabled:opacity-50">
                  <Radar className="h-4 w-4" />{t('模型清单')}</button>
                <button
                  onClick={runBatchProbe}
                  disabled={!!batchBusy || !activeSummary.instances.length}
                  className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700 disabled:opacity-50"
                  title={t('探测每个实例的上游 /models，看模型数 + 耗时')}
                >
                  <Zap className="h-4 w-4" />{batchBusy === 'probe'
                    ? (progress ? `${t('探测中')} ${progress.done}/${progress.total}` : t('探测中…'))
                    : t('一键测试')}</button>
                <button
                  onClick={runBatchTest}
                  disabled={!!batchBusy || !activeSummary.instances.length}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 text-sm text-white transition hover:bg-emerald-600 disabled:opacity-50"
                  title={t('对每个启用实例真跑一次对话（走真实链路，不记统计、不触发冷却）')}
                >
                  <FlaskConical className="h-4 w-4" />{batchBusy === 'test'
                    ? (progress ? `${t('测试中')} ${progress.done}/${progress.total}` : t('测试中…'))
                    : t('一键测试示例')}</button>
                <label
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs text-gray-300"
                  title={t('测试不过的实例按真实失败处理：走你的冷却规则链（cooldownRules），时长/策略都由规则决定')}
                >
                  <input type="checkbox" checked={cooldownOn} onChange={e => setCooldownOn(e.target.checked)} className="accent-emerald-500" />
                  {t('不过就记冷却')}
                </label>
                {batchBusy && (
                  <button
                    onClick={() => abortRef.current?.abort()}
                    className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-red-300 transition hover:bg-red-900/40"
                  >
                    <X className="h-4 w-4" />{t('停止')}</button>
                )}
                <button onClick={() => openAdd(activeTemplateInfo.name)} className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm text-white transition hover:bg-emerald-500">
                  <Plus className="h-4 w-4" />{t('实例')}</button>
                <button onClick={() => {
                  const st = daily?.templates?.[activeTemplateInfo.name]?.schedule
                  setDailyDraft({ enabled: !!st?.enabled, hour: st?.hour ?? 4, minute: st?.minute ?? 0 })
                  setDailyOpen(true)
                }} className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700">
                  <Clock className="h-4 w-4" />{t('每日任务')}
                  <span className="text-xs text-gray-500">
                    {daily?.templates?.[activeTemplateInfo.name]?.schedule?.enabled
                      ? `${String(daily.templates[activeTemplateInfo.name].schedule.hour).padStart(2, '0')}:${String(daily.templates[activeTemplateInfo.name].schedule.minute).padStart(2, '0')}`
                      : t('关')}
                  </span>
                </button>
                <button onClick={() => {
                  const t = cfg?.templates.find(t => t.name === activeTemplateInfo.name)
                  setTplCfgDraft({
                    cooldownMs: String(t?.cooldownMs ?? ""),
                    quotaCooldownMs: String(t?.quotaCooldownMs ?? ""),
                    cooldownStrategy: t?.cooldownStrategy ?? "fixed",
                  })
                  setTplCfgOpen(true)
                }} className="inline-flex items-center gap-1 rounded-lg bg-gray-800 px-3 py-1.5 text-sm text-gray-300 transition hover:bg-gray-700">
                  <Clock className="h-4 w-4" />{t('冷却')}</button>
              </>
            }
          />
        </>
      ) : (
        <PageHeader
          icon={Server}
          title={t('供应商')}
          subtitle={t('模板总览')}
          hint={t('默认显示已启用模板；点击模板管理实例。停用模板可在“全部”中查看。')}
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
                onDelete={() => remove(instance)}
                onUnban={instance.banned || instance.health?.banned ? () => unbanInstance(instance.id) : undefined}
                probe={batchProbe?.[instance.id]}
                test={batchTest?.[instance.id]}
                pairHealth={cfg?.pairHealth}
                onTestQuota={instance.proxyPool ? () => testInstanceQuota(instance) : undefined}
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
            {selectedTemplate.help && (
              <div className="rounded-lg border border-sky-900/60 bg-sky-950/30 px-3 py-2 text-xs leading-relaxed text-sky-200/90">
                {t(selectedTemplate.help)}
              </div>
            )}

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
              <label className="mb-1 block text-xs text-gray-400" title={t('出口=一对一连接串；代理池=池内多出口筛选')}>{t('出口')}</label>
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
              {(draft.exit === 'ech' || draft.proxyPool === 'ech') && !echInstalled && (
                <p className="mt-1 text-xs text-amber-400">{t('⚠️ echproxy 未运行，请先启动：')}<code className="rounded bg-gray-900 px-1">echproxy -listen 127.0.0.1:10090</code></p>
              )}
            </div>
            <ProxyField
              value={draft.proxy ?? ''}
              onChange={v => setDraft({ ...draft, proxy: v })}
              ipFamily={draft.ipFamily}
              disabled={!!(draft.exit || draft.proxyPool)}
            />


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
              {cfg?.templates.filter(t => t.type !== 'search').map(template => (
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
            <label className="mb-1 block text-xs text-gray-400" title={t('出口=一对一连接串；代理池=池内多出口筛选')}>{t('出口')}</label>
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
      {dailyOpen && activeTemplateInfo && (
        <Dialog open onClose={() => setDailyOpen(false)} title={`${t('每日任务：')}${activeTemplateInfo.name}`} width="max-w-md">
          <div className="space-y-4">
            <p className="text-xs text-gray-500">
              {t('每天定时跑一次「测试示例」；不过的实例按你的冷却规则链处理（自动排除，到期自动恢复）。时间按本机时区。')}
            </p>
            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-gray-800 bg-gray-800/40 px-3 py-2 text-sm">
              <span>{t('启用每日任务')}</span>
              <input type="checkbox" checked={dailyDraft.enabled} onChange={e => setDailyDraft({ ...dailyDraft, enabled: e.target.checked })} />
            </label>
            <div className="flex items-end gap-2">
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">{t('时')}</span>
                <input type="number" min={0} max={23} value={dailyDraft.hour}
                  onChange={e => setDailyDraft({ ...dailyDraft, hour: Math.max(0, Math.min(23, Number(e.target.value) || 0)) })}
                  className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm font-mono" />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-gray-400">{t('分')}</span>
                <input type="number" min={0} max={59} value={dailyDraft.minute}
                  onChange={e => setDailyDraft({ ...dailyDraft, minute: Math.max(0, Math.min(59, Number(e.target.value) || 0)) })}
                  className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm font-mono" />
              </label>
              <span className="pb-2 text-xs text-gray-600">
                {t('每天')} {String(dailyDraft.hour).padStart(2, '0')}:{String(dailyDraft.minute).padStart(2, '0')}
              </span>
            </div>
            {(() => {
              const st = daily?.templates?.[activeTemplateInfo.name]
              if (!st?.last) return <p className="text-xs text-gray-600">{t('还没跑过')}</p>
              return (
                <p className="text-xs text-gray-500">
                  {t('上次')}{String(st.last.at).slice(5, 16).replace('T', ' ')}：
                  {t('通过')} {st.last.ok}/{st.last.total} · {t('冷却')} {st.last.cooled}
                </p>
              )
            })()}
            <div className="flex justify-end gap-2">
              <button disabled={dailyBusy} onClick={async () => {
                setDailyBusy(true)
                try {
                  const r = await api.runDailyTestNow(activeTemplateInfo.name)
                  setMsg(`${t('立即跑完')}：${r.summary.ok}/${r.summary.total} ${t('通过')}，${t('冷却')} ${r.summary.cooled}`)
                  const d = await api.getDailyTest()
                  setDaily(d)
                } catch (e: any) { setMsg(t('跑失败：') + e.message) } finally { setDailyBusy(false) }
              }} className="rounded bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50">
                {dailyBusy ? t('跑着呢…') : t('立即跑一次')}</button>
              <button onClick={() => setDailyOpen(false)} className="rounded bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700">{t('取消')}</button>
              <button disabled={dailyBusy} onClick={async () => {
                setDailyBusy(true)
                try {
                  await api.saveTemplateDailyTest(activeTemplateInfo.name, dailyDraft)
                  setMsg(t('每日任务已保存'))
                  setDailyOpen(false)
                  await load()
                } catch (e: any) { setMsg(t('保存失败：') + e.message) } finally { setDailyBusy(false) }
              }} className="rounded bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50">{t('保存')}</button>
            </div>
          </div>
        </Dialog>
      )}
      {tplCfgOpen && activeTemplateInfo && (
        <Dialog open onClose={() => setTplCfgOpen(false)} title={`${t('冷却配置：')}${activeTemplateInfo.name}`} width="max-w-md">
          <div className="space-y-4">
            <label className="block">
              <span className="block text-xs text-gray-400 mb-1">{t('退避策略')}</span>
              <select value={tplCfgDraft.cooldownStrategy}
                onChange={e => setTplCfgDraft({ ...tplCfgDraft, cooldownStrategy: e.target.value })}
                className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm">
                <option value="fixed">{t('固定（每次相同时长）')}</option>
                <option value="linear">{t('线性（base×(1+N)）')}</option>
                <option value="exponential">{t('指数（base×2^N，封顶）')}</option>
              </select>
            </label>
            <label className="block">
              <span className="block text-xs text-gray-400 mb-1">{t('普通失败冷却 (ms)')}</span>
              <input type="number" value={tplCfgDraft.cooldownMs}
                onChange={e => setTplCfgDraft({ ...tplCfgDraft, cooldownMs: e.target.value })}
                placeholder={t('留空 = 用全局默认')}
                className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            </label>
            <label className="block">
              <span className="block text-xs text-gray-400 mb-1">{t('配额冷却 429/402/403 (ms)')}</span>
              <input type="number" value={tplCfgDraft.quotaCooldownMs}
                onChange={e => setTplCfgDraft({ ...tplCfgDraft, quotaCooldownMs: e.target.value })}
                placeholder={t('留空 = 用全局默认')}
                className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            </label>
            <div className="flex justify-end gap-2">
              <button onClick={() => setTplCfgOpen(false)} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">{t('取消')}</button>
              <button onClick={async () => {
                const body: Record<string, unknown> = { template: activeTemplateInfo.name, cooldownStrategy: tplCfgDraft.cooldownStrategy }
                if (tplCfgDraft.cooldownMs) body.cooldownMs = +tplCfgDraft.cooldownMs
                if (tplCfgDraft.quotaCooldownMs) body.quotaCooldownMs = +tplCfgDraft.quotaCooldownMs
                try {
                  const r = await fetch("/api/template/cooldown", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
                  const d = await r.json()
                  if (d.ok) { setMsg(t('冷却配置已保存')); setTplCfgOpen(false); load() }
                  else setMsg(d.error ?? t('保存失败'))
                } catch (e: unknown) { setMsg(t('保存失败：') + (e as Error).message) }
              }} className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded text-white">{t('保存')}</button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
      </div>
  )
}
