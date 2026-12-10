import { useApp } from '@/ThemeProvider'
import { useMemo, useState } from 'react'
import type { StatusBlock } from '@/lib/types'
import { axisMax, bucketStartLabel, windowLabel } from '@/lib/dashboard'

const TICK_COUNT = 5

interface Props {
  blocks: StatusBlock[]
  blockMinutes: number
}

/** 成功/失败堆叠柱状图。数据只来自内存计数器，不统计用量。 */
export function ThroughputChart({ blocks, blockMinutes }: Props) {
  const { t } = useApp()
  const [active, setActive] = useState<number | null>(null)

  const peakTotal = useMemo(
    () => blocks.reduce((max, b) => Math.max(max, b.success + b.failure), 0),
    [blocks],
  )
  const scaleMax = useMemo(() => axisMax(peakTotal, TICK_COUNT - 1), [peakTotal])
  const ticks = useMemo(
    () => Array.from({ length: TICK_COUNT }, (_, i) => 1 - i / (TICK_COUNT - 1)),
    [],
  )
  const totalSuccess = blocks.reduce((sum, b) => sum + b.success, 0)
  const totalFailure = blocks.reduce((sum, b) => sum + b.failure, 0)
  const total = totalSuccess + totalFailure

  if (!blocks.length) {
    return (
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 text-center">
        <p className="text-sm text-gray-300">{t('暂无流量数据')}</p>
      </div>
    )
  }

  return (
    <figure className="flex flex-col gap-4">
      <figcaption className="flex flex-wrap items-center gap-6 text-xs text-gray-400">
        <span className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" aria-hidden="true" />{t('成功')}<b className="tabular-nums text-gray-200">{totalSuccess.toLocaleString()}</b>
        </span>
        <span className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" aria-hidden="true" />{t('失败')}<b className="tabular-nums text-gray-200">{totalFailure.toLocaleString()}</b>
        </span>
        <span className="text-gray-500">{t('共')}{total.toLocaleString()}{t('次 ·')}{windowLabel(blocks.length * blockMinutes, t)}</span>
      </figcaption>

      <div className="flex gap-2 pt-6">
        <div className="relative h-52 w-10 shrink-0" aria-hidden="true">
          {ticks.map((ratio, i) => (
            <span
              key={ratio}
              className="absolute right-0 -translate-y-1/2 text-[11px] tabular-nums text-gray-500"
              style={{ top: `${(1 - ratio) * 100}%` }}
            >
              {Math.round(scaleMax * ratio)}
            </span>
          ))}
        </div>

        <div className="relative h-52 min-w-0 flex-1">
          <div className="absolute inset-0" aria-hidden="true">
            {ticks.map(ratio => (
              <span
                key={ratio}
                className="absolute inset-x-0 h-px bg-gray-800"
                style={{ top: `${(1 - ratio) * 100}%` }}
              />
            ))}
          </div>

          <div
            className="absolute inset-0 flex items-end gap-0.5"
            role="img"
            aria-label={`${windowLabel(blocks.length * blockMinutes, t)}${t('：成功 ')}${totalSuccess}${t(' 次，失败 ')}${totalFailure}${t(' 次')}`}
            onMouseLeave={() => setActive(null)}
          >
            {blocks.map((b, i) => {
              const sum = b.success + b.failure
              const successPct = (b.success / scaleMax) * 100
              const failurePct = (b.failure / scaleMax) * 100
              const label = bucketStartLabel(b.start, i, blocks.length, blockMinutes)
              const tooltip = `${label}${t(' · 成功 ')}${b.success}${t(' / 失败 ')}${b.failure}`
              return (
                <div
                  key={b.start}
                  className={`relative flex h-full flex-1 items-end ${active === i ? 'brightness-110' : ''}`}
                  title={tooltip}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => setActive(current => (current === i ? null : i))}
                >
                  {active === i && sum > 0 && (
                    <div
                      className="pointer-events-none absolute left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded border border-gray-700 bg-gray-950 px-2 py-1 text-[11px] text-gray-200 shadow-lg"
                      style={{ bottom: `${Math.min(96, ((b.success + b.failure) / scaleMax) * 100)}%` }}
                    >
                      {tooltip}
                    </div>
                  )}
                  {sum === 0 ? (
                    <span className="mx-auto h-1 w-full rounded-sm bg-gray-800" />
                  ) : (
                    <div className="flex h-full w-full max-w-6 flex-col justify-end mx-auto">
                      {b.failure > 0 && (
                        <span className="block w-full rounded-t bg-rose-400" style={{ height: `${failurePct}%` }} />
                      )}
                      {b.success > 0 && (
                        <span
                          className={`block w-full ${b.failure > 0 ? '' : 'rounded-t'} bg-emerald-400`}
                          style={{ height: `${successPct}%` }}
                        />
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div className="relative ml-12 h-4 text-[11px] text-gray-500" aria-hidden="true">
        {[0, Math.floor((blocks.length - 1) / 2), blocks.length - 1].map(index => (
          <span
            key={index}
            className="absolute -translate-x-1/2 whitespace-nowrap"
            style={{ left: `${((index + 0.5) / blocks.length) * 100}%` }}
          >
            {bucketStartLabel(blocks[index]?.start, index, blocks.length, blockMinutes)}
          </span>
        ))}
      </div>
    </figure>
  )
}