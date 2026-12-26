import { useApp } from '@/ThemeProvider'
import { useCallback, useEffect, useState } from 'react'
import { FileText, RefreshCw, AlertTriangle, ListOrdered, Trash2, Info, Settings, X } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'

type LogKind = 'requests' | 'system'

export default function LogsPage() {
  const { t } = useApp()
  const [kind, setKind] = useState<LogKind>('requests')
  const [lines, setLines] = useState(200)
  const [startDate, setStartDate] = useState<string>('')
  const [endDate, setEndDate] = useState<string>('')
  const [showSettings, setShowSettings] = useState(false)
  const [logPath, setLogPath] = useState('logs')
  const [data, setData] = useState<{ file: string; dir?: string; lines: string[]; truncated: boolean; level: string } | null>(null)
  const [level, setLevel] = useState('warn')
  /** 生效中的日志绝对目录（相对路径按项目根展开） */
  const [logDir, setLogDir] = useState('')
  /** 查看器内的等级过滤：'' = 全部（只过滤显示，不影响落盘） */
  const [viewLevel, setViewLevel] = useState('')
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
    const label = kind === 'system' ? '系统' : '请求'
    if (!confirm(`确定清空 ${label}日志文件（含 .1 轮转备份）？\n此操作不可撤销。`)) return
    setBusy(true)
    setErr('')
    try {
      await api.clearLogs(kind)
      await load()
    } catch (e: any) { setErr(`清空失败：${e.message}`) } finally { setBusy(false) }
  }

  const clearBefore = async (hours: number) => {
    const label = hours >= 24 ? `${hours / 24} 天` : `${hours} 小时`
    const kindLabel = kind === 'system' ? '系统' : '请求'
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
      if (d.dir) setLogDir(d.dir)
    } catch { /* 读不到目录不影响看日志 */ }
  }

  const saveLogPath = async () => {
    setBusy(true)
    setErr('')
    try {
      const r = await fetch('/api/config/log-path', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: logPath }) })
      const d = await r.json()
      if (!d.ok) { setErr(d.error ?? '保存失败'); return }
      if (d.dir) setLogDir(d.dir)
      setShowSettings(false)
      await load()
    } catch (e: unknown) { setErr(`保存失败：${(e as Error).message}`) } finally { setBusy(false) }
  }

  /** 行 → 等级（请求日志 `level=xxx`；系统日志 `[TAG]`） */
  const lineLevel = (line: string): string => {
    const m = /\blevel=(\w+)/.exec(line)
    if (m) return m[1]
    const tag = /\[(OFF|ERROR|WARN|INFO|DEBUG)\]/.exec(line)
    return tag ? tag[1].toLowerCase() : ''
  }
  const shown = (data?.lines ?? []).filter(l => !viewLevel || lineLevel(l) === viewLevel)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl">
      <PageHeader icon={FileText} title={t('日志')} subtitle={t('转发与错误')}
        hint={t('请求日志逐条记录 API 调用；系统日志记录启动、配置变更、冷却与隔离事件。等级：off=关闭, error=仅5xx, warn=错误+4xx, info=全部请求, debug=含请求体。超过 5MB 自动轮转。注意：debug 会落盘用户消息正文。')} />

      {err && <div className="mb-4 p-3 bg-rose-950/40 border border-rose-900/60 text-rose-200 rounded text-sm">{err}</div>}

      {/* 工具条 */}
      <div className="mb-4 space-y-3">
        {/* 第一行：日志类型切换 + 刷新 */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-gray-800 bg-gray-900 p-1">
            <button onClick={() => switchKind('requests')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs whitespace-nowrap transition ${kind === 'requests' ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
              title={t('逐请求记录（含耗时）')}>
              <ListOrdered className="w-3.5 h-3.5" />{t('请求日志')}</button>
            <button onClick={() => switchKind('system')}
              className={`flex items-center gap-1 rounded px-3 py-1.5 text-xs whitespace-nowrap transition ${kind === 'system' ? 'bg-gray-700 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}
              title={t('系统事件（启动/配置/Provider 更新）')}>
              <Info className="w-3.5 h-3.5" />{t('系统日志')}</button>
          </div>
          <button onClick={load} disabled={busy}
            className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50">
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />{t('刷新')}</button>
          <button onClick={() => setShowSettings(true)}
            className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700">
            <Settings className="w-3.5 h-3.5" />{t('设置')}</button>
        </div>

        {/* 第二行：筛选条件 */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <span>{t('行数：')}</span>
          <input type="number" value={lines} onChange={e => setLines(Number(e.target.value) || 200)}
            min="1" max="5000"
            className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title={t('显示行数（可自定义）')} />
          <select onChange={e => { if (e.target.value) { setLines(Number(e.target.value)); e.target.value = '' } }}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs text-gray-400" title={t('预设行数')}>
            <option value="">{t('预设')}</option>
            <option value="100">100</option>
            <option value="200">200</option>
            <option value="500">500</option>
            <option value="1000">1000</option>
            <option value="2000">2000</option>
          </select>

          <span className="ml-2">{t('日期：')}</span>
          <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title={t('开始日期')}
            style={{colorScheme: 'dark'}} />
          <span>{t('至')}</span>
          <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title={t('结束日期')}
            style={{colorScheme: 'dark'}} />

          <span className="ml-2">{t('查看：')}</span>
          <select value={viewLevel} onChange={e => setViewLevel(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs text-gray-300" title={t('只影响当前显示，不改落盘等级')}>
            <option value="">{t('全部')}</option>
            <option value="error">error</option>
            <option value="warn">warn</option>
            <option value="info">info</option>
            <option value="debug">debug</option>
          </select>

          <span className="ml-2">{t('日志等级：')}</span>
          <select value={level} onChange={e => changeLevel(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs" title="日志等级：只记录 ≥ 该级别（error < warn < info < debug）">
            <option value="off">{t('关闭')}</option>
            <option value="error">{t('仅错误（5xx）')}</option>
            <option value="warn">{t('错误（5xx+4xx）')}</option>
            <option value="info">{t('正常（全部请求）')}</option>
            <option value="debug">{t('调试（含请求体）')}</option>
          </select>
        </div>

        {/* 第三行：清空操作 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">{t('清空：')}</span>
          <input type="number" id="clearHours" placeholder={t('小时')}
            min="1" max="8760"
            className="w-20 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs text-gray-300" title={t('清空多少小时前的日志')} />
          <select onChange={e => { if (e.target.value) { const input = document.getElementById('clearHours') as HTMLInputElement; input.value = e.target.value; e.target.value = '' } }}
            className="rounded border border-gray-700 bg-gray-800 px-1 py-1 text-xs text-gray-400" title={t('预设时间')}>
            <option value="">{t('预设')}</option>
            <option value="1">{t('1小时')}</option>
            <option value="6">{t('6小时')}</option>
            <option value="24">{t('1天')}</option>
            <option value="72">{t('3天')}</option>
            <option value="168">{t('7天')}</option>
            <option value="720">{t('30天')}</option>
          </select>
          <button onClick={() => { const input = document.getElementById('clearHours') as HTMLInputElement; if (input.value) clearBefore(Number(input.value)) }}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded bg-rose-950/60 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-900/60 disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />{t('按时间清空')}</button>
          <button onClick={clearAll} disabled={busy}
            className="inline-flex items-center gap-1 rounded bg-rose-950/60 px-2.5 py-1 text-xs text-rose-200 hover:bg-rose-900/60 disabled:opacity-50"
            title={t('清空整个日志文件（含 .1 轮转备份）')}>
            <Trash2 className="w-3.5 h-3.5" />{t('清空全部')}</button>
          {data?.truncated && <span className="text-xs text-amber-400/80">{t('已截断，仅显示最近')}{lines}{t('行')}</span>}
        </div>
      </div>

      {/* 日志内容 */}
      <div className="rounded-lg border border-gray-800 bg-gray-950">
        <div className="flex items-center justify-between border-b border-gray-800 px-3 py-2">
          <span className="font-mono text-xs text-gray-500" title={data?.dir}>{data?.file ?? `${kind}.log`}</span>
          <span className="text-xs text-gray-600">{shown.length}{viewLevel ? ` / ${data?.lines.length ?? 0}` : ''}{t('行')}</span>
        </div>
        <pre className="max-h-[65vh] overflow-auto p-3 font-mono text-xs leading-5 text-gray-300">
          {data && shown.length > 0
            ? shown.join('\n')
            : <span className="text-gray-600">{viewLevel ? t('该等级暂无日志') : kind === 'system' ? t('（暂无系统日志）') : t('（暂无请求日志）')}</span>}
        </pre>
      </div>

      {/* 设置弹窗 */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowSettings(false)}>
          <div className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{t('日志设置')}</h3>
              <button onClick={() => setShowSettings(false)} className="text-gray-500 hover:text-gray-300">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-400">{t('日志路径')}</label>
                <input type="text" value={logPath} onChange={e => setLogPath(e.target.value)}
                  placeholder="logs"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-100" />
                <p className="mt-1 text-xs text-gray-600">{t('相对路径或绝对路径，保存后立即生效，重启后依然生效')}</p>
                {logDir && <p className="mt-1 break-all font-mono text-[11px] text-gray-500">{t('生效目录：')}{logDir}</p>}
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowSettings(false)}
                className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">{t('取消')}</button>
              <button onClick={saveLogPath} disabled={busy}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700 disabled:opacity-50">{t('保存')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
      </div>
  )
}