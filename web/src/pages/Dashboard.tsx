import { useApp } from '@/ThemeProvider'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  RefreshCw,
  Server,
  Timer,
} from 'lucide-react'
import { api } from '@/lib/api'
import { ThroughputChart } from '@/components/ThroughputChart'
import type { ConfigResponse, ProviderStat, StatusBlocksResponse, StatsSummary } from '@/lib/types'
import { formatHeadline, toneForSuccessRate, verdictFor, windowLabel } from '@/lib/dashboard'

type ProviderStatus = ProviderStat['status'] | 'idle'

/** 快数据刷新间隔（毫秒）：stats 三个端点合计 ~110 字节，5 秒一次很便宜。 */
const STATS_POLL_MS = 5000
/** 慢数据（/api/config，~80 KB）两次取之间的最小间隔：配置几乎不变，不值得频繁拉。 */
const CONFIG_MAX_AGE_MS = 60_000

interface FleetRow {
  id: string
  name: string
  models: number
  instances: number
  enabledInstances: number
  total: number
  errors: number
  errorRate: number
  status: ProviderStatus
}

const TONE_TEXT: Record<string, string> = {
  good: 'text-emerald-400',
  warning: 'text-amber-400',
  critical: 'text-rose-400',
  idle: 'text-gray-500',
}

const STATUS_LABEL: Record<ProviderStatus, string> = {
  healthy: '正常',
  cooldown: '冷却',
  error: '异常',
  idle: '空闲',
}

const STATUS_DOT: Record<ProviderStatus, string> = {
  healthy: 'bg-emerald-400',
  cooldown: 'bg-amber-400',
  error: 'bg-rose-400',
  idle: 'bg-gray-600',
}

function strategyLabel(value?: string): string {
  if (value === 'round-robin') return '轮询（round-robin）'
  if (value === 'sticky') return '会话保持（sticky）'
  return value ?? '—'
}

function ratioWidth(part: number, total: number): string {
  if (total <= 0) return '0%'
  return `${Math.max(part > 0 ? 2 : 0, Math.round((part / total) * 100))}%`
}

