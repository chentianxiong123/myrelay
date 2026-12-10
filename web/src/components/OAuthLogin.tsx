import { useApp } from '@/ThemeProvider'
import { useState } from 'react'
import { api } from '@/lib/api'

/**
 * OAuth 登录（免下载桌面端）—— 浏览器网页授权 → token 直接写回实例。
 *
 * 交互：
 *   点「浏览器登录」→ 拿到授权 URL（显示 + 可一键打开）→ 用户在浏览器登录
 *   → 回面板点「完成取票」→ 轮询取票 → 成功后实例 token 已更新
 *
 * 全程不需要下载任何客户端。
 */

export default function OAuthLogin({
  templateType,
  instanceId,
  region,
  onDone,
}: {
  templateType: string
  instanceId: string
  region?: string
  onDone?: () => void
}) {
  const { t } = useApp()
  const [phase, setPhase] = useState<'idle' | 'started' | 'polling' | 'done'>('idle')
  const [url, setUrl] = useState('')
  const [handle, setHandle] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [callbackUrl, setCallbackUrl] = useState('')

  async function start() {
    setErr(''); setMsg(''); setPhase('started')
    try {
      const r = await api.providerAction(templateType, 'oauth_start', { instanceId, region })
      if (!r.ok) { setErr(r.error ?? '发起登录失败'); setPhase('idle'); return }
      setUrl(String(r.result?.url ?? ''))
      setHandle(String(r.result?.handle ?? ''))
      setMsg(String(r.result?.hint ?? '在浏览器里完成登录，然后点「完成取票」'))
      // 浏览器没开也要给链接，用户可自己复制
      if (r.result?.url) window.open(String(r.result.url), '_blank', 'noopener')
    } catch (e) {
      setErr(String(e).slice(0, 160)); setPhase('idle')
    }
  }

  async function poll() {
    if (!handle) { setErr('没有登录句柄，请重新发起'); return }
    setPhase('polling'); setErr(''); setMsg('正在取票…')
    try {
      const r = await api.providerAction(templateType, 'oauth_poll', {
        instanceId, handle, region,
        ...(callbackUrl.trim() ? { callbackUrl: callbackUrl.trim() } : {}),
      })
      if (!r.ok) { setErr(r.error ?? '取票失败'); setPhase('started'); return }
      const st = r.result?.status
      if (st === 'pending') {
        setMsg(String(r.result?.hint ?? '还没完成授权，继续等…'))
        setPhase('started')
        return
      }
      setPhase('done')
      setMsg('登录成功，token 已写入实例')
      onDone?.()
    } catch (e) {
      setErr(String(e).slice(0, 160)); setPhase('started')
    }
  }

  async function cancel() {
    if (handle) {
      try { await api.providerAction(templateType, 'oauth_cancel', { instanceId, handle }) } catch { /* ignore */ }
    }
    setPhase('idle'); setUrl(''); setHandle(''); setMsg(''); setErr('')
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900/40 p-3">
      <div className="mb-2 text-xs font-semibold text-gray-300">{t('浏览器登录（免下载客户端）')}</div>

      {phase === 'idle' && (
        <button
          type="button"
          onClick={() => void start()}
          className="rounded bg-emerald-700 px-2 py-1 text-xs text-white hover:bg-emerald-600"
        >{t('浏览器登录')}</button>
      )}

      {phase !== 'idle' && (
        <div className="space-y-2">
          {url && (
            <div className="break-all rounded bg-gray-950/60 px-2 py-1 text-[11px] text-emerald-300">
              <a href={url} target="_blank" rel="noreferrer" className="underline">{t('打开授权页面 ↗')}</a>
              <div className="mt-1 select-all text-gray-500">{url}</div>
            </div>
          )}
          {templateType === 'trae' && (
            <div>
              <label className="mb-1 block text-[11px] text-gray-500">{t('浏览器跳到 127.0.0.1 打不开时，把地址栏整条 URL 粘到这里')}</label>
              <input
                value={callbackUrl}
                onChange={e => setCallbackUrl(e.target.value)}
                placeholder="http://127.0.0.1:18080/authorize?..."
                className="w-full rounded border border-gray-700 bg-gray-900 px-2 py-1 text-[11px] font-mono"
              />
            </div>
          )}
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={phase === 'polling'}
              onClick={() => void poll()}
              className="rounded bg-emerald-700 px-2 py-1 text-xs text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              {phase === 'polling' ? t('取票中…') : t('完成取票')}
            </button>
            {phase !== 'done' && (
              <button
                type="button"
                onClick={() => void cancel()}
                className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-200 hover:bg-gray-600"
              >{t('取消')}</button>
            )}
          </div>
          {msg && <div className="text-[11px] text-gray-400">{msg}</div>}
        </div>
      )}

      {err && <div className="mt-1 break-all text-[11px] text-red-400">{err}</div>}
    </div>
  )
}
