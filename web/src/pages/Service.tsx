import { useEffect, useState } from 'react'
import {
  RefreshCw, Power, RotateCcw, Activity, Code, Server,
  Cpu, MemoryStick, Clock, Monitor, HardDrive,
} from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import InfoHint from '@/components/ui/InfoHint'
import { api } from '@/lib/api'

interface SystemInfo {
  pid: number
  platform: string
  arch: string
  nodeVersion: string
  bunVersion: string
  uptime: number
  heapUsed: number
  heapTotal: number
  rss: number
  external: number
  totalMem: number
  freeMem: number
  loadAvg: number[]
  cpuCount: number
  hostname: string
}

function fmtBytes(b: number): string {
  if (b < 1024) return b + ' B'
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB'
  if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB'
  return (b / 1073741824).toFixed(2) + ' GB'
}

function fmtUptime(s: number): string {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (d > 0) return `${d}天 ${h}时 ${m}分`
  if (h > 0) return `${h}时 ${m}分`
  return `${m}分 ${s % 60}秒`
}

export default function ServicePage() {
  const [sys, setSys] = useState<SystemInfo | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [endpoints] = useState(() => {
    const origin = window.location.origin
    return [
      { method: 'POST', path: '/v1/chat/completions', desc: 'OpenAI 兼容聊天' },
      { method: 'POST', path: '/v1/embeddings', desc: '文本嵌入（OpenAI 兼容）' },
      { method: 'POST', path: '/v1/search', desc: 'Web 搜索聚合' },
      { method: 'POST', path: '/v1/messages', desc: 'Claude 协议' },
      { method: 'POST', path: '/v1/responses', desc: 'Responses 协议' },
      { method: 'POST', path: '/api/mcp', desc: 'MCP 工具' },
      { method: 'GET', path: '/v1/models', desc: '模型列表' },
    ]
  })

  const load = async () => {
    try {
      const r = await fetch('/api/system')
      setSys(await r.json())
    } catch { /* ignore */ }
  }

  useEffect(() => { load() }, [])

  const reloadConfig = async () => {
    setBusy('reload'); setMsg('')
    try {
      const r = await api.reloadServer()
      setMsg(r.ok ? '热重载完成' : r.note ?? '失败')
    } catch (e: unknown) { setMsg(`失败：${(e as Error).message}`) }
    finally { setBusy(null) }
  }

  const restartService = async () => {
    if (!confirm('完整重启会断开所有连接，进程退出后由 Supervisor 拉起。确定？')) return
    setBusy('restart'); setMsg('重启中…')
    try { await api.restartServer(); setMsg('重启指令已发送') }
    catch (e: any) { setMsg(`失败：${e.message}`) }
    finally { setBusy(null) }
  }

  const resetConfig = async () => {
    if (!confirm('恢复默认设置会重置模板，带密钥的实例会保留。确定？')) return
    setBusy('reset'); setMsg('')
    try {
      const r = await api.resetConfig()
      setMsg(r.ok ? `已恢复（备份：${r.backup}）` : r.error ?? '失败')
    } catch (e: unknown) { setMsg(`失败：${(e as Error).message}`) }
    finally { setBusy(null) }
  }

  const memPct = sys ? Math.round((sys.rss / sys.totalMem) * 100) : 0
  const heapPct = sys ? Math.round((sys.heapUsed / sys.heapTotal) * 100) : 0

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl">
      <PageHeader icon={Server} title="服务" subtitle="运行状态与运维"
        hint="进程监控、接口地址、配置操作。" />

      {msg && <div className="mb-4 rounded bg-emerald-900/30 px-3 py-2 text-sm text-emerald-300">{msg}</div>}

      <div className="space-y-4">
        {/* 进程信息 */}
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
            <Monitor className="h-4 w-4" />进程信息
          </div>
          <div className="grid gap-3 text-sm sm:grid-cols-3">
            <div><span className="text-xs text-gray-500">PID</span><div className="font-mono text-gray-200">{sys?.pid ?? '…'}</div></div>
            <div><span className="text-xs text-gray-500">平台</span><div className="font-mono text-gray-200">{sys ? `${sys.platform} ${sys.arch}` : '…'}</div></div>
            <div><span className="text-xs text-gray-500">主机名</span><div className="font-mono text-gray-200">{sys?.hostname ?? '…'}</div></div>
            <div><span className="text-xs text-gray-500">运行时</span><div className="font-mono text-gray-200">{sys ? (sys.bunVersion ? `Bun ${sys.bunVersion}` : sys.nodeVersion) : '…'}</div></div>
            <div><span className="text-xs text-gray-500">CPU 核心数</span><div className="font-mono text-gray-200">{sys?.cpuCount ?? '…'}</div></div>
            <div>
              <span className="text-xs text-gray-500">运行时间</span>
              <div className="flex items-center gap-1 font-mono text-gray-200">
                <Clock className="h-3 w-3 text-gray-500" />{sys ? fmtUptime(sys.uptime) : '…'}
              </div>
            </div>
          </div>
        </div>

        {/* 内存 */}
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
            <MemoryStick className="h-4 w-4" />内存
            <InfoHint text="RSS = 进程实际占用物理内存；Heap = JS 堆；External = C++ 对象。" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="mb-1 flex justify-between text-xs text-gray-400">
                <span>RSS（物理内存）</span>
                <span className="font-mono">{sys ? `${fmtBytes(sys.rss)} / ${fmtBytes(sys.totalMem)}` : '…'}</span>
              </div>
              <div className="h-2 rounded-full bg-gray-800">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${memPct}%` }} />
              </div>
              <div className="mt-1 text-xs text-gray-600">{memPct}%</div>
            </div>
            <div>
              <div className="mb-1 flex justify-between text-xs text-gray-400">
                <span>Heap（JS 堆）</span>
                <span className="font-mono">{sys ? `${fmtBytes(sys.heapUsed)} / ${fmtBytes(sys.heapTotal)}` : '…'}</span>
              </div>
              <div className="h-2 rounded-full bg-gray-800">
                <div className="h-full rounded-full bg-blue-500 transition-all" style={{ width: `${heapPct}%` }} />
              </div>
              <div className="mt-1 text-xs text-gray-600">{heapPct}%</div>
            </div>
          </div>
          {sys && (
            <div className="mt-3 flex flex-wrap gap-4 text-xs text-gray-500">
              <span>External: {fmtBytes(sys.external)}</span>
              <span>系统可用: {fmtBytes(sys.freeMem)}</span>
              <span>负载: {sys.loadAvg.map(l => l.toFixed(2)).join(' / ')}</span>
            </div>
          )}
          <button onClick={load} className="mt-3 px-2 py-1 text-xs text-gray-400 hover:text-gray-200 rounded border border-gray-700">
            <RefreshCw className="mr-1 inline h-3 w-3" />刷新
          </button>
        </div>

        {/* 接口地址 */}
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
            <Code className="h-4 w-4" />接口地址
            <InfoHint text="所有接口兼容 OpenAI 格式，客户端只需改 base_url。" />
          </div>
          <div className="space-y-1.5">
            {endpoints.map(ep => (
              <div key={ep.path} className="flex items-center gap-3 rounded bg-gray-800 px-3 py-2">
                <span className={`w-10 shrink-0 text-center text-xs font-mono rounded px-1 py-0.5 ${
                  ep.method === 'GET' ? 'bg-blue-900/40 text-blue-300' : 'bg-emerald-900/40 text-emerald-300'
                }`}>{ep.method}</span>
                <code className="flex-1 text-xs font-mono text-gray-300">{window.location.origin}{ep.path}</code>
                <span className="shrink-0 text-xs text-gray-500">{ep.desc}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 应用配置 */}
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-5">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
            <RefreshCw className="h-4 w-4" />应用配置
            <InfoHint text="热重载 = 不重启进程，重新读 config.json；完整重启 = 进程退出由 Supervisor 拉起。" />
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={reloadConfig} disabled={busy === 'reload'}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'reload' ? 'animate-spin' : ''}`} />热重载
            </button>
            <button onClick={restartService} disabled={busy === 'restart'}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 hover:text-red-300 rounded disabled:opacity-50 flex items-center gap-1">
              <Power className="h-3.5 w-3.5" />完整重启
            </button>
            <button onClick={resetConfig} disabled={busy === 'reset'}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-amber-900/40 hover:text-amber-300 rounded disabled:opacity-50 flex items-center gap-1">
              <RotateCcw className={`h-3.5 w-3.5 ${busy === 'reset' ? 'animate-spin' : ''}`} />恢复默认设置
            </button>
          </div>
        </div>
      </div>
    </div>
      </div>
  )
}
