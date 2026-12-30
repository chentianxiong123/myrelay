import { useApp } from '@/ThemeProvider'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, Pencil, Plug, Trash2, Upload, Zap, Settings, Plus, X, ChevronDown, Network } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'
import { fmtCooldown } from '@/lib/utils'

type ExitInfo = {
  url: string
  worker?: boolean
  provider?: string
  type: string
  isActive: boolean
  noProxy: string
  bound: number
  pools: string[]
  health: { cooldownLeftMs: number; fails: number } | null
  meta?: { ip?: string; ipAt?: number; okSince?: number; lastFailAt?: number } | null
}
type PoolInfo = {
  exits: string[]
  worker?: boolean
  isActive: boolean
  strategy: string
  retryAttempts: number
  noProxy: string
  bound: number
  members: Array<{ name: string; url: string; isActive: boolean; health: { cooldownLeftMs: number; fails: number } | null; meta?: { ip?: string } | null }>
}
type TestRes = { ok: boolean; latencyMs?: number; ip?: string; warning?: string; error?: string }
type StreamResult = { ok: boolean; status?: number; elapsedMs?: number; error?: string }


export default function ProxiesPage() {
  const { t } = useApp()
  const [tab, setTab] = useState<'exits' | 'pools'>('exits')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const [exits, setExits] = useState<Record<string, ExitInfo>>({})
  const [pools, setPools] = useState<Record<string, PoolInfo>>({})
  const [instances, setInstances] = useState<Array<{ id: string; name?: string; proxyPool?: string; exit?: string }>>([])

  /** 出口单测结果 */
  const [exitTest, setExitTest] = useState<Record<string, TestRes>>({})
  /** 池的测试结果：连通性 / 实例内部测试 */
  const [poolConn, setPoolConn] = useState<Record<string, Record<string, TestRes>>>({})
  const [poolInst, setPoolInst] = useState<Record<string, { instanceId: string; results: Record<string, StreamResult> }>>({})
  /** worker 池测额度时选的实例（未绑定池也要能测） */
  const [workerTestInst, setWorkerTestInst] = useState<Record<string, string>>({})
  const [progress, setProgress] = useState<{ pool: string; kind: 'conn' | 'inst'; done: number; total: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  // 出口弹窗
  const [showExitForm, setShowExitForm] = useState(false)
  const [editingExit, setEditingExit] = useState<string | null>(null)
  const [exitName, setExitName] = useState('')
  const [exitUrl, setExitUrl] = useState('')
  const [exitType, setExitType] = useState('http')
  const [exitActive, setExitActive] = useState(true)

  // 池弹窗
  const [showPoolForm, setShowPoolForm] = useState(false)
  const [editingPool, setEditingPool] = useState<string | null>(null)
  const [poolName, setPoolName] = useState('')
  const [poolExits, setPoolExits] = useState<string[]>([])
  const [poolStrategy, setPoolStrategy] = useState('random')
  const [poolRetry, setPoolRetry] = useState('1')
  const [poolActive, setPoolActive] = useState(true)

  // 注入弹窗
  const [injectPool, setInjectPool] = useState<string | null>(null)
  const [injectPicked, setInjectPicked] = useState<string[]>([])
  const [injectUrls, setInjectUrls] = useState('')
  const [injectScheme, setInjectScheme] = useState('http')

  // 高级设置（mihomo 同步 + 批量导入）
  const [showSettings, setShowSettings] = useState(false)
  const [showMihomoHelp, setShowMihomoHelp] = useState(false)
  const [showDocs, setShowDocs] = useState(false)
  const [syncCfg, setSyncCfg] = useState<Record<string, any>>({ mode: 'file', path: '/etc/mihomo/config.yaml', url: '', controller: '127.0.0.1:9090', secret: '', host: '127.0.0.1', prefix: '', overwrite: false, pool: '' })
  const [importPrefix, setImportPrefix] = useState('')
  const [importText, setImportText] = useState('')
  const [importScheme, setImportScheme] = useState('http')

  const loadAll = async () => {
    try {
      const [e, p, c] = await Promise.all([api.getExits(), api.getProxyPools(), api.getConfig()])
      setExits(e.exits ?? {})
      setPools(p.pools ?? {})
      setInstances((c.instances ?? []).map((i: any) => ({ id: i.id, name: i.name, proxyPool: i.proxyPool, exit: i.exit })))
    } catch (e: any) {
      setMsg(`加载失败：${e.message}`)
    }
  }
  useEffect(() => { loadAll() }, [])

  // 出口页只列真实端口出口；worker 节点（IN-USER 虚拟出口）归到池页
  const exitNames = useMemo(() => Object.keys(exits).filter(n => !exits[n].worker).sort((a, b) => {
    const pa = Number((exits[a].url.match(/:(\d+)\/?$/) ?? [])[1] ?? 0)
    const pb = Number((exits[b].url.match(/:(\d+)\/?$/) ?? [])[1] ?? 0)
    return pa - pb || a.localeCompare(b)
  }), [exits])
  const poolNames = useMemo(() => Object.keys(pools).sort((a, b) => {
    if (a === '全部出口') return -1
    if (b === '全部出口') return 1
    return a.localeCompare(b)
  }), [pools])
  const workerPoolNames = useMemo(() => poolNames.filter(n => pools[n].worker), [pools, poolNames])
  const plainPoolNames = useMemo(() => poolNames.filter(n => !pools[n].worker), [pools, poolNames])
  // ---------- 出口操作 ----------
  const openExitCreate = () => {
    setEditingExit(null); setExitName(''); setExitUrl(''); setExitType('http'); setExitActive(true); setShowExitForm(true)
  }
  const openExitEdit = (name: string) => {
    const ex = exits[name]
    setEditingExit(name); setExitName(name); setExitUrl(ex.url); setExitType(ex.type === 'socks5' ? 'socks5' : ex.type === 'ech' ? 'ech' : ex.type === 'local' ? 'local' : 'http'); setExitActive(ex.isActive); setShowExitForm(true)
  }
  const saveExit = async () => {
    if (!exitName.trim() || !exitUrl.trim()) { setMsg('出口名和连接串不能为空'); return }
    setBusy('save-exit'); setMsg('')
    try {
      await api.saveExit(editingExit ?? exitName.trim(), { url: exitUrl.trim(), type: exitType, isActive: exitActive })
      setShowExitForm(false); setMsg(editingExit ? '已保存出口' : '已创建出口'); await loadAll()
    } catch (e: any) { setMsg(`失败：${e.message}`) } finally { setBusy(null) }
  }
  const toggleExit = async (name: string) => {
    const ex = exits[name]
    setBusy(name)
    try { await api.saveExit(name, { url: ex.url, type: ex.type, isActive: !ex.isActive }); await loadAll() }
    catch (e: any) { setMsg(`失败：${e.message}`) } finally { setBusy(null) }
  }
  const removeExit = async (name: string) => {
    if (!confirm(`删除出口 "${name}"？`)) return
    setBusy(name)
    try { await api.deleteExit(name); setMsg('已删除出口'); await loadAll() }
    catch (e: any) { setMsg(`删除失败：${e.message}`) } finally { setBusy(null) }
  }
  const testExit = async (name: string) => {
    setBusy(name)
    try {
      const r = await api.testExit({ name })
      setExitTest(t0 => ({ ...t0, [name]: r }))
    } catch (e: any) { setExitTest(t0 => ({ ...t0, [name]: { ok: false, error: e.message } })) }
    finally { setBusy(null) }
  }
  const testAllExits = async () => {
    setBusy('__all-exits__')
    setExitTest({})
    try {
      for (const n of exitNames) {
        try { const r = await api.testExit({ name: n }); setExitTest(t0 => ({ ...t0, [n]: r })) }
        catch (e: any) { setExitTest(t0 => ({ ...t0, [n]: { ok: false, error: e.message } })) }
      }
    } finally { setBusy(null) }
  }

  // ---------- 池操作 ----------
  const openPoolCreate = () => {
    setEditingPool(null); setPoolName(''); setPoolExits([]); setPoolStrategy('random'); setPoolRetry('1'); setPoolActive(true); setShowPoolForm(true)
  }
  const openPoolEdit = (name: string) => {
    const p = pools[name]
    setEditingPool(name); setPoolName(name); setPoolExits(p.exits ?? []); setPoolStrategy(p.strategy ?? 'random'); setPoolRetry(String(p.retryAttempts ?? 1)); setPoolActive(p.isActive); setShowPoolForm(true)
  }
  const savePool = async () => {
    if (!poolName.trim()) { setMsg('池名不能为空'); return }
    setBusy('save-pool'); setMsg('')
    try {
      await api.saveProxyPool(editingPool ?? poolName.trim(), {
        exits: poolExits, strategy: poolStrategy,
        retryAttempts: Number(poolRetry) || 0, isActive: poolActive,
      })
      setShowPoolForm(false); setMsg(editingPool ? '已保存代理池' : '已创建代理池'); await loadAll()
    } catch (e: any) { setMsg(`失败：${e.message}`) } finally { setBusy(null) }
  }
  const togglePool = async (name: string) => {
    const p = pools[name]
    setBusy(name)
    try { await api.saveProxyPool(name, { exits: p.exits, strategy: p.strategy, retryAttempts: p.retryAttempts, isActive: !p.isActive }); await loadAll() }
    catch (e: any) { setMsg(`失败：${e.message}`) } finally { setBusy(null) }
  }
  const removePool = async (name: string) => {
    if (!confirm(`删除代理池 "${name}"？`)) return
    setBusy(name)
    try { await api.deleteProxyPool(name); setMsg('已删除代理池'); await loadAll() }
    catch (e: any) { setMsg(`删除失败：${e.message}`) } finally { setBusy(null) }
  }
  const openInject = (name: string) => {
    setInjectPool(name); setInjectPicked([]); setInjectUrls(''); setInjectScheme('http')
  }
  const doInject = async () => {
    if (!injectPool) return
    setBusy('inject'); setMsg('')
    try {
      const r = await api.injectProxyPool(injectPool, { exits: injectPicked, urls: injectUrls, scheme: injectScheme })
      setInjectPool(null); setMsg(`已注入 ${r.added} 个出口（新建 ${r.created} 个）`); await loadAll()
    } catch (e: any) { setMsg(`注入失败：${e.message}`) } finally { setBusy(null) }
  }
  const testPoolConnectivity = async (pool: string) => {
    const ac = new AbortController(); abortRef.current = ac
    setBusy(`conn:${pool}`)
    setPoolConn(c => ({ ...c, [pool]: {} }))
    setProgress({ pool, kind: 'conn', done: 0, total: pools[pool]?.exits?.length ?? 0 })
    try {
      await api.testPoolConnectivityStream(pool, ev => {
        if (ev.type === 'start') setProgress({ pool, kind: 'conn', done: 0, total: Number(ev.total) || 0 })
        else if (ev.type === 'result') {
          setPoolConn(c => ({ ...c, [pool]: { ...(c[pool] ?? {}), [ev.name]: { ok: ev.ok, latencyMs: ev.latencyMs, error: ev.error } } }))
          setProgress(p => p ? { ...p, done: p.done + 1 } : p)
        } else if (ev.type === 'done') {
          setMsg(`池「${pool}」连通性：${ev.reachable}/${ev.total} 可达`)
        }
      }, ac.signal)
    } catch (e: any) {
      setMsg(e?.name === 'AbortError' ? '已取消' : `测试失败：${e.message}`)
    } finally {
      setBusy(null); setProgress(null); abortRef.current = null
      await loadAll()
    }
  }

  const testPoolInstance = async (pool: string, instanceId: string) => {
    const ac = new AbortController(); abortRef.current = ac
    setBusy(`inst:${pool}`)
    setPoolInst(s => ({ ...s, [pool]: { instanceId, results: {} } }))
    setProgress({ pool, kind: 'inst', done: 0, total: pools[pool]?.exits?.length ?? 0 })
    try {
      await api.testPoolInstanceStream(pool, instanceId, undefined, ev => {
        if (ev.type === 'start') setProgress({ pool, kind: 'inst', done: 0, total: Number(ev.total) || 0 })
        else if (ev.type === 'result') {
          setPoolInst(s => ({ ...s, [pool]: { instanceId, results: { ...(s[pool]?.results ?? {}), [ev.name]: { ok: ev.ok, status: ev.status, elapsedMs: ev.elapsedMs, error: ev.error } } } }))
          setProgress(p => p ? { ...p, done: p.done + 1 } : p)
        } else if (ev.type === 'done') {
          setMsg(`池「${pool}」内部测试（${instanceId}）：${ev.usable}/${ev.total} 可用`)
        }
      }, ac.signal)
    } catch (e: any) {
      setMsg(e?.name === 'AbortError' ? '已取消' : `测试失败：${e.message}`)
    } finally {
      setBusy(null); setProgress(null); abortRef.current = null
      await loadAll()
    }
  }

  // ---------- 高级：批量导入出口 / mihomo 同步 ----------
  const importExits = async () => {
    if (!importPrefix.trim() || !importText.trim()) { setMsg('前缀和出口列表不能为空'); return }
    setBusy('import')
    try {
      const r = await api.importExits(importPrefix.trim(), importText, importScheme)
      setMsg(`已导入 ${r.created} 个出口`); setImportPrefix(''); setImportText(''); await loadAll()
    } catch (e: any) { setMsg(`导入失败：${e.message}`) } finally { setBusy(null) }
  }
  const syncMihomo = async () => {
    setBusy('sync')
    try {
      const d = await api.syncMihomo(syncCfg)
      setMsg(d.ok ? `同步完成：新建 ${d.created}，更新 ${d.updated}，未变 ${d.unchanged}（出口合计 ${d.exits ?? '?'}）` : d.error ?? '同步失败')
      if (d.ok) await loadAll()
    } catch (e: any) { setMsg(`同步失败：${e.message}`) } finally { setBusy(null) }
  }
  const loadMihomoCfg = async () => {
    try { const c = await api.getMihomoSync(); setSyncCfg(s => ({ ...s, ...c })) } catch { /* ignore */ }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl">
        <PageHeader
          icon={Layers}
          title={t('代理')}
          actions={
            <>
              <button
                onClick={() => setShowDocs(true)}
                className="inline-flex items-center gap-1.5 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
                title={t('出口 / 池 / 额度的说明')}
              >
                <Network className="h-3.5 w-3.5" />{t('说明')}
              </button>
              <button
                onClick={() => { setShowSettings(true); loadMihomoCfg() }}
                className="inline-flex items-center gap-1.5 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
              >
                <Settings className="h-3.5 w-3.5" />{t('高级')}
              </button>
              {tab === 'exits' ? (
                <>
                  <button
                    onClick={testAllExits}
                    disabled={busy !== null || !exitNames.length}
                    className="inline-flex items-center gap-1.5 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    <Zap className="h-3.5 w-3.5" />{busy === '__all-exits__' ? t('测速中…') : t('全部测速')}
                  </button>
                  <button
                    onClick={openExitCreate}
                    className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500"
                  >
                    <Plus className="h-3.5 w-3.5" />{t('新建出口')}
                  </button>
                </>
              ) : (
                <button
                  onClick={openPoolCreate}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500"
                >
                  <Plus className="h-3.5 w-3.5" />{t('新建代理池')}
                </button>
              )}
            </>
          }
        />

        {/* Tab 切换 */}
        <div className="mb-4 flex gap-2 border-b border-gray-800">
          {([['exits', `出口（${exitNames.length}）`], ['pools', `代理池（${poolNames.length}）`]] as const).map(([id, label]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${
                tab === id ? 'border-emerald-500 text-emerald-300' : 'border-transparent text-gray-400 hover:text-gray-200'
              }`}
            >{label}</button>
          ))}
        </div>

        {msg && (
          <div className="mb-4 rounded border border-emerald-900/60 bg-emerald-950/40 p-3 text-sm text-emerald-200">{msg}</div>
        )}

        {/* ========== 出口页（稳定 IP） ========== */}
        {tab === 'exits' && (
          !exitNames.length ? (
            <div className="rounded-lg border border-dashed border-gray-800 p-8 text-center text-sm text-gray-500">
              {t('还没有出口。点击「新建出口」创建，或在「高级」中批量导入 / mihomo 同步。')}
            </div>
          ) : (
            <>
              <div className="space-y-2">
                {exitNames.map(name => {
                  const ex = exits[name]
                  const tr = exitTest[name]
                  const ip = tr?.ip || ex.meta?.ip || ''
                  const cd = ex.health && ex.health.cooldownLeftMs > 0 ? Math.ceil(ex.health.cooldownLeftMs / 1000) : 0
                  const since = ex.meta?.okSince ? Date.now() - ex.meta.okSince : 0
                  // 信息行用「 · 」拼接，避免未绑定时开头出现孤立的 ·
                  const infoParts = [
                    ex.bound > 0 ? `${ex.bound}${t('个实例')}` : (ex.pools.length === 0 ? t('未使用') : ''),
                    ex.health?.fails ? `${t('失败')} ${ex.health.fails}` : '',
                    since > 0 ? `${t('连续可用')} ${fmtCooldown(since)}` : '',
                  ].filter(Boolean)
                  return (
                    <div key={name} className="rounded-lg border border-gray-800 bg-gray-900/60">
                      <div className="flex flex-wrap items-start gap-3 px-4 py-3">
                        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${ex.isActive ? (cd ? 'bg-amber-400' : 'bg-emerald-400') : 'bg-gray-600'}`} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-gray-100">{name}</span>
                            {!ex.isActive && (
                              <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-500">{t('停用')}</span>
                            )}
                            {cd > 0 && (
                              <span className="rounded bg-amber-900/40 px-1.5 py-0.5 text-[10px] text-amber-300" title={t('连通性冷却中')}>
                                {t('冷却')} {cd}s
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className={ip ? 'font-mono text-lg text-emerald-300' : 'text-sm text-gray-600'}>{ip || t('未测')}</span>
                            <span className="font-mono text-[11px] text-gray-600" title={ex.url}>{t('端口')} {(ex.url.match(/:(\d+)\/?$/) ?? [])[1] ?? ex.url}</span>
                          </div>
                          {infoParts.length > 0 && (
                            <div className="mt-1 text-xs text-gray-500">{infoParts.join(' · ')}</div>
                          )}
                        </div>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <button onClick={() => testExit(name)} disabled={busy === name}
                            className="inline-flex items-center gap-1 rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50" title={t('测试连接')}>
                            <Plug className="h-3.5 w-3.5" />{busy === name ? t('测速中…') : t('测速')}
                          </button>
                          <button onClick={() => openExitEdit(name)} className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700" title={t('编辑')}>
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button onClick={() => toggleExit(name)} className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700">
                            {ex.isActive ? t('停用') : t('启用')}
                          </button>
                          <button onClick={() => removeExit(name)} className="rounded bg-gray-800 px-2 py-1 text-xs text-red-400 hover:bg-red-900/40" title={t('删除')}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </span>
                      </div>
                      {tr && (
                        <div className="px-4 pb-2 text-xs">
                          {tr.ok ? (
                            <span className="text-emerald-400">
                              {t('通 ·')}{typeof tr.latencyMs === 'number' ? `${tr.latencyMs}ms` : '—'}
                              {tr.warning ? <span className="ml-2 text-amber-400">{tr.warning}</span> : null}
                            </span>
                          ) : (
                            <span className="text-red-400">{t('不通')}{tr.error ? `：${tr.error}` : ''}</span>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )
        )}

        {/* ========== 代理池页（轮换 + 连通性） ========== */}
        {tab === 'pools' && (
          !poolNames.length ? (
            <div className="rounded-lg border border-dashed border-gray-800 p-8 text-center text-sm text-gray-500">
              {t('还没有代理池。点击「新建代理池」，再从出口列表里批量注入出口。')}
            </div>
          ) : (
            <div className="space-y-3">
              {poolNames.map(name => {
                const p = pools[name]
                const conn = poolConn[name]
                const inst = poolInst[name]
                const boundInsts = instances.filter(i => i.proxyPool === name)
                const connOk = conn ? Object.values(conn).filter(r => r.ok).length : null
                /** 连通可用数：启用 + 未被连通性冷却 */
                const availCount = p.members.filter(m => m.isActive && !(m.health && m.health.cooldownLeftMs > 0)).length
                return (
                  <div key={name} className="rounded-lg border border-gray-800 bg-gray-900/60">
                    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${p.isActive ? 'bg-emerald-400' : 'bg-gray-600'}`} />
                      <span className="font-medium text-gray-100">{name}</span>
                      {p.worker && (
                        <span
                          title={t('mihomo 订阅级池：每个节点是一个 IN-USER 用户名，走 1 个 worker 端口')}
                          className="rounded bg-sky-900/40 px-1.5 py-0.5 text-[10px] text-sky-300"
                        >{t('mihomo 订阅')}</span>
                      )}
                      <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-400">{p.strategy}</span>
                      <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-400">{t('重试')} {p.retryAttempts}</span>
                      <span className="text-xs text-gray-500">{p.bound}{t('个实例使用中')}</span>
                      {connOk !== null && <span className="text-xs text-emerald-400">{t('连通')} {connOk}/{p.exits.length}</span>}
                      <span className="ml-auto flex flex-wrap items-center gap-1.5">
                        {!p.worker && (
                        <button
                          onClick={() => testPoolConnectivity(name)}
                          disabled={busy !== null}
                          className="inline-flex items-center gap-1 rounded bg-gray-800 px-2 py-1 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                          title={t('测连通性（筛掉死出口）')}
                        >
                          <Network className="h-3.5 w-3.5" />
                          {busy === `conn:${name}` && progress ? `${progress.done}/${progress.total}` : t('测连通性')}
                        </button>
                        )}
                        {!p.worker && (
                        <button onClick={() => openInject(name)} className="inline-flex items-center gap-1 rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700">
                          <Upload className="h-3.5 w-3.5" />{t('注入出口')}
                        </button>
                        )}
                        {!p.worker && (
                        <button onClick={() => openPoolEdit(name)} className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700">
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        )}
                        {!p.worker && (
                        <button onClick={() => removePool(name)} className="rounded bg-gray-800 px-2 py-1 text-xs text-red-400 hover:bg-red-900/40">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                        )}
                      </span>
                    </div>

                    {/* 连通可用数（worker 池是 IN-USER 节点，没有连通性筛选，只报节点数） */}
                    <div className="flex flex-wrap items-baseline gap-2 border-t border-gray-800/60 px-4 py-2">
                      {p.worker ? (
                        <>
                          <span className="font-mono text-lg text-emerald-300">{p.exits.length}</span>
                          <span className="text-xs text-gray-500">{t('个节点')}</span>
                        </>
                      ) : (
                        <>
                          <span className="font-mono text-lg text-emerald-300">{availCount}</span>
                          <span className="text-xs text-gray-500">/ {p.exits.length} {t('连通')}</span>
                        </>
                      )}
                    </div>

                    {/* 内部测试：绑池实例 × 池内出口（额度筛） */}
                    {(boundInsts.length > 0 || p.worker) && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-gray-800/60 px-4 py-2 text-xs">
                        <span className="text-gray-500">{t('额度测试')}：</span>
                        {p.worker && (
                          <>
                            <select
                              value={workerTestInst[name] ?? ''}
                              onChange={e => setWorkerTestInst(s => ({ ...s, [name]: e.target.value }))}
                              className="rounded border border-gray-700 bg-gray-800 px-1.5 py-1 text-xs"
                            >
                              <option value="">{t('选实例')}</option>
                              {instances.map(i => <option key={i.id} value={i.id}>{i.name || i.id}</option>)}
                            </select>
                            <button
                              onClick={() => { const id = workerTestInst[name]; if (id) testPoolInstance(name, id) }}
                              disabled={busy !== null || !workerTestInst[name]}
                              className="rounded border border-emerald-800/60 bg-emerald-950/30 px-2 py-1 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
                            >
                              {t('测额度')}
                            </button>
                          </>
                        )}
                        {boundInsts.map(bi => (
                          <button
                            key={bi.id}
                            onClick={() => testPoolInstance(name, bi.id)}
                            disabled={busy !== null}
                            className="rounded border border-emerald-800/60 bg-emerald-950/30 px-2 py-1 text-emerald-300 hover:bg-emerald-900/40 disabled:opacity-50"
                            title={t('用这个实例的身份对池内每个出口跑真实测试，筛掉额度耗尽的出口')}
                          >
                            {busy === `inst:${name}` && inst?.instanceId === bi.id && progress
                              ? `${bi.name || bi.id} ${progress.done}/${progress.total}`
                              : t('测额度')} {bi.name || bi.id}
                          </button>
                        ))}
                        {busy === `conn:${name}` && (
                          <button onClick={() => abortRef.current?.abort()} className="text-red-400 hover:text-red-300">{t('停止')}</button>
                        )}
                      </div>
                    )}

                    {/* 成员列表：连通性 */}
                    {p.exits.length > 0 && (
                      <details className="border-t border-gray-800/60 px-4 py-2">
                        <summary className="cursor-pointer text-xs text-gray-500">{t('成员出口')}（{p.exits.length}）</summary>
                        <div className="mt-2 max-h-80 space-y-1 overflow-y-auto">
                          {(p.worker ? p.members.slice(0, 200) : p.members).map(m => {
                            const cr = conn?.[m.name]
                            const ir = inst?.results?.[m.name]
                            const down = m.health && m.health.cooldownLeftMs > 0
                            return (
                              <div key={m.name} className="flex flex-wrap items-center gap-2 text-xs">
                                <span className={`h-1.5 w-1.5 rounded-full ${down ? 'bg-red-400' : 'bg-emerald-400'}`} />
                                <span className="text-gray-300">{m.name}</span>
                                {m.meta?.ip && <span className="font-mono text-gray-500">{m.meta.ip}</span>}
                                {down && <span className="text-red-400">{t('不通')} {Math.ceil(m.health!.cooldownLeftMs / 1000)}s</span>}
                                {cr && (cr.ok ? <span className="text-emerald-400">{t('连通')} {cr.latencyMs}ms</span> : <span className="text-red-400">{t('不通')}</span>)}
                                {ir && (ir.ok ? <span className="text-emerald-400">{t('可用')}{ir.elapsedMs ? ` ${ir.elapsedMs}ms` : ''}</span> : <span className="text-red-400">{t('不可用')} {ir.status ?? ''}</span>)}
                              </div>
                            )
                          })}
                        </div>
                        {p.worker && p.members.length > 200 && (
                          <div className="mt-1 text-[11px] text-gray-600">{t('只显示前 200 / 共')} {p.members.length}</div>
                        )}
                      </details>
                    )}
                  </div>
                )
              })}
            </div>
          )
        )}

      </div>

      {/* 说明：出口 / 池 / 额度 三层模型 */}
      {showDocs && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowDocs(false)}>
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{t('代理：出口 / 池 / 额度 说明')}</h3>
              <button onClick={() => setShowDocs(false)} className="text-gray-500 hover:text-gray-300"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-4 text-xs leading-relaxed text-gray-400">
              <section>
                <h4 className="mb-1 font-semibold text-gray-200">{t('一、三层模型')}</h4>
                <table className="w-full border-collapse text-left">
                  <thead className="text-gray-500">
                    <tr><th className="border-b border-gray-800 py-1 pr-2">{t('层')}</th><th className="border-b border-gray-800 py-1 pr-2">{t('归谁')}</th><th className="border-b border-gray-800 py-1">{t('是什么')}</th></tr>
                  </thead>
                  <tbody>
                    <tr><td className="border-b border-gray-800 py-1 pr-2 text-gray-300">{t('出口')}</td><td className="border-b border-gray-800 py-1 pr-2">mihomo</td><td className="border-b border-gray-800 py-1">{t('listeners 端口级：1 个端口 = 1 个固定节点 = 稳定 IP')}</td></tr>
                    <tr><td className="border-b border-gray-800 py-1 pr-2 text-gray-300">{t('池')}</td><td className="border-b border-gray-800 py-1 pr-2">mihomo 订阅/组</td><td className="border-b border-gray-800 py-1">{t('proxy-provider（订阅）或 proxy-group（组）—— 一堆节点')}</td></tr>
                    <tr><td className="py-1 pr-2 text-gray-300">{t('额度')}</td><td className="py-1 pr-2">myrelay</td><td className="py-1">{t('pairHealth（实例 × 出口）内部管理，不侵入 mihomo')}</td></tr>
                  </tbody>
                </table>
              </section>

              <section>
                <h4 className="mb-1 font-semibold text-gray-200">{t('二、怎么绑定 mihomo')}</h4>
                <p>{t('「高级」里填：controller 地址（默认 127.0.0.1:9090）+ secret（mihomo 的 external-controller secret）；出口 = 扫 config.yaml 的 listeners 块。')}</p>
                <pre className="mt-1 rounded bg-gray-950 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`# mihomo 配置（/etc/mihomo/config.yaml）
external-controller: 127.0.0.1:9090
secret: "你的secret"

listeners:
  - name: 香港01直连
    type: http
    port: 10000
    proxy: 香港01直连`)}
                </pre>
              </section>

              <section>
                <h4 className="mb-1 font-semibold text-gray-200">{t('三、按节点发请求（IN-USER worker）')}</h4>
                <p>{t('mihomo 的出口只能按端口指定（1 端口 = 1 节点）。节点几千个时端口会爆。解法：1 个 worker listener + N 个用户名 + IN-USER 规则 —— 连接 http://uN:pass@127.0.0.1:10030 就等于走第 N 个节点。')}</p>
                <pre className="mt-1 rounded bg-gray-950 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`listeners:
  - name: worker
    type: http
    port: 10030
    listen: 127.0.0.1
    rule: worker
    users: [{ username: u1, password: pass }, ...]
sub-rules:
  worker:
    - IN-USER,u1,w1
    - IN-USER,u2,w2
    - MATCH,DIRECT`)}
                </pre>
                <p className="mt-1">{t('myrelay 读 worker-map.json（user → provider/name）把节点变成「虚拟出口」，测额度/冷却逻辑直接复用。')}</p>
                <button
                  onClick={async () => {
                    setBusy('worker-sync')
                    try {
                      const r = await api.mihomoWorkerSync({})
                      setMsg(`worker 已同步：${r.nodes} 节点 / ${r.users} 用户`)
                    } catch (e: any) { setMsg(`worker 同步失败：${e.message}`) }
                    finally { setBusy(null) }
                  }}
                  disabled={busy !== null}
                  className="mt-2 rounded bg-sky-800 px-2 py-1 text-sky-200 hover:bg-sky-700 disabled:opacity-50"
                >
                  {busy === 'worker-sync' ? t('同步中…') : t('重新生成 worker 配置（订阅刷新后跑）')}
                </button>
              </section>

              <section>
                <h4 className="mb-1 font-semibold text-gray-200">{t('四、测额度')}</h4>
                <p>{t('在「代理池」页：选一个池 → 选实例 → 点「测额度」。会用该实例身份对池内每个出口发一次真实请求（200 = 有额度 / 429 = 额度耗尽），结果写 pairHealth 冷却，选路自动避开。')}</p>
                <p className="mt-1 text-amber-400">{t('注意：测额度 = 真实请求，会消耗上游额度。2767 节点全量测约 30 分钟（并发 3）。')}</p>
              </section>

              <section>
                <h4 className="mb-1 font-semibold text-gray-200">{t('五、常见坑')}</h4>
                <ul className="list-disc pl-4 space-y-0.5">
                  <li>{t('IN-USER 规则要 mode: rule（global 模式不走 rules）')}</li>
                  <li>{t('listeners[].users 是每个 listener 自己的用户名表（不是全局 authentication）')}</li>
                  <li>{t('规则目标必须是顶层 proxy 或 proxy-group（订阅里的节点名不在顶层表里）')}</li>
                  <li>{t('节点名跨订阅会重复（NoMoreWalls 与 ermaozi 有 189 个同名）→ 出口名用 provider/name')}</li>
                  <li>{t('订阅刷新后节点名会变 → 要重跑 worker 生成')}</li>
                </ul>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* 出口弹窗 */}
      {showExitForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowExitForm(false)}>
          <div className="w-full max-w-lg rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{editingExit ? `${t('编辑出口')}：${editingExit}` : t('新建出口')}</h3>
              <button onClick={() => setShowExitForm(false)} className="text-gray-500 hover:text-gray-300"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-xs text-gray-500">{t('出口名')}</label>
                  <input value={exitName} onChange={e => setExitName(e.target.value)} disabled={!!editingExit}
                    placeholder={t('如 香港03直连')} className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-500">{t('类型')}</label>
                  <select value={exitType} onChange={e => setExitType(e.target.value)} className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm">
                    <option value="http">http</option>
                    <option value="socks5">socks5</option>
                    <option value="ech">ech</option>
                    <option value="local">本机直连</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-500">{t('连接串（1:1）')}</label>
                <input value={exitUrl} onChange={e => setExitUrl(e.target.value)} placeholder="http://127.0.0.1:10002 或 socks5://user:pass@host:port"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 font-mono text-sm" />
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-400">
                <input type="checkbox" checked={exitActive} onChange={e => setExitActive(e.target.checked)} className="accent-emerald-500" />{t('启用')}
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowExitForm(false)} className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">{t('取消')}</button>
              <button onClick={saveExit} disabled={busy === 'save-exit'} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50">{t('保存')}</button>
            </div>
          </div>
        </div>
      )}

      {/* 代理池弹窗 */}
      {showPoolForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowPoolForm(false)}>
          <div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{editingPool ? `${t('编辑代理池')}：${editingPool}` : t('新建代理池')}</h3>
              <button onClick={() => setShowPoolForm(false)} className="text-gray-500 hover:text-gray-300"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="text-xs text-gray-500">{t('池名')}</label>
                  <input value={poolName} onChange={e => setPoolName(e.target.value)} disabled={!!editingPool}
                    placeholder={t('如 海外池')} className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="text-xs text-gray-500">{t('选出口策略')}</label>
                  <select value={poolStrategy} onChange={e => setPoolStrategy(e.target.value)} className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm">
                    <option value="random">{t('随机')}</option>
                    <option value="round-robin">{t('轮询')}</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-gray-500">{t('传输失败重试次数')}</label>
                  <input value={poolRetry} onChange={e => setPoolRetry(e.target.value)} type="number" min={0} max={5}
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm" />
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-500">{t('池内出口（可多选；也可保存后批量注入）')}</label>
                {exitNames.length === 0 ? (
                  <div className="mt-1 text-xs text-gray-500">{t('还没有出口，请先在「出口列表」新建。')}</div>
                ) : (
                  <div className="mt-1 max-h-64 space-y-1 overflow-y-auto rounded border border-gray-800 bg-gray-950/40 p-2">
                    {exitNames.map(n => (
                      <label key={n} className="flex items-center gap-2 py-0.5 text-xs text-gray-300">
                        <input type="checkbox" checked={poolExits.includes(n)}
                          onChange={e => setPoolExits(list => e.target.checked ? [...new Set([...list, n])] : list.filter(x => x !== n))}
                          className="accent-emerald-500" />
                        <span>{n}</span>
                        <span className="truncate font-mono text-gray-600">{exits[n]?.url}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-gray-400">
                <input type="checkbox" checked={poolActive} onChange={e => setPoolActive(e.target.checked)} className="accent-emerald-500" />{t('启用')}
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowPoolForm(false)} className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">{t('取消')}</button>
              <button onClick={savePool} disabled={busy === 'save-pool'} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50">{t('保存')}</button>
            </div>
          </div>
        </div>
      )}

      {/* 注入出口弹窗 */}
      {injectPool && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setInjectPool(null)}>
          <div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{t('注入出口到')}「{injectPool}」</h3>
              <button onClick={() => setInjectPool(null)} className="text-gray-500 hover:text-gray-300"><X className="h-4 w-4" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-gray-500">{t('从已有出口里选')}</label>
                <div className="mt-1 max-h-40 space-y-1 overflow-y-auto rounded border border-gray-800 bg-gray-950/40 p-2">
                  {exitNames.filter(n => !(pools[injectPool]?.exits ?? []).includes(n)).map(n => (
                    <label key={n} className="flex items-center gap-2 py-0.5 text-xs text-gray-300">
                      <input type="checkbox" checked={injectPicked.includes(n)}
                        onChange={e => setInjectPicked(list => e.target.checked ? [...list, n] : list.filter(x => x !== n))}
                        className="accent-emerald-500" />
                      <span>{n}</span>
                      <span className="truncate font-mono text-gray-600">{exits[n]?.url}</span>
                    </label>
                  ))}
                  {exitNames.filter(n => !(pools[injectPool]?.exits ?? []).includes(n)).length === 0 && (
                    <div className="text-xs text-gray-500">{t('没有可加入的现有出口')}</div>
                  )}
                </div>
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <label className="text-xs text-gray-500">{t('或粘贴 URL 批量创建并注入')}</label>
                  <select value={injectScheme} onChange={e => setInjectScheme(e.target.value)} className="rounded border border-gray-700 bg-gray-800 px-2 py-0.5 text-xs">
                    <option value="http">http</option>
                    <option value="socks5">socks5</option>
                  </select>
                </div>
                <textarea value={injectUrls} onChange={e => setInjectUrls(e.target.value)} rows={5}
                  placeholder={t('每行一个：host:port:user:pass 或 http://host:port')}
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-xs" />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setInjectPool(null)} className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">{t('取消')}</button>
              <button onClick={doInject} disabled={busy === 'inject'} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50">{t('注入')}</button>
            </div>
          </div>
        </div>
      )}

      {/* 高级设置弹窗 */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowSettings(false)}>
          <div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-100">{t('高级功能')}</h3>
              <button onClick={() => setShowSettings(false)} className="text-gray-500 hover:text-gray-300"><X className="h-4 w-4" /></button>
            </div>

            {/* 批量导入出口 */}
            <div className="mb-4 rounded-lg border border-gray-800 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
                <Upload className="h-4 w-4" />{t('批量导入出口')}<span className="text-xs font-normal text-gray-500">{t('每行一个，各自生成一个出口')}</span>
              </div>
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input value={importPrefix} onChange={e => setImportPrefix(e.target.value)} placeholder={t('出口名前缀（如 机场A）')}
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm" />
                  <select value={importScheme} onChange={e => setImportScheme(e.target.value)} className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm">
                    <option value="http">http</option>
                    <option value="socks5">socks5</option>
                  </select>
                </div>
                <textarea value={importText} onChange={e => setImportText(e.target.value)} rows={4}
                  placeholder={t('每行一个：\nhost:port:user:pass\nhost:port\nsocks5://host:port\n# 注释行忽略')}
                  className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-xs" />
                <button onClick={importExits} disabled={busy === 'import'}
                  className="inline-flex items-center gap-1 rounded bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50">
                  <Upload className="h-3.5 w-3.5" />{busy === 'import' ? t('导入中…') : t('批量导入')}
                </button>
              </div>
            </div>

            {/* mihomo 同步 */}
            <div className="rounded-lg border border-gray-800 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
                <ChevronDown className="h-4 w-4" />{t('mihomo 同步（listeners → 出口）')}
                <button onClick={() => setShowMihomoHelp(!showMihomoHelp)} className="ml-auto text-xs text-gray-500 hover:text-gray-300">
                  {showMihomoHelp ? t('收起教程') : t('怎么配置？')}
                </button>
              </div>
              {showMihomoHelp && (
                <div className="mb-4 rounded border border-gray-700 bg-gray-800/50 p-3 text-xs text-gray-400 space-y-2">
                  <p>{t('myrelay 扫描 mihomo 配置里的 listeners 块，把每个 listener 导入为一个出口（1:1）。若填写「同步后注入池」，这些出口会一并加入该代理池。')}</p>
                  <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`listeners:\n  - name: 香港节点\n    type: http\n    port: 7891\n    proxy: 香港节点名`)}
                  </pre>
                </div>
              )}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <label className="w-28 shrink-0 text-xs text-gray-400">{t('来源模式')}</label>
                  <select value={syncCfg.mode} onChange={e => setSyncCfg(c => ({ ...c, mode: e.target.value }))} className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs">
                    <option value="file">{t('本地文件')}</option>
                    <option value="url">HTTP URL</option>
                  </select>
                </div>
                {syncCfg.mode === 'file' && (
                  <div className="flex items-center gap-2">
                    <label className="w-28 shrink-0 text-xs text-gray-400">{t('文件路径')}</label>
                    <input value={syncCfg.path} onChange={e => setSyncCfg(c => ({ ...c, path: e.target.value }))} placeholder="/etc/mihomo/config.yaml"
                      className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-xs" />
                  </div>
                )}
                {syncCfg.mode === 'url' && (
                  <div className="flex items-center gap-2">
                    <label className="w-28 shrink-0 text-xs text-gray-400">URL</label>
                    <input value={syncCfg.url} onChange={e => setSyncCfg(c => ({ ...c, url: e.target.value }))} placeholder="https://example.com/config.yaml"
                      className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs" />
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <label className="w-28 shrink-0 text-xs text-gray-400">{t('出口主机')}</label>
                  <input value={syncCfg.host} onChange={e => setSyncCfg(c => ({ ...c, host: e.target.value }))} placeholder="127.0.0.1"
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs" />
                </div>
                <div className="flex items-center gap-2">
                  <label className="w-28 shrink-0 text-xs text-gray-400">{t('出口名前缀')}</label>
                  <input value={syncCfg.prefix} onChange={e => setSyncCfg(c => ({ ...c, prefix: e.target.value }))} placeholder={t('可选，如 家宽-')}
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs" />
                </div>
                <div className="flex items-center gap-2">
                  <label className="w-28 shrink-0 text-xs text-gray-400">{t('同步后注入池')}</label>
                  <select value={syncCfg.pool || ''} onChange={e => setSyncCfg(c => ({ ...c, pool: e.target.value }))} className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs">
                    <option value="">{t('不注入')}</option>
                    {poolNames.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
                <button onClick={syncMihomo} disabled={busy === 'sync'} className="rounded bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50">
                  {busy === 'sync' ? t('同步中…') : t('同步')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
