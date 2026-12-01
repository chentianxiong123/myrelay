import { useEffect, useMemo, useState } from 'react'
import { Settings, Activity, Server, CheckCircle, XCircle, Search, Key } from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'
import type { ConfigResponse } from '@/lib/types'

export default function SettingsPage() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [panel, setPanel] = useState(false)      // 供应商面板弹窗
  const [keyDraft, setKeyDraft] = useState('')
  const [generatedKey, setGeneratedKey] = useState('')
  const auth = cfg?.gatewayAuth
  const [q, setQ] = useState('')                // 搜索

  const load = () => api.getConfig().then(setCfg).catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const saveKey = async (action: 'generate' | 'set' | 'clear') => {
    try {
      const r = await api.setGatewayKey(action, keyDraft)
      setMsg(`API 密钥：${r.note}`)
      setGeneratedKey(r.token && action === 'generate' ? r.token : '')
      if (action === 'clear') setKeyDraft('')
      load()
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
  }

  const toggle = async (template: string, enabled: boolean) => {
    setBusy(template)
    try {
      const r = await api.toggleProvider(template, enabled)
      setMsg(`${template} 已${enabled ? '启用' : '停用'}（${r.instances} 个实例，${r.note}）`)
      load()
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
    setBusy(null)
  }

  // 按供应商（模板）聚合：任一实例启用即视为启用
  const providers = useMemo(() => (cfg?.templates ?? []).map(t => {
    const insts = (cfg?.instances ?? []).filter(i => i.template === t.name)
    return {
      name: t.name, tier: t.tier ?? 'free', type: t.type, upstream: t.upstream,
      count: insts.length, enabled: insts.some(i => i.enabled !== false),
    }
  }), [cfg])

  const shown = useMemo(
    () => providers.filter(p => !q || p.name.toLowerCase().includes(q.toLowerCase()) || (p.upstream ?? '').toLowerCase().includes(q.toLowerCase())),
    [providers, q],
  )
  const onCount = providers.filter(p => p.enabled).length

  return (
    <div>
      <PageHeader icon={Settings} title="设置" subtitle="服务信息、接口地址与供应商开关" />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4 max-w-2xl">
        {/* 供应商管理：按钮 → 弹出面板 */}
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2"><Server className="w-4 h-4" />供应商管理</div>
            <div className="text-xs text-gray-500">启用/停用供应商，共 {providers.length} 个（已启用 {onCount}）</div>
          </div>
          <button onClick={() => setPanel(true)}
            className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
            <Settings className="w-4 h-4" />打开
          </button>
        </div>

        {/* 本站鉴权密钥 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2"><Key className="w-4 h-4" />本站 API 密钥</div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${auth?.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {auth?.enabled ? `已启用（${auth.keyCount} 个）` : '未启用 · 任何人可调用'}
            </span>
          </div>
          <p className="text-xs text-gray-500 mb-3">
            空密钥 = 不鉴权（局域网放心用）。设置后客户端需带 <code className="text-emerald-300">Authorization: Bearer &lt;key&gt;</code> 或 <code className="text-emerald-300">x-api-key</code>。
          </p>
          <div className="flex gap-2">
            <input value={keyDraft} onChange={e => setKeyDraft(e.target.value)}
              placeholder="手动填写密钥（留空点保存即关闭鉴权）"
              className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            <button onClick={() => saveKey('set')} className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded">保存</button>
            <button onClick={() => saveKey('generate')} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">生成</button>
            {auth?.enabled && (
              <button onClick={() => saveKey('clear')} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 text-gray-300 hover:text-red-300 rounded">关闭</button>
            )}
          </div>
          {generatedKey && (
            <div className="mt-2 p-2 bg-emerald-900/20 border border-emerald-800 rounded text-xs">
              <div className="text-emerald-300 mb-1">已生成，重启后生效：</div>
              <code className="block text-emerald-200 font-mono break-all">{generatedKey}</code>
            </div>
          )}
        </div>

        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2 flex items-center gap-2"><Activity className="w-4 h-4" />服务状态</div>
          <div className="text-sm text-gray-400">
            成功/失败次数为内存统计（进程重启清零），不记录 token 用量。
          </div>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">接口地址</div>
          <div className="space-y-2">
            <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">POST {window.location.origin}/v1/chat/completions</code>
            <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">POST {window.location.origin}/v1/messages<span className="text-gray-500">　Claude 协议</span></code>
            <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">POST {window.location.origin}/v1/responses<span className="text-gray-500">　Responses 协议</span></code>
            <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">GET&nbsp; {window.location.origin}/v1/models</code>
          </div>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">配置说明</div>
          <p className="text-sm text-gray-400">
            提供商 / 模型 / 鉴权在 <code className="text-emerald-300">config.json</code> 里改（已 gitignore）。
            改动后需重启服务生效。
          </p>
        </div>
      </div>

      {/* 弹出的供应商面板 */}
      <Dialog open={panel} onClose={() => setPanel(false)} title="供应商开关" width="max-w-2xl">
        <div className="relative mb-3">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-gray-500" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索供应商…"
            className="w-full bg-gray-800 border border-gray-700 rounded pl-8 pr-2 py-1.5 text-sm" />
        </div>
        <div className="max-h-[60vh] overflow-y-auto divide-y divide-gray-800 -mx-6 px-6">
          {shown.map(p => (
            <label key={p.name} className="flex items-center justify-between py-2 cursor-pointer hover:bg-gray-700/30 px-1 rounded">
              <div className="flex items-center gap-2 min-w-0">
                {p.enabled
                  ? <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                  : <XCircle className="w-4 h-4 text-gray-600 shrink-0" />}
                <div className="min-w-0">
                  <div className="text-sm text-gray-200 truncate">{p.name}</div>
                  <div className="text-xs text-gray-500 truncate">{p.upstream || p.type}{p.count > 1 ? ` · ${p.count} 实例` : ''}</div>
                </div>
              </div>
              <input type="checkbox" checked={p.enabled} disabled={busy === p.name}
                onChange={e => toggle(p.name, e.target.checked)} className="shrink-0" />
            </label>
          ))}
          {!shown.length && <div className="text-gray-500 text-sm py-6 text-center">没有匹配的供应商</div>}
        </div>
        <div className="mt-4 pt-3 border-t border-gray-700 text-xs text-gray-500 flex justify-between">
          <span>显示 {shown.length} / {providers.length}</span>
          <span>改动写入 config.json，重启生效</span>
        </div>
      </Dialog>
    </div>
  )
}
