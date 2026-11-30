import { useEffect, useState } from 'react'
import { Activity, CheckCircle, XCircle, Percent, Server, Clock, AlertCircle } from 'lucide-react'
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { api } from '@/lib/api'
import type { StatsSummary, TrendPoint, ProviderStat } from '@/lib/types'

function StatCard({ icon: Icon, label, value, sub, color }: {
  icon: typeof Activity; label: string; value: string; sub?: string; color: string
}) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-400">{label}</span>
        <div className={`rounded-lg p-1.5 ${color}`}><Icon className="w-4 h-4" /></div>
      </div>
      <div className="mt-1.5 text-2xl font-bold">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  )
}

/** 照 cpa ProviderStats 的状态图标 */
function statusIcon(status: ProviderStat['status']) {
  switch (status) {
    case 'healthy': return <CheckCircle className="h-4 w-4 text-green-500" />
    case 'cooldown': return <Clock className="h-4 w-4 text-yellow-500" />
    case 'error': return <AlertCircle className="h-4 w-4 text-red-500" />
    default: return <Server className="h-4 w-4 text-gray-400" />
  }
}

export default function Dashboard() {
  const [stats, setStats] = useState<StatsSummary | null>(null)
  const [trend, setTrend] = useState<TrendPoint[]>([])
  const [providers, setProviders] = useState<ProviderStat[]>([])
  const [error, setError] = useState('')

  const load = () => Promise.all([
    api.getStats(), api.getTrend(), api.getProviderStats(),
  ]).then(([s, t, p]) => { setStats(s); setTrend(t); setProviders(p); setError('') })
    .catch(e => setError(`加载失败：${e.message}`))
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const anyBad = providers.some(p => p.status === 'cooldown' || p.status === 'error')

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">概览</h1>
        <div className="flex items-center gap-2 text-sm">
          <span className={`w-2.5 h-2.5 rounded-full ${anyBad ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'}`} />
          <span className={anyBad ? 'text-amber-400' : 'text-emerald-400'}>{anyBad ? '有供应商异常' : '全部正常'}</span>
          <button onClick={load} className="ml-3 px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">刷新</button>
        </div>
      </div>
      {error && <div className="p-3 bg-red-900/30 text-red-300 rounded text-sm">{error}</div>}

      {/* StatsHero（cpa 风格，去掉 token） */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard icon={Activity} label="请求数" value={String(stats?.total_requests ?? 0)} sub="累计" color="bg-blue-500/15 text-blue-400" />
        <StatCard icon={CheckCircle} label="成功" value={String(stats?.success_count ?? 0)} color="bg-emerald-500/15 text-emerald-400" />
        <StatCard icon={XCircle} label="失败" value={String(stats?.error_count ?? 0)} color="bg-red-500/15 text-red-400" />
        <StatCard icon={Percent} label="成功率" value={`${stats?.success_rate ?? 0}%`} color="bg-violet-500/15 text-violet-400" />
      </div>

      {/* 趋势 */}
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h3 className="text-sm font-semibold text-gray-300 mb-4">请求趋势（按分钟）</h3>
        {trend.length ? (
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart data={trend}>
              <defs>
                <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#34d399" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#34d399" stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="minute" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis tick={{ fontSize: 11 }} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip contentStyle={{ background: '#1f2937', border: '1px solid #374151', fontSize: 12 }} />
              <Area type="monotone" dataKey="requests" name="请求" stroke="#34d399" strokeWidth={2} fill="url(#g)" />
              <Area type="monotone" dataKey="errors" name="失败" stroke="#f87171" strokeWidth={2} fill="transparent" />
            </AreaChart>
          </ResponsiveContainer>
        ) : <div className="text-gray-500 text-sm text-center py-20">暂无数据，发几个请求后再看</div>}
      </div>

      {/* 供应商状态（cpa ProviderStats 表格 + 红黄绿） */}
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h3 className="text-sm font-semibold text-gray-300 mb-4">供应商状态</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-gray-500">
              <tr className="border-b border-gray-700">
                <th className="pb-2 font-medium">供应商</th>
                <th className="pb-2 font-medium text-right">请求数</th>
                <th className="pb-2 font-medium text-right">错误率</th>
                <th className="pb-2 font-medium text-right">状态</th>
              </tr>
            </thead>
            <tbody>
              {providers.map(p => (
                <tr key={p.name} className="border-b border-gray-800">
                  <td className="py-2 font-medium">{p.name}</td>
                  <td className="py-2 text-right">{p.total_requests}</td>
                  <td className="py-2 text-right">{p.error_rate.toFixed(1)}%</td>
                  <td className="py-2">
                    <span className="flex items-center justify-end gap-1">
                      {statusIcon(p.status)}
                      <span className="text-xs capitalize">{p.status}</span>
                    </span>
                  </td>
                </tr>
              ))}
              {!providers.length && <tr><td colSpan={4} className="text-center text-gray-500 py-4">暂无数据，发几个请求后再看</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-xs text-gray-600">内存实时监控，进程重启清零；状态来自实例真实健康，仅错误（非 200）落盘到 logs/errors.log。</p>
    </div>
  )
}
