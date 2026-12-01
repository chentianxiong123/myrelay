import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

/**
 * 统一的页面头部：左侧 [图标 + 标题 + 副标题]，右侧操作区。
 * 所有页面都用它，保证标题层级、间距、字号一致。
 */
export function PageHeader({
  icon: Icon,
  title,
  subtitle,
  actions,
}: {
  icon: LucideIcon
  title: string
  subtitle?: string
  actions?: ReactNode
}) {
  return (
    <div className="flex items-start justify-between gap-4 mb-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Icon className="w-6 h-6 text-emerald-400" />
          {title}
        </h1>
        {subtitle && <p className="text-sm text-gray-400 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}
