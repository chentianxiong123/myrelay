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

  const toggle = async (id: string, enabled: boolean) => {
    setBusy(id)
    try {
      await api.updateInstance(id, { enabled })
      setMsg(`${id} 已${enabled ? '启用' : '停用'}（重启生效）`)
      load()
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
    setBusy(null)
  }

  const instances = cfg?.instances ?? []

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
        <p className="text-xs text-gray-500 mb-4">勾选要启用的供应商实例，停用后不参与选路。改动写入 config.json，重启生效。</p>
        <div className="divide-y divide-gray-800">
          {instances.map(i => (
            <label key={i.id} className="flex items-center justify-between py-2 cursor-pointer hover:bg-gray-800/30 px-2 rounded">
              <div className="flex items-center gap-2">
                {i.enabled === false
                  ? <XCircle className="w-4 h-4 text-gray-500" />
                  : <CheckCircle className="w-4 h-4 text-emerald-400" />}
                <div>
                  <div className="text-sm text-gray-200">{i.name || i.id}</div>
                  <div className="text-xs text-gray-500">{i.template}</div>
                </div>
              </div>
              <input type="checkbox" checked={i.enabled !== false} disabled={busy === i.id}
                onChange={e => toggle(i.id, e.target.checked)} />
            </label>
          ))}
          {!instances.length && <div className="text-gray-500 text-sm py-4 text-center">暂无供应商实例</div>}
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