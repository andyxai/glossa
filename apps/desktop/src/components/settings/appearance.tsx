import { useEffect, useId, useState } from 'react'
import { Moon, Sun } from 'lucide-react'
import { loadGlobalSetting, saveSetting, type UiTheme } from '../../lib/settings'
import { normalizeUiTheme, setUiTheme } from '../../lib/ui-theme'
import { useI18n } from '../../lib/i18n'
import { useFeatureHints } from '../FeatureHint'
import '../reading-settings.css'

/** 外观分区：系统配色（仅浅色/深色）与启动行为。阅读页配色在阅读设置里单独选。 */
export function AppearanceSection() {
  const { t } = useI18n()
  const { enabled: hintsEnabled, saveEnabled: saveHintsEnabled } = useFeatureHints()
  const hintDescriptionId = useId()
  const [hintSaveFailed, setHintSaveFailed] = useState(false)
  const errorMessages = {
    loadResume: t('无法读取启动偏好'),
    saveResume: t('无法保存启动偏好'),
    saveTheme: t('无法保存界面主题'),
  }
  const [resume, setResume] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<keyof typeof errorMessages | null>(null)
  const [theme, setTheme] = useState<UiTheme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )

  useEffect(() => {
    let active = true
    void loadGlobalSetting('reader.resumeOnStart')
      .then((value) => {
        if (active) setResume(value === true)
      })
      .catch(() => {
        if (active) setError('loadResume')
      })
    void loadGlobalSetting('ui.theme')
      .then((value) => {
        if (active && value != null) setTheme(normalizeUiTheme(value))
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const saveResume = async (enabled: boolean) => {
    setBusy(true)
    setError((current) => (current === 'saveResume' ? null : current))
    try {
      await saveSetting('reader.resumeOnStart', 'global', enabled)
      setResume(enabled)
    } catch {
      setError('saveResume')
    } finally {
      setBusy(false)
    }
  }

  const chooseTheme = (next: UiTheme) => {
    setError((current) => (current === 'saveTheme' ? null : current))
    setTheme(next)
    void setUiTheme(next).catch(() => setError('saveTheme'))
  }

  return (
    <div className="settings-ai" aria-busy={busy}>
      {error && <p role="alert">{errorMessages[error]}</p>}
      <div className="ai-field">
        <span>{t('界面主题')}</span>
        <div className="reading-settings-chips" role="group" aria-label={t('界面主题')}>
          <button
            type="button"
            className="reading-settings-chip"
            aria-pressed={theme === 'light'}
            onClick={() => chooseTheme('light')}
          >
            <Sun size={14} aria-hidden="true" />
            {t('浅色')}
          </button>
          <button
            type="button"
            className="reading-settings-chip"
            aria-pressed={theme === 'dark'}
            onClick={() => chooseTheme('dark')}
          >
            <Moon size={14} aria-hidden="true" />
            {t('深色')}
          </button>
        </div>
      </div>
      <div className="ai-field">
        <label className="feature-hint-setting">
          <input
            type="checkbox"
            checked={hintsEnabled}
            aria-describedby={hintDescriptionId}
            onChange={(event) => setHintSaveFailed(!saveHintsEnabled?.(event.target.checked))}
          />{' '}
          {t('显示功能提示')}
        </label>
        <span id={hintDescriptionId}>{t('悬停或用键盘聚焦时，说明功能的用途。')}</span>
        {hintSaveFailed && <p role="alert">{t('功能提示设置未能保存')}</p>}
      </div>
      <label className="ai-field">
        <span>{t('启动时继续阅读')}</span>
        <input
          type="checkbox"
          disabled={resume === null || busy}
          checked={resume === true}
          onChange={(event) => void saveResume(event.target.checked)}
        />
      </label>
    </div>
  )
}
