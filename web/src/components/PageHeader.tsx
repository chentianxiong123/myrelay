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
    <div className="flex items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Icon className="w-6 h-6 text-emerald-400" />
          {title}
          {hint && <InfoHint text={hint} />}
        </h1>
        {subtitle && <p className="text-sm text-gray-400 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}