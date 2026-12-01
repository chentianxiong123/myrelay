import { useEffect, useState } from 'react'
import { Activity, CheckCircle, XCircle, Percent, Server, Clock, AlertCircle, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { PageHeader } from '@/components/PageHeader'
import type { StatsSummary, ProviderStat, StatusBlock } from '@/lib/types'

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
  const [providers, setProviders] = useState<ProviderStat[]>([])
  const [blocks, setBlocks] = useState<StatusBlock[]>([])
  const [blockMeta, setBlockMeta] = useState({ blockMs: 600000, blockCount: 20 })
  const [error, setError] = useState('')

  const load = () => Promise.all([
    api.getStats(), api.getProviderStats(), api.getBlocks(),
  ]).then(([s, p, b]) => { setStats(s); setProviders(p); setBlocks(b.blocks); setBlockMeta({ blockMs: b.blockMs, blockCount: b.blockCount }); setError('') })
    .catch(e => setError(`加载失败：${e.message}`))
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const anyBad = providers.some(p => p.status === 'cooldown' || p.status === 'error')

  return (
    <div className="space-y-5">
      <PageHeader
        icon={Activity}
        title="概览"
        subtitle="全局成功/失败统计与供应商健康状态"
        actions={
          <>
            <div className="flex items-center gap-2 text-sm mr-2">
              <span className={`w-2.5 h-2.5 rounded-full ${anyBad ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'}`} />
              <span className={anyBad ? 'text-amber-400' : 'text-emerald-400'}>{anyBad ? '有供应商异常' : '全部正常'}</span>
            </div>
            <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <RefreshCw className="w-4 h-4" />刷新
            </button>
          </>
        }
      />
      {error && <div className="p-3 bg-red-900/30 text-red-300 rounded text-sm">{error}</div>}

      {/* StatsHero（cpa 风格，去掉 token） */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard icon={Activity} label="请求数" value={String(stats?.total_requests ?? 0)} sub="累计" color="bg-blue-500/15 text-blue-400" />
        <StatCard icon={CheckCircle} label="成功" value={String(stats?.success_count ?? 0)} color="bg-emerald-500/15 text-emerald-400" />
        <StatCard icon={XCircle} label="失败" value={String(stats?.error_count ?? 0)} color="bg-red-500/15 text-red-400" />
        <StatCard icon={Percent} label="成功率" value={`${stats?.success_rate ?? 0}%`} color="bg-violet-500/15 text-violet-400" />
      </div>

      {/* 运行状态方块（cpa 风格：20 个 10 分钟块） */}
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-gray-300">
            运行状态（近 {Math.round(blockMeta.blockMs * blockMeta.blockCount / 60000)} 分钟 · 每格 {Math.round(blockMeta.blockMs / 60000)} 分钟）
          </h3>
          <div className="flex items-center gap-3 text-xs text-gray-500">
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />成功</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-500" />失败</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />混合</span>
            <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-gray-700" />空闲</span>
          </div>
        </div>
        <div className="flex gap-1">
          {blocks.map((b, i) => {
            const color = b.state === 'success' ? 'bg-emerald-500' : b.state === 'failure' ? 'bg-red-500' : b.state === 'mixed' ? 'bg-amber-500' : 'bg-gray-700';
            const label = new Date(b.start).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
            return <div key={i} className={`flex-1 h-8 rounded-sm ${color} cursor-help`} title={`${label} 成功 ${b.success} / 失败 ${b.failure}`} />;
          })}
          {!blocks.length && <div className="text-gray-500 text-sm py-4 w-full text-center">暂无数据</div>}
        </div>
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
      <p className="text-xs text-gray-600">计数累计持久化（logs/counters.json，重启不清零）；状态来自实例真实健康，错误另存 logs/errors.log。</p>
    </div>
  )
}
