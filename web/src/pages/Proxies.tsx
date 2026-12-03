import { useEffect, useState } from 'react'
import { Layers, Trash2, Upload, HelpCircle } from 'lucide-react'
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
  // 模板清单 + 每个模板当前引用的池（用于「应用到实例」）
  const [templates, setTemplates] = useState<string[]>([])
  const [templatePool, setTemplatePool] = useState<Record<string, string>>({})
  const [tplQuery, setTplQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [applyBusy, setApplyBusy] = useState(false)

  const loadPools = async () => {
    try {
      const r = await api.getProxyPools()
      setPools(r.pools ?? {})
      setPoolNames(Object.keys(r.pools ?? {}))
    } catch (e: any) { setMsg(`代理池读取失败：${e.message}`) }
  }

  const loadTemplates = async () => {
    try {
      const c = await api.getConfig()
      const pool: Record<string, string> = {}
      for (const i of c.instances ?? []) pool[i.template] = i.proxyPool ?? ''
      setTemplates((c.templates ?? []).map(t => t.name))
      setTemplatePool(pool)
    } catch (e: any) { setMsg(`读取配置失败：${e.message}`) }
  }
  useEffect(() => { loadPools(); loadTemplates() }, [])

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

  /** 把当前池应用到勾中的模板：这些模板下的实例都会走这个池。 */
  const applyToSelected = async (poolName: string) => {
    const chosen = [...selected]
    if (!chosen.length) { setMsg('先勾选要应用的模板'); return }
    setApplyBusy(true)
    try {
      const r = await api.applyProxyPool(poolName, chosen)
      setMsg(`池「${poolName}」已应用到 ${r.applied} 个实例`)
      setSelected(new Set())
      await loadTemplates()
    } catch (e: any) { setMsg(`应用失败：${e.message}`) } finally { setApplyBusy(false) }
  }

  const toggleTemplate = (t: string) =>
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(t)) next.delete(t); else next.add(t)
      return next
    })

  const visibleTemplates = templates.filter(t =>
    !tplQuery.trim() || t.toLowerCase().includes(tplQuery.trim().toLowerCase()),
  )

  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader icon={Layers} title="命名代理池" subtitle="跨实例复用的代理集合"
        hint="实例可引用某个池；支持 http/socks5，每行一个 host:port[:user:pass]。删除池不影响内联代理。" />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {/* 怎么用说明（默认折叠） */}
      <details className="mb-4 rounded-lg border border-gray-800 bg-gray-900/40 p-5 text-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2 font-semibold text-gray-200 [&::-webkit-details-marker]:hidden">
          <HelpCircle className="w-4 h-4 text-emerald-400" />怎么用
          <span className="text-xs font-normal text-gray-500">（代理池是什么 / Clash 怎么接）</span>
        </summary>
        <div className="mt-3 space-y-2 text-xs leading-relaxed text-gray-400">
          <p><span className="text-gray-200 font-medium">代理池是什么：</span>一组代理服务器（http / socks5）的集合，供多个实例共用。实例在配置里选一个池后，它发往上游的请求就都走池里的代理（轮询 / 随机挑一个）。一个池多个代理轮流用 = 换出口 IP；一组代理给多个供应商共用。</p>
          <p><span className="text-gray-200 font-medium">用 Clash 怎么接：</span>Clash 本身就是本地代理，默认监听 <code className="rounded bg-gray-800 px-1 py-0.5 text-emerald-300">127.0.0.1:7890</code>（混合端口，http+socks5）。把它当一个代理加进池即可：</p>
          <div className="rounded border border-gray-800 bg-gray-900/60 p-3 space-y-1 font-mono text-xs">
            <div className="text-gray-500"># 池名：clash</div>
            <div>127.0.0.1:7890        <span className="text-gray-600">← myrelay 和 Clash 同一台设备</span></div>
            <div>192.168.31.50:7890    <span className="text-gray-600">← Clash 在另一台设备，填它的局域网 IP</span></div>
          </div>
          <p>然后在<b className="text-gray-200">这个页面上直接点</b>：展开池 → 勾上要用的模板 → 点「应用到选中的 N 个模板」，这些模板的实例就都走这个池（全程不用改任何配置）。之后请求链路变成：<span className="text-gray-200">你的客户端 → myrelay（实例）→ Clash → 你的机场节点 → 上游</span>。要换出口，去 Clash 面板切节点 / 切订阅即可。</p>
          <p><span className="text-gray-200 font-medium">想轮换多个节点：</span>让 Clash 监听多个端口（如 7890 / 7891 / 7892，各绑不同节点或一个负载均衡组），把三行都加进池 → myrelay 轮询；或者如果你直接有一堆代理服务器，每行一个 <code className="rounded bg-gray-800 px-1 py-0.5 text-emerald-300">host:port:user:pass</code> 就行。</p>
        </div>
      </details>

      <div className="min-h-[460px] bg-gray-900 border border-gray-800 rounded-lg p-6 space-y-5">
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
            rows={6}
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

                    {/* 应用到实例（纯 UI 操作） */}
                    <div className="mt-3 space-y-2 border-t border-gray-800 pt-3">
                      <div className="text-xs text-gray-400">
                        应用到实例 <span className="text-gray-600">勾模板 → 这些模板的实例都走这个池</span>
                      </div>
                      <input
                        value={tplQuery}
                        onChange={e => setTplQuery(e.target.value)}
                        placeholder="搜索模板…"
                        className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                      />
                      <div className="grid max-h-44 grid-cols-1 gap-1 overflow-auto rounded border border-gray-800 p-2 sm:grid-cols-2 lg:grid-cols-3">
                        {visibleTemplates.map(t => (
                          <label key={t} className="flex cursor-pointer items-center gap-1.5 text-xs text-gray-300 hover:text-gray-100">
                            <input type="checkbox" checked={selected.has(t)} onChange={() => toggleTemplate(t)} className="accent-emerald-500" />
                            <span className="truncate">{t}</span>
                            {templatePool[t] ? (
                              <span className={`ml-auto shrink-0 text-[10px] ${templatePool[t] === name ? 'text-emerald-400' : 'text-gray-600'}`}>← {templatePool[t]}</span>
                            ) : (
                              <span className="ml-auto shrink-0 text-[10px] text-gray-700">直连</span>
                            )}
                          </label>
                        ))}
                        {!visibleTemplates.length && <div className="text-xs text-gray-600">没有匹配的模板</div>}
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={() => applyToSelected(name)} disabled={applyBusy || !selected.size}
                          className="rounded bg-emerald-700 px-3 py-1.5 text-sm hover:bg-emerald-600 disabled:opacity-50">
                          {applyBusy ? '应用中…' : `应用到选中的 ${selected.size} 个模板`}
                        </button>
                        {selected.size > 0 && (
                          <button onClick={() => setSelected(new Set())} className="text-xs text-gray-500 hover:text-gray-300">清空勾选</button>
                        )}
                      </div>
                    </div>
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