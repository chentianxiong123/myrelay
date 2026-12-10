import { Activity, LayoutDashboard, Server, Settings, Layers, FileText, LogOut, Globe, ChevronLeft, ChevronRight, Menu, Moon, Sun, Languages, X } from 'lucide-react'

import { useApp } from '@/ThemeProvider'
export type Page = 'dashboard' | 'providers' | 'search' | 'proxies' | 'logs' | 'service' | 'settings'

export const NAV: Array<{ id: Page; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: '概览', icon: LayoutDashboard },
  { id: 'providers', label: '供应商', icon: Server },
  { id: 'search', label: '搜索供应商', icon: Globe },
  { id: 'proxies', label: '代理池', icon: Layers },
  { id: 'logs', label: '日志', icon: FileText },
  { id: 'service', label: '服务', icon: Activity },
  { id: 'settings', label: '设置', icon: Settings },
]

interface SidebarProps {
  active: Page
  onSelect: (id: Page) => void
  collapsed: boolean
  onToggleCollapse: () => void
  mobileOpen: boolean
  onMobileClose: () => void
  health: { ok: boolean; text: string }
  loginEnabled: boolean
  onLogout: () => void
  upgHint: { commit: string; latest: string } | null
}

export default function Sidebar({
  active, onSelect, collapsed, onToggleCollapse,
  mobileOpen, onMobileClose, health, loginEnabled, onLogout, upgHint,
}: SidebarProps) {
  const { t } = useApp()
  const { theme, setTheme, lang, setLang } = useApp()
  return (
    <>
      {/* 移动端遮罩 */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-black/60 md:hidden" onClick={onMobileClose} />
      )}
      {/* 侧栏 */}
      <aside className={`fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-gray-800 bg-gray-900 transition-transform duration-200 md:static md:translate-x-0 ${
        mobileOpen ? 'translate-x-0' : '-translate-x-full'
      } ${collapsed ? 'md:w-14' : 'md:w-56'}`}>
        {/* Logo + 移动端关闭按钮 */}
        <div className="flex items-center justify-between border-b border-gray-800 px-4 py-3">
          <div className="flex items-center gap-2 text-lg font-bold text-gray-100">
            <Activity className="h-5 w-5 text-emerald-400" />
            {!collapsed && <span>myrelay</span>}
          </div>
          <div className="flex items-center gap-1">
            <button onClick={onToggleCollapse} className="hidden rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300 md:block" title={collapsed ? t('展开') : t('折叠')}>
              {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
            <button onClick={onMobileClose} className="text-gray-400 hover:text-gray-200 md:hidden">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* 导航 */}
        <nav className="flex-1 space-y-1 overflow-y-auto p-2">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => { onSelect(id); onMobileClose() }}
              title={collapsed ? t(label) : undefined}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition ${
                active === id
                  ? 'bg-emerald-600/20 text-emerald-300'
                  : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
              } ${collapsed ? 'justify-center' : ''}`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span>{t(label)}</span>}
            </button>
          ))}
        </nav>

        {/* 底部：健康状态 + 升级提示 + 折叠按钮 */}
        <div className="border-t border-gray-800 p-3">
          <div className={`flex items-center gap-2 text-xs ${collapsed ? 'justify-center' : ''}`}>
            <span className={`h-2 w-2 shrink-0 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
            {!collapsed && <span className={health.ok ? 'text-emerald-400' : 'text-red-400'}>{health.text}</span>}
          </div>
          {!collapsed && upgHint && (
            <div className="mt-2 rounded bg-amber-500/10 px-2 py-1 text-xs text-amber-400">{t('↑ 有新版本')}</div>
          )}
          {!collapsed && (
            <div className="mt-2 flex items-center gap-1">
              <button
                onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
                className="flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-800 hover:text-gray-300"
              >
                {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                {theme === 'dark' ? t('浅色') : t('深色')}
              </button>
              <button
                onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
                className="flex items-center gap-1 rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-800 hover:text-gray-300"
              >
                <Languages className="h-3.5 w-3.5" />
                {lang === 'zh' ? 'EN' : t('中文')}
              </button>
            </div>
          )}
          {!collapsed && loginEnabled && (
            <button onClick={onLogout} className="mt-2 flex w-full items-center gap-1 text-xs text-gray-500 hover:text-gray-300">
              <LogOut className="h-3.5 w-3.5" />{t('退出')}</button>
          )}

        </div>
      </aside>

      {/* 移动端汉堡按钮 */}
      <button
        onClick={() => document.dispatchEvent(new CustomEvent('toggle-mobile-sidebar'))}
        className="fixed left-3 top-3 z-30 rounded-lg bg-gray-900 p-2 text-gray-300 shadow-lg md:hidden"
      >
        <Menu className="h-5 w-5" />
      </button>
    </>
  )
}
