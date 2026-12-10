import { Moon, Sun, Languages } from 'lucide-react'
import { useApp } from '@/ThemeProvider'

export function ThemeLanguageToggle() {
  const { theme, setTheme, lang, setLang, t } = useApp()

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
        className="rounded-lg p-2 text-gray-400 hover:bg-gray-800 hover:text-gray-200 transition-colors"
        title={theme === 'dark' ? t('settings.light') : t('settings.dark')}
      >
        {theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
      </button>
      <button
        onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
        className="rounded-lg px-2 py-2 text-xs font-semibold text-gray-400 hover:bg-gray-800 hover:text-gray-200 transition-colors"
        title={lang === 'zh' ? 'Switch to English' : t('切换到中文')}
      >
        {lang === 'zh' ? 'EN' : t('中文')}
      </button>
    </div>
  )
}
