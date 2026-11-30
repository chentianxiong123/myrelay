import { useEffect, useState } from 'react'
import { RefreshCw, Filter, Download, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { api } from '@/lib/api'
import { exportCSV, exportJSON } from '@/lib/export'
import type { RequestLog } from '@/lib/types'

export default function Logs() {
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [filterModel, setFilterModel] = useState('')
  const [filterRoute, setFilterRoute] = useState('')
  const [filterStatus, setFilterStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<RequestLog | null>(null)
  const pageSize = 20

  const load = () => api.getLogs(200).then(setLogs).catch(() => {})
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const filtered = logs.filter(l => {
    if (filterModel && !l.model.includes(filterModel)) return false
    if (filterRoute && !l.route.includes(filterRoute)) return false
    if (filterStatus === 'error' && l.status === 200) return false
    if (filterStatus === 'success' && l.status !== 200) return false
    return true
  })
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, totalPages)
  const shown = filtered.slice((current - 1) * pageSize, current * pageSize)
  const fmtTime = (t: string) => t ? t.slice(0, 19).replace('T', ' ') : '-'

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2">请求日志</h1>
        <div className="flex gap-2">
          <button onClick={() => exportJSON(logs, 'myrelay-logs')} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><Download className="w-4 h-4" />JSON</button>
          <button onClick={() => exportCSV(logs as any, 'myrelay-logs')} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><Download className="w-4 h-4" />CSV</button>
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 bg-gray-900 border border-gray-800 rounded-lg p-3">
        <span className="text-xs text-gray-500 flex items-center gap-1"><Filter className="w-3 h-3" />筛选</span>
        <input value={filterModel} onChange={e => { setFilterModel(e.target.value); setPage(1) }} placeholder="模型"
          className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-sm w-32" />
        <input value={filterRoute} onChange={e => { setFilterRoute(e.target.value); setPage(1) }} placeholder="路由"
          className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-sm w-32" />
        <select value={filterStatus} onChange={e => { setFilterStatus(e.target.value); setPage(1) }}
          className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-sm">
          <option value="all">全部状态</option><option value="success">成功</option><option value="error">失败</option>
        </select>
        <span className="text-xs text-gray-600 ml-auto">共 {filtered.length} 条</span>
      </div>

      <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="text-gray-500 text-xs bg-gray-800/50">
            <tr>
              <th className="text-left px-3 py-2">时间</th>
              <th className="text-left px-3 py-2">模型</th>
              <th className="text-left px-3 py-2">路由</th>
              <th className="text-right px-3 py-2">耗时</th>
              <th className="text-right px-3 py-2">状态</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(l => (
              <tr key={l.id} className="border-t border-gray-800 hover:bg-gray-800/30 cursor-pointer" onClick={() => setDetail(l)}>
                <td className="px-3 py-2 text-gray-400">{fmtTime(l.time)}</td>
                <td className="px-3 py-2 text-emerald-300">{l.model}</td>
                <td className="px-3 py-2 text-gray-300">{l.route}</td>
                <td className="px-3 py-2 text-right">{(l.durationMs / 1000).toFixed(1)}s</td>
                <td className="px-3 py-2 text-right">
                  <span className={`px-2 py-0.5 rounded text-xs ${l.status === 200 ? 'bg-emerald-900/40 text-emerald-300' : 'bg-red-900/40 text-red-300'}`}>{l.status}</span>
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={5} className="text-center text-gray-500 py-8">暂无日志</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex items-center justify-center gap-3 text-sm">
        <button disabled={current <= 1} onClick={() => setPage(current - 1)} className="p-1 text-gray-400 disabled:opacity-30 hover:text-emerald-400"><ChevronLeft className="w-5 h-5" /></button>
        <span className="text-gray-400">第 {current} / {totalPages} 页</span>
        <button disabled={current >= totalPages} onClick={() => setPage(current + 1)} className="p-1 text-gray-400 disabled:opacity-30 hover:text-emerald-400"><ChevronRight className="w-5 h-5" /></button>
      </div>

      {detail && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setDetail(null)}>
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-6 w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold">请求详情</h2>
              <button onClick={() => setDetail(null)} className="text-gray-500 hover:text-white"><X className="w-5 h-5" /></button>
            </div>
            <div className="space-y-2 text-sm">
              {[['时间', fmtTime(detail.time)], ['模型', detail.model], ['路由', detail.route], ['耗时', `${detail.durationMs}ms`], ['状态', String(detail.status)], ['错误', detail.error ?? '无']].map(([k, v]) => (
                <div key={k} className="flex justify-between border-b border-gray-800 py-1"><span className="text-gray-500">{k}</span><span className="text-gray-200">{v}</span></div>
              ))}
            </div>
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-gray-600">每 5 秒自动刷新 · 内存日志，进程重启清零 · 点击行查看详情</p>
    </div>
  )
}
