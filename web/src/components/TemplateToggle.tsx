import { useApp } from '@/ThemeProvider'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'

/**
 * 模板（供应商）整体开关：启停该模板下的**所有**实例。
 *
 * 后端 POST /api/provider/toggle 写 config.json 并热生效（不重启进程）。
 * 语义要说清楚：开启 = 把该模板下每个实例都置 enabled=true，
 * 包括此前被单独停用的实例；关闭 = 全部置 false。
 */
export default function TemplateToggle({ template, total, enabled, onDone, disabled }: {
  template: string
  /** 该模板下的实例总数 */
  total: number
  /** 当前已启用的实例数 */
  enabled: number
  onDone?: (msg: string) => void
  disabled?: boolean
}) {
  const { t } = useApp()
  const [pending, setPending] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const on = pending ?? enabled > 0
  const canUse = !disabled && !busy && total > 0

  const run = async () => {
    if (!canUse) return
    const next = !on
    setPending(next)
    setBusy(true)
    try {
      const r = await api.toggleProvider(template, next)
      onDone?.(`${template} 已${next ? t('启用') : t('停用')}（${r.instances} ${t('个实例')}，${r.note}）`)
      // 父级 load() 后 enabled 会更新，这里把乐观值交还给真实数据
      setPending(null)
    } catch (e: any) {
      onDone?.(`${template} 开关失败，已回滚：${e.message}`)
      setPending(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${template} ${on ? t('整体已启用') : t('整体已停用')}`}
      onClick={run}
      disabled={!canUse}
      title={total > 0
        ? t('启停该供应商下所有实例（写 config.json 并立即生效）；启用会一并启用此前单独停用的实例')
        : t('这个模板还没有实例')}
      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition disabled:opacity-50 ${
        on
          ? 'border-emerald-700/60 bg-emerald-900/30 text-emerald-300 hover:bg-emerald-900/50'
          : 'border-gray-700 bg-gray-800 text-gray-400 hover:bg-gray-700'
      }`}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : (
        <span className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-gray-600'}`}>
          <span className={`inline-block h-3 w-3 rounded-full bg-white transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
        </span>
      )}
      <span className="whitespace-nowrap">{on ? t('整体已启用') : t('整体已停用')}</span>
      <span className="text-xs tabular-nums text-gray-500">{enabled}/{total}</span>
    </button>
  )
}
