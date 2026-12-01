import { useEffect, useState } from 'react'
import { Settings, Activity, Server, CheckCircle, XCircle, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConfigResponse } from '@/lib/types'

export default function SettingsPage() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const load = () => api.getConfig().then(setCfg).catch(e => setMsg(`加载失败：${e.message}`))
  useEffect(() => { load() }, [])

  const toggle = async (template: string, enabled: boolean) => {
    setBusy(template)
    try {
      const r = await api.toggleProvider(template, enabled)
      setMsg(`${template} 已${enabled ? '启用' : '停用'}（${r.instances} 个实例，需重启生效）`)
      load()
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
    setBusy(null)
  }

  // 按供应商（模板）聚合：只要有一个实例启用，该供应商就算启用
  const providers = (cfg?.templates ?? []).map(t => {
    const insts = (cfg?.instances ?? []).filter(i => i.template === t.name)
    const enabled = insts.some(i => i.enabled !== false)
    return { name: t.name, tier: t.tier ?? 'free', type: t.type, upstream: t.upstream, count: insts.length, enabled }
  })

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold flex items-center gap-2"><Settings className="w-6 h-6 text-emerald-400" /> 设置</h1>
        <button onClick={load} className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1"><RefreshCw className="w-4 h-4" />刷新</button>
      </div>
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      {/* 供应商开关列表 */}
      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 mb-6">
        <h2 className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2"><Server className="w-4 h-4" />供应商开关</h2>
        <p className="text-xs text-gray-500 mb-4">勾选要启用的供应商，停用后该供应商的所有实例都不参与选路。改动写入 config.json，重启生效。</p>
        <div className="divide-y divide-gray-800">
          {providers.map(p => (
            <label key={p.name} className="flex items-center justify-between py-2 cursor-pointer hover:bg-gray-800/30 px-2 rounded">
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
          {!providers.length && <div className="text-gray-500 text-sm py-4 text-center">暂无供应商</div>}
        </div>
      </div>

      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4 max-w-2xl">
        <div>
          <div className="text-sm font-semibold text-gray-300 mb-2 flex items-center gap-2"><Activity className="w-4 h-4" />服务状态</div>
          <div className="text-sm text-gray-400">
            成功/失败次数为内存统计（进程重启清零），不记录 token 用量。
          </div>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">接口地址</div>
          <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">POST {window.location.origin}/v1/chat/completions</code>
          <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm mt-2">GET&nbsp; {window.location.origin}/v1/models</code>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">配置说明</div>
          <p className="text-sm text-gray-400">
            提供商 / 模型 / 鉴权在 <code className="text-emerald-300">config.json</code> 里改（已 gitignore）。
            供应商开关在上方列表勾选，保存后重启生效。
          </p>
        </div>
      </div>
    </div>
  )
}