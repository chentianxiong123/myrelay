import { useApp } from '@/ThemeProvider'
import { useState } from 'react'
import { Activity } from 'lucide-react'
import { api } from '@/lib/api'

/** 面板登录页：仅在开启了面板登录且未认证时显示 */
export default function LoginScreen({ onAuthed }: { onAuthed: () => void }) {
  const { t } = useApp()
  const [pwd, setPwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!pwd) { setErr('请输入密码'); return }
    setBusy(true); setErr('')
    try {
      const r = await api.login(pwd)
      if (r.ok) onAuthed()
      else setErr(r.error ?? '登录失败')
    } catch (e: any) {
      setErr(`登录失败：${e.message}`)
    } finally { setBusy(false) }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-950 text-gray-100 p-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-gray-800 bg-gray-900/60 p-6 space-y-4">
        <div className="flex items-center gap-2 text-lg font-bold">
          <Activity className="h-6 w-6 text-emerald-400" /> myrelay
        </div>
        <div className="text-sm text-gray-400">{t('管理面板已开启登录，请输入密码。')}</div>
        <input
          type="password"
          value={pwd}
          onChange={e => setPwd(e.target.value)}
          placeholder={t('面板密码')}
          autoFocus
          className="w-full rounded border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
        />
        {err && <div className="text-sm text-rose-400">{err}</div>}
        <button type="submit" disabled={busy}
          className="w-full rounded bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-60">
          {busy ? t('登录中…') : t('登录')}
        </button>
      </form>
    </div>
  )
}