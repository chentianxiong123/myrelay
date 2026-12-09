import { useEffect, useMemo, useState } from 'react'
import { Settings, Activity, Server, CheckCircle, XCircle, Search, Key, Clock, RefreshCw, Power, Eye, EyeOff, Copy, Plus, RotateCcw, Lock, Info } from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import InfoHint from '@/components/ui/InfoHint'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'
import type { ConfigResponse } from '@/lib/types'

export default function SettingsPage() {
  const [cfg, setCfg] = useState<ConfigResponse | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [panel, setPanel] = useState(false)      // 供应商面板弹窗
  const [statsOpen, setStatsOpen] = useState(false) // 状态窗口弹窗
  const [keyDraft, setKeyDraft] = useState('')
  const [currentKey, setCurrentKey] = useState('')
  // 面板登录
  const [panelEnabled, setPanelEnabled] = useState(false)
  const [panelPassword, setPanelPassword] = useState('')
  const [showPanelPwd, setShowPanelPwd] = useState(false)
  const [panelBusy, setPanelBusy] = useState(false)
  const [panelMsg, setPanelMsg] = useState('')
  // 关于 / 升级
  const [about, setAbout] = useState<{ version: string; commit: string } | null>(null)
  const [upgCheckEnabled, setUpgCheckEnabled] = useState(false)
  const [upgCheck, setUpgCheck] = useState<{ version: string; commit: string; latest: string; updateAvailable: boolean } | null>(null)
  const [upgBusy, setUpgBusy] = useState(false)
  const [upgMsg, setUpgMsg] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const auth = cfg?.gatewayAuth
  const [q, setQ] = useState('')                // 搜索
  const [countDraft, setCountDraft] = useState('20')
  const [minutesDraft, setMinutesDraft] = useState('10')
  const currentStats = cfg?.settings?.stats
  const [pendingToggle, setPendingToggle] = useState<Record<string, boolean>>({})
  const [restarting, setRestarting] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [resetting, setResetting] = useState(false)

  const load = async () => {
    try { const c = await api.getConfig(); setCfg(c); return c }
    catch (e: any) { setMsg(`加载失败：${e.message}`); return null }
  }

  const refreshKey = async () => {
    try {
      const r = await api.getGatewayKey()
      setCurrentKey(r.token)
    } catch (e: any) { setMsg(`当前密钥读取失败：${e.message}`) }
  }

  const loadPanelAuth = async () => {
    try {
      const r = await api.getSession()
      setPanelEnabled(r.loginEnabled)
    } catch { /* ignore */ }
  }

  const savePanelAuth = async () => {
    if (panelEnabled && !panelPassword.trim()) { setPanelMsg('开启登录需先设置密码'); return }
    setPanelBusy(true); setPanelMsg('')
    try {
      const r = await api.setPanelAuth(panelEnabled, panelPassword.trim())
      if (!r.ok) { setPanelMsg(r.error ?? '保存失败'); return }
      setPanelPassword('')
      setPanelMsg(`${r.note}：面板登录已${r.enabled ? '开启' : '关闭'}`)
    } catch (e: any) {
      setPanelMsg(`保存失败：${e.message}`)
    } finally { setPanelBusy(false) }
  }

  const loadAbout = async () => {
    try {
      const r = await api.getVersion()
      setAbout({ version: r.version, commit: r.commit })
      setUpgCheckEnabled(r.autoCheck)
    } catch { /* ignore */ }
  }

  const checkUp = async () => {
    setUpgBusy(true); setUpgMsg('')
    try {
      const r = await api.checkUpgrade()
      setUpgCheck({ version: r.version, commit: r.commit, latest: r.latest, updateAvailable: r.updateAvailable })
      setUpgMsg(r.updateAvailable ? `发现新版本：本地 ${r.commit} → 最新 ${r.latest}` : `已是最新（${r.commit}）`)
    } catch (e: any) { setUpgMsg(`检查失败：${e.message}`) }
    finally { setUpgBusy(false) }
  }

  const saveUpgToggle = async (next: boolean) => {
    setUpgMsg('')
    try {
      const r = await api.setCheckUpgradeToggle(next)
      if (!r.ok) { setUpgMsg(r.error ?? '保存失败'); return }
      setUpgCheckEnabled(r.enabled)
      setUpgMsg(r.note)
    } catch (e: any) { setUpgMsg(`保存失败：${e.message}`) }
  }

  useEffect(() => {
    load()
    refreshKey()
    loadPanelAuth()
    loadAbout()
  }, [])
  // 后端配置可能重启/被改，确保弹窗草稿跟当前窗口一致
  useEffect(() => {
    if (!currentStats) return
    setCountDraft(String(currentStats.blockCount))
    setMinutesDraft(String(currentStats.blockMinutes))
  }, [currentStats?.blockCount, currentStats?.blockMinutes])

  const saveConfiguredKey = async () => {
    const token = keyDraft.trim()
    // 留空保存 = 关闭鉴权（需要确认，避免误点）
    if (!token) {
      if (!confirm('留空保存会关闭鉴权，任何人都能调用。确定关闭？')) return
      await disableAuth()
      return
    }
    setKeyBusy(true)
    try {
      const r = await api.setGatewayKey('set', token)
      setMsg(`API 密钥：${r.note}（旧密钥已被替换）`)
      setKeyDraft('')
      await refreshKey()
      await load()
    } catch (e: any) { setMsg(`保存密钥失败：${e.message}`) }
    finally { setKeyBusy(false) }
  }

  const replaceKey = async () => {
    if (!confirm('生成新密钥会替换当前唯一密钥，旧密钥立即失效。确定替换？')) return
    setKeyBusy(true)
    try {
      const r = await api.setGatewayKey('generate')
      setMsg(`API 密钥：${r.note}（已替换为唯一新密钥）`)
      setKeyDraft('')
      if (r.token) setCurrentKey(r.token)
      await refreshKey()
      await load()
    } catch (e: any) { setMsg(`生成密钥失败：${e.message}`) }
    finally { setKeyBusy(false) }
  }

  const disableAuth = async () => {
    if (!confirm('关闭鉴权后任何人都能调用本服务，确定关闭？')) return
    setKeyBusy(true)
    try {
      const r = await api.setGatewayKey('clear')
      setMsg(`API 密钥：${r.note}`)
      setCurrentKey('')
      setShowKey(false)
      setKeyDraft('')
      await load()
    } catch (e: any) { setMsg(`关闭鉴权失败：${e.message}`) }
    finally { setKeyBusy(false) }
  }

  const copyKey = async () => {
    if (!currentKey) return
    try {
      await navigator.clipboard.writeText(currentKey)
      setMsg('当前密钥已复制到剪贴板')
    } catch {
      setMsg('复制失败，请点“查看”后手动选择复制')
    }
  }

  const saveStats = async () => {
    const blockCount = Number(countDraft)
    const blockMinutes = Number(minutesDraft)
    const positive = (v: number) => Number.isSafeInteger(v) && v > 0
    if (!positive(blockCount) || !positive(blockMinutes)) {
      setMsg('块数和每格分钟必须是正整数')
      return
    }
    try {
      const r = await api.updateStats({ blockCount, blockMinutes })
      setMsg(`${r.note}：${r.stats.blockCount} 格 × ${r.stats.blockMinutes} 分钟 = ${r.stats.blockCount * r.stats.blockMinutes} 分钟窗口`)
      setStatsOpen(false)
      load()
    } catch (e: any) { setMsg(`操作失败：${e.message}`) }
  }

  const reloadConfig = async () => {
    setReloading(true)
    try {
      const r = await api.reloadServer()
      setMsg(`${r.note}：${r.templates ?? 0} 模板 / ${r.instances ?? 0} 实例 / ${r.models ?? 0} 模型`)
      await load()
    } catch (e: any) {
      setMsg(`热重载失败：${e.message}`)
    } finally { setReloading(false) }
  }

  const restartService = async () => {
    if (!confirm('完整重启会短暂中断服务，确定现在重启？')) return
    setRestarting(true)
    try {
      const r = await api.restartServer()
      setMsg(`${r.note}，正在等待面板自动恢复…`)
      setTimeout(() => load(), 2500)
    } catch (e: any) {
      setMsg('重启指令已发送，正在等待面板自动恢复…')
      setTimeout(() => load(), 2500)
    } finally { setRestarting(false) }
  }

  /** 模板初始化 / 恢复默认设置：先自动备份，再按 example 重置模板，保留带密钥/已启用的实例 */
  const resetConfig = async () => {
    if (!confirm('恢复默认设置：模板重置为 config.example.json 的默认集；带真实密钥或已启用的实例会保留，且会先把当前 config.json 备份成 .bak-<时间戳>。确定继续？')) return
    setResetting(true)
    try {
      const r = await api.resetConfig()
      if (!r.ok) { setMsg(`恢复失败：${r.error}`); return }
      setMsg(`已恢复默认：${r.templates} 个模板，保留 ${r.preserved.length} 个实例，重置 ${r.dropped.length} 个空壳；备份：${r.backup}`)
      await load()
    } catch (e: any) {
      setMsg(`恢复失败：${e.message}`)
    } finally { setResetting(false) }
  }

  /** 乐观开关：点下去 UI 立刻变，失败再回滚 */
  const toggle = async (template: string, next: boolean) => {
    const prev = pendingToggle[template] ?? providers.find(p => p.name === template)?.enabled ?? false
    setPendingToggle(m => ({ ...m, [template]: next }))
    setBusy(template)
    try {
      const r = await api.toggleProvider(template, next)
      setMsg(`${template} 已${next ? '启用' : '停用'}（${r.instances} 个实例，${r.note}）`)
      await load()
    } catch (e: any) {
      setPendingToggle(m => ({ ...m, [template]: prev }))
      setMsg(`${template} 开关失败，已回滚到${prev ? '启用' : '停用'}：${e.message}`)
    } finally {
      setPendingToggle(m => { const { [template]: _, ...rest } = m; return rest })
      setBusy(null)
    }
  }

  // 按供应商（模板）聚合：任一实例启用即视为启用
  const providers = useMemo(() => (cfg?.templates ?? []).map(t => {
    const insts = (cfg?.instances ?? []).filter(i => i.template === t.name)
    return {
      name: t.name, type: t.type, upstream: t.upstream,
      count: insts.length, enabled: insts.some(i => i.enabled === true),
    }
  }), [cfg])

  const shown = useMemo(
    () => providers.filter(p => !q || p.name.toLowerCase().includes(q.toLowerCase()) || (p.upstream ?? '').toLowerCase().includes(q.toLowerCase())),
    [providers, q],
  )

  const isProviderOn = (p: { name: string; enabled: boolean }) =>
    pendingToggle[p.name] ?? p.enabled

  const onCount = providers.filter(isProviderOn).length

  return (
    <div>
      <PageHeader icon={Settings} title="设置" subtitle="服务与访问" hint="配置改动默认热生效；说明尽量放在悬浮提示里，不占界面。" />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      <div className="bg-gray-900 border border-gray-800 rounded-lg p-5 space-y-4 max-w-3xl mx-auto">
        {/* 供应商管理：按钮 → 弹出面板 */}
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
              <Server className="w-4 h-4" />供应商管理
              <InfoHint text="开关立即生效；停用模板不进路由、模型列表与概览。" />
            </div>
            <div className="text-xs text-gray-500">供应商 {providers.length} · 已启用 {onCount}</div>
          </div>
          <button onClick={() => setPanel(true)}
            className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
            <Settings className="w-4 h-4" />打开
          </button>
        </div>

        {/* 状态窗口统计设置 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
                <Clock className="w-4 h-4" />状态窗口统计
                <InfoHint text="只影响概览时间轴；累计成功/失败次数不受影响。改每格分钟会重置时间轴。" />
              </div>
              <div className="text-xs text-gray-500">
                当前 {currentStats ? `${currentStats.blockCount} × ${currentStats.blockMinutes} 分钟` : '20 × 10 分钟'}
              </div>
            </div>
            <button onClick={() => setStatsOpen(true)}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Settings className="w-4 h-4" />打开
            </button>
          </div>
        </div>

        {/* 本站鉴权密钥 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Key className="w-4 h-4" />本站 API 密钥
              <InfoHint text="只保留一个密钥；保存或替换后旧密钥立即失效。客户端带 Authorization: Bearer <key> 或 x-api-key。" />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${auth?.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {auth?.enabled ? '已启用' : '未启用 · 任何人可调用'}
            </span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">当前密钥</label>
            <div className="flex gap-2">
              <input readOnly value={currentKey ? (showKey ? currentKey : '•'.repeat(currentKey.length)) : '未配置'}
                onFocus={e => e.currentTarget.select()}
                className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono text-emerald-200" />
              <button onClick={() => setShowKey(s => !s)} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{showKey ? '隐藏' : '查看'}
              </button>
              <button onClick={copyKey} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                <Copy className="w-4 h-4" />复制
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <input value={keyDraft} onChange={e => setKeyDraft(e.target.value)}
              placeholder="粘贴或输入新密钥"
              className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            <button onClick={saveConfiguredKey} disabled={keyBusy} title="留空保存 = 关闭鉴权"
              className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded disabled:opacity-60">保存配置</button>
            <button onClick={replaceKey} disabled={keyBusy} title="生成新密钥并替换当前唯一密钥"
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">生成替换</button>
            {auth?.enabled && (
              <button onClick={disableAuth} disabled={keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 text-gray-300 hover:text-red-300 rounded disabled:opacity-60">关闭鉴权</button>
            )}
          </div>
        </div>

        {/* 面板登录 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Lock className="w-4 h-4" />面板登录
              <InfoHint text="管理面板的访问密码，与本站 API 密钥相互独立。开启后访问面板管理接口需先登录；关闭则任何人都能打开面板。改密码会强制重新登录。" />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${panelEnabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {panelEnabled ? '已开启' : '未开启'}
            </span>
          </div>
          <div className="mb-3 flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={panelEnabled} onChange={e => setPanelEnabled(e.target.checked)} className="accent-emerald-500" />
              开启登录
            </label>
            <span className="text-xs text-gray-500">开启后需设置密码；改密码请填新密码后保存</span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">面板密码</label>
            <div className="flex gap-2">
              <input
                type={showPanelPwd ? 'text' : 'password'}
                value={panelPassword}
                onChange={e => setPanelPassword(e.target.value)}
                placeholder="留空则不修改"
                className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
              />
              <button onClick={() => setShowPanelPwd(s => !s)} className="px-2 py-1.5 text-sm text-gray-400 hover:text-gray-200" title="显示/隐藏">
                {showPanelPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              <button onClick={savePanelAuth} disabled={panelBusy}
                className="px-3 py-1.5 text-sm bg-emerald-700 hover:bg-emerald-600 rounded disabled:opacity-60">{panelBusy ? '保存中…' : '保存'}</button>
            </div>
          </div>
          {panelMsg && <div className="text-xs text-emerald-400">{panelMsg}</div>}
        </div>

        {/* 关于 / 版本 / 升级 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 flex items-center gap-2 mb-3">
            <Info className="w-4 h-4" />关于
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm mb-3">
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">版本</div>
              <div className="font-mono text-gray-200">{about?.version ?? '…'}</div>
            </div>
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">当前提交</div>
              <div className="font-mono text-gray-200">{about?.commit ?? '…'}</div>
            </div>
          </div>
          <div className="flex items-center gap-3 mb-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={upgCheckEnabled} onChange={e => saveUpgToggle(e.target.checked)} className="accent-emerald-500" />
              自动检测升级
            </label>
            <span className="text-xs text-gray-500">开启后面板定时向 GitHub 比对并提交新版本提示</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <button onClick={checkUp} disabled={upgBusy}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">
              {upgBusy ? '检测中…' : '检测升级'}
            </button>
          </div>
          {upgMsg && <div className="text-xs text-emerald-400">{upgMsg}</div>}
          <div className="text-xs text-gray-500">仅检测提示，不会自动升级。</div>
        </div>

        {/* 供应商管理：按钮 → 弹出面板 */}
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
              <Server className="w-4 h-4" />供应商管理
              <InfoHint text="开关立即生效；停用模板不进路由、模型列表与概览。" />
            </div>
            <div className="text-xs text-gray-500">供应商 {providers.length} · 已启用 {onCount}</div>
          </div>
          <button onClick={() => setPanel(true)}
            className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
            <Settings className="w-4 h-4" />打开
          </button>
        </div>

        {/* 状态窗口统计设置 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
                <Clock className="w-4 h-4" />状态窗口统计
                <InfoHint text="只影响概览时间轴；累计成功/失败次数不受影响。改每格分钟会重置时间轴。" />
              </div>
              <div className="text-xs text-gray-500">
                当前 {currentStats ? `${currentStats.blockCount} × ${currentStats.blockMinutes} 分钟` : '20 × 10 分钟'}
              </div>
            </div>
            <button onClick={() => setStatsOpen(true)}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Settings className="w-4 h-4" />打开
            </button>
          </div>
        </div>

        {/* 本站鉴权密钥 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Key className="w-4 h-4" />本站 API 密钥
              <InfoHint text="只保留一个密钥；保存或替换后旧密钥立即失效。客户端带 Authorization: Bearer <key> 或 x-api-key。" />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${auth?.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {auth?.enabled ? '已启用' : '未启用 · 任何人可调用'}
            </span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">当前密钥</label>
            <div className="flex gap-2">
              <input readOnly value={currentKey ? (showKey ? currentKey : '•'.repeat(currentKey.length)) : '未配置'}
                onFocus={e => e.currentTarget.select()}
                className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono text-emerald-200" />
              <button onClick={() => setShowKey(s => !s)} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{showKey ? '隐藏' : '查看'}
              </button>
              <button onClick={copyKey} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                <Copy className="w-4 h-4" />复制
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <input value={keyDraft} onChange={e => setKeyDraft(e.target.value)}
              placeholder="粘贴或输入新密钥"
              className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            <button onClick={saveConfiguredKey} disabled={keyBusy} title="留空保存 = 关闭鉴权"
              className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded disabled:opacity-60">保存配置</button>
            <button onClick={replaceKey} disabled={keyBusy} title="生成新密钥并替换当前唯一密钥"
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">生成替换</button>
            {auth?.enabled && (
              <button onClick={disableAuth} disabled={keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 text-gray-300 hover:text-red-300 rounded disabled:opacity-60">关闭鉴权</button>
            )}
          </div>
        </div>

        {/* 面板登录 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Lock className="w-4 h-4" />面板登录
              <InfoHint text="管理面板的访问密码，与本站 API 密钥相互独立。开启后访问面板管理接口需先登录；关闭则任何人都能打开面板。改密码会强制重新登录。" />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${panelEnabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {panelEnabled ? '已开启' : '未开启'}
            </span>
          </div>
          <div className="mb-3 flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={panelEnabled} onChange={e => setPanelEnabled(e.target.checked)} className="accent-emerald-500" />
              开启登录
            </label>
            <span className="text-xs text-gray-500">开启后需设置密码；改密码请填新密码后保存</span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">面板密码</label>
            <div className="flex gap-2">
              <input
                type={showPanelPwd ? 'text' : 'password'}
                value={panelPassword}
                onChange={e => setPanelPassword(e.target.value)}
                placeholder="留空则不修改"
                className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
              />
              <button onClick={() => setShowPanelPwd(s => !s)} className="px-2 py-1.5 text-sm text-gray-400 hover:text-gray-200" title="显示/隐藏">
                {showPanelPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              <button onClick={savePanelAuth} disabled={panelBusy}
                className="px-3 py-1.5 text-sm bg-emerald-700 hover:bg-emerald-600 rounded disabled:opacity-60">{panelBusy ? '保存中…' : '保存'}</button>
            </div>
          </div>
          {panelMsg && <div className="text-xs text-emerald-400">{panelMsg}</div>}
        </div>

        {/* 关于 / 版本 / 升级 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 flex items-center gap-2 mb-3">
            <Info className="w-4 h-4" />关于
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm mb-3">
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">版本</div>
              <div className="font-mono text-gray-200">{about?.version ?? '…'}</div>
            </div>
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">当前提交</div>
              <div className="font-mono text-gray-200">{about?.commit ?? '…'}</div>
            </div>
          </div>
          <div className="flex items-center gap-3 mb-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={upgCheckEnabled} onChange={e => saveUpgToggle(e.target.checked)} className="accent-emerald-500" />
              自动检测升级
            </label>
            <span className="text-xs text-gray-500">开启后面板定时向 GitHub 比对并提交新版本提示</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <button onClick={checkUp} disabled={upgBusy}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">
              {upgBusy ? '检测中…' : '检测升级'}
            </button>
          </div>
          {upgMsg && <div className="text-xs text-emerald-400">{upgMsg}</div>}
          <div className="text-xs text-gray-500">仅检测提示，不会自动升级。</div>
        </div>

        {/* 热重载 / 完整重启 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
                <RefreshCw className="w-4 h-4" />应用配置
                <InfoHint text="热重载 = 不重启进程，重新读 config.json 并重建路由；完整重启 = 退出进程由 Supervisor 拉起。" />
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={reloadConfig} disabled={reloading}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60 flex items-center gap-1">
                <RefreshCw className={`w-4 h-4 ${reloading ? 'animate-spin' : ''}`} />热重载
              </button>
              <button onClick={restartService} disabled={restarting}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 hover:text-red-300 rounded disabled:opacity-60 flex items-center gap-1">
                <Power className="w-4 h-4" />完整重启
              </button>
              <button onClick={resetConfig} disabled={resetting}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-amber-900/40 hover:text-amber-300 rounded disabled:opacity-60 flex items-center gap-1">
                <RotateCcw className={`w-4 h-4 ${resetting ? 'animate-spin' : ''}`} />恢复默认设置
              </button>
            </div>
          </div>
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
          {shown.map(p => {
            const on = isProviderOn(p)
            const rowBusy = busy === p.name
            return (
              <div key={p.name} className="flex items-center justify-between gap-3 py-2 hover:bg-gray-700/30 px-1 rounded">
                <div className="flex items-center gap-2 min-w-0">
                  {on
                    ? <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    : <XCircle className="w-4 h-4 text-gray-600 shrink-0" />}
                  <div className="min-w-0">
                    <div className="text-sm text-gray-200 truncate">{p.name}</div>
                    <div className="text-xs text-gray-500 truncate">{p.upstream || p.type}{p.count > 1 ? ` · ${p.count} 实例` : ''}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`text-xs ${on ? 'text-emerald-400' : 'text-gray-500'}`}>{on ? '已启用' : '已停用'}</span>
                  <button
                    role="switch"
                    aria-checked={on}
                    aria-label={`${p.name} ${on ? '已启用' : '已停用'}`}
                    disabled={rowBusy}
                    onClick={() => toggle(p.name, !on)}
                    className={`relative inline-flex h-5 w-10 items-center rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-gray-700'} ${rowBusy ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}
                  >
                    <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : 'translate-x-1'}`} />
                  </button>
                </div>
              </div>
            )
          })}
          {!shown.length && <div className="text-gray-500 text-sm py-6 text-center">没有匹配的供应商</div>}
        </div>
        <div className="mt-4 pt-3 border-t border-gray-700 text-xs text-gray-500 flex justify-between">
          <span>显示 {shown.length} / {providers.length}</span>
        </div>
      </Dialog>

      {/* 状态窗口统计弹窗 */}
      <Dialog open={statsOpen} onClose={() => setStatsOpen(false)} title="状态窗口统计">
        <div className="space-y-4">
          <label className="block text-sm text-gray-300" title="正整数；决定概览时间轴格数">
            状态块数量
            <input value={countDraft} onChange={e => setCountDraft(e.target.value)} inputMode="numeric"
              placeholder="20" className="mt-1 w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
          </label>

          <label className="block text-sm text-gray-300" title="改每格分钟会重置时间轴；累计次数不受影响">
            每块分钟数
            <input value={minutesDraft} onChange={e => setMinutesDraft(e.target.value)} inputMode="numeric"
              placeholder="10" className="mt-1 w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
          </label>

          <div className="flex items-center justify-end pt-2">
            <div className="flex gap-2">
              <button onClick={() => setStatsOpen(false)}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">取消</button>
              <button onClick={saveStats}
                className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded">保存并应用</button>
            </div>
          </div>
        </div>
      </Dialog>
    </div>
  )
}