/** 学 refproject：Hero 判词 + 核心指标 + 实时流量 + 横向对比。统计只含成功/失败次数。 */
export default function Dashboard({ onNavigate }: { onNavigate?: (page: 'providers' | 'settings') => void }) {
  const { t } = useApp()
  const [summary, setSummary] = useState<StatsSummary | null>(null)
  const [providers, setProviders] = useState<ProviderStat[]>([])
  const [blocksResp, setBlocksResp] = useState<StatusBlocksResponse | null>(null)
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [error, setError] = useState('')

  /** 最近一次取 /api/config 的时刻（用于新鲜度判断） */
  const configAt = useRef(0)

  /** 快数据：三个端点加起来 ~110 字节，5 秒一次很便宜 —— 「实时」徽章靠它。 */
  const loadStats = () => {
    // 后台标签页不拉数据（定时器本来就会被浏览器节流，这里再兜一层）
    if (document.hidden) return
    Promise.all([api.getStats(), api.getProviderStats(), api.getBlocks()])
      .then(([s, p, b]) => {
        setSummary(s)
        setProviders(p)
        setBlocksResp(b)
        setError('')
      })
      .catch(e => setError(`加载失败：${e.message}`))
  }

  /**
   * 慢数据：/api/config 载荷 ~80 KB（含模型清单），且几乎不变 —— 按需取，不进轮询热循环。
   * force=true 时无视新鲜度立刻重取（手动刷新用）。
   */
  const loadConfig = (force = false) => {
    if (!force && Date.now() - configAt.current < CONFIG_MAX_AGE_MS) return
    configAt.current = Date.now()
    api.getConfig()
      .then(c => { setCfg(c); setError('') })
      .catch(e => setError(`加载失败：${e.message}`))
  }

  /** 全量刷新（首次加载、手动刷新） */
  const refreshAll = () => {
    loadStats()
    loadConfig(true)
  }

  useEffect(() => {
    refreshAll()
    const timer = setInterval(loadStats, STATS_POLL_MS)
    return () => clearInterval(timer)
  }, [])

  // 标签页在后台时定时器会被浏览器节流，回到前台先补一次数据
  // （config 按新鲜度决定要不要重取，不无条件拉 80 KB）。
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      loadStats()
      loadConfig()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  const blocks = blocksResp?.blocks ?? []
  const blockMinutes = blocksResp?.blockMinutes ?? 10
  const blockCount = blocksResp?.blockCount ?? 20
  const windowSuccess = blocks.reduce((sum, b) => sum + b.success, 0)
  const windowFailure = blocks.reduce((sum, b) => sum + b.failure, 0)
  const windowTotal = windowSuccess + windowFailure
  const windowMinutes = blockCount * blockMinutes
  const windowRate = windowTotal > 0 ? (windowSuccess / windowTotal) * 100 : null
  const windowTone = toneForSuccessRate(windowRate)

  const templateList = cfg?.templates ?? []
  const instanceList = cfg?.instances ?? []
  const enabledInstances = instanceList.filter(i => i.enabled === true).length
  const modelCount = cfg?.modelCount ?? cfg?.models?.length ?? 0
  const enabledTemplateList = useMemo(() => {
    const active = new Set(instanceList.filter(i => i.enabled === true).map(i => i.template))
    return templateList.filter(t => active.has(t.name))
  }, [templateList, instanceList])

  const connected = !error && summary !== null && cfg !== null
  const verdict = verdictFor({ connected, total: windowTotal, successRate: windowRate })
  const live = connected && windowTotal > 0

  const fleet = useMemo<FleetRow[]>(() => {
    const byName = new Map(providers.map(p => [p.name, p]))
    return enabledTemplateList.map(t => {
      const stat = byName.get(t.name)
      const insts = instanceList.filter(i => i.template === t.name && i.enabled === true)
      const total = stat?.total_requests ?? 0
      const errors = stat?.errors ?? 0
      const errorRate = stat?.error_rate ?? 0
      const status: ProviderStatus = stat ? stat.status : total > 0 ? 'healthy' : 'idle'
      return {
        id: t.name,
        name: t.name,
        models: t.models?.length ?? 0,
        instances: insts.length,
        enabledInstances: insts.length,
        total,
        errors,
        errorRate,
        status,
      }
    }).sort((a, b) => b.total - a.total || b.instances - a.instances || a.name.localeCompare(b.name))
  }, [enabledTemplateList, instanceList, providers])

  const go = (page: 'providers' | 'settings') => onNavigate?.(page)

  return (
    <div className="h-full overflow-y-auto">
        <div className="relative mx-auto flex w-full max-w-6xl flex-col gap-6">
      {/* 顶部氛围层：极淡，不参与内容 */}
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 overflow-hidden">
        <div className="absolute left-1/2 top-0 h-72 w-[min(960px,96vw)] -translate-x-1/2 rounded-full bg-emerald-400/5 blur-3xl" />
      </div>

      {error && (
        <div className="rounded-lg border border-rose-900/60 bg-rose-950/40 p-3 text-sm text-rose-200">{error}</div>
      )}

      {/* Hero：状态判词 + 右侧窗口计数 */}
      <section className="grid items-center gap-6 rounded-2xl border border-gray-800 bg-gray-900/40 p-6 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="flex flex-col items-start gap-4">
          <h1 className={`text-[clamp(44px,6.2vw,80px)] font-bold leading-[1.05] tracking-tight ${verdict.tone === 'good' ? 'text-emerald-300' : verdict.tone === 'warning' ? 'text-amber-300' : verdict.tone === 'critical' ? 'text-rose-300' : 'text-gray-300'}`}>
            {t(verdict.label)}
            <span className="ml-1">。</span>
          </h1>
          <p className="font-mono text-xs tabular-nums text-gray-400">
            {connected ? t('在线') : t('离线')}{t('· 累计')}{summary ? formatHeadline(summary.total_requests) : '0'}{t('次请求')}{summary ? ` · ${t('成功率')} ${summary.success_rate.toFixed(1)}%` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => go('providers')} className="rounded-full bg-gray-100 px-5 py-2 text-sm font-semibold text-gray-900 transition hover:bg-white">{t('管理供应商')}</button>
            <button onClick={refreshAll} className="inline-flex items-center gap-2 rounded-full border border-gray-700 px-3 py-2 text-sm text-gray-300 hover:bg-gray-800">
              <RefreshCw className="h-4 w-4" />{t('刷新')}</button>
          </div>
        </div>

        <div className="rounded-2xl border border-gray-800 bg-gray-950/70 p-6 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-widest text-gray-500">{t('窗口请求')}</span>
            {live && (
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold tracking-widest text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{t('实时')}</span>
            )}
          </div>
          <strong className="mt-2 block text-[clamp(42px,5.6vw,62px)] font-semibold leading-none tabular-nums text-gray-100">
            {connected ? formatHeadline(windowTotal) : '0'}
          </strong>
          <span className="mt-2 block font-mono text-xs text-gray-400">
            {windowLabel(windowMinutes, t)}{t('· 每格')}{blockMinutes}{t('分钟')}</span>
          <div className="mt-3 flex h-1.5 gap-0.5" aria-hidden="true">
            <span className="block rounded-sm bg-emerald-400" style={{ width: ratioWidth(windowSuccess, windowTotal) }} />
            <span className="block rounded-sm bg-rose-400" style={{ width: ratioWidth(windowFailure, windowTotal) }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-4 border-t border-gray-800 pt-3 text-xs text-gray-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-emerald-400" />{t('成功')}<b className="tabular-nums text-gray-200">{windowSuccess.toLocaleString()}</b>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-rose-400" />{t('失败')}<b className="tabular-nums text-gray-200">{windowFailure.toLocaleString()}</b>
            </span>
          </div>
        </div>
      </section>

      {/* 核心指标 */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={t('核心指标')}>
        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5">
          <span className="text-xs font-semibold text-gray-400">{t('成功率')}</span>
          <strong className={`mt-2 block text-3xl font-semibold tabular-nums ${TONE_TEXT[windowTone]}`}>
            {windowRate === null ? '—' : `${windowRate.toFixed(1)}%`}
          </strong>
          <div className="mt-3 h-1.5 rounded-full bg-gray-800">
            <div className={`h-full rounded-full ${windowTone === 'good' ? 'bg-emerald-400' : windowTone === 'warning' ? 'bg-amber-400' : windowTone === 'critical' ? 'bg-rose-400' : 'bg-gray-600'}`} style={{ width: `${windowRate ?? 0}%` }} />
          </div>
          <span className="mt-3 block text-xs text-gray-500">
            {windowTotal > 0 ? `${t('窗口内共')} ${windowTotal.toLocaleString()} ${t('次请求')}` : t('窗口内暂无请求')}
          </span>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5" title={t('至少有 1 个启用实例的模板数')}>
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Layers className="h-4 w-4" />{t('模板')}</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{enabledTemplateList.length}</strong>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5" title={t('已启用的实例数')}>
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Server className="h-4 w-4" />{t('实例')}</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{enabledInstances}</strong>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5" title={t('网关当前对外暴露的模型数（默认模板的裸名别名不重复计）')}>
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Activity className="h-4 w-4" />{t('模型')}</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{modelCount}</strong>
        </article>
      </section>

      {/* 实时流量 */}
      <section className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <span className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">{t('实时流量')}</span>
          <h2 className="text-2xl font-bold text-gray-100" title={`${windowLabel(windowMinutes, t)} · ${t('每格')} ${blockMinutes} ${t('分钟')}${t(' · 悬停柱体查看构成')}`}>{t('以')}{blockMinutes}{t('分钟为粒度的吞吐')}</h2>
        </header>
        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <ThroughputChart blocks={blocks} blockMinutes={blockMinutes} />
        </div>
      </section>

      {/* 供应商横向对比：没有启用模板就整块不显示 */}
      {fleet.length > 0 && (
        <section className="flex flex-col gap-4">
          <header className="flex flex-col gap-1">
            <span className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">{t('供应商')}</span>
            <h2 className="text-2xl font-bold text-gray-100" title={t('同一窗口内各模板的请求量与健康状态；未记录到流量的模板排在后面。')}>{t('模板横向对比')}</h2>
          </header>
          <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
            <ul className="divide-y divide-gray-800">
              {fleet.map((row, index) => (
                <li key={row.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 py-4">
                  <span className="w-8 font-mono text-xs tabular-nums text-gray-600">{String(index + 1).padStart(2, '0')}</span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-gray-100">{row.name}</div>
                    <div className="text-xs text-gray-500">
                      {row.models}{t('模型 ·')}{row.enabledInstances}{t('实例')}</div>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="text-right">
                      <div className="text-sm font-semibold tabular-nums text-gray-100">{row.total.toLocaleString()}</div>
                      <div className="text-[11px] text-gray-500">{t('请求')}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm tabular-nums text-gray-300">{row.errorRate.toFixed(1)}%</div>
                      <div className="text-[11px] text-gray-500">{t('失败率')}</div>
                    </div>
                    <span className="inline-flex min-w-14 items-center justify-end gap-1.5 text-xs text-gray-300">
                      <span className={`h-2 w-2 rounded-full ${STATUS_DOT[row.status]}`} />
                      {t(STATUS_LABEL[row.status])}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {/* 运行概览 */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <h3 className="text-lg font-semibold text-gray-100">{t('模板与实例')}</h3>
          <ul className="mt-4 flex flex-wrap gap-6 text-xs text-gray-400">
            <li className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />{t('模板')}<b className="tabular-nums text-gray-200">{enabledTemplateList.length}</b>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5 text-emerald-400" />{t('实例')}<b className="tabular-nums text-gray-200">{enabledInstances}</b>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />{t('待处理')}<b className="tabular-nums text-gray-200">{summary?.error_count ?? 0}</b>
            </li>
          </ul>
        </div>

        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <h3 className="text-lg font-semibold text-gray-100">{t('运行配置')}</h3>
          <dl className="mt-2">
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="text-gray-400">{t('路由策略')}</dt>
              <dd className="font-semibold text-gray-200">{t(strategyLabel(cfg?.settings?.strategy))}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="flex items-center gap-2 text-gray-400"><Timer className="h-3.5 w-3.5" />{t('失败冷却')}</dt>
              <dd className="font-semibold tabular-nums text-gray-200">
                {cfg?.settings?.cooldownMs ? `${Math.round(cfg.settings.cooldownMs / 1000)} ${t('秒')}` : '—'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="flex items-center gap-2 text-gray-400"><Clock className="h-3.5 w-3.5" />{t('状态窗口')}</dt>
              <dd className="font-semibold tabular-nums text-gray-200">{blockCount} × {blockMinutes}{t('分钟')}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
              <dt className="text-gray-400">{t('监听地址')}</dt>
              <dd className="font-mono text-xs text-gray-200">
                {cfg?.settings?.bind ?? '—'}:{cfg?.settings?.port ?? '—'}
              </dd>
            </div>
          </dl>
        </div>
      </section>


    </div>
        </div>
  )
}
