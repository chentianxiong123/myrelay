import { useEffect, useMemo, useState } from 'react'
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
  const [summary, setSummary] = useState<StatsSummary | null>(null)
  const [providers, setProviders] = useState<ProviderStat[]>([])
  const [blocksResp, setBlocksResp] = useState<StatusBlocksResponse | null>(null)
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [error, setError] = useState('')

  const load = () => Promise.all([
    api.getStats(),
    api.getProviderStats(),
    api.getBlocks(),
    api.getConfig(),
  ]).then(([s, p, b, c]) => {
    setSummary(s)
    setProviders(p)
    setBlocksResp(b)
    setCfg(c)
    setError('')
  }).catch(e => setError(`加载失败：${e.message}`))

  useEffect(() => {
    load()
    const timer = setInterval(load, 5000)
    return () => clearInterval(timer)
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
  const enabledInstances = instanceList.filter(i => i.enabled !== false).length
  const disabledInstances = instanceList.length - enabledInstances
  const modelCount = cfg?.models?.length ?? 0
  const enabledTemplateList = useMemo(() => {
    const active = new Set(instanceList.filter(i => i.enabled !== false).map(i => i.template))
    return templateList.filter(t => active.has(t.name))
  }, [templateList, instanceList])

  const connected = !error && summary !== null && cfg !== null
  const verdict = verdictFor({ connected, total: windowTotal, successRate: windowRate })
  const live = connected && windowTotal > 0

  const fleet = useMemo<FleetRow[]>(() => {
    const byName = new Map(providers.map(p => [p.name, p]))
    return enabledTemplateList.map(t => {
      const stat = byName.get(t.name)
      const insts = instanceList.filter(i => i.template === t.name)
      const total = stat?.total_requests ?? 0
      const errors = stat?.errors ?? 0
      const errorRate = stat?.error_rate ?? 0
      const status: ProviderStatus = stat ? stat.status : total > 0 ? 'healthy' : 'idle'
      return {
        id: t.name,
        name: t.name,
        models: t.models?.length ?? 0,
        instances: insts.length,
        enabledInstances: insts.filter(i => i.enabled !== false).length,
        total,
        errors,
        errorRate,
        status,
      }
    }).sort((a, b) => b.total - a.total || b.instances - a.instances || a.name.localeCompare(b.name))
  }, [enabledTemplateList, instanceList, providers])

  const go = (page: 'providers' | 'settings') => onNavigate?.(page)

  return (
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
            {verdict.label}
            <span className="ml-1">。</span>
          </h1>
          <p className="font-mono text-xs tabular-nums text-gray-400">
            {connected ? '在线' : '离线'} · 累计 {summary ? formatHeadline(summary.total_requests) : '0'} 次请求
            {summary ? ` · 成功率 ${summary.success_rate.toFixed(1)}%` : ''}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button onClick={() => go('providers')} className="rounded-full bg-gray-100 px-5 py-2 text-sm font-semibold text-gray-900 transition hover:bg-white">
              管理供应商
            </button>
            <button onClick={() => go('settings')} className="rounded-full px-2 py-2 text-sm font-semibold text-gray-300 transition hover:bg-gray-800">
              状态窗口设置 <span aria-hidden="true">→</span>
            </button>
            <button onClick={load} className="inline-flex items-center gap-2 rounded-full border border-gray-700 px-3 py-2 text-sm text-gray-300 hover:bg-gray-800">
              <RefreshCw className="h-4 w-4" />刷新
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-gray-800 bg-gray-950/70 p-6 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-widest text-gray-500">窗口请求</span>
            {live && (
              <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold tracking-widest text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />实时
              </span>
            )}
          </div>
          <strong className="mt-2 block text-[clamp(42px,5.6vw,62px)] font-semibold leading-none tabular-nums text-gray-100">
            {connected ? formatHeadline(windowTotal) : '0'}
          </strong>
          <span className="mt-2 block font-mono text-xs text-gray-400">
            {windowLabel(windowMinutes)} · 每格 {blockMinutes} 分钟
          </span>
          <div className="mt-3 flex h-1.5 gap-0.5" aria-hidden="true">
            <span className="block rounded-sm bg-emerald-400" style={{ width: ratioWidth(windowSuccess, windowTotal) }} />
            <span className="block rounded-sm bg-rose-400" style={{ width: ratioWidth(windowFailure, windowTotal) }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-4 border-t border-gray-800 pt-3 text-xs text-gray-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-emerald-400" />成功
              <b className="tabular-nums text-gray-200">{windowSuccess.toLocaleString()}</b>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-rose-400" />失败
              <b className="tabular-nums text-gray-200">{windowFailure.toLocaleString()}</b>
            </span>
          </div>
        </div>
      </section>

      {/* 核心指标 */}
      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="核心指标">
        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5">
          <span className="text-xs font-semibold text-gray-400">成功率</span>
          <strong className={`mt-2 block text-3xl font-semibold tabular-nums ${TONE_TEXT[windowTone]}`}>
            {windowRate === null ? '—' : `${windowRate.toFixed(1)}%`}
          </strong>
          <div className="mt-3 h-1.5 rounded-full bg-gray-800">
            <div className={`h-full rounded-full ${windowTone === 'good' ? 'bg-emerald-400' : windowTone === 'warning' ? 'bg-amber-400' : windowTone === 'critical' ? 'bg-rose-400' : 'bg-gray-600'}`} style={{ width: `${windowRate ?? 0}%` }} />
          </div>
          <span className="mt-3 block text-xs text-gray-500">
            {windowTotal > 0 ? `窗口内共 ${windowTotal.toLocaleString()} 次请求` : '窗口内暂无请求'}
          </span>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5">
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Layers className="h-4 w-4" />模板</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{enabledTemplateList.length}</strong>
          <span className="mt-3 block text-xs text-gray-500">仅显示已启用模板</span>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5">
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Server className="h-4 w-4" />实例</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{enabledInstances}</strong>
          <span className="mt-3 block text-xs text-gray-500">{disabledInstances} 个停用实例不计入</span>
        </article>

        <article className="rounded-xl border border-gray-800 bg-gray-900 p-5">
          <span className="flex items-center gap-2 text-xs font-semibold text-gray-400"><Activity className="h-4 w-4" />模型</span>
          <strong className="mt-2 block text-3xl font-semibold tabular-nums text-gray-100">{modelCount}</strong>
          <span className="mt-3 block text-xs text-gray-500">网关当前对外暴露</span>
        </article>
      </section>

      {/* 实时流量 */}
      <section className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <span className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">实时流量</span>
          <h2 className="text-2xl font-bold text-gray-100">以 {blockMinutes} 分钟为粒度的吞吐</h2>
          <p className="max-w-2xl text-sm text-gray-400">
            {windowLabel(windowMinutes)}的成功与失败次数，每格 {blockMinutes} 分钟。悬停任一柱可查看精确构成。
          </p>
        </header>
        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <ThroughputChart blocks={blocks} blockMinutes={blockMinutes} />
        </div>
      </section>

      {/* 供应商横向对比 */}
      <section className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          <span className="text-[11px] font-bold uppercase tracking-widest text-emerald-400">供应商</span>
          <h2 className="text-2xl font-bold text-gray-100">模板横向对比</h2>
          <p className="max-w-2xl text-sm text-gray-400">同一窗口内各模板的请求量与健康状态；未记录到流量的模板排在后面。</p>
        </header>
        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          {!fleet.length ? (
            <p className="py-6 text-center text-sm text-gray-500">还没有模板，去供应商页添加。</p>
          ) : (
            <ul className="divide-y divide-gray-800">
              {fleet.map((row, index) => (
                <li key={row.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 py-4">
                  <span className="w-8 font-mono text-xs tabular-nums text-gray-600">{String(index + 1).padStart(2, '0')}</span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-gray-100">{row.name}</div>
                    <div className="text-xs text-gray-500">
                      {row.models} 模型 · {row.enabledInstances}/{row.instances} 实例启用
                    </div>
                  </div>
                  <div className="flex items-center gap-6">
                    <div className="text-right">
                      <div className="text-sm font-semibold tabular-nums text-gray-100">{row.total.toLocaleString()}</div>
                      <div className="text-[11px] text-gray-500">请求</div>
                    </div>
                    <div className="text-right">
                      <div className="text-sm tabular-nums text-gray-300">{row.errorRate.toFixed(1)}%</div>
                      <div className="text-[11px] text-gray-500">失败率</div>
                    </div>
                    <span className="inline-flex min-w-14 items-center justify-end gap-1.5 text-xs text-gray-300">
                      <span className={`h-2 w-2 rounded-full ${STATUS_DOT[row.status]}`} />
                      {STATUS_LABEL[row.status]}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* 运行概览 */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <h3 className="text-lg font-semibold text-gray-100">模板与实例</h3>
          <div className="mt-4 flex h-2.5 gap-0.5" aria-hidden="true">
            <span className="block rounded-sm bg-emerald-400" style={{ width: ratioWidth(enabledInstances, instanceList.length || 1) }} />
            <span className="block rounded-sm bg-gray-600" style={{ width: ratioWidth(disabledInstances, instanceList.length || 1) }} />
          </div>
          <ul className="mt-4 flex flex-wrap gap-4 text-xs text-gray-400">
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-emerald-400" />启用
              <b className="tabular-nums text-gray-200">{enabledInstances}</b>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-gray-600" />停用
              <b className="tabular-nums text-gray-200">{disabledInstances}</b>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />模板
              <b className="tabular-nums text-gray-200">{enabledTemplateList.length}</b>
            </li>
            <li className="inline-flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />待处理
              <b className="tabular-nums text-gray-200">{summary?.error_count ?? 0}</b>
            </li>
          </ul>
          <p className="mt-4 text-xs text-gray-500">失败累计另存 logs/errors.log；面板计数重启不清零。</p>
        </div>

        <div className="rounded-2xl border border-gray-800 bg-gray-900 p-5 sm:p-6">
          <h3 className="text-lg font-semibold text-gray-100">运行配置</h3>
          <dl className="mt-2">
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="text-gray-400">路由策略</dt>
              <dd className="font-semibold text-gray-200">{strategyLabel(cfg?.settings?.strategy)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="flex items-center gap-2 text-gray-400"><Timer className="h-3.5 w-3.5" />失败冷却</dt>
              <dd className="font-semibold tabular-nums text-gray-200">
                {cfg?.settings?.cooldownMs ? `${Math.round(cfg.settings.cooldownMs / 1000)} 秒` : '—'}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 border-b border-gray-800 py-2.5 text-sm">
              <dt className="flex items-center gap-2 text-gray-400"><Clock className="h-3.5 w-3.5" />状态窗口</dt>
              <dd className="font-semibold tabular-nums text-gray-200">{blockCount} × {blockMinutes} 分钟</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 py-2.5 text-sm">
              <dt className="text-gray-400">监听地址</dt>
              <dd className="font-mono text-xs text-gray-200">
                {cfg?.settings?.bind ?? '—'}:{cfg?.settings?.port ?? '—'}
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <p className="text-xs text-gray-600">
        计数只记录成功/失败次数，不统计 token 或用量；状态窗口在设置页可改，改时间粒度会立即重置时间轴。
      </p>
    </div>
  )
}