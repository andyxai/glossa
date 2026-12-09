import { useI18n } from '../../lib/i18n'
import { useState, useEffect, useRef } from 'react'
import {
  type OutputLanguage,
  OUTPUT_LANGUAGE_AUTO,
  languageDefinition,
  normalizeUiLocaleSetting,
  UI_LOCALE_AUTO,
  uiLocaleLabel,
  resolveUiLocale,
  UI_CATALOG_LOCALES,
  normalizeOutputLanguage,
  LOCALE_LIST,
} from '../../lib/language'
import { loadOutputLanguage, saveOutputLanguage } from '../../lib/language-settings'
import { messageOf } from './contracts.tsx'
import { FormSelect } from '../ui/FormSelect'

export const LanguageSection = () => {
  const { t, locale, setting: uiLocale, localeSaveStatus, setLocale } = useI18n()
  const localeInput = useRef<HTMLSelectElement>(null)
  const [value, setValue] = useState<OutputLanguage | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedOutputLanguage, setSavedOutputLanguage] = useState<OutputLanguage | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const loaded = await loadOutputLanguage()
        if (!cancelled) setValue(loaded)
      } catch (cause) {
        if (!cancelled) setError(messageOf(cause))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const update = async (next: OutputLanguage) => {
    setValue(next)
    setBusy(true)
    setError(null)
    setSavedOutputLanguage(null)
    try {
      await saveOutputLanguage(next)
      setSavedOutputLanguage(next)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  if (!value) {
    return <p className="settings-ai-loading">{t('正在读取语言设置…')}</p>
  }

  return (
    <div className="settings-ai">
      <div className="settings-ai-block">
        <h4>{t('应用界面语言')}</h4>
        <div className="ai-grid">
          <label className="ai-field">
            <FormSelect
              ref={localeInput}
              aria-label={t('应用界面语言')}
              value={uiLocale}
              onChange={(event) => void setLocale(normalizeUiLocaleSetting(event.target.value))}
            >
              <option value={UI_LOCALE_AUTO}>
                {t('跟随系统（{name}）', {
                  name: uiLocaleLabel(resolveUiLocale(UI_LOCALE_AUTO)),
                })}
              </option>
              {UI_CATALOG_LOCALES.map((tag) => (
                <option key={tag} value={tag}>
                  {uiLocaleLabel(tag)}
                </option>
              ))}
            </FormSelect>
          </label>
        </div>
        <p className="settings-ai-note">{t('界面语言与 AI 生成语言互不影响。')}</p>
        {localeSaveStatus === 'saving' && (
          <p className="settings-ai-note" role="status">
            {t('保存中…')}
          </p>
        )}
        {localeSaveStatus === 'failed' && (
          <>
            <p className="dialog-error" role="alert">
              {t('界面语言未能保存。本次切换已生效，重启后可能恢复为原设置。')}
            </p>
            <button
              type="button"
              className="dialog-button"
              onClick={() => {
                localeInput.current?.focus()
                void setLocale(uiLocale)
              }}
            >
              {t('重试')}
            </button>
          </>
        )}
      </div>

      <div className="settings-ai-block">
        <h4>{t('AI 生成语言')}</h4>
        <div className="ai-grid">
          <label className="ai-field">
            <span>{t('知识页、助手回答、题目与评分')}</span>
            <FormSelect
              value={value}
              disabled={busy}
              onChange={(event) => void update(normalizeOutputLanguage(event.target.value))}
            >
              <option value={OUTPUT_LANGUAGE_AUTO}>
                {t('跟随界面（{name}）', { name: uiLocaleLabel(locale) })}
              </option>
              {LOCALE_LIST.map((entry) => (
                <option key={entry.tag} value={entry.tag}>
                  {entry.nativeName}
                </option>
              ))}
            </FormSelect>
          </label>
        </div>
        <p className="settings-ai-note">
          {t(
            '默认跟随界面语言。书籍原文始终按原语言读取与检索，这里只决定 AI 生成内容的语言；提问与划词仍可用任意语言。翻译在「翻译」分区单独设置目标语言。',
          )}
        </p>
      </div>

      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      {savedOutputLanguage && (
        <p className="settings-ai-note" role="status">
          {savedOutputLanguage === OUTPUT_LANGUAGE_AUTO
            ? t('已保存：AI 生成内容跟随界面语言。')
            : t('已保存：AI 生成内容使用{name}。', {
                name: languageDefinition(savedOutputLanguage)?.nativeName ?? savedOutputLanguage,
              })}
        </p>
      )}
    </div>
  )
}
