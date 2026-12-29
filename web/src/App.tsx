import { useState, useEffect, lazy, Suspense, useCallback } from 'react'
import { api } from './lib/api'
import type { Page } from './components/Sidebar'
import Sidebar from './components/Sidebar'

const Dashboard = lazy(() => import('./pages/Dashboard'))
const Providers = lazy(() => import('./pages/Providers'))
const SearchPage = lazy(() => import('./pages/SearchPage'))
const ProxiesPage = lazy(() => import('./pages/Proxies'))
const LogsPage = lazy(() => import('./pages/Logs'))
const LoginScreen = lazy(() => import('./pages/Login'))
const SettingsPage = lazy(() => import('./pages/Settings'))
const ServicePage = lazy(() => import('./pages/Service'))

const VALID_PAGES: Page[] = ['dashboard', 'providers', 'search', 'proxies', 'logs', 'service', 'settings']

function pageFromHash(): Page {
  const raw = window.location.hash.replace(/^#\/?/, '')
  return VALID_PAGES.includes(raw as Page) ? raw as Page : 'dashboard'
}

import { ToastContainer } from '@/components/Toast'
import { useApp } from '@/ThemeProvider'

export default function App() {
  const { t } = useApp()
  const [page, setPage] = useState<Page>(pageFromHash)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar-collapsed') === '1')
  const [mobileOpen, setMobileOpen] = useState(false)
  const [health, setHealth] = useState<{ ok: boolean; text: string }>({ ok: false, text: t('连接中...') })
  const [session, setSession] = useState<{ loginEnabled: boolean; authed: boolean } | null>(null)
  const [upgHint, setUpgHint] = useState<{ commit: string; latest: string } | null>(null)

  // URL → state（前进/后退/手动改 hash）
  useEffect(() => {
    const onHash = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const authed = session?.authed ?? false
  // 登录后要重跑：mount 时还没登录，/api/* 会 401，侧栏会一直卡在「离线」
  useEffect(() => {
    if (!authed) return
    api.getStats().then(() => setHealth({ ok: true, text: t('在线') }))
      .catch(e => setHealth({ ok: false, text: `${t('离线')}: ${e.message}` }))
  }, [authed])

  useEffect(() => {
    api.getSession().then(setSession).catch(() => setSession({ loginEnabled: false, authed: true }))
  }, [])

  useEffect(() => {
    let timer: number | undefined
    const runCheck = () => api.checkUpgrade()
      .then(r => setUpgHint(r.updateAvailable ? { commit: r.commit, latest: r.latest } : null))
      .catch(() => {})
    api.getVersion().then(v => {
      if (!v.autoCheck) return
      runCheck()
      timer = window.setInterval(runCheck, 30 * 60 * 1000)
    }).catch(() => {})
    return () => { if (timer) window.clearInterval(timer) }
  }, [])

  useEffect(() => {
    const handler = () => setMobileOpen(true)
    document.addEventListener('toggle-mobile-sidebar', handler)
    return () => document.removeEventListener('toggle-mobile-sidebar', handler)
  }, [])

  const navigate = useCallback((id: Page) => {
    setPage(id)
    const next = `#/${id}`
    if (window.location.hash !== next) window.location.hash = next
  }, [])

  const toggleCollapse = useCallback(() => {
    setCollapsed(c => {
      localStorage.setItem('sidebar-collapsed', c ? '0' : '1')
      return !c
    })
  }, [])

  const doLogout = useCallback(async () => {
    try { await api.logout() } catch {}
    setSession(s => (s ? { ...s, authed: false } : s))
  }, [])

  if (session && session.loginEnabled && !session.authed) {
    return (
      <Suspense fallback={<div className="flex h-svh items-center justify-center bg-gray-950 text-sm text-gray-500">{t('加载中…')}</div>}>
        <LoginScreen onAuthed={() => setSession(s => (s ? { ...s, authed: true } : s))} />
      </Suspense>
    )
  }

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-gray-950 text-gray-100">
      {/* 移动端顶栏 */}
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-gray-800 bg-gray-900 px-4 md:hidden">
        <button onClick={() => setMobileOpen(true)} className="text-gray-400 hover:text-gray-200">
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <span className="text-sm font-semibold text-gray-200">myrelay</span>
        <span className={`ml-auto h-2 w-2 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
      </div>

      <div className="flex min-h-0 flex-1">
        <Sidebar
          active={page}
          onSelect={navigate}
          collapsed={collapsed}
          onToggleCollapse={toggleCollapse}
          mobileOpen={mobileOpen}
          onMobileClose={() => setMobileOpen(false)}
          health={health}
          loginEnabled={session?.loginEnabled ?? false}
          onLogout={doLogout}
          upgHint={upgHint}
        />

        <main className="min-h-0 min-w-0 flex-1 overflow-hidden p-4 md:p-6">
          <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-gray-500">{t('加载中…')}</div>}>
            {page === 'dashboard' && <Dashboard onNavigate={navigate} />}
            {page === 'providers' && <Providers />}
            {page === 'search' && <SearchPage />}
            {page === 'proxies' && <ProxiesPage />}
            {page === 'logs' && <LogsPage />}
            {page === 'service' && <ServicePage />}
            {page === 'settings' && <SettingsPage />}
          </Suspense>
        </main>
      </div>
      <ToastContainer />
    </div>
  )
}
