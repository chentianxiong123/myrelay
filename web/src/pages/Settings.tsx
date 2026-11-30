import { Settings, Activity } from 'lucide-react'
import { api } from '@/lib/api'

export default function SettingsPage() {
  return (
    <div>
      <h1 className="text-2xl font-bold flex items-center gap-2 mb-6"><Settings className="w-6 h-6 text-emerald-400" /> 设置</h1>
      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4 max-w-2xl">
        <div>
          <div className="text-sm font-semibold text-gray-300 mb-2 flex items-center gap-2"><Activity className="w-4 h-4" />服务状态</div>
          <div className="text-sm text-gray-400">
            面板数据来自 myrelay 自身的 <code className="text-emerald-300">/api/*</code> 接口。
            统计与日志保存在内存（环形缓冲 500 条），进程重启清零。
          </div>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">OpenAI 兼容端点</div>
          <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm">POST {window.location.origin}/v1/chat/completions</code>
          <code className="block bg-gray-800 rounded p-2 text-emerald-300 text-sm mt-2">GET&nbsp; {window.location.origin}/v1/models</code>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 mb-2">配置</div>
          <p className="text-sm text-gray-400">
            Provider / 模型 / 鉴权在 <code className="text-emerald-300">config.json</code> 里改（已 gitignore）。
            Connection 路由在左侧「路由」页可视化编辑，保存后重启生效。
          </p>
        </div>
        <div className="border-t border-gray-800 pt-4">
          <button onClick={() => api.getStats().then(() => alert('在线')).catch(e => alert(`离线: ${e.message}`))}
            className="px-4 py-2 bg-gray-800 hover:bg-gray-700 rounded text-sm">测试连接</button>
        </div>
      </div>
    </div>
  )
}
