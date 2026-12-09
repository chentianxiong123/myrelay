import { useEffect, useState } from 'react'
import { Layers, Pencil, Plug, Trash2, Upload, Zap } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'

type Pool = { proxyUrl: string; type: string; isActive: boolean; noProxy: string; bound: number }

export default function ProxiesPage() {
  const [msg, setMsg] = useState('')
  const [pools, setPools] = useState<Record<string, Pool>>({})
  const [poolNames, setPoolNames] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [testRes, setTestRes] = useState<Record<string, { elapsedMs?: number; error?: string }>>({})

  // 新建/编辑
  const [editing, setEditing] = useState<string | null>(null)
  const [formName, setFormName] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formType, setFormType] = useState('http')
  const [formActive, setFormActive] = useState(true)

  // mihomo 同步（可配置来源：本地文件 / HTTP URL / external-controller API）
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncCfg, setSyncCfg] = useState<Record<string, any>>({ mode: 'file', path: '/etc/mihomo/config.yaml', url: '', controller: '', secret: '', host: '127.0.0.1', prefix: '', overwrite: true })
  const setSync = (k: string, v: any) => setSyncCfg(c => ({ ...c, [k]: v }))

  // 批量导入
  const [impName, setImpName] = useState('')
  const [impText, setImpText] = useState('')
  const [impScheme, setImpScheme] = useState('http')

  // 应用到实例
  const [applyOpen, setApplyOpen] = useState<string | null>(null)
  const [templates, setTemplates] = useState<string[]>([])
  const [templatePool, setTemplatePool] = useState<Record<string, string>>({})
  const [tplQuery, setTplQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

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
  useEffect(() => {
    loadPools(); loadTemplates()
    api.getMihomoSync().then(c => setSyncCfg({ ...c, secret: '' })).catch(() => {})
  }, [])

  const savePool = async () => {
    const name = formName.trim()
    if (!name) { setMsg('池名不能为空'); return }
    if (!formUrl.trim()) { setMsg('代理 URL 不能为空'); return }
    setBusy('save')
    try {
      await api.saveProxyPool(name, {
        proxyUrl: formUrl.trim(), type: formType, isActive: formActive,
      })
      setMsg(`池「${name}」已保存`)
      setEditing(null); setFormName(''); setFormUrl(''); setFormActive(true)
      await loadPools()
    } catch (e: any) { setMsg(`保存失败：${e.message}`) } finally { setBusy(null) }
  }

  const startEdit = (name: string) => {
    const p = pools[name]
    setEditing(name); setFormName(name); setFormUrl(p?.proxyUrl ?? '')
    setFormType(p?.type === 'socks5' ? 'socks5' : 'http'); setFormActive(p?.isActive !== false)
  }
  const cancelEdit = () => { setEditing(null); setFormName(''); setFormUrl(''); setFormActive(true) }

  const toggleActive = async (name: string) => {
    const p = pools[name]
    setBusy(name)
    try {
      await api.saveProxyPool(name, { proxyUrl: p.proxyUrl, type: p.type, isActive: !(p.isActive !== false), noProxy: p.noProxy })
      await loadPools()
    } catch (e: any) { setMsg(`更新失败：${e.message}`) } finally { setBusy(null) }
  }

  const importPools = async () => {
    const name = impName.trim()
    if (!name) { setMsg('先填池名前缀'); return }
    if (!impText.trim()) { setMsg('请粘贴代理列表（每行一个）'); return }
    setBusy('import')
    try {
      const r = await api.importProxyPool(name, impText, impScheme)
      setMsg(`导入完成：新建 ${r.created} 个池（共 ${r.total} 行）`)
      setImpText('')
      await loadPools()
    } catch (e: any) { setMsg(`导入失败：${e.message}`) } finally { setBusy(null) }
  }

  const syncMihomo = async () => {
    setBusy('sync')
    try {
      const r = await api.syncMihomo(syncCfg)
      setMsg(`同步完成（${r.mode}）：发现 ${r.total} 个，新建 ${r.created}，更新 ${r.updated}，跳过 ${r.unchanged}`)
      await loadPools()
    } catch (e: any) { setMsg(`同步失败：${e.message}`) } finally { setBusy(null) }
  }

  const removePool = async (name: string) => {
    if (!confirm(`删除代理池「${name}」？`)) return
    setBusy(name)
    try {
      await api.deleteProxyPool(name)
      setMsg(`池「${name}」已删除`)
      await loadPools()
    } catch (e: any) { setMsg(`删除失败：${e.message}`) } finally { setBusy(null) }
  }

  const testPool = async (name: string) => {
    const p = pools[name]
    setTestRes(r => ({ ...r, [name]: {} }))
    try {
      const r = await api.testProxyPool(p.proxyUrl, p.type)
      setTestRes(x => ({ ...x, [name]: { elapsedMs: r.elapsedMs, error: r.error } }))
    } catch (e: any) { setTestRes(x => ({ ...x, [name]: { error: e.message } })) }
  }

  const applyToSelected = async (poolName: string) => {
    const chosen = [...selected]
    if (!chosen.length) { setMsg('先勾选要应用的模板'); return }
    setBusy('apply')
    try {
      const r = await api.applyProxyPool(poolName, chosen)
      setMsg(`池「${poolName}」已应用到 ${r.applied} 个实例`)
      setSelected(new Set())
      await loadTemplates(); await loadPools()
    } catch (e: any) { setMsg(`应用失败：${e.message}`) } finally { setBusy(null) }
  }
  const toggleTemplate = (t: string) =>
    setSelected(prev => { const next = new Set(prev); if (next.has(t)) next.delete(t); else next.add(t); return next })
  const visibleTemplates = templates.filter(t => !tplQuery.trim() || t.toLowerCase().includes(tplQuery.trim().toLowerCase()))

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl">
      <PageHeader icon={Layers} title="命名代理池" subtitle="跨实例复用的代理集合"
        hint="一个池 = 一个出口（代理连接串）。实例的「本机出口」是直连、不占池，在实例里直接选 IP 族；删除前检查是否仍被引用。" />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {/* 新建 / 编辑池 */}
      <div className="mb-4 rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-3">
        <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
          <Zap className="w-4 h-4 text-emerald-400" />{editing ? `编辑池：${editing}` : '新建池'}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <input value={formName} onChange={e => setFormName(e.target.value)} placeholder="池名（如 家宽 / clash）"
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm" />
          <select value={formType} onChange={e => setFormType(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm">
            <option value="http">http</option>
            <option value="socks5">socks5</option>
          </select>
        </div>
        <input value={formUrl} onChange={e => setFormUrl(e.target.value)} placeholder="出口：代理连接串（如 http://127.0.0.1:7890 或 socks5://…；填「本机」= 直连）"
          className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" onClick={() => setFormUrl('ECH')}
            className="rounded border border-emerald-700 bg-emerald-900/30 px-2 py-1 text-xs text-emerald-400 hover:bg-emerald-900/50">
            ECH 直连
          </button>
          <span className="text-xs text-gray-500">选 ECH 直连需先安装 curl-ech（见文档）</span>
        </div>
        <div className="flex flex-wrap items-center gap-5 text-sm text-gray-300">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={formActive} onChange={e => setFormActive(e.target.checked)} className="accent-emerald-500" />启用
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={savePool} disabled={busy === 'save'}
            className="rounded bg-emerald-700 px-3 py-1.5 text-sm hover:bg-emerald-600 disabled:opacity-50">
            {editing ? '保存修改' : '创建池'}
          </button>
          {editing && <button onClick={cancelEdit} className="text-sm text-gray-500 hover:text-gray-300">取消</button>}
        </div>
      </div>

      {/* 批量导入（每行一个 → 各成一个池） */}
      <div className="mb-4 rounded-lg border border-gray-800 bg-gray-900/60 p-5 space-y-3">
        <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
          <Upload className="w-4 h-4" />批量导入
          <span className="text-xs font-normal text-gray-500">每行一个代理，各自生成一个池（<span className="font-mono">前缀-1, 前缀-2…</span>）</span>
        </div>
        <div className="flex gap-2">
          <input value={impName} onChange={e => setImpName(e.target.value)} placeholder="池名前缀（如 机场A）"
            className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm" />
          <select value={impScheme} onChange={e => setImpScheme(e.target.value)}
            className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm">
            <option value="http">http</option>
            <option value="socks5">socks5</option>
          </select>
        </div>
        <textarea value={impText} onChange={e => setImpText(e.target.value)} rows={4}
          placeholder={'每行一个代理：\nhost:port:user:pass\nhost:port\nsocks5://host:port\n# 注释行忽略'}
          className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-xs" />
        <button onClick={importPools} disabled={busy === 'import'}
          className="inline-flex items-center gap-1 rounded bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-50">
          <Upload className="w-4 h-4" />{busy === 'import' ? '导入中…' : '批量导入'}
        </button>
      </div>

      {/* mihomo 同步：可配置来源，默认折叠 */}
      <div className="mb-4 rounded-lg border border-gray-800 bg-gray-900">
        <button onClick={() => setSyncOpen(v => !v)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-semibold text-gray-300 hover:text-emerald-300">
          <span>同步 mihomo（可配置来源）</span>
          <span className="text-xs text-gray-500">{syncOpen ? '收起 ▲' : '展开配置 ▼'}</span>
        </button>
        {syncOpen && <div className="space-y-3 border-t border-gray-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <label className="w-24 shrink-0 text-xs text-gray-400">来源模式</label>
            <select value={syncCfg.mode} onChange={e => setSync('mode', e.target.value)} className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm">
              <option value="file">本地/指定路径 config.yaml</option>
              <option value="url">HTTP(S) 拉取 config.yaml</option>
              <option value="api">external-controller REST API</option>
            </select>
          </div>
          {syncCfg.mode === 'file' && <div className="flex items-center gap-2">
            <label className="w-24 shrink-0 text-xs text-gray-400">配置文件路径</label>
            <input value={syncCfg.path} onChange={e => setSync('path', e.target.value)} placeholder="/etc/mihomo/config.yaml" className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
          </div>}
          {syncCfg.mode === 'url' && <div className="flex items-center gap-2">
            <label className="w-24 shrink-0 text-xs text-gray-400">配置 URL</label>
            <input value={syncCfg.url} onChange={e => setSync('url', e.target.value)} placeholder="https://example.com/mihomo/config.yaml" className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
          </div>}
          {syncCfg.mode === 'api' && <>
            <div className="flex items-center gap-2">
              <label className="w-24 shrink-0 text-xs text-gray-400">控制器地址</label>
              <input value={syncCfg.controller} onChange={e => setSync('controller', e.target.value)} placeholder="127.0.0.1:9090（可带 http://）" className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
            </div>
            <div className="flex items-center gap-2">
              <label className="w-24 shrink-0 text-xs text-gray-400">Bearer secret</label>
              <input type="password" value={syncCfg.secret} onChange={e => setSync('secret', e.target.value)} placeholder="mihomo secret（无则留空）" className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
            </div>
          </>}
          <div className="flex items-center gap-2">
            <label className="w-24 shrink-0 text-xs text-gray-400" title="listener 端口所在主机；mihomo 不在本机时填它的 IP">出口主机</label>
            <input value={syncCfg.host} onChange={e => setSync('host', e.target.value)} placeholder="127.0.0.1" className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-sm" />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <label className="text-xs text-gray-400">池名前缀</label>
              <input value={syncCfg.prefix} onChange={e => setSync('prefix', e.target.value)} placeholder="可选，如 家宽-" className="w-32 rounded border border-gray-700 bg-gray-800 px-2 py-1 text-xs" />
            </div>
            <label className="flex items-center gap-1.5 text-xs text-gray-400">
              <input type="checkbox" checked={!!syncCfg.overwrite} onChange={e => setSync('overwrite', e.target.checked)} />覆盖同名池
            </label>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <button onClick={syncMihomo} disabled={busy === 'sync'} className="rounded bg-emerald-700 px-3 py-1.5 text-sm text-white hover:bg-emerald-600 disabled:opacity-50">
              {busy === 'sync' ? '同步中…' : '开始同步'}
            </button>
            <span className="text-[11px] text-gray-500">file/url：按 listeners 的节点名建池；api：从 /proxies 发现节点，指向 mihomo 的 mixed-port</span>
          </div>
        </div>}
      </div>

      {/* 池列表 */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-gray-300">代理池</div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-500">{poolNames.length} 个池</span>
          </div>
        </div>
        {poolNames.length === 0 && (
          <div className="rounded border border-dashed border-gray-800 px-3 py-6 text-center text-xs text-gray-500">
            还没有命名代理池。上面填「池名 + 代理连接串」创建，或批量导入。
          </div>
        )}
        <div className="space-y-2">
          {poolNames.map(name => {
            const p = pools[name]
            const tr = testRes[name]
            const open = applyOpen === name
            return (
              <div key={name} className="rounded-lg border border-gray-800 bg-gray-900/40">
                <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                  <span className="font-medium text-gray-200">{name}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[10px] ${p?.isActive === false ? 'bg-gray-800 text-gray-500' : 'bg-emerald-900/40 text-emerald-400'}`}>
                    {p?.isActive === false ? '停用' : '启用'}
                  </span>
                  <span className="text-xs text-gray-600">{p?.type === 'socks5' ? 'socks5' : 'http'} · 使用中 {p?.bound ?? 0}</span>
                  <span className="ml-auto flex items-center gap-2 text-xs">
                    <button onClick={() => testPool(name)} disabled={busy === name}
                      className="inline-flex items-center gap-1 rounded bg-gray-800 px-2 py-1 hover:bg-gray-700 disabled:opacity-50">
                      <Plug className="w-3.5 h-3.5" />测试
                    </button>
                    {tr && <span className={`font-mono text-[11px] ${tr.error ? 'text-red-400' : 'text-emerald-400'}`}>{tr.error ? '失败' : `${tr.elapsedMs}ms`}</span>}
                    <button onClick={() => startEdit(name)} className="rounded bg-gray-800 px-2 py-1 hover:bg-gray-700">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => toggleActive(name)} className="rounded bg-gray-800 px-2 py-1 hover:bg-gray-700">
                      {p?.isActive === false ? '启用' : '停用'}
                    </button>
                    <button onClick={e => { e.stopPropagation(); setApplyOpen(open ? null : name) }}
                      className="rounded bg-emerald-800/60 px-2 py-1 text-emerald-300 hover:bg-emerald-800">
                      应用到实例
                    </button>
                    <button onClick={() => removePool(name)} className="rounded bg-gray-800 px-2 py-1 text-red-400 hover:bg-red-900/40">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </span>
                </div>
                <div className="border-t border-gray-800/60 px-3 py-1.5 font-mono text-[11px] text-gray-500">{p?.proxyUrl}</div>
                {tr?.error && <div className="px-3 pb-2 text-[11px] text-red-400">测试失败：{tr.error}</div>}
                {open && (
                  <div className="space-y-2 border-t border-gray-800 px-3 py-3">
                    <div className="text-xs text-gray-400">应用到实例 <span className="text-gray-600">勾模板 → 这些模板的实例都走这个池</span></div>
                    <input value={tplQuery} onChange={e => setTplQuery(e.target.value)} placeholder="搜索模板…"
                      className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs" />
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
                      <button onClick={() => applyToSelected(name)} disabled={busy === 'apply' || !selected.size}
                        className="rounded bg-emerald-700 px-3 py-1.5 text-sm hover:bg-emerald-600 disabled:opacity-50">
                        {busy === 'apply' ? '应用中…' : `应用到选中的 ${selected.size} 个模板`}
                      </button>
                      {selected.size > 0 && <button onClick={() => setSelected(new Set())} className="text-xs text-gray-500 hover:text-gray-300">清空勾选</button>}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
      </div>
  )
}
