import { Activity } from 'lucide-react'
import type { Page } from './Sidebar'
import { NAV } from './Sidebar'

interface AppHeaderProps {
  active: Page
  health: { ok: boolean; text: string }
}

const TITLES: Record<Page, string> = {
  dashboard: '概览',
  providers: '供应商',
  search: '搜索供应商',
  proxies: '代理池',
  logs: '日志',
  service: '服务',
  settings: '设置',
}

/** 固定顶栏（≥md）。移动端由 Sidebar 自带的 hamburger 承担。 */
export default function AppHeader({ active, health }: AppHeaderProps) {
  const title = NAV.find(n => n.id === active)?.label ?? TITLES[active]
  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-gray-800 bg-gray-900 px-4">
      <div className="flex items-center gap-3">
        <span className="text-sm font-semibold text-gray-200">{title}</span>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className={`h-2 w-2 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
        <span className={health.ok ? 'text-emerald-400' : 'text-red-400'}>{health.text}</span>
      </div>
    </header>
  )
}
