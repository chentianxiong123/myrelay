import { useEffect, useState } from 'react'
import { Activity, CheckCircle, XCircle, Percent, Route } from 'lucide-react'
import { api } from '@/lib/api'
import type { StatsSummary, RouteStat } from '@/lib/types'

function StatCard({ icon: Icon, label, value, color }: {
  icon: typeof Activity; label: string; value: string; color: string
}) {
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-lg p-4">
      <div className="flex items-center gap-2 text-sm text-gray-400">
        <Icon className={`w-4 h-4 ${color}`} /> {label}
      </div>
      <div className="text-2xl font-bold mt-2">{value}</div>
    </div>
  )
}

export default function Dashboard() {
  const [stats, setStats] = useState<StatsSummary | null>(null)
  const [routes, setRoutes] = useState<RouteStat[]>([])
  const [error, setError] = useState('')

  const load = () => {
    Promise.all([api.getStats(), api.getRouteStats()])
      .then(([s, r]) => { setStats(s); setRoutes(r); setError('') })
      .catch(e => setError(e.message))
  }
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">概览</h1>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">刷新</button>
      </div>
      {error && <div className="mb-4 p-3 bg-red-900/30 text-red-300 rounded text-sm">加载失败：{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard icon={Activity} label="总请求" value={String(stats?.total_requests ?? 0)} color="text-blue-400" />
        <StatCard icon={CheckCircle} label="成功" value={String(stats?.success_count ?? 0)} color="text-emerald-400" />
        <StatCard icon={XCircle} label="失败" value={String(stats?.error_count ?? 0)} color="text-red-400" />
        <StatCard icon={Percent} label="成功率" value={`${stats?.success_rate ?? 0}%`} color="text-emerald-400" />
      </div>

      <div className="mt-6 bg-gray-900 border border-gray-800 rounded-lg p-4">
        <h2 className="text-sm font-semibold text-gray-300 mb-4 flex items-center gap-2"><Route className="w-4 h-4" /> 按路由</h2>
        <table className="w-full text-sm">
          <thead className="text-gray-500 text-xs">
            <tr><th className="text-left py-2">路由</th><th className="text-right">请求</th><th className="text-right">成功</th><th className="text-right">失败</th></tr>
          </thead>
          <tbody>
            {routes.map(r => (
              <tr key={r.route} className="border-t border-gray-800">
                <td className="py-2 text-emerald-300">{r.route}</td>
                <td className="text-right">{r.requests}</td>
                <td className="text-right text-emerald-400">{r.success}</td>
                <td className="text-right text-red-400">{r.errors}</td>
              </tr>
            ))}
            {!routes.length && <tr><td colSpan={4} className="text-center text-gray-500 py-4">暂无数据，发几个请求后再看</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-600">仅内存统计成功/失败次数，进程重启清零；不记录 token 用量。</p>
    </div>
  )
}
