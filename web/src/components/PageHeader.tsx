import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import InfoHint from '@/components/ui/InfoHint'

/**
 * 统一的页面头部：左侧 [图标 + 标题 + 副标题]，右侧操作区。
 * 副标题/说明尽量短；长说明用 hint 走悬浮提示，不占界面空间。
 */
export function PageHeader({
  icon: Icon,
  title,
  subtitle,
  hint,
  actions,
}: {
  icon: LucideIcon
  title: string
  subtitle?: ReactNode
  hint?: string
  actions?: ReactNode
}) {
  return (
    <div className="mb-5 flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Icon className="h-6 w-6 shrink-0 text-emerald-400" />
          <span className="truncate">{title}</span>
          {hint && <InfoHint text={hint} />}
        </h1>
        {subtitle && <p className="mt-1 truncate text-sm text-gray-400" title={typeof subtitle === 'string' ? subtitle : undefined}>{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}