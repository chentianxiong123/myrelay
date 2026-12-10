import { useApp } from '@/ThemeProvider'
import { useState } from 'react'
import { api } from '@/lib/api'

/**
 * 成长中心 —— 签到 / 积分 / 额度 / 任务领奖。
 *
 * 模板在 config.json 里用 `templates.<name>.actions` 声明可用动作，
 * 这里按声明渲染按钮 → 调 /api/provider/action（后端 providerActions 同名实现）。
 * 每个动作的参数（params）按需弹一个小输入框。
 *
 * 「查询类」动作返回状态卡片；「领取类」（mutating）动作成功后刷新一次查询。
 */

export interface TemplateAction {
  name: string
  label: string
  group?: string
  mutating?: boolean
  params?: { key: string; label: string; placeholder?: string }[]
}

export interface GrowthActionDecl extends TemplateAction {}

const GROUP_ORDER = ['签到', '积分', '任务', '账号', '其他']

export default function GrowthCenter({
  templateType,
  instanceId,
  actions,
  onDone,
}: {
  templateType: string
  instanceId: string
  actions: TemplateAction[]
  onDone?: () => void
}) {
  const { t } = useApp()
  const [busy, setBusy] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, any>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [paramFor, setParamFor] = useState<{ action: TemplateAction; values: Record<string, string> } | null>(null)

  if (!actions.length) return null

  async function run(action: TemplateAction, extra: Record<string, any> = {}) {
    setBusy(action.name)
    setErrors(e => ({ ...e, [action.name]: '' }))
    try {
      const r = await api.providerAction(templateType, action.name, { instanceId, ...extra })
      if (!r.ok) {
        setErrors(e => ({ ...e, [action.name]: r.error ?? '动作失败' }))
        return
      }
      setResults(r => ({ ...r, [action.name]: r.result }))
      onDone?.()
    } catch (e) {
      setErrors(e => ({ ...e, [action.name]: String(e).slice(0, 160) }))
    } finally {
      setBusy(null)
      setParamFor(null)
    }
  }

  function onClick(action: TemplateAction) {
    if (action.params?.length) {
      setParamFor({ action, values: Object.fromEntries(action.params.map(p => [p.key, ''])) })
      return
    }
    void run(action)
  }

  const groups = new Map<string, TemplateAction[]>()
  for (const a of actions) {
    const g = a.group ?? '其他'
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g)!.push(a)
  }
  const ordered = [...groups.entries()].sort(
    (x, y) => (GROUP_ORDER.indexOf(x[0]) + 99) % 99 - ((GROUP_ORDER.indexOf(y[0]) + 99) % 99),
  )

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900/40 p-3">
      <div className="mb-2 text-xs font-semibold text-gray-300">{t('成长中心（签到 / 积分 / 额度）')}</div>

      {ordered.map(([group, list]) => (
        <div key={group} className="mb-2 last:mb-0">
          <div className="mb-1 text-[11px] text-gray-500">{group}</div>
          <div className="flex flex-wrap gap-1.5">
            {list.map(a => (
              <button
                key={a.name}
                type="button"
                disabled={busy !== null}
                onClick={() => onClick(a)}
                className={
                  a.mutating
                    ? 'rounded bg-amber-700 px-2 py-1 text-xs text-white hover:bg-amber-600 disabled:opacity-50'
                    : 'rounded bg-emerald-700 px-2 py-1 text-xs text-white hover:bg-emerald-600 disabled:opacity-50'
                }
                title={a.mutating ? t('写操作：会真实领取奖励') : t('查询')}
              >
                {busy === a.name ? t('处理中…') : a.label}
              </button>
            ))}
          </div>
          {list.map(a =>
            errors[a.name] ? (
              <div key={`e-${a.name}`} className="mt-1 break-all rounded bg-red-950/60 px-2 py-1 text-[11px] text-red-300">
                {a.label}：{errors[a.name]}
              </div>
            ) : results[a.name] ? (
              <ResultBox key={`r-${a.name}`} label={a.label} value={results[a.name]} />
            ) : null,
          )}
        </div>
      ))}

      {paramFor && (
        <div className="mt-3 rounded border border-gray-700 bg-gray-800 p-2">
          <div className="mb-1 text-xs text-gray-300">{paramFor.action.label}{t('— 参数')}</div>
          {paramFor.action.params!.map(p => (
            <input
              key={p.key}
              value={paramFor.values[p.key] ?? ''}
              onChange={e =>
                setParamFor({ ...paramFor, values: { ...paramFor.values, [p.key]: e.target.value } })
              }
              placeholder={p.placeholder ?? p.label}
              className="mb-1 w-full rounded border border-gray-700 bg-gray-900 px-2 py-1 text-xs"
            />
          ))}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void run(paramFor.action, paramFor.values)}
              className="rounded bg-emerald-700 px-2 py-1 text-xs text-white hover:bg-emerald-600 disabled:opacity-50"
            >{t('执行')}</button>
            <button
              type="button"
              onClick={() => setParamFor(null)}
              className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-200 hover:bg-gray-600"
            >{t('取消')}</button>
          </div>
        </div>
      )}
    </div>
  )
}

