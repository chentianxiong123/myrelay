import { useApp } from '@/ThemeProvider'
import { useEffect, useState } from 'react'
import { Layers, Pencil, Plug, Trash2, Upload, Zap, Settings, Plus, X, ChevronDown } from 'lucide-react'
import { PageHeader } from '@/components/PageHeader'
import { api } from '@/lib/api'

type Pool = { proxyUrl: string; type: string; isActive: boolean; noProxy: string; bound: number }

export default function ProxiesPage() {
  const { t } = useApp()
  const [msg, setMsg] = useState('')
  const [pools, setPools] = useState<Record<string, Pool>>({})
  const [poolNames, setPoolNames] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [testRes, setTestRes] = useState<Record<string, { elapsedMs?: number; error?: string }>>({})

  // 新建/编辑弹窗
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [formName, setFormName] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formType, setFormType] = useState('http')
  const [formActive, setFormActive] = useState(true)

  // 设置弹窗
  const [showSettings, setShowSettings] = useState(false)
  const [showEchHelp, setShowEchHelp] = useState(false)
  const [showMihomoHelp, setShowMihomoHelp] = useState(false)

  // mihomo 同步
  const [syncCfg, setSyncCfg] = useState<Record<string, any>>({ mode: 'file', path: '/etc/mihomo/config.yaml', url: '', controller: '', secret: '', host: '127.0.0.1', prefix: '', overwrite: true })
  const setSync = (k: string, v: any) => setSyncCfg(c => ({ ...c, [k]: v }))

  // 批量导入
  const [impName, setImpName] = useState('')
  const [impText, setImpText] = useState('')
  const [impScheme, setImpScheme] = useState('http')

  const loadPools = async () => {
    try {
      const d = await api.getProxyPools()
      setPools(d.pools ?? {})
      setPoolNames(Object.keys(d.pools ?? {}))
    } catch (e: any) {
      setMsg(`加载失败：${e.message}`)
    }
  }

  useEffect(() => {
    loadPools()
  }, [])

  const savePool = async () => {
    if (!formName.trim() || !formUrl.trim()) {
      setMsg('池名和连接串不能为空')
      return
    }
    setBusy('save')
    setMsg('')
    try {
      await api.saveProxyPool(editing ?? formName.trim(), { proxyUrl: formUrl.trim(), type: formType, isActive: true })
      setMsg(editing ? '已保存' : '已创建')
      setShowForm(false)
      setEditing(null)
      setFormName('')
      setFormUrl('')
      setFormActive(true)
      await loadPools()
    } catch (e: any) {
      setMsg(`失败：${e.message}`)
    } finally {
      setBusy(null)
    }
  }

  const startEdit = (name: string) => {
    const p = pools[name]
    setEditing(name)
    setFormName(name)
    setFormUrl(p.proxyUrl)
    setFormType(p.type)
    setFormActive(p.isActive)
    setShowForm(true)
  }

  const cancelEdit = () => {
    setShowForm(false)
    setEditing(null)
    setFormName('')
    setFormUrl('')
    setFormActive(true)
  }

  const toggleActive = async (name: string) => {
    setBusy(name)
    try {
      const p = pools[name]
      await api.saveProxyPool(name, { ...p, isActive: !p.isActive })
      await loadPools()
    } catch (e: any) {
      setMsg(`失败：${e.message}`)
    } finally {
      setBusy(null)
    }
  }

  const importPools = async () => {
  const { t } = useApp()
    if (!impName.trim() || !impText.trim()) {
      setMsg('前缀和代理列表不能为空')
      return
    }
    setBusy('import')
    setMsg('')
    try {
      const lines = impText.trim().split('\n').filter(l => l.trim() && !l.trim().startsWith('#'))
      let created = 0
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim()
        let url = line
        if (!line.includes('://')) url = `${impScheme}://${line}`
        const name = `${impName.trim()}-${i + 1}`
        await api.saveProxyPool(name, { proxyUrl: url, type: impScheme, isActive: true })
        created++
      }
      setMsg(`已导入 ${created} 个池`)
      setImpName('')
      setImpText('')
      await loadPools()
    } catch (e: any) {
      setMsg(`导入失败：${e.message}`)
    } finally {
      setBusy(null)
    }
  }

  const syncMihomo = async () => {
    setBusy('sync')
    setMsg('')
    try {
      const r = await fetch('/api/proxies/sync-mihomo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(syncCfg),
      })
      const d = await r.json()
      setMsg(d.ok ? `同步完成：${d.created ?? 0} 个池` : d.error ?? '同步失败')
      if (d.ok) await loadPools()
    } catch (e: any) {
      setMsg(`同步失败：${e.message}`)
    } finally {
      setBusy(null)
    }
  }

  const removePool = async (name: string) => {
    const p = pools[name]
    if (p?.bound > 0) {
      setMsg(`池 "${name}" 正在被 ${p.bound} 个 Provider 使用，先解绑再删`)
      return
    }
    if (!confirm(`删除池 "${name}"？`)) return
    setBusy(name)
    try {
      await api.deleteProxyPool(name)
      setMsg('已删除')
      await loadPools()
    } catch (e: any) {
      setMsg(`删除失败：${e.message}`)
    } finally {
      setBusy(null)
    }
  }

  const testPool = async (name: string) => {
    setBusy(name)
    try {
      const r = await fetch(`/api/proxies/test?name=${encodeURIComponent(name)}`)
      const d = await r.json()
      setTestRes(t => ({ ...t, [name]: d }))
    } catch (e: any) {
      setTestRes(t => ({ ...t, [name]: { error: e.message } }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl">
        <PageHeader
          icon={Layers}
          title={t('命名代理池')}
          subtitle={t('跨实例复用的代理集合')}
          actions={
            <>
              <button
                onClick={() => setShowSettings(true)}
                className="inline-flex items-center gap-1.5 rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
              >
                <Settings className="h-3.5 w-3.5" />{t('高级')}</button>
              <button
                onClick={() => {
                  setEditing(null)
                  setFormName('')
                  setFormUrl('')
                  setFormType('http')
                  setFormActive(true)
                  setShowForm(true)
                }}
                className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500"
              >
                <Plus className="h-3.5 w-3.5" />{t('新建池')}</button>
            </>
          }
        />

        {msg && (
          <div className="mb-4 rounded border border-emerald-900/60 bg-emerald-950/40 p-3 text-sm text-emerald-200">
            {msg}
          </div>
        )}

        {/* 池列表 */}
        {!poolNames.length ? (
          <div className="rounded-lg border border-dashed border-gray-800 p-8 text-center text-sm text-gray-500">{t('还没有代理池。点击「新建池」创建，或在「高级」中批量导入。')}</div>
        ) : (
          <div className="space-y-2">
            {poolNames.map(name => {
              const p = pools[name]
              const tr = testRes[name]
              return (
                <div key={name} className="rounded-lg border border-gray-800 bg-gray-900/60">
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${p?.isActive === false ? 'bg-gray-600' : 'bg-emerald-400'}`} />
                    <span className="font-medium text-gray-100">{name}</span>
                    <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-400">
                      {p?.type === 'socks5' ? 'socks5' : 'http'}
                    </span>
                    <span className="text-xs text-gray-500">
                      {p?.bound ?? 0}{t('个 Provider 使用中')}</span>
                    <span className="ml-auto flex items-center gap-1.5">
                      <button
                        onClick={() => testPool(name)}
                        disabled={busy === name}
                        className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-50"
                        title={t('测试连接')}
                      >
                        <Plug className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => startEdit(name)}
                        className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700"
                        title={t('编辑')}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => toggleActive(name)}
                        className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-300 hover:bg-gray-700"
                      >
                        {p?.isActive === false ? t('启用') : t('停用')}
                      </button>
                      <button
                        onClick={() => removePool(name)}
                        className="rounded bg-gray-800 px-2 py-1 text-xs text-red-400 hover:bg-red-900/40"
                        title={t('删除')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </div>
                  <div className="border-t border-gray-800/60 px-4 py-2 font-mono text-xs text-gray-500">
                    {p?.proxyUrl}
                  </div>
                  {tr && (
                    <div className="px-4 pb-2 text-xs">
                      {tr.error ? (
                        <span className="text-red-400">{t('测试失败：')}{tr.error}</span>
                      ) : (
                        <span className="text-emerald-400">{t('连接正常 ·')}{tr.elapsedMs}ms</span>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 新建/编辑池弹窗 */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={cancelEdit}>
          <div className="w-full max-w-lg rounded-lg border border-gray-700 bg-gray-900 p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-100">
                <Zap className="h-4 w-4 text-emerald-400" />
                {editing ? `${t('编辑池')}：${editing}` : t('新建池')}
              </h3>
              <button onClick={cancelEdit} className="text-gray-500 hover:text-gray-300">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-xs text-gray-500">{t('池名')}</label>
                  <input
                    value={formName}
                    onChange={e => setFormName(e.target.value)}
                    placeholder={t('如 家宽 / clash')}
                    disabled={!!editing}
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs text-gray-500">{t('类型')}</label>
                  <select
                    value={formType}
                    onChange={e => setFormType(e.target.value)}
                    className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
                  >
                    <option value="http">http</option>
                    <option value="socks5">socks5</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-xs text-gray-500">{t('代理连接串')}</label>
                <input
                  value={formUrl}
                  onChange={e => setFormUrl(e.target.value)}
                  placeholder={t('http://127.0.0.1:7890 或 socks5://user:pass@host:port')}
                  className="mt-1 w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setFormUrl('ECH')}
                  className="rounded border border-emerald-700 bg-emerald-900/30 px-2 py-1 text-xs text-emerald-400 hover:bg-emerald-900/50">{t('ECH 直连')}</button>
                <button type="button" onClick={() => setShowEchHelp(!showEchHelp)}
                  className="text-xs text-gray-500 hover:text-gray-300">
                  {showEchHelp ? t('收起说明') : t('什么是 ECH？')}
                </button>
              </div>
              {showEchHelp && (
                <div className="rounded border border-gray-700 bg-gray-800/50 p-3 text-xs text-gray-400 space-y-2">
                  <p><strong className="text-gray-300">{t('ECH 直连')}</strong>：用 curl-ech 工具直连目标（DoH 加密 DNS + ECH 加密 SNI），绕过代理和 SNI 审查。</p>
                  <p className="text-gray-500">{t('安装方法：')}</p>
                  <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`# Debian/Ubuntu\nsudo apt install curl-ech\n\n# 或从源码编译\ngit clone https://github.com/net4people/bbs\n# 见项目文档`)}</pre>
                  <p className="text-gray-500">{t('安装后填')}<code className="rounded bg-gray-900 px-1">ECH</code>{t('作为连接串即可。')}</p>
                </div>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={cancelEdit} className="rounded border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800">{t('取消')}</button>
              <button onClick={savePool} disabled={busy === 'save'} className="rounded bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50">
                {busy === 'save' ? t('保存中…') : editing ? t('保存修改') : t('创建池')}
              </button>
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
              <button onClick={() => setShowSettings(false)} className="text-gray-500 hover:text-gray-300">
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 批量导入 */}
            <div className="mb-4 rounded-lg border border-gray-800 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
                <Upload className="h-4 w-4" />{t('批量导入')}<span className="text-xs font-normal text-gray-500">{t('每行一个代理，各自生成一个池')}</span>
              </div>
              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    value={impName}
                    onChange={e => setImpName(e.target.value)}
                    placeholder={t('池名前缀（如 机场A）')}
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
                  />
                  <select
                    value={impScheme}
                    onChange={e => setImpScheme(e.target.value)}
                    className="rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-sm"
                  >
                    <option value="http">http</option>
                    <option value="socks5">socks5</option>
                  </select>
                </div>
                <textarea
                  value={impText}
                  onChange={e => setImpText(e.target.value)}
                  rows={4}
                  placeholder={t('每行一个代理：\nhost:port:user:pass\nhost:port\nsocks5://host:port\n# 注释行忽略')}
                  className="w-full rounded border border-gray-700 bg-gray-800 px-2 py-2 font-mono text-xs"
                />
                <button
                  onClick={importPools}
                  disabled={busy === 'import'}
                  className="inline-flex items-center gap-1 rounded bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {busy === 'import' ? t('导入中…') : t('批量导入')}
                </button>
              </div>
            </div>

            {/* mihomo 同步 */}
            <div className="rounded-lg border border-gray-800 p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-gray-300">
                <ChevronDown className="h-4 w-4" />{t('mihomo 同步')}<button
                  onClick={() => setShowMihomoHelp(!showMihomoHelp)}
                  className="ml-auto text-xs text-gray-500 hover:text-gray-300"
                >
                  {showMihomoHelp ? t('收起教程') : t('怎么配置？')}
                </button>
              </div>
              {showMihomoHelp && (
                <div className="mb-4 rounded border border-gray-700 bg-gray-800/50 p-3 text-xs text-gray-400 space-y-3">
                  <p><strong className="text-gray-300">{t('工作原理')}</strong>{t('：myrelay 扫描 mihomo 配置里的')}<code className="rounded bg-gray-900 px-1">listeners</code>{t('块，把每个 listener 导入为一个代理池。')}</p>
                  <div>
                    <p className="text-gray-500 mb-1">{t('1. 在 mihomo 配置文件（如')}<code className="rounded bg-gray-900 px-1">/etc/mihomo/config.yaml</code>{t('）里添加 listeners：')}</p>
                    <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`listeners:\n  - name: 香港节点\n    type: http\n    port: 7891\n    proxy: 香港节点名\n  - name: 日本节点\n    type: http\n    port: 7892\n    proxy: 日本节点名`)}
                    </pre>
                  </div>
                  <div>
                    <p className="text-gray-500 mb-1">2. <code className="rounded bg-gray-900 px-1">proxy</code>{t('填 mihomo 里的节点名或 proxy-group 名：')}</p>
                    <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`# 引用单个节点\nproxy: 🇭🇰 香港01\n\n# 引用 proxy-group（推荐，订阅更新自动跟随）\nproxy: 机场A-全部`)}
                    </pre>
                  </div>
                  <div>
                    <p className="text-gray-500 mb-1">{t('3. 重启 mihomo：')}</p>
                    <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`sudo systemctl restart mihomo\n# 或\npkill mihomo && mihomo -d /etc/mihomo &`)}
                    </pre>
                  </div>
                  <div>
                    <p className="text-gray-500 mb-1">{t('4. 回到 myrelay，点击下方「同步」按钮：')}</p>
                    <p className="text-gray-500">{t('每个 listener 会变成一个代理池，端口和名称保持一致。')}</p>
                  </div>
                  <div className="border-t border-gray-700 pt-2">
                    <p className="text-gray-500"><strong className="text-gray-300">{t('订阅更新怎么办？')}</strong></p>
                    <p className="text-gray-500 mt-1">{t('listener 的')}<code className="rounded bg-gray-900 px-1">proxy</code> 指向 proxy-group 名称（不指向具体节点），订阅更新节点列表时，proxy-group 自动获得新节点，listener 端口不变，myrelay 无需重新同步。</p>
                  </div>
                  <div className="border-t border-gray-700 pt-2">
                    <p className="text-gray-500"><strong className="text-gray-300">{t('批量生成 listeners')}</strong></p>
                    <p className="text-gray-500 mt-1">如果订阅有几十个节点，手动写 listeners 太麻烦。可以用 mihomo API 批量生成：</p>
                    <pre className="rounded bg-gray-900 p-2 font-mono text-[10px] text-gray-300 overflow-x-auto">
{t(`# 从 mihomo API 拿所有节点\ncurl http://127.0.0.1:9090/providers/proxies\n\n# 用脚本生成 listeners 配置\n# 见 docs/mihomo-sync.md`)}
                    </pre>
                  </div>
                </div>
              )}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <label className="w-24 shrink-0 text-xs text-gray-400">{t('来源模式')}</label>
                  <select
                    value={syncCfg.mode}
                    onChange={e => setSync('mode', e.target.value)}
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                  >
                    <option value="file">{t('本地文件')}</option>
                    <option value="url">HTTP URL</option>
                    <option value="api">REST API</option>
                  </select>
                </div>
                {syncCfg.mode === 'file' && (
                  <div className="flex items-center gap-2">
                    <label className="w-24 shrink-0 text-xs text-gray-400">{t('文件路径')}</label>
                    <input
                      value={syncCfg.path}
                      onChange={e => setSync('path', e.target.value)}
                      placeholder="/etc/mihomo/config.yaml"
                      className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 font-mono text-xs"
                    />
                  </div>
                )}
                {syncCfg.mode === 'url' && (
                  <div className="flex items-center gap-2">
                    <label className="w-24 shrink-0 text-xs text-gray-400">URL</label>
                    <input
                      value={syncCfg.url}
                      onChange={e => setSync('url', e.target.value)}
                      placeholder="https://example.com/config.yaml"
                      className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                    />
                  </div>
                )}
                {syncCfg.mode === 'api' && (
                  <>
                    <div className="flex items-center gap-2">
                      <label className="w-24 shrink-0 text-xs text-gray-400">{t('控制器')}</label>
                      <input
                        value={syncCfg.controller}
                        onChange={e => setSync('controller', e.target.value)}
                        placeholder="127.0.0.1:9090"
                        className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="w-24 shrink-0 text-xs text-gray-400">Secret</label>
                      <input
                        type="password"
                        value={syncCfg.secret}
                        onChange={e => setSync('secret', e.target.value)}
                        placeholder="Bearer token"
                        className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                      />
                    </div>
                  </>
                )}
                <div className="flex items-center gap-2">
                  <label className="w-24 shrink-0 text-xs text-gray-400">{t('出口主机')}</label>
                  <input
                    value={syncCfg.host}
                    onChange={e => setSync('host', e.target.value)}
                    placeholder="127.0.0.1"
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label className="w-24 shrink-0 text-xs text-gray-400">{t('池名前缀')}</label>
                  <input
                    value={syncCfg.prefix}
                    onChange={e => setSync('prefix', e.target.value)}
                    placeholder={t('可选，如 家宽-')}
                    className="flex-1 rounded border border-gray-700 bg-gray-800 px-2 py-1.5 text-xs"
                  />
                </div>
                <button
                  onClick={syncMihomo}
                  disabled={busy === 'sync'}
                  className="rounded bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50"
                >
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
