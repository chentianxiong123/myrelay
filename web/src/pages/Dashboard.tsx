import { useEffect, useState } from 'react'
import { Activity, CheckCircle, XCircle, Percent, Server, Clock } from 'lucide-react'
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts'
import { api } from '@/lib/api'
import type { StatsSummary, TrendPoint, ConfigResponse } from '@/lib/types'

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

export default function Dashboard() {
  const [stats, setStats] = useState<StatsSummary | null>(null)
  const [trend, setTrend] = useState<TrendPoint[]>([])
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [error, setError] = useState('')

  const load = () => Promise.all([
    api.getStats(), api.getTrend(), api.getConfig(),
  ]).then(([s, t, c]) => { setStats(s); setTrend(t); setCfg(c); setError('') })
    .catch(e => setError(`加载失败：${e.message}`))
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const statusOf = (i: ConfigResponse['instances'][0]) => {
    if (i.enabled === false) return { label: '停用', icon: XCircle, cls: 'text-gray-500' }
    if (i.health && i.health.cooldownLeftMs > 0) return { label: '冷却中', icon: Clock, cls: 'text-amber-400' }
    if (i.health && i.health.fails > 0) return { label: '异常', icon: XCircle, cls: 'text-red-400' }
    return { label: '健康', icon: CheckCircle, cls: 'text-emerald-400' }
  }
  const anyBad = cfg?.instances.some(i => {
    const s = statusOf(i).label; return s === '冷却中' || s === '异常'
  })

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">概览</h1>
        <div className="flex items-center gap-2 text-sm">
          <span className={`w-2.5 h-2.5 rounded-full ${anyBad ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'}`} />
          <span className={anyBad ? 'text-amber-400' : 'text-emerald-400'}>{anyBad ? '有实例冷却' : '全部正常'}</span>
          <button onClick={load} className="ml-3 px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">刷新</button>
        </div>
      </div>
      {error && <div className="p-3 bg-red-900/30 text-red-300 rounded text-sm">{error}</div>}

      {/* StatsHero（cpa 风格，去掉 token 相关） */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard icon={Activity} label="请求数" value={String(stats?.total_requests ?? 0)} sub="累计" color="bg-blue-500/15 text-blue-400" />
        <StatCard icon={CheckCircle} label="成功" value={String(stats?.success_count ?? 0)} color="bg-emerald-500/15 text-emerald-400" />
        <StatCard icon={XCircle} label="失败" value={String(stats?.error_count ?? 0)} color="bg-red-500/15 text-red-400" />
        <StatCard icon={Percent} label="成功率" value={`${stats?.success_rate ?? 0}%`} color="bg-violet-500/15 text-violet-400" />
      </div>

      {/* 趋势（cpa TrendChart 风格） */}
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

      {/* 实例状态（cpa ProviderStats 红黄绿） */}
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <h3 className="text-sm font-semibold text-gray-300 mb-4 flex items-center gap-2"><Server className="w-4 h-4" /> 实例状态</h3>
        <table className="w-full text-sm">
          <thead className="text-xs text-gray-500">
            <tr><th className="text-left pb-2">实例</th><th className="text-left pb-2">模板</th><th className="text-right pb-2">失败次数</th><th className="text-right pb-2">状态</th></tr>
          </thead>
          <tbody>
            {cfg?.instances.map(i => {
              const s = statusOf(i); const Icon = s.icon
              return (
                <tr key={i.id} className="border-t border-gray-800">
                  <td className="py-2 font-medium">{i.name || i.id}</td>
                  <td className="py-2 text-gray-400">{i.template}</td>
                  <td className="py-2 text-right">{i.health?.fails ?? 0}</td>
                  <td className="py-2 text-right"><span className={`inline-flex items-center gap-1 ${s.cls}`}><Icon className="w-4 h-4" />{s.label}</span></td>
                </tr>
              )
            })}
            {!cfg?.instances.length && <tr><td colSpan={4} className="text-center text-gray-500 py-4">暂无实例</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-600">内存实时监控，进程重启清零；仅错误（非 200）落盘到 logs/errors.log。</p>
    </div>
  )
}
