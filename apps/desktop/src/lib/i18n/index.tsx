import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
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
  setSystemLocale,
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

type LocaleSaveStatus = 'idle' | 'saving' | 'failed'

interface I18nContextValue {
  locale: CatalogLocale
  formattingLocale: string
  setting: UiLocaleSetting
  localeSaveStatus: LocaleSaveStatus
  t: (source: string, params?: I18nParams) => string
  setLocale(setting: UiLocaleSetting): Promise<void>
}

const I18nContext = createContext<I18nContextValue>({
  locale: currentUiLocale(),
  formattingLocale: currentFormattingLocale(),
  setting: UI_LOCALE_AUTO,
  localeSaveStatus: 'idle',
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
  const [localeSaveStatus, setLocaleSaveStatus] = useState<LocaleSaveStatus>('idle')
  const selectedSetting = useRef(initialSetting)
  const selectionRevision = useRef(0)
  const pendingSave = useRef<{ promise: Promise<void>; status: LocaleSaveStatus }>({
    promise: Promise.resolve(),
    status: 'idle',
  })

  useEffect(() => {
    if (setting !== UI_LOCALE_AUTO) return
    let active = true
    let revision = 0
    const refresh = () => {
      if (selectedSetting.current !== UI_LOCALE_AUTO) return
      const request = ++revision
      const selection = selectionRevision.current
      void loadSystemLocale().then((system) => {
        if (!active || request !== revision || selection !== selectionRevision.current) return
        setSystemLocale(system.tag, system.contentLocale)
        const resolved = resolveUiLocale(UI_LOCALE_AUTO, system.tag)
        const formatting = resolveFormattingLocale(resolved, UI_LOCALE_AUTO, system.tag)
        setActiveUiLocale(resolved, formatting)
        setLocaleState(resolved)
        setFormattingLocale(formatting)
      })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh()
    window.addEventListener('languagechange', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      window.removeEventListener('languagechange', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [setting])

  const setLocale = useCallback((next: UiLocaleSetting) => {
    const normalized = normalizeUiLocaleSetting(next)
    if (normalized === selectedSetting.current) {
      if (pendingSave.current.status !== 'failed') return pendingSave.current.promise
    } else {
      selectedSetting.current = normalized
      selectionRevision.current += 1
      const resolved = resolveUiLocale(normalized)
      const formatting = resolveFormattingLocale(resolved, normalized)
      setActiveUiLocale(resolved, formatting)
      setSetting(normalized)
      setLocaleState(resolved)
      setFormattingLocale(formatting)
    }

    // 依序落盘，且只有最新选择可以更新保存状态。
    const finish = (status: LocaleSaveStatus) => {
      if (pendingSave.current.promise !== promise) return
      pendingSave.current.status = status
      setLocaleSaveStatus(status)
    }
    const promise = pendingSave.current.promise
      .then(() => saveUiLocaleSetting(normalized))
      .then(
        () => finish('idle'),
        () => finish('failed'),
      )
    pendingSave.current = { status: 'saving', promise }
    setLocaleSaveStatus('saving')
    return promise
  }, [])

  const value = useMemo(
    () => ({ locale, formattingLocale, setting, localeSaveStatus, t: translate, setLocale }),
    [locale, formattingLocale, setting, localeSaveStatus, setLocale],
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}
