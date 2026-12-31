import { useEffect, useMemo, useState } from 'react'
import { Network, Settings, Activity, Server, CheckCircle, XCircle, Search, Key, Clock, RefreshCw, Power, Eye, EyeOff, Copy, Plus, RotateCcw, Lock, Info } from 'lucide-react'
import { Dialog } from '@/components/ui/dialog'
import InfoHint from '@/components/ui/InfoHint'
import { PageHeader } from '@/components/PageHeader'
import { useApp } from '@/ThemeProvider'
import { Moon, Sun, Languages } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConfigResponse, CooldownRule } from '@/lib/types'

export default function SettingsPage() {
  const { t } = useApp()
  const { theme, setTheme, lang, setLang } = useApp()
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
  const [bindAddr, setBindAddr] = useState('0.0.0.0')
  const [port, setPort] = useState(8787)
  const auth = cfg?.gatewayAuth
  const [q, setQ] = useState('')                // 搜索
  const [countDraft, setCountDraft] = useState('20')
  const [minutesDraft, setMinutesDraft] = useState('10')
  const currentStats = cfg?.settings?.stats
  const [pendingToggle, setPendingToggle] = useState<Record<string, boolean>>({})
  // 冷却规则链编辑器
  const [ruleOpen, setRuleOpen] = useState(false)
  const [ruleDraft, setRuleDraft] = useState<CooldownRule[]>([])
  const [ruleBusy, setRuleBusy] = useState(false)
  const [ruleMsg, setRuleMsg] = useState('')
  // 定时与持久化
  const [stickyPersist, setStickyPersist] = useState(false)
  const [sessionMax, setSessionMax] = useState('8')
  const [dtEnabled, setDtEnabled] = useState(false)
  const [dtHour, setDtHour] = useState('4')
  const [dtMinute, setDtMinute] = useState('0')
  const [dtConc, setDtConc] = useState('3')
  const [runtimeBusy, setRuntimeBusy] = useState(false)

  const load = async () => {
    try {
      const c = await api.getConfig(); setCfg(c)
      setStickyPersist(c.settings?.sticky?.persist === true)
      setSessionMax(String(c.settings?.sessionMax ?? 8))
      const dt = c.settings?.dailyTest
      if (dt) {
        setDtEnabled(dt.enabled === true)
        setDtHour(String(dt.hour ?? 4))
        setDtMinute(String(dt.minute ?? 0))
        setDtConc(String(dt.concurrency ?? 3))
      }
      return c
    }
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

  const loadBindConfig = async () => {
    try {
      const r = await fetch('/api/config/bind')
      const d = await r.json()
      if (d.bind) setBindAddr(d.bind)
      if (d.port) setPort(d.port)
    } catch {}
  }

  const saveBindConfig = async () => {
    setBusy('bind')
    setMsg('')
    try {
      const r = await fetch('/api/config/bind', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bind: bindAddr, port }) })
      const d = await r.json()
      if (!d.ok) { setMsg(d.error ?? '保存失败'); return }
      setMsg('监听配置已保存，重启服务后生效')
    } catch (e: unknown) { setMsg(`保存失败：${(e as Error).message}`) } finally { setBusy(null) }
  }

  useEffect(() => {
    load()
    refreshKey()
    loadPanelAuth()
    loadAbout()
  }, [])
  useEffect(() => { loadBindConfig() }, [])
  // 后端配置可能重启/被改，确保弹窗草稿跟当前窗口一致
  useEffect(() => {
    if (!currentStats) return
    setCountDraft(String(currentStats.blockCount))
    setMinutesDraft(String(currentStats.blockMinutes))
  }, [currentStats?.blockCount, currentStats?.blockMinutes])

  const saveConfiguredKey = async () => {
  const { t } = useApp()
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
  const { t } = useApp()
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
  const { t } = useApp()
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

  // ---- 冷却规则链 ----

  /** 打开编辑器：把当前规则深拷贝进草稿 */
  const openRuleEditor = () => {
    setRuleDraft((cfg?.settings?.cooldownRules ?? []).map(r => ({ ...r })))
    setRuleMsg('')
    setRuleOpen(true)
  }

  /** 新增一条空白规则 */
  const addRule = () => {
    setRuleDraft(d => [...d, { name: '', status: [], keywords: [], cooldownMs: 30000, strategy: 'fixed' }])
  }

  /** 删除一条规则 */
  const removeRule = (idx: number) => {
    setRuleDraft(d => d.filter((_, i) => i !== idx))
  }

  /** 更新某条规则的字段 */
  const patchRule = (idx: number, patch: Partial<CooldownRule>) => {
    setRuleDraft(d => d.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }

  /**
   * 状态码输入 → number[]。允许逗号/空格分隔；非法项忽略。
   * 文本框存字符串更顺手，所以草稿里 status 用临时字符串字段表示。
   */
  const parseStatus = (raw: string): number[] =>
    raw.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n) && n >= 100 && n <= 599)

  /** 关键词输入 → string[]（逗号分隔，去空白） */
  const parseKeywords = (raw: string): string[] =>
    raw.split(/[,，]/).map(s => s.trim()).filter(Boolean)

  /** 适用模板输入 → string[]（逗号分隔，去空白） */
  const parseTemplates = (raw: string): string[] =>
    raw.split(/[,，]/).map(s => s.trim()).filter(Boolean)

  const saveRuntime = async () => {
    setRuntimeBusy(true); setMsg('')
    try {
      const r = await api.saveRuntimeSettings({
        stickyPersist,
        sessionMax: Number(sessionMax) || 8,
        dailyTest: {
          enabled: dtEnabled,
          hour: Number(dtHour) || 0,
          minute: Number(dtMinute) || 0,
          concurrency: Number(dtConc) || 3,
        },
      })
      setMsg(`已保存：sticky 落盘${r.sticky?.persist ? '开' : '关'}；每日任务${r.dailyTest?.enabled ? '开' : '关'}（生效模板 ${r.dailyTestEnabledTemplates?.length ?? 0} 个）`)
      await load()
    } catch (e: any) {
      setMsg(`保存失败：${e.message}`)
    } finally { setRuntimeBusy(false) }
  }

  /** 保存规则链 */
  const saveRules = async () => {
    // 校验：每条规则至少要有 status / keywords / minFails / templates 之一，否则后端会丢弃
    const bad = ruleDraft.findIndex(r =>
      !(r.status?.length) && !(r.keywords?.length) && !r.minFails && !(r.templates?.length))
    if (bad >= 0) {
      setRuleMsg(`第 ${bad + 1} 条规则没有任何匹配条件（状态码/关键词/连续失败次数/适用模板），请至少填一项`)
      return
    }
    setRuleBusy(true)
    setRuleMsg('')
    try {
      await api.saveCooldown({ cooldownRules: ruleDraft })
      setRuleOpen(false)
      setMsg(`冷却规则链已保存（${ruleDraft.length} 条规则）`)
      await load()
    } catch (e: any) {
      setRuleMsg(`保存失败：${e.message}`)
    } finally {
      setRuleBusy(false)
    }
  }



  /** 模板初始化 / 恢复默认设置：先自动备份，再按 example 重置模板，保留带密钥/已启用的实例 */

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
    <div className="h-full overflow-y-auto">
      <PageHeader icon={Settings} title={t('设置')} subtitle={t('服务与访问')} hint={t('配置改动默认热生效；说明尽量放在悬浮提示里，不占界面。')} />
      {msg && <div className="mb-4 p-3 bg-emerald-900/30 text-emerald-300 rounded text-sm">{msg}</div>}

      <div className="space-y-4 max-w-3xl mx-auto">
        {/* 个性化 */}
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
              <Settings className="w-4 h-4" />{t('个性化')}<InfoHint text={t('主题和语言设置会保存到浏览器本地。')} />
            </div>
            <div className="text-xs text-gray-500">{t('外观与语言偏好')}</div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              {theme === 'dark' ? t('浅色') : t('深色')}
            </button>
            <button onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Languages className="w-4 h-4" />
              {lang === 'zh' ? 'EN' : t('中文')}
            </button>
          </div>
        </div>
        {/* 定时与持久化 */}
        <div className="border-t border-gray-800 pt-4 space-y-3">
          <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
            <Clock className="w-4 h-4" />{t('定时与持久化')}
            <InfoHint text={t('运行态（健康/冷却/额度表）只在内存，重启清零不落盘；sticky 默认不落盘（零空转），打开后仅用于重启保留会话绑定；每日任务/额度规则默认不启定时器，打开后才按时间创建定时器。')} />
          </div>
          <label className="flex items-start gap-2 text-xs text-gray-400">
            <input type="checkbox" checked={stickyPersist} onChange={e => setStickyPersist(e.target.checked)} className="mt-0.5 accent-emerald-500" />
            <span>{t('sticky 落盘（logs/sticky.json）')} — <span className="text-gray-500">{t('关闭=只留内存，不读不写磁盘，不启动 30 秒落盘定时器')}</span></span>
          </label>
          <label className="text-xs text-gray-500">{t('出口会话缓存上限（每个出口一个会话，约 0.8MB）')}
            <input value={sessionMax} onChange={e => setSessionMax(e.target.value)} inputMode="numeric"
              className="mt-1 w-24 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
            <span className="ml-2 text-gray-600">{t('越大越省重复建会话；1-4096，默认 8')}</span>
          </label>
          <div className="rounded border border-gray-800 p-3 space-y-2">
            <label className="flex items-start gap-2 text-xs text-gray-400">
              <input type="checkbox" checked={dtEnabled} onChange={e => setDtEnabled(e.target.checked)} className="mt-0.5 accent-emerald-500" />
              <span>{t('每日任务总开关')} — <span className="text-gray-500">{t('关闭=不创建任何调度定时器（零空转）；开启后按下面时间对未单独关闭的模板生效（模板级设置优先）')}</span></span>
            </label>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="text-xs text-gray-500">{t('小时（0-23）')}
                <input value={dtHour} onChange={e => setDtHour(e.target.value)} inputMode="numeric"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
              </label>
              <label className="text-xs text-gray-500">{t('分钟（0-59）')}
                <input value={dtMinute} onChange={e => setDtMinute(e.target.value)} inputMode="numeric"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
              </label>
              <label className="text-xs text-gray-500">{t('并发（1-8）')}
                <input value={dtConc} onChange={e => setDtConc(e.target.value)} inputMode="numeric"
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
              </label>
            </div>
          </div>
          <button onClick={saveRuntime} disabled={runtimeBusy}
            className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded disabled:opacity-50">
            {runtimeBusy ? t('保存中…') : t('保存')}
          </button>
        </div>

        {/* 供应商管理：按钮 → 弹出面板 */}
        <div className="border-t border-gray-800 pt-4 flex items-center justify-between">
          <div>
            <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
              <Server className="w-4 h-4" />{t('供应商管理')}<InfoHint text={t('开关立即生效；停用模板不进路由、模型列表与概览。')} />
            </div>
            <div className="text-xs text-gray-500">{t('供应商')}{providers.length}{t('· 已启用')}{onCount}</div>
          </div>
          <button onClick={() => setPanel(true)}
            className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
            <Settings className="w-4 h-4" />{t('打开')}</button>
        </div>

        {/* 状态窗口统计设置 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
                <Clock className="w-4 h-4" />{t('状态窗口统计')}<InfoHint text={t('只影响概览时间轴；累计成功/失败次数不受影响。改每格分钟会重置时间轴。')} />
              </div>
              <div className="text-xs text-gray-500">{t('当前')}{currentStats ? `${currentStats.blockCount} × ${currentStats.blockMinutes} ${t('分钟')}` : `${t('20 × 10 分钟')}`}
              </div>
            </div>
            <button onClick={() => setStatsOpen(true)}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Settings className="w-4 h-4" />{t('打开')}</button>
          </div>
        </div>

        {/* 冷却规则链 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <div className="text-sm font-semibold text-gray-300 mb-1 flex items-center gap-2">
                <Activity className="w-4 h-4" />{t('冷却规则链')}<InfoHint text={t('按顺序匹配，首条命中即用。条件之间为「与」关系：状态码、错误关键词、连续失败次数都填才同时生效。可按错误码分流冷却时长，或把无效密钥等永久故障隔离。')} />
              </div>
              <div className="text-xs text-gray-500">
                {t('当前')}{(cfg?.settings?.cooldownRules ?? []).length}{t('条规则')}
                {(cfg?.settings?.cooldownRules ?? []).length > 0 && ` · ${(cfg?.settings?.cooldownRules ?? []).map(r => r.name || '未命名').join(' → ')}`}
              </div>
            </div>
            <button onClick={openRuleEditor}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Settings className="w-4 h-4" />{t('打开')}</button>
          </div>
        </div>

        {/* 监听地址 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Network className="w-4 h-4" />{t('监听地址')}<InfoHint text={t('0.0.0.0 = 监听所有网络接口（局域网可访问）；127.0.0.1 = 仅本地回环（外部无法访问）。修改后需重启服务。')} />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs text-gray-500">{t('绑定地址')}</label>
              <select value={bindAddr} onChange={e => setBindAddr(e.target.value)}
                className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-100">
                <option value="0.0.0.0">{t('0.0.0.0（所有接口）')}</option>
                <option value="127.0.0.1">{t('127.0.0.1（仅本地）')}</option>
                <option value="::">{t('::（IPv6 所有接口）')}</option>
                <option value="::1">{t('::1（IPv6 本地）')}</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-gray-500">{t('端口')}</label>
              <input type="number" value={port} onChange={e => setPort(Number(e.target.value))}
                min="1" max="65535"
                className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm text-gray-100" />
            </div>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <button onClick={saveBindConfig} disabled={busy === 'bind'}
              className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-700 text-white rounded disabled:opacity-50">
              {busy === 'bind' ? t('保存中…') : t('保存')}
            </button>
            <span className="text-xs text-gray-600">{t('当前：')}{bindAddr}:{port}</span>
          </div>
        </div>

        {/* 本站鉴权密钥 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Key className="w-4 h-4" />{t('本站 API 密钥')}<InfoHint text={t('只保留一个密钥；保存或替换后旧密钥立即失效。客户端带 Authorization: Bearer <key> 或 x-api-key。')} />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${auth?.enabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {auth?.enabled ? t('已启用') : t('未启用 · 任何人可调用')}
            </span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">{t('当前密钥')}</label>
            <div className="flex gap-2">
              <input readOnly value={currentKey ? (showKey ? currentKey : '•'.repeat(currentKey.length)) : t('未配置')}
                onFocus={e => e.currentTarget.select()}
                className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono text-emerald-200" />
              <button onClick={() => setShowKey(s => !s)} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}{showKey ? t('隐藏') : t('查看')}
              </button>
              <button onClick={copyKey} disabled={!currentKey || keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-50 flex items-center gap-1">
                <Copy className="w-4 h-4" />{t('复制')}</button>
            </div>
          </div>

          <div className="flex gap-2">
            <input value={keyDraft} onChange={e => setKeyDraft(e.target.value)}
              placeholder={t('粘贴或输入新密钥')}
              className="flex-1 bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm font-mono" />
            <button onClick={saveConfiguredKey} disabled={keyBusy} title={t('留空保存 = 关闭鉴权')}
              className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded disabled:opacity-60">{t('保存配置')}</button>
            <button onClick={replaceKey} disabled={keyBusy} title={t('生成新密钥并替换当前唯一密钥')}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">{t('生成替换')}</button>
            {auth?.enabled && (
              <button onClick={disableAuth} disabled={keyBusy}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-red-900/40 text-gray-300 hover:text-red-300 rounded disabled:opacity-60">{t('关闭鉴权')}</button>
            )}
          </div>
        </div>

        {/* 面板登录 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="flex items-center justify-between mb-2">
            <div className="text-sm font-semibold text-gray-300 flex items-center gap-2">
              <Lock className="w-4 h-4" />{t('面板登录')}<InfoHint text={t('管理面板的访问密码，与本站 API 密钥相互独立。开启后访问面板管理接口需先登录；关闭则任何人都能打开面板。改密码会强制重新登录。')} />
            </div>
            <span className={`text-xs px-2 py-0.5 rounded-full ${panelEnabled ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
              {panelEnabled ? t('已开启') : t('未开启')}
            </span>
          </div>
          <div className="mb-3 flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={panelEnabled} onChange={e => setPanelEnabled(e.target.checked)} className="accent-emerald-500" />{t('开启登录')}</label>
            <span className="text-xs text-gray-500">{t('开启后需设置密码；改密码请填新密码后保存')}</span>
          </div>
          <div className="mb-3">
            <label className="block text-xs text-gray-400 mb-1">{t('面板密码')}</label>
            <div className="flex gap-2">
              <input
                type={showPanelPwd ? 'text' : 'password'}
                value={panelPassword}
                onChange={e => setPanelPassword(e.target.value)}
                placeholder={t('留空则不修改')}
                className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
              />
              <button onClick={() => setShowPanelPwd(s => !s)} className="px-2 py-1.5 text-sm text-gray-400 hover:text-gray-200" title="显示/隐藏">
                {showPanelPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
              <button onClick={savePanelAuth} disabled={panelBusy}
                className="px-3 py-1.5 text-sm bg-emerald-700 hover:bg-emerald-600 rounded disabled:opacity-60">{panelBusy ? t('保存中…') : t('保存')}</button>
            </div>
          </div>
          {panelMsg && <div className="text-xs text-emerald-400">{panelMsg}</div>}
        </div>

        {/* 关于 / 版本 / 升级 */}
        <div className="border-t border-gray-800 pt-4">
          <div className="text-sm font-semibold text-gray-300 flex items-center gap-2 mb-3">
            <Info className="w-4 h-4" />{t('关于')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm mb-3">
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">{t('版本')}</div>
              <div className="font-mono text-gray-200">{about?.version ?? '…'}</div>
            </div>
            <div className="rounded border border-gray-800 bg-gray-900/40 px-3 py-2">
              <div className="text-xs text-gray-500">{t('当前提交')}</div>
              <div className="font-mono text-gray-200">{about?.commit ?? '…'}</div>
            </div>
          </div>
          <div className="flex items-center gap-3 mb-3">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={upgCheckEnabled} onChange={e => saveUpgToggle(e.target.checked)} className="accent-emerald-500" />{t('自动检测升级')}</label>
            <span className="text-xs text-gray-500">{t('开启后面板定时向 GitHub 比对并提交新版本提示')}</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <button onClick={checkUp} disabled={upgBusy}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded disabled:opacity-60">
              {upgBusy ? t('检测中…') : t('检测升级')}
            </button>
          </div>
          {upgMsg && <div className="text-xs text-emerald-400">{upgMsg}</div>}
          <div className="text-xs text-gray-500">{t('仅检测提示，不会自动升级。')}</div>
        </div>


      {/* 弹出的供应商面板 */}
      <Dialog open={panel} onClose={() => setPanel(false)} title={t('供应商开关')} width="max-w-2xl">
        <div className="relative mb-3">
          <Search className="absolute left-2.5 top-2.5 w-4 h-4 text-gray-500" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('搜索供应商…')}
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
                    <div className="text-xs text-gray-500 truncate">{p.upstream || p.type}{p.count > 1 ? ` · ${p.count}${t(' 实例')}` : ''}</div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`text-xs ${on ? 'text-emerald-400' : 'text-gray-500'}`}>{on ? t('已启用') : t('已停用')}</span>
                  <button
                    role="switch"
                    aria-checked={on}
                    aria-label={`${p.name} ${on ? t('已启用') : t('已停用')}`}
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
          {!shown.length && <div className="text-gray-500 text-sm py-6 text-center">{t('没有匹配的供应商')}</div>}
        </div>
        <div className="mt-4 pt-3 border-t border-gray-700 text-xs text-gray-500 flex justify-between">
          <span>{t('显示')}{shown.length} / {providers.length}</span>
        </div>
      </Dialog>

      {/* 状态窗口统计弹窗 */}
      <Dialog open={statsOpen} onClose={() => setStatsOpen(false)} title={t('状态窗口统计')}>
        <div className="space-y-4">
          <label className="block text-sm text-gray-300" title={t('正整数；决定概览时间轴格数')}>{t('状态块数量')}<input value={countDraft} onChange={e => setCountDraft(e.target.value)} inputMode="numeric"
              placeholder="20" className="mt-1 w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
          </label>

          <label className="block text-sm text-gray-300" title={t('改每格分钟会重置时间轴；累计次数不受影响')}>{t('每块分钟数')}<input value={minutesDraft} onChange={e => setMinutesDraft(e.target.value)} inputMode="numeric"
              placeholder="10" className="mt-1 w-full bg-gray-800 border border-gray-700 rounded px-2 py-1.5 text-sm" />
          </label>

          <div className="flex items-center justify-end pt-2">
            <div className="flex gap-2">
              <button onClick={() => setStatsOpen(false)}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">{t('取消')}</button>
              <button onClick={saveStats}
                className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded">{t('保存并应用')}</button>
            </div>
          </div>
        </div>
      </Dialog>

      {/* 冷却规则链编辑器 */}
      <Dialog open={ruleOpen} onClose={() => setRuleOpen(false)} title={t('冷却规则链')} width="max-w-3xl">
        <div className="space-y-4">
          <div className="text-xs text-gray-500">
            {t('按顺序匹配，首条命中即用。同一规则内的状态码、关键词、连续失败次数、适用模板是「与」关系。')}
          </div>

          {ruleDraft.length === 0 && (
            <div className="rounded border border-gray-700 bg-gray-800/40 px-3 py-6 text-center text-sm text-gray-500">
              {t('暂无规则。没有规则时，失败按默认退避冷却（配额类错误用配额冷却时长）。')}
            </div>
          )}

          {ruleDraft.map((r, idx) => (
            <div key={idx} className="rounded border border-gray-700 bg-gray-800/40 p-3 space-y-2">
              <div className="flex items-center gap-2">
                <input value={r.name ?? ''} onChange={e => patchRule(idx, { name: e.target.value })}
                  placeholder={t('规则名（如：无效密钥隔离）')}
                  className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm" />
                <button onClick={() => removeRule(idx)} title={t('删除')}
                  className="rounded p-1.5 text-gray-500 hover:text-red-400 hover:bg-gray-800">
                  <XCircle className="w-4 h-4" />
                </button>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <label className="block text-xs text-gray-500">
                  {t('状态码（逗号分隔，留空不看）')}
                  <input defaultValue={(r.status ?? []).join(', ')}
                    onBlur={e => patchRule(idx, { status: parseStatus(e.target.value) })}
                    placeholder="429, 503"
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
                </label>
                <label className="block text-xs text-gray-500">
                  {t('适用模板（逗号分隔，留空=全部）')}
                  <input defaultValue={(r.templates ?? []).join(', ')}
                    onBlur={e => patchRule(idx, { templates: parseTemplates(e.target.value) })}
                    placeholder="opencodezen"
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
                </label>
                <label className="block text-xs text-gray-500">
                  {t('错误关键词（逗号分隔，留空不看）')}
                  <input defaultValue={(r.keywords ?? []).join(', ')}
                    onBlur={e => patchRule(idx, { keywords: parseKeywords(e.target.value) })}
                    placeholder="invalid_api_key, insufficient balance"
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
                </label>
                <label className="block text-xs text-gray-500">
                  {t('连续失败次数（留空不看）')}
                  <input type="number" min="1" defaultValue={r.minFails ?? ''}
                    onBlur={e => patchRule(idx, { minFails: e.target.value ? Number(e.target.value) : undefined })}
                    placeholder="3"
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
                </label>
                <label className="block text-xs text-gray-500">
                  {t('冷却时长（秒，留空用全局）')}
                  <input type="number" min="0" defaultValue={r.cooldownMs !== undefined ? Math.round(r.cooldownMs / 1000) : ''}
                    onBlur={e => patchRule(idx, { cooldownMs: e.target.value ? Number(e.target.value) * 1000 : undefined })}
                    placeholder="30"
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100" />
                </label>
                <label className="block text-xs text-gray-500">
                  {t('退避策略')}
                  <select value={r.strategy ?? ''} onChange={e => patchRule(idx, { strategy: (e.target.value || undefined) as CooldownRule['strategy'] })}
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm text-gray-100">
                    <option value="">{t('沿用全局')}</option>
                    <option value="fixed">fixed</option>
                    <option value="linear">linear</option>
                    <option value="exponential">exponential</option>
                  </select>
                </label>
                <label className="flex items-center gap-2 text-xs text-gray-500 mt-5">
                  <input type="checkbox" checked={r.action === 'ban'} onChange={e => patchRule(idx, { action: e.target.checked ? 'ban' : undefined })}
                    className="rounded border-gray-700 bg-gray-800" />
                  {t('永久隔离（需人工解除）')}
                </label>
              </div>
            </div>
          ))}

          {ruleMsg && <div className="rounded bg-red-900/30 px-3 py-2 text-sm text-red-300">{ruleMsg}</div>}

          <div className="flex items-center justify-between pt-2">
            <button onClick={addRule}
              className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded flex items-center gap-1">
              <Plus className="w-4 h-4" />{t('新增规则')}
            </button>
            <div className="flex gap-2">
              <button onClick={() => setRuleOpen(false)}
                className="px-3 py-1.5 text-sm bg-gray-800 hover:bg-gray-700 rounded">{t('取消')}</button>
              <button onClick={saveRules} disabled={ruleBusy}
                className="px-3 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-500 rounded disabled:opacity-50">
                {ruleBusy ? t('保存中…') : t('保存并应用')}
              </button>
            </div>
          </div>
        </div>
      </Dialog>
      </div>
    </div>
  )
}
