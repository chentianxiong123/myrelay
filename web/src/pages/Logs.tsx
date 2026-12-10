import { useCallback, useEffect, useState } from 'react'
import { FileText, RefreshCw, AlertTriangle, ListOrdered, Trash2, Info, Settings, X } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'

type LogKind = 'requests' | 'errors' | 'system'

export default function LogsPage() {
  const [kind, setKind] = useState<LogKind>('requests')
  const [lines, setLines] = useState(200)
  const [startDate, setStartDate] = useState<string>('')
  const [endDate, setEndDate] = useState<string>('')
  const [showSettings, setShowSettings] = useState(false)
  const [logPath, setLogPath] = useState('logs')
  const [data, setData] = useState<{ file: string; lines: string[]; truncated: boolean; level: string } | null>(null)
  const [level, setLevel] = useState('warn')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setBusy(true)
    setErr('')
    try {
      const d = await api.getLogs(kind, lines, startDate || undefined, endDate || undefined)
      setData(d)
      setLevel(d.level ?? 'warn')
    } catch (e: any) {
      setErr(`读取失败：${e.message}`)
    } finally { setBusy(false) }
  }, [kind, lines, startDate, endDate])

  useEffect(() => { load() }, [load])
  useEffect(() => { if (showSettings) loadLogPath() }, [showSettings])

  const switchKind = (k: LogKind) => setKind(k)

  const changeLevel = async (v: string) => {
    setErr('')
    try {
      await api.setLogLevel(v)
      setLevel(v)
      await load()
    } catch (e: any) { setErr(`设置等级失败：${e.message}`) }
  }

  const clearAll = async () => {
    if (!confirm(`确定清空 logs/${kind === 'errors' ? 'errors' : kind === 'system' ? 'system' : 'requests'}.log（含 .1 轮转备份）？\n此操作不可撤销。`)) return
    setBusy(true)
    setErr('')
    try {
      await api.clearLogs()
      await load()
    } catch (e: any) { setErr(`清空失败：${e.message}`) } finally { setBusy(false) }
  }

  const clearBefore = async (hours: number) => {
    const label = hours >= 24 ? `${hours / 24} 天` : `${hours} 小时`
    const kindLabel = kind === 'errors' ? '错误' : kind === 'system' ? '系统' : '请求'
    if (!confirm(`确定清空 ${kindLabel}日志中 ${label} 前的记录？此操作不可撤销。`)) return
    setBusy(true)
    setErr('')
    try {
      const r = await fetch('/api/logs/clear-before', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hours, kind }) })
      const d = await r.json()
      if (!d.ok) { setErr(d.error ?? '失败'); return }
      await load()
    } catch (e: unknown) { setErr(`清空失败：${(e as Error).message}`) } finally { setBusy(false) }
  }

  const loadLogPath = async () => {
    try {
      const r = await fetch('/api/config/log-path')
      const d = await r.json()
      if (d.path) setLogPath(d.path)
    } catch {}
  }

  const saveLogPath = async () => {
    setBusy(true)
    setErr('')
    try {
      const r = await fetch('/api/config/log-path', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: logPath }) })
      const d = await r.json()
      if (!d.ok) { setErr(d.error ?? '保存失败'); return }
      setShowSettings(false)
      await load()
    } catch (e: unknown) { setErr(`保存失败：${(e as Error).message}`) } finally { setBusy(false) }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl">
      <PageHeader icon={FileText} title="日志" subtitle="转发与错误"
        hint="requests.log 逐请求记录（含耗时）；errors.log 只记失败。超过 5MB 自动轮转保留一份 .1。" />

      {err && <div className="mb-4 p-3 bg-rose-950/40 border border-rose-900/60 text-rose-200 rounded text-sm">{err}</div>}

      {/* 工具条 */}
      <div className="mb-4 space-y-3">
        {/* 第一行：日志类型切换 + 刷新 */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1">
            <button onClick={() => switchKind('requests')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs whitespace-nowrap transition ${kind === 'requests' ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
              title="逐请求记录（含耗时）">
              <ListOrdered className="w-3.5 h-3.5" />请求日志
            </button>
            <button onClick={() => switchKind('errors')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs whitespace-nowrap transition ${kind === 'errors' ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
              title="只记失败（4xx/5xx）">
              <AlertTriangle className="w-3.5 h-3.5" />错误日志
            </button>
            <button onClick={() => switchKind('system')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs whitespace-nowrap transition ${kind === 'system' ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
              title="系统事件（启动/配置/Provider 更新）">
              <Info className="w-3.5 h-3.5" />系统日志
            </button>
          </div>
          <button onClick={load} disabled={busy}
            className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />刷新
          </button>
          <button onClick={() => setShowSettings(true)}
            className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700">
            <Settings className="w-3.5 h-3.5" />设置
          </button>
        </div>

        {/* 第二行：筛选条件 */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <span>行数：</span>
          <input type="number" value={lines} onChange={e => setLines(Number(e.target.value) || 200)}
            min="1" max="5000"
            className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title="显示行数（可自定义）" />
          <select onChange={e => { if (e.target.value) { setLines(Number(e.target.value)); e.target.value = '' } }}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs text-gray-400" title="预设行数">
            <option value="">预设</option>
            <option value="100">100</option>
            <option value="200">200</option>
            <option value="500">500</option>
            <option value="1000">1000</option>
            <option value="2000">2000</option>
          </select>

          <span className="ml-2">日期：</span>
          <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title="开始日期"
            style={{colorScheme: 'dark'}} />
          <span>至</span>
          <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title="结束日期"
            style={{colorScheme: 'dark'}} />

          <span className="ml-2">日志等级：</span>
          <select value={level} onChange={e => changeLevel(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs" title="日志等级：只记录 ≥ 该级别（error < warn < info < debug）">
            <option value="error">仅错误 (5xx)</option>
            <option value="warn">错误+警告 (4xx/5xx)</option>
            <option value="info">+成功 (2xx) +系统事件</option>
            <option value="debug">全部 +调试详情</option>
            <option value="debug">最全</option>
          </select>
        </div>

        {/* 第三行：清空操作 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">清空：</span>
          <input type="number" id="clearHours" placeholder="小时"
            min="1" max="8760"
            className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title="清空多少小时前的日志" />
          <select onChange={e => { if (e.target.value) { const input = document.getElementById('clearHours') as HTMLInputElement; input.value = e.target.value; e.target.value = '' } }}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs text-gray-400" title="预设时间">
            <option value="">预设</option>
            <option value="1">1小时</option>
            <option value="6">6小时</option>
            <option value="24">1天</option>
            <option value="72">3天</option>
            <option value="168">7天</option>
            <option value="720">30天</option>
          </select>
          <button onClick={() => { const input = document.getElementById('clearHours') as HTMLInputElement; if (input.value) clearBefore(Number(input.value)) }}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded bg-rose-950/60 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-900/60 disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />按时间清空
          </button>
          <button onClick={clearAll} disabled={busy}
            className="inline-flex items-center gap-1 rounded bg-rose-950/60 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-900/60 disabled:opacity-50"
            title="清空整个日志文件（含 .1 轮转备份）">
            <Trash2 className="w-3.5 h-3.5" />清空全部
          </button>
          {data?.truncated && <span className="text-xs text-amber-400/80">已截断，仅显示最近 {lines} 行</span>}
        </div>
      </div>

      {/* 日志内容 */}
      <div className="rounded-lg border border-gray-800 bg-gray-950">
        <div className="flex items-center justify-between border-b border-gray-800 px-3 py-2">
          <span className="font-mono text-xs text-gray-500">logs/{kind === 'errors' ? 'errors' : kind === 'system' ? 'system' : 'requests'}.log</span>
          <span className="text-xs text-gray-600">{data?.lines.length ?? 0} 行</span>
        </div>
        <pre className="max-h-[65vh] overflow-auto p-3 font-mono text-xs leading-5 text-gray-300">
          {data && data.lines.length > 0
            ? data.lines.join('\n')
            : <span className="text-gray-600">（暂无{kind === 'errors' ? '错误' : kind === 'system' ? '系统' : '请求'}日志）</span>}
        </pre>
      </div>

      {/* 设置弹窗 */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowSettings(false)}>
          <div className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">日志设置</h3>
              <button onClick={() => setShowSettings(false)} className="text-gray-500 hover:text-gray-300">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-400">日志路径</label>
                <input type="text" value={logPath} onChange={e => setLogPath(e.target.value)}
                  placeholder="logs"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-100" />
                <p className="mt-1 text-xs text-gray-600">相对路径或绝对路径，修改后立即生效</p>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowSettings(false)}
                className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">
                取消
              </button>
              <button onClick={saveLogPath} disabled={busy}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700 disabled:opacity-50">
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
      </div>
  )
}