/** 结果展示：优先挑「人话字段」，其余折叠成 JSON */
function ResultBox({ label, value }: { label: string; value: any }) {
  const { t } = useApp()
  const summary = summarize(value)
  return (
    <div className="mt-1 rounded bg-gray-950/60 px-2 py-1 text-[11px] text-gray-300">
      <span className="text-gray-500">{label}：</span>
      {summary ? <span className="ml-1 text-emerald-300">{summary}</span> : null}
      <details className="mt-1">
        <summary className="cursor-pointer text-gray-500 hover:text-gray-400">{t('原始数据')}</summary>
        <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-[10px] text-gray-400">
          {JSON.stringify(value, null, 2)}
        </pre>
      </details>
    </div>
  )
}

function summarize(v: any): string {
  if (v == null) return ''
  if (typeof v !== 'object') return String(v)
  const parts: string[] = []
  const pick = (k: string, label: string) => {
    if (v[k] !== undefined && v[k] !== null && v[k] !== '') parts.push(`${label}=${v[k]}`)
  }
  // 通用顶层字段
  pick('checked_in', '已签到')
  pick('credits', '积分')
  pick('extra_credits', '额外积分')
  pick('already', '重复领取')
  pick('message', '消息')
  pick('count', '数量')
  // 嵌套：checkin / entitlement / resource / streak / tasks
  for (const key of ['checkin', 'entitlement', 'resource', 'streak', 'pay_status', 'tasks', 'lottery_chances']) {
    const sub = v[key]
    if (sub && typeof sub === 'object') {
      if (sub.error) parts.push(`${key}: ${sub.error}`)
      else if (sub.ok === false) parts.push(`${key}: ${sub.error ?? '失败'}`)
      else if (sub.data && typeof sub.data === 'object') {
        const d = sub.data
        const bits: string[] = []
        for (const [dk, dl] of [
          ['remain', '剩余'],
          ['balance', '余额'],
          ['credit', '积分'],
          ['total', '总额'],
          ['streak_days', '连签'],
          ['today_credit', '今日'],
          ['chances', '抽奖次数'],
        ]) {
          const val = (d as any)[dk] ?? (d as any)?.data?.[dk]
          if (val !== undefined && val !== null && val !== '') bits.push(`${dl}=${val}`)
        }
        if (bits.length) parts.push(`${key}: ${bits.join(' ')}`)
      }
    }
  }
  if (v.tasks && Array.isArray(v.tasks)) parts.push(`任务=${v.tasks.length} 个`)
  if (v.count !== undefined) parts.push(`任务=${v.count} 个`)
  return parts.join('，')
}
