import { useState, useEffect, lazy, Suspense } from 'react'
import { LayoutDashboard, Server, Settings, Activity } from 'lucide-react'
import { api } from './lib/api'

// 按需加载：用哪个页面才加载哪个，不预载全部
const Dashboard = lazy(() => import('./pages/Dashboard'))
const Providers = lazy(() => import('./pages/Providers'))
const SettingsPage = lazy(() => import('./pages/Settings'))

type Page = 'dashboard' | 'providers' | 'settings'

const NAV: Array<{ id: Page; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: '概览', icon: LayoutDashboard },
  { id: 'providers', label: '供应商', icon: Server },
  { id: 'settings', label: '设置', icon: Settings },
]

export default function App() {
  const [page, setPage] = useState<Page>('dashboard')
  const [health, setHealth] = useState<{ ok: boolean; text: string }>({ ok: false, text: '连接中...' })

  useEffect(() => {
    api.getStats().then(() => setHealth({ ok: true, text: '在线' }))
      .catch(e => setHealth({ ok: false, text: `离线: ${e.message}` }))
  }, [])

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 flex">
      <aside className="w-60 shrink-0 bg-gray-900 border-r border-gray-800 flex flex-col">
        <div className="p-5 border-b border-gray-800">
          <div className="flex items-center gap-2 text-lg font-bold">
            <Activity className="w-6 h-6 text-emerald-400" />
            myrelay
          </div>
          <div className="text-xs text-gray-500 mt-1">通用反代网关 · 每个供应商独立</div>
        </div>
        <nav className="p-3 space-y-1 flex-1">
          {NAV.map(item => {
            const Icon = item.icon
            return (
              <button key={item.id} onClick={() => setPage(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded text-sm transition ${
                  page === item.id ? 'bg-emerald-600/20 text-emerald-300' : 'text-gray-400 hover:bg-gray-800 hover:text-gray-200'
                }`}>
                <Icon className="w-4 h-4" />
                {item.label}
              </button>
            )
          })}
        </nav>
        <div className="p-4 border-t border-gray-800 text-xs">
          <div className="flex items-center gap-2">
            <span className={`w-2 h-2 rounded-full ${health.ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
            <span className={health.ok ? 'text-emerald-400' : 'text-red-400'}>{health.text}</span>
          </div>
        </div>
      </aside>
      <main className="flex-1 p-6 overflow-auto">
        <Suspense fallback={<div className="text-gray-500 text-sm p-8 text-center">加载中…</div>}>
          {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
          {page === 'providers' && <Providers />}
          {page === 'settings' && <SettingsPage />}
        </Suspense>
      </main>
    </div>
  )
}
