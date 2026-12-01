import { useEffect, useState } from 'react'
import { Layers, Server, CheckCircle, XCircle, PauseCircle, RefreshCw, Settings2, Plus, Trash2, AlertCircle, Radar } from 'lucide-react'
import { api } from '@/lib/api'
import { Dialog } from '@/components/ui/dialog'
import { PageHeader } from '@/components/PageHeader'
import type { ConfigResponse, InstanceInfo, TemplateInfo } from '@/lib/types'

/**
 * 供应商页（9router 风格模板→实例卡片网格）：
 * 每种模板可开多个实例（加/删/配）；选路策略在 config.json 里配。
 */
export default function Providers() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [tier, setTier] = useState<'free' | 'paid'>('free')
  const [msg, setMsg] = useState('')
  const [selected, setSelected] = useState<InstanceInfo | null>(null)
  const [draft, setDraft] = useState<Record<string, any>>({ proxy: '', apiKey: '', enabled: true, disabledModels: [] as string[] })
  const [showKey, setShowKey] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeResult, setProbeResult] = useState<{ ok: boolean; url: string; count?: number; models?: string[]; error?: string; status?: number } | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const [newDraft, setNewDraft] = useState({ name: '', proxy: '', apiKey: '' })

  const load = () => api.getConfig().then(setCfg).catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const open = (i: InstanceInfo) => {
    setSelected(i)
    setDraft({ ...i, proxy: i.proxy ?? '', apiKey: i.apiKey ?? '', enabled: i.enabled, disabledModels: i.disabledModels ?? [] })
    setShowKey(false)
  }
  const probe = async (id: string) => {
    setProbing(true); setProbeResult(null)
    try { setProbeResult(await api.probeModels(id)) }
    catch (e: any) { setProbeResult({ ok: false, url: '', error: e.message }) }
    setProbing(false)
  }

  const adoptProbe = () => {
    if (!probeResult?.models?.length) return
    setMsg(`已记下 ${probeResult.models.length} 个模型名（模板模型列表在 config.json 里改）`)
  }

  const save = async () => {
    if (!selected) return
    try {
      const r = await api.updateInstance(selected.id, draft)
      setMsg(`${selected.name || selected.id}：${r.note}`); setSelected(null); load()
    } catch (e: any) { setMsg(`保存失败：${e.message}`) }
  }
  const remove = async (i: InstanceInfo) => {
    if (!confirm(`删除实例 ${i.name || i.id}？`)) return
    try { await api.deleteInstance(i.id); setMsg('已删除'); load() }
    catch (e: any) { setMsg(`删除失败：${e.message}`) }
  }
  const add = async (template: string) => {
    try {
      const r = await api.addInstance({ template, ...newDraft })
      setMsg(`已添加实例 ${r.id}：${r.note}`); setAdding(null); setNewDraft({ name: '', proxy: '', apiKey: '' }); load()
    } catch (e: any) { setMsg(`添加失败：${e.message}`) }
  }

  /** 该实例是否已配置：免密钥上游恒算已配置；其余需 key 或代理（都由后端模板声明决定） */
  const isConfigured = (i: InstanceInfo, tpl: TemplateInfo | undefined) => {
    if (tpl?.noKeyRequired) return true
    return !!(i.apiKey || i.proxy)
  }

  /** 实例红绿灯：状态胶囊 + 成功/失败计数 */
  const keyUrl = selected ? cfg?.templates.find(t => t.name === selected.template)?.keyUrl : ''
  // 当前分页下被隐藏的停用实例数量
  const hiddenCount = (cfg?.instances ?? []).filter(i => {
    if (i.enabled !== false) return false
    const t = cfg?.templates.find(x => x.name === i.template)
    return (t?.tier ?? 'free') === tier
  }).length

  const Badge = ({ i, tpl }: { i: InstanceInfo; tpl: TemplateInfo }) => {
    const st = i.stats
    if (i.health && i.health.cooldownLeftMs > 0)
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-red-500/15 text-red-400"><XCircle className="w-3 h-3" />冷却中 {Math.ceil(i.health.cooldownLeftMs / 1000)}s</span>
    if (!i.enabled)
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-gray-500/15 text-gray-400"><PauseCircle className="w-3 h-3" />停用</span>
    if (!isConfigured(i, tpl))
      return <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs bg-amber-500/15 text-amber-400"><AlertCircle className="w-3 h-3" />未配置</span>
    // 已配置：按实例计数显示红绿灯
    const tone = !st || st.total === 0 ? 'bg-gray-500/15 text-gray-400'
      : st.status === 'error' ? 'bg-red-500/15 text-red-400'
      : st.status === 'degraded' ? 'bg-amber-500/15 text-amber-400'
      : 'bg-emerald-500/15 text-emerald-400'
    return (
      <span className="inline-flex items-center gap-2">
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${tone}`}>
          <CheckCircle className="w-3 h-3" />
          {st && st.total > 0 ? `${st.success} 成功 / ${st.failure} 失败` : '就绪'}
        </span>
        {st && st.total > 0 && (
          <span className="text-xs text-gray-500">{st.error_rate}%</span>
        )}
      </span>
    )
  }

  return (
    <div>
      <PageHeader
        icon={Server}
        title="供应商"
        subtitle="每种模板可开多个实例，各自独立代理与密钥。同一会话固定用一个实例。"
        actions={
          <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
            <RefreshCw className="w-4 h-4" />刷新
          </button>
        }
      />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {/* 免费 / 付费 分页 */}
      <div className="flex gap-2 mb-6">
        {([['free', '免费'], ['paid', '付费']] as const).map(([t, label]) => (
          <button key={t} onClick={() => setTier(t)}
            className={`px-4 py-1.5 rounded text-sm border ${tier === t ? 'border-emerald-500 bg-emerald-600/20 text-emerald-300' : 'border-gray-700 text-gray-400 hover:border-gray-500'}`}>
            {label}
          </button>
        ))}
      </div>

      {cfg?.templates
        .filter(t => (t.tier ?? 'free') === tier)
        .map((t: TemplateInfo) => ({ t, insts: cfg.instances.filter(i => i.template === t.name && i.enabled !== false) }))
        // 停用的不显示：模板下没有启用实例就整段跳过
        .filter(({ insts }) => insts.length > 0)
        .map(({ t, insts }) => {
        const ready = insts.filter(i => isConfigured(i, t)).length
        return (
          <section key={t.name} className="mb-8">
            {/* 模板层：名字 + 上游 + 实例统计 */}
            <div className="flex items-baseline gap-3 mb-1 flex-wrap">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <Layers className="w-5 h-5 text-emerald-400" />{t.name}
              </h2>
              <span className="text-xs text-gray-500">
                实例 {insts.length} · 已配置 <span className={ready ? 'text-emerald-400' : 'text-amber-400'}>{ready}</span>
                {ready < insts.length && <span className="text-amber-400"> · 待配置 {insts.length - ready}</span>}
              </span>
            </div>
            <p className="text-xs text-gray-500 font-mono mb-4">{t.upstream}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
              {insts.map(i => {
                const conf = isConfigured(i, t)
                return (
                <div key={i.id} className={`group bg-gray-900 border rounded-lg p-4 transition-colors ${i.enabled === false ? 'opacity-50' : conf ? 'border-gray-800 hover:border-emerald-600' : 'border-amber-900/40 hover:border-amber-600'}`}>
                  <button onClick={() => open(i)} className="w-full text-left">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-9 h-9 shrink-0 rounded-lg flex items-center justify-center ${conf ? 'bg-emerald-500/10 border border-emerald-500/20' : 'bg-amber-500/10 border border-amber-500/20'}`}>
                          <Server className={`w-4 h-4 ${conf ? 'text-emerald-400' : 'text-amber-400'}`} />
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold truncate">{i.name || '未命名实例'}</div>
                        </div>
                      </div>
                      <Settings2 className="w-4 h-4 text-gray-600 group-hover:text-emerald-400 shrink-0" />
                    </div>
                    <div className="mt-3"><Badge i={i} tpl={t} /></div>
                  </button>
                  <button onClick={() => remove(i)} className="mt-2 text-xs text-gray-600 hover:text-red-400 flex items-center gap-1"><Trash2 className="w-3 h-3" />删除</button>
                </div>
                )
              })}
              {/* 添加实例：点开弹窗 */}
              <button onClick={() => { setAdding(t.name); setNewDraft({ name: '', proxy: '', apiKey: '' }); setShowKey(false) }}
                className="min-h-24 border border-dashed border-gray-700 hover:border-emerald-500 text-gray-500 hover:text-emerald-300 rounded-lg flex flex-col items-center justify-center gap-1 text-sm">
                <Plus className="w-5 h-5" /> 添加实例
              </button>
            </div>
          </section>
        )
      })}
      {hiddenCount > 0 && (
        <p className="mt-3 text-xs text-gray-600">
          已隐藏 {hiddenCount} 个停用实例。要重新启用，去「设置 → 供应商管理」打开。
        </p>
      )}
      <p className="mt-2 text-xs text-gray-600">全部改动写入 config.json，需重启服务生效。健康检查由网关自身管理（失败自动冷却）。</p>

      {selected && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={() => setSelected(null)}>
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-6 w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-bold mb-4">{selected.name || '未命名实例'}</h2>
            <div className="mb-4">
              <label className="text-xs text-gray-400 block mb-1">实例名称</label>
              <input value={draft.name ?? ''} onChange={e => setDraft({ ...draft, name: e.target.value })}
                placeholder="给它起个名字，如 主力 / 备用"
                className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm" />
            </div>
            <label className="flex items-center gap-2 text-sm mb-4 cursor-pointer">
              <input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />启用此实例
            </label>
            {/* 模板特化凭据字段 */}
            {(cfg?.templates.find(t => t.name === selected.template)?.fields ?? [{ key: 'apiKey', label: 'API 密钥', secret: true }]).map((f) => (
              <div key={f.key} className="mb-4">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs text-gray-400">
                    {f.label}{f.required && <span className="text-red-400 ml-0.5">*</span>}
                  </label>
                  {f.key === 'apiKey' && keyUrl && (
                    <a href={keyUrl} target="_blank" rel="noreferrer" className="text-xs text-emerald-400 hover:underline">获取密钥 ↗</a>
                  )}
                </div>
                {f.secret ? (
                  <div className="relative">
                    <input type={showKey ? 'text' : 'password'} value={draft[f.key] ?? ''}
                      onChange={e => setDraft({ ...draft, [f.key]: e.target.value })}
                      placeholder={f.placeholder ?? ''}
                      className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 pr-14 text-sm font-mono" />
                    <button type="button" onClick={() => setShowKey(!showKey)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-xs bg-gray-700 hover:bg-gray-600 rounded text-gray-300">
                      {showKey ? '隐藏' : '显示'}
                    </button>
                  </div>
                ) : (
                  <input value={draft[f.key] ?? ''} onChange={e => setDraft({ ...draft, [f.key]: e.target.value })}
                    placeholder={f.placeholder ?? ''}
                    className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm font-mono" />
                )}
              </div>
            ))}

            <div className="mb-5">
              <label className="text-xs text-gray-400 block mb-1">出口代理（空=直连，http/socks5，支持 ipv6）</label>
              <input value={draft.proxy ?? ''} onChange={e => setDraft({ ...draft, proxy: e.target.value })}
                placeholder="http://user:pass@1.2.3.4:8080" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm font-mono" />
            </div>
            {/* 上游模型探测 */}
            <div className="mb-4 border border-gray-700 rounded-lg p-3 bg-gray-800/30">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs text-gray-300 font-semibold">探测上游模型</div>
                  <div className="text-xs text-gray-500">用当前凭据打上游 /models，看真实可用清单</div>
                </div>
                <button onClick={() => probe(selected.id)} disabled={probing}
                  className="px-3 py-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 rounded flex items-center gap-1">
                  <Radar className="w-3.5 h-3.5" />{probing ? '探测中…' : '探测'}
                </button>
              </div>
              {probeResult && (
                <div className="mt-2 text-xs">
                  {probeResult.ok ? (
                    <>
                      <div className="text-emerald-400 mb-1">
                        上游返回 {probeResult.count} 个模型
                        <span className="text-gray-500 ml-2 font-mono">{probeResult.url}</span>
                      </div>
                      <div className="max-h-32 overflow-y-auto bg-gray-900 rounded p-2 font-mono text-gray-400">
                        {(probeResult.models ?? []).slice(0, 60).map((m: string) => <div key={m}>{m}</div>)}
                        {(probeResult.models?.length ?? 0) > 60 && <div className="text-gray-600">…还有 {(probeResult.models?.length ?? 0) - 60} 个</div>}
                      </div>
                      <button onClick={() => adoptProbe()} className="mt-2 px-2 py-1 bg-gray-700 hover:bg-gray-600 rounded text-gray-200">
                        把探测到的模型写入模板
                      </button>
                    </>
                  ) : (
                    <div className="text-red-400">
                      探测失败（HTTP {probeResult.status ?? '?'}）：{probeResult.error}
                      <div className="text-gray-500 font-mono mt-1">{probeResult.url}</div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 模型筛选：该实例开放哪些模型 */}
            <div className="mb-5">
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-gray-400">开放模型</label>
                <span className="text-xs text-gray-500">
                  已开放 {(cfg?.templates.find(t => t.name === selected.template)?.models ?? []).filter(m => !draft.disabledModels.includes(m)).length}
                  / {(cfg?.templates.find(t => t.name === selected.template)?.models ?? []).length}
                </span>
              </div>
              <div className="border border-gray-700 rounded-lg max-h-56 overflow-y-auto divide-y divide-gray-800">
                {(cfg?.templates.find(t => t.name === selected.template)?.models ?? []).map(m => {
                  const on = !draft.disabledModels.includes(m);
                  return (
                    <label key={m} className="flex items-center justify-between px-3 py-1.5 text-sm cursor-pointer hover:bg-gray-800/50">
                      <span className="font-mono text-emerald-300">{m}</span>
                      <input type="checkbox" checked={on}
                        onChange={e => setDraft(d => ({ ...d, disabledModels: e.target.checked ? d.disabledModels.filter((x: string) => x !== m) : [...d.disabledModels, m] }))} />
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setSelected(null)} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">取消</button>
              <button onClick={save} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-sm">保存</button>
            </div>
          </div>
        </div>
      )}

      {/* 添加实例弹窗 */}
      <Dialog open={!!adding} onClose={() => setAdding(null)} title={adding ? `新实例 · ${adding}` : ''}>
        <div className="space-y-3">
          <div>
            <label className="text-xs text-gray-400 block mb-1">名称</label>
            <input value={newDraft.name} onChange={e => setNewDraft({ ...newDraft, name: e.target.value })}
              placeholder="如 匿名ipv6" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm" />
          </div>
          <div>
            <label className="text-xs text-gray-400 block mb-1">出口代理（空=直连）</label>
            <input value={newDraft.proxy} onChange={e => setNewDraft({ ...newDraft, proxy: e.target.value })}
              placeholder="http://user:pass@1.2.3.4:8080" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 text-sm font-mono" />
          </div>
          <div>
            <label className="text-xs text-gray-400 block mb-1">API 密钥（可空）</label>
            <div className="relative">
              <input type={showKey ? 'text' : 'password'} value={newDraft.apiKey}
                onChange={e => setNewDraft({ ...newDraft, apiKey: e.target.value })}
                placeholder="留空则用公共免费层"
                className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-2 pr-14 text-sm font-mono" />
              <button type="button" onClick={() => setShowKey(!showKey)}
                className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 py-0.5 text-xs bg-gray-700 hover:bg-gray-600 rounded text-gray-300">
                {showKey ? '隐藏' : '显示'}
              </button>
            </div>
          </div>
        </div>
        <div className="flex gap-2 justify-end mt-5 pt-4 border-t border-gray-800">
          <button onClick={() => setAdding(null)} className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">取消</button>
          <button onClick={() => adding && add(adding)} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-sm">添加</button>
        </div>
      </Dialog>
    </div>
  )
}
