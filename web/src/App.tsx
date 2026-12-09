import { useState, useEffect, lazy, Suspense, useCallback } from 'react'
import { LayoutDashboard, Server, Settings, Activity, Layers, FileText, LogOut, Globe } from 'lucide-react'
import { api } from './lib/api'

// 按需加载：用哪个页面才加载哪个，不预载全部
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Providers = lazy(() => import('./pages/Providers'))
const SearchPage = lazy(() => import('./pages/SearchPage'))
const ProxiesPage = lazy(() => import('./pages/Proxies'))
const LogsPage = lazy(() => import('./pages/Logs'))
const LoginScreen = lazy(() => import('./pages/Login'))
const SettingsPage = lazy(() => import('./pages/Settings'))
const ServicePage = lazy(() => import('./pages/Service'))

type Page = 'dashboard' | 'providers' | 'search' | 'proxies' | 'logs' | 'service' | 'settings'

const NAV: Array<{ id: Page; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: '概览', icon: LayoutDashboard },
  { id: 'providers', label: '供应商', icon: Server },
  { id: 'search', label: '搜索供应商', icon: Globe },
  { id: 'proxies', label: '代理池', icon: Layers },
  { id: 'logs', label: '日志', icon: FileText },
  { id: 'service', label: '服务', icon: Server },
  { id: 'settings', label: '设置', icon: Settings },
]

export default function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [health, setHealth] = useState<{ ok: boolean; text: string }>({ ok: false, text: '连接中...' })
  const [session, setSession] = useState<{ loginEnabled: boolean; authed: boolean } | null>(null)
  // 自动检测升级：开关开启时定时比对 GitHub main，只在侧栏提示，从不自动升级
  const [upgHint, setUpgHint] = useState<{ commit: string; latest: string } | null>(null)

  useEffect(() => {
    api.getStats().then(() => setHealth({ ok: true, text: '在线' }))
      .catch(e => setHealth({ ok: false, text: `离线: ${e.message}` }))
  }, [])

  // 面板登录状态：开启登录且未认证时显示登录页
  useEffect(() => {
    api.getSession().then(setSession).catch(() => setSession({ loginEnabled: false, authed: true }))
  }, [])

  // 自动检测升级（只检测提示）
  useEffect(() => {
    let timer: number | undefined
    const runCheck = () => api.checkUpgrade()
      .then(r => setUpgHint(r.updateAvailable ? { commit: r.commit, latest: r.latest } : null))
      .catch(() => { /* 检测失败不打扰 */ })
    api.getVersion().then(v => {
      if (!v.autoCheck) return
      runCheck()
      timer = window.setInterval(runCheck, 30 * 60 * 1000) // 30 分钟一次
    }).catch(() => { /* ignore */ })
    return () => { if (timer) window.clearInterval(timer) }
  }, [])

  const doLogout = useCallback(async () => {
    try { await api.logout() } catch { /* ignore */ }
    setSession(s => (s ? { ...s, authed: false } : s))
  }, [])

  if (session && session.loginEnabled && !session.authed) {
    return (
      <Suspense fallback={<div className="flex min-h-screen items-center justify-center bg-gray-950 text-sm text-gray-500">加载中…</div>}>
        <LoginScreen onAuthed={() => setSession(s => (s ? { ...s, authed: true } : s))} />
      </Suspense>
    )
  }

  return (
    <div className="flex min-h-screen flex-col bg-gray-950 text-gray-100 md:flex-row">
      <aside className="flex shrink-0 flex-col border-b border-gray-800 bg-gray-900 md:w-60 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between border-b border-gray-800 px-4 py-3 md:block md:p-5">
          <div>
            <div className="flex items-center gap-2 text-lg font-bold">
              <Activity className="h-6 w-6 text-emerald-400" />
              myrelay
            </div>
            <div className="mt-1 hidden text-xs text-gray-500 md:block">通用反代网关</div>
          </div>
          <div className="flex items-center gap-2 text-xs md:hidden">
            <span className={`h-2 w-2 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
            <span className={health.ok ? 'text-emerald-400' : 'text-red-400'}>{health.text}</span>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto p-2 md:flex-1 md:flex-col md:space-y-1 md:p-3">
          {NAV.map(item => {
            const Icon = item.icon
            return (
              <button key={item.id} onClick={() => setPage(item.id)}
                className={`flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded px-3 py-2 text-sm transition md:flex-none md:justify-start ${
                  page === item.id ? 'bg-emerald-600/20 text-emerald-300' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
                }`}>
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            )
          })}
        </nav>
        <div className="hidden border-t border-gray-800 p-4 text-xs md:block">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
            <span className={health.ok ? 'text-emerald-400' : 'text-red-400'}>{health.text}</span>
            {session?.loginEnabled && (
              <button onClick={doLogout} className="ml-auto flex items-center gap-1 text-gray-500 hover:text-gray-300" title="退出登录">
                <LogOut className="w-3.5 h-3.5" />退出
              </button>
            )}
          </div>
          {upgHint && (
            <div className="mt-2 rounded bg-amber-500/10 px-2 py-1 text-amber-400" title="检测到 GitHub main 有新提交（仅提示，不会自动升级）">
              ↑ 有新版本 {upgHint.commit} → {upgHint.latest}
            </div>
          )}
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto p-4 md:p-6">
        <Suspense fallback={<div className="p-8 text-center text-sm text-gray-500">加载中…</div>}>
          {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
          {page === 'providers' && <Providers />}
          {page === 'search' && <SearchPage />}
          {page === 'proxies' && <ProxiesPage />}
          {page === 'logs' && <LogsPage />}
          {page === 'service' && <ServicePage />}
          {page === 'settings' && <SettingsPage />}
        </Suspense>
      </main>
    </div>
  )
}
