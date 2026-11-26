import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  currentFormattingLocale,
  currentUiLocale,
  normalizeUiLocaleSetting,
  resolveFormattingLocale,
  resolveUiLocale,
  setActiveUiLocale,
  UI_LOCALE_AUTO,
  type CatalogLocale,
  type UiLocaleSetting,
} from '../language'
import { loadSystemLocale, saveUiLocaleSetting } from '../language-settings'
import { translate, type I18nParams } from './catalog'

export {
  formatUiClockDate,
  translate,
  txtChapterLabels,
  uiListSeparator,
  uiSentenceEnd,
} from './catalog'
export type { I18nParams } from './catalog'

interface I18nContextValue {
  locale: CatalogLocale
  formattingLocale: string
  setting: UiLocaleSetting
  t: (source: string, params?: I18nParams) => string
  setLocale(setting: UiLocaleSetting): Promise<void>
}

const I18nContext = createContext<I18nContextValue>({
  locale: currentUiLocale(),
  formattingLocale: currentFormattingLocale(),
  setting: UI_LOCALE_AUTO,
  t: translate,
  setLocale: async () => undefined,
})

export const useI18n = (): I18nContextValue => useContext(I18nContext)

interface ProviderProps {
  initialSetting: UiLocaleSetting
  children: ReactNode
}

export const I18nProvider = ({ initialSetting, children }: ProviderProps) => {
  const [setting, setSetting] = useState<UiLocaleSetting>(initialSetting)
  const [locale, setLocaleState] = useState<CatalogLocale>(() => resolveUiLocale(initialSetting))
  const [formattingLocale, setFormattingLocale] = useState(currentFormattingLocale)

  useEffect(() => {
    if (setting !== UI_LOCALE_AUTO) return
    let active = true
    let revision = 0
    const refresh = () => {
      const request = ++revision
      void loadSystemLocale().then((system) => {
        if (!active || request !== revision) return
        const resolved = resolveUiLocale(UI_LOCALE_AUTO, system)
        const formatting = resolveFormattingLocale(resolved, UI_LOCALE_AUTO, system)
        setActiveUiLocale(resolved, formatting)
        setLocaleState(resolved)
        setFormattingLocale(formatting)
      })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('languagechange', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      window.removeEventListener('languagechange', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [setting])

  const setLocale = useCallback(async (next: UiLocaleSetting) => {
    const normalized = normalizeUiLocaleSetting(next)
    const resolved = resolveUiLocale(normalized)
    const formatting = resolveFormattingLocale(resolved, normalized)
    setActiveUiLocale(resolved, formatting)
    setSetting(normalized)
    setLocaleState(resolved)
    setFormattingLocale(formatting)
    try {
      await saveUiLocaleSetting(normalized)
    } catch {
      // 保存失败时保留本次切换，下次启动回到旧设置
    }
  }, [])

  const value = useMemo(
    () => ({ locale, formattingLocale, setting, t: translate, setLocale }),
    [locale, formattingLocale, setting, setLocale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}
