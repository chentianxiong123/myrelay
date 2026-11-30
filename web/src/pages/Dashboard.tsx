import { useEffect, useState } from 'react'
import { Activity, CheckCircle, XCircle, Timer, Coins, Database } from 'lucide-react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { api } from '@/lib/api'
import type { StatsSummary, ProviderStat, TrendPoint } from '@/lib/types'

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
  const [providers, setProviders] = useState<ProviderStat[]>([])
  const [trend, setTrend] = useState<TrendPoint[]>([])
  const [error, setError] = useState('')

  const load = () => {
    Promise.all([api.getStats(), api.getProviderStats(), api.getTrend()])
      .then(([s, p, t]) => { setStats(s); setProviders(p); setTrend(t); setError('') })
      .catch(e => setError(e.message))
  }
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const fmt = (n?: number) => n === undefined ? '-' : n >= 1000000 ? `${(n / 1000000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n)

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">概览</h1>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">刷新</button>
      </div>
      {error && <div className="mb-4 p-3 bg-red-900/30 text-red-300 rounded text-sm">加载失败: {error}</div>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard icon={Activity} label="总请求" value={fmt(stats?.total_requests)} color="text-blue-400" />
        <StatCard icon={CheckCircle} label="成功" value={fmt(stats?.success_requests)} color="text-emerald-400" />
        <StatCard icon={XCircle} label="失败" value={fmt(stats?.failed_requests)} color="text-red-400" />
        <StatCard icon={Timer} label="成功率" value={`${stats?.success_rate ?? 0}%`} color="text-emerald-400" />
        <StatCard icon={Coins} label="输入 Token" value={fmt(stats?.total_input_tokens)} color="text-amber-400" />
        <StatCard icon={Coins} label="输出 Token" value={fmt(stats?.total_output_tokens)} color="text-amber-400" />
        <StatCard icon={Database} label="缓存命中" value={fmt(stats?.total_cache_read_tokens)} color="text-cyan-400" />
        <StatCard icon={Timer} label="平均耗时" value={`${((stats?.avg_duration_ms ?? 0) / 1000).toFixed(1)}s`} color="text-purple-400" />
      </div>

      <div className="mt-6 bg-gray-900 border border-gray-800 rounded-lg p-4">
        <h2 className="text-sm font-semibold text-gray-300 mb-4">请求趋势（按分钟）</h2>
        {trend.length ? (
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={trend}>
              <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
              <XAxis dataKey="time" stroke="#9ca3af" fontSize={11} />
              <YAxis stroke="#9ca3af" fontSize={11} />
              <Tooltip contentStyle={{ background: '#1f2937', border: '1px solid #374151' }} />
              <Line type="monotone" dataKey="requests" stroke="#34d399" strokeWidth={2} dot={false} name="请求" />
              <Line type="monotone" dataKey="failed" stroke="#f87171" strokeWidth={2} dot={false} name="失败" />
            </LineChart>
          </ResponsiveContainer>
        ) : <div className="text-gray-500 text-sm py-16 text-center">暂无数据，发几个请求后再看</div>}
      </div>

      <div className="mt-6 bg-gray-900 border border-gray-800 rounded-lg p-4">
        <h2 className="text-sm font-semibold text-gray-300 mb-4">按 Provider</h2>
        <table className="w-full text-sm">
          <thead className="text-gray-500 text-xs">
            <tr><th className="text-left py-2">Provider</th><th className="text-right">请求</th><th className="text-right">成功</th><th className="text-right">失败</th><th className="text-right">平均耗时</th></tr>
          </thead>
          <tbody>
            {providers.map(p => (
              <tr key={p.name} className="border-t border-gray-800">
                <td className="py-2 text-emerald-300">{p.name}</td>
                <td className="text-right">{p.requests}</td>
                <td className="text-right text-emerald-400">{p.success}</td>
                <td className="text-right text-red-400">{p.failed}</td>
                <td className="text-right">{(p.avg_duration_ms / 1000).toFixed(1)}s</td>
              </tr>
            ))}
            {!providers.length && <tr><td colSpan={5} className="text-center text-gray-500 py-4">暂无数据</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
