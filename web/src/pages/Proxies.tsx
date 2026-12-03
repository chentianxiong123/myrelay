import { useEffect, useState } from 'react'
import { Layers, Trash2, Upload } from 'lucide-react'
import InfoHint from '@/components/ui/InfoHint'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'

export default function ProxiesPage() {
  const [msg, setMsg] = useState('')
  const [pools, setPools] = useState<Record<string, { proxies: string[]; strategy: string; count: number }>>({})
  const [poolNames, setPoolNames] = useState<string[]>([])
  const [poolBusy, setPoolBusy] = useState<string | null>(null)
  const [poolName, setPoolName] = useState('')          // 新建/导入的池名
  const [poolText, setPoolText] = useState('')          // 批量导入文本
  const [poolScheme, setPoolScheme] = useState('http')  // 导入默认协议
  const [poolStrategy, setPoolStrategy] = useState('round-robin')
  const [expandedPool, setExpandedPool] = useState<string | null>(null)

  const loadPools = async () => {
    try {
      const r = await api.getProxyPools()
      setPools(r.pools ?? {})
      setPoolNames(Object.keys(r.pools ?? {}))
    } catch (e: any) { setMsg(`代理池读取失败：${e.message}`) }
  }
  useEffect(() => { loadPools() }, [])

  const importPool = async () => {
    const name = poolName.trim()
    if (!name) { setMsg('代理池：请先填池名'); return }
    if (!poolText.trim()) { setMsg('代理池：请粘贴代理列表（每行一个 host:port[:user:pass]）'); return }
    setPoolBusy('import')
    try {
      const r = await api.importProxyPool(name, poolText, poolScheme, poolStrategy)
      setMsg(`代理池「${name}」导入完成：+${r.added}，共 ${r.count}`)
      setPoolText('')
      await loadPools()
    } catch (e: any) { setMsg(`代理池导入失败：${e.message}`) } finally { setPoolBusy(null) }
  }

  const removePool = async (name: string) => {
    if (!confirm(`删除代理池「${name}」？引用它的实例将回退到内联代理。`)) return
    setPoolBusy(name)
    try {
      await api.deleteProxyPool(name)
      setMsg(`代理池「${name}」已删除`)
      await loadPools()
    } catch (e: any) { setMsg(`删除代理池失败：${e.message}`) } finally { setPoolBusy(null) }
  }

  const removeProxy = async (name: string, idx: number) => {
    const cur = pools[name]?.proxies ?? []
    const next = cur.filter((_, i) => i !== idx)
    setPoolBusy(name)
    try {
      await api.saveProxyPool(name, next, pools[name]?.strategy)
      await loadPools()
    } catch (e: any) { setMsg(`移除代理失败：${e.message}`) } finally { setPoolBusy(null) }
  }

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader icon={Layers} title="命名代理池" subtitle="跨实例复用的代理集合"
        hint="实例可引用某个池；支持 http/socks5，每行一个 host:port[:user:pass]。删除池不影响内联代理。" />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
            <Layers className="w-4 h-4" />命名代理池
            <InfoHint text="跨实例复用的代理集合；实例可引用某个池。支持 http/socks5，每行一个 host:port[:user:pass]。" />
          </div>
          <span className="text-xs text-gray-500">{poolNames.length} 个池</span>
        </div>

        {/* 批量导入 */}
        <div className="mb-3 space-y-2">
          <div className="flex gap-2">
            <input
              value={poolName}
              onChange={e => setPoolName(e.target.value)}
              placeholder="池名（如 家宽 / 机场A）"
              className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
            />
            <select
              value={poolScheme}
              onChange={e => setPoolScheme(e.target.value)}
              className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
              title="无 scheme 前缀的行默认用这个协议"
            >
              <option value="http">http</option>
              <option value="socks5">socks5</option>
            </select>
            <select
              value={poolStrategy}
              onChange={e => setPoolStrategy(e.target.value)}
              className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
              title="轮换策略"
            >
              <option value="round-robin">轮询</option>
              <option value="random">随机</option>
            </select>
          </div>
          <textarea
            value={poolText}
            onChange={e => setPoolText(e.target.value)}
            placeholder={'每行一个代理：\nhost:port:user:pass\nhost:port\nsocks5://host:port\n# 注释行忽略'}
            rows={3}
            className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-xs"
          />
          <button onClick={importPool} disabled={poolBusy === 'import'}
            className="inline-flex items-center gap-1 rounded bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-50">
            <Upload className="w-4 h-4" />{poolBusy === 'import' ? '导入中…' : '批量导入到池'}
          </button>
        </div>

        {/* 池列表 */}
        <div className="space-y-2">
          {poolNames.length === 0 && (
            <div className="rounded border border-dashed border-gray-800 px-3 py-4 text-center text-xs text-gray-500">
              还没有命名代理池。填池名 + 粘贴列表后点「批量导入到池」。
            </div>
          )}
          {poolNames.map(name => {
            const pool = pools[name]
            const open = expandedPool === name
            return (
              <div key={name} className="rounded-lg border border-gray-800 bg-gray-900/40">
                <button onClick={() => setExpandedPool(open ? null : name)}
                  className="flex w-full items-center justify-between px-3 py-2 text-sm hover:bg-gray-800/40">
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-gray-200">{name}</span>
                    <span className="text-xs text-gray-500">{pool?.count ?? 0} 个 · {pool?.strategy === 'random' ? '随机' : '轮询'}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="text-gray-500">{open ? '▲' : '▼'}</span>
                  </span>
                </button>
                <button onClick={e => { e.stopPropagation(); removePool(name) }} disabled={poolBusy === name}
                  className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50 px-3 pb-2">
                  删除池
                </button>
                {open && (
                  <div className="border-t border-gray-800 px-3 py-2 space-y-1">
                    {(pool?.proxies ?? []).length === 0 && <div className="text-xs text-gray-500">空池</div>}
                    {(pool?.proxies ?? []).map((p, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs text-gray-300">{p}</span>
                        <button onClick={() => removeProxy(name, idx)} className="text-xs text-gray-500 hover:text-red-400 shrink-0">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}