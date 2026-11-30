import { useEffect, useState } from 'react'
import { ScrollText, RefreshCw, Trash2, Search } from 'lucide-react'
import { api } from '@/lib/api'
import type { RequestLog } from '@/lib/types'

export default function Logs() {
  const [logs, setLogs] = useState<RequestLog[]>([])
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')

  const load = () => api.getLogs(200).then(setLogs).catch(e => setMsg(e.message))
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t) }, [])

  const clear = async () => {
    await api.clearLogs(); setLogs([]); setMsg('日志已清空')
  }

  const shown = logs.filter(l =>
    !filter || l.model.includes(filter) || l.route.includes(filter) || String(l.status).includes(filter)
  )

  const fmtTok = (n?: number) => n === undefined ? '-' : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n)
  const fmtTime = (t: string) => t ? t.slice(5, 19).replace('T', ' ') : '-'

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2"><ScrollText className="w-6 h-6 text-emerald-400" /> 请求日志</h1>
        <div className="flex gap-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2 top-2.5 text-gray-500" />
            <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="过滤 模型/路由/状态"
              className="bg-gray-800 border border-gray-700 rounded pl-8 pr-3 py-1.5 text-sm w-48" />
          </div>
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
          <button onClick={clear} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900 rounded flex items-center gap-1"><Trash2 className="w-4 h-4" />清空</button>
        </div>
      </div>
      {msg && <div className="mb-3 text-sm text-emerald-400">{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="text-gray-500 text-xs bg-gray-800/50">
            <tr>
              <th className="text-left px-3 py-2">时间</th>
              <th className="text-left px-3 py-2">模型</th>
              <th className="text-left px-3 py-2">路由</th>
              <th className="text-left px-3 py-2">出口</th>
              <th className="text-right px-3 py-2">输入</th>
              <th className="text-right px-3 py-2">输出</th>
              <th className="text-right px-3 py-2">缓存↓</th>
              <th className="text-right px-3 py-2">耗时</th>
              <th className="text-right px-3 py-2">状态</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(l => (
              <tr key={l.id} className="border-t border-gray-800 hover:bg-gray-800/30">
                <td className="px-3 py-2 text-gray-400">{fmtTime(l.time)}</td>
                <td className="px-3 py-2 text-emerald-300">{l.model}</td>
                <td className="px-3 py-2 text-gray-300">{l.route}</td>
                <td className="px-3 py-2 text-gray-400 text-xs">{l.via}</td>
                <td className="px-3 py-2 text-right">{fmtTok(l.inputTokens)}</td>
                <td className="px-3 py-2 text-right">{fmtTok(l.outputTokens)}</td>
                <td className="px-3 py-2 text-right text-cyan-400">{fmtTok(l.cacheReadTokens)}</td>
                <td className="px-3 py-2 text-right">{(l.durationMs / 1000).toFixed(1)}s</td>
                <td className="px-3 py-2 text-right">
                  <span className={`px-2 py-0.5 rounded text-xs ${l.status === 200 ? 'bg-emerald-900/40 text-emerald-300' : 'bg-red-900/40 text-red-300'}`}>
                    {l.status}
                  </span>
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={9} className="text-center text-gray-500 py-8">暂无日志</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-gray-600">共 {shown.length} 条 · 每 5 秒自动刷新 · 进程重启后清零</p>
    </div>
  )
}
