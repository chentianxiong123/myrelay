import { createContext, useContext, useState, useEffect, type ReactNode } from 'react'

export type Theme = 'dark' | 'light'
export type Language = 'zh' | 'en'

interface AppContextType {
  theme: Theme
  setTheme: (t: Theme) => void
  lang: Language
  setLang: (l: Language) => void
  t: (key: string) => string
}

const AppContext = createContext<AppContextType>({
  theme: 'dark',
  setTheme: () => {},
  lang: 'zh',
  setLang: () => {},
  t: (k) => k,
})

const translations: Record<Language, Record<string, string>> = {
  zh: {
    'nav.dashboard': '仪表盘',
    'nav.providers': '供应商',
    'nav.search': '搜索',
    'nav.proxies': '代理池',
    'nav.logs': '日志',
    'nav.service': '服务',
    'nav.settings': '设置',
    'settings.theme': '主题',
    'settings.language': '语言',
    'settings.dark': '深色',
    'settings.light': '浅色',
    'settings.personalization': '个性化',
    'common.save': '保存',
    'common.cancel': '取消',
    'common.delete': '删除',
    'common.confirm': '确认',
    'common.loading': '加载中...',
    'common.error': '错误',
    'common.success': '成功',
  },
  en: {
    'nav.dashboard': 'Dashboard',
    'nav.providers': 'Providers',
    'nav.search': 'Search',
    'nav.proxies': 'Proxy Pools',
    'nav.logs': 'Logs',
    'nav.service': 'Service',
    'nav.settings': 'Settings',
    'settings.theme': 'Theme',
    'settings.language': 'Language',
    'settings.dark': 'Dark',
    'settings.light': 'Light',
    'settings.personalization': 'Personalization',
    'common.save': 'Save',
    'common.cancel': 'Cancel',
    'common.delete': 'Delete',
    'common.confirm': 'Confirm',
    'common.loading': 'Loading...',
    'common.error': 'Error',
    'common.success': 'Success',
  },
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem('theme') as Theme) || 'dark')
  const [lang, setLangState] = useState<Language>(() => (localStorage.getItem('lang') as Language) || 'zh')

  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('light', theme === 'light')
    root.classList.toggle('dark', theme === 'dark')
    localStorage.setItem('theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem('lang', lang)
  }, [lang])

  const t = (key: string) => translations[lang][key] ?? key

  return (
    <AppContext.Provider value={{ theme, setTheme: setThemeState, lang, setLang: setLangState, t }}>
      {children}
    </AppContext.Provider>
  )
}

export function useApp() {
  return useContext(AppContext)
}
