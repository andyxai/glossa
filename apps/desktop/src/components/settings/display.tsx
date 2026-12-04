import { useEffect, useState } from 'react'
import { registerBuiltinUi, uiRegistry, type PluginManifest } from '@glossa/core'
import { isDesktopShell } from '../../lib/api'
import { changeLayoutMode, LAYOUT_CHANGED_EVENT } from '../../lib/phone-layout'
import { initialLayoutMode, loadLayoutMode, type LayoutMode } from '../../lib/settings'
import { useI18n, translate } from '../../lib/i18n'
import type { SettingsSection } from './sections'

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : translate('切换排版失败')

const DisplaySection = () => {
  const { t } = useI18n()
  const desktop = isDesktopShell()
  const [mode, setMode] = useState<LayoutMode>(initialLayoutMode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadLayoutMode()
      .then((loaded) => {
        if (!cancelled) setMode(loaded)
      })
      .catch(() => undefined)
    const sync = (event: Event) => {
      setMode((event as CustomEvent<LayoutMode>).detail)
    }
    window.addEventListener(LAYOUT_CHANGED_EVENT, sync)
    return () => {
      cancelled = true
      window.removeEventListener(LAYOUT_CHANGED_EVENT, sync)
    }
  }, [])

  const toggle = async (next: LayoutMode) => {
    const previous = mode
    setMode(next)
    setBusy(true)
    setError(null)
    try {
      await changeLayoutMode(next)
    } catch (cause) {
      setMode(previous)
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-capabilities">
      <div className="settings-toggle-block">
        <div className="settings-toggle-head">
          <h4>{t('窗口与排版')}</h4>
          <span>{mode === 'phone' ? t('手机排版') : t('桌面排版')}</span>
        </div>
        <p className="settings-capabilities-note">
          {t(
            '开启后窗口切到 390 × 844，书库、阅读器和面板都按手机宽度重新排版；关闭后恢复原窗口尺寸。只改变排版，不改变数据。',
          )}
        </p>
        <div className="settings-capability-group">
          <label className="settings-capability-row">
            <span className="settings-capability-copy">
              <strong>{t('使用手机排版')}</strong>
              <small>
                {desktop ? t('适合在电脑上检查手机端效果') : t('移动端始终按屏幕宽度排版')}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={mode === 'phone'}
              disabled={busy || !desktop}
              onChange={(event) => void toggle(event.target.checked ? 'phone' : 'desktop')}
            />
          </label>
        </div>
        {!desktop && (
          <p className="settings-capabilities-note">
            {t('此开关只在桌面端可用，手机和平板会直接使用当前屏幕宽度。')}
          </p>
        )}
        {error && (
          <div className="dialog-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}

const displaySection: SettingsSection = {
  id: 'settings.display',
  title: '显示',
  description: '窗口尺寸与手机排版预览。',
  // 开发者向的排版预览：进「高级」折叠组，不与用户分区平级。
  group: 'advanced',
  render: DisplaySection,
}

const displayManifest: PluginManifest = {
  id: 'builtin.display',
  name: '显示',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/display.js',
  provides: [],
  contributes: {
    ui: [{ slot: 'settings.sections', id: displaySection.id }],
  },
  resources: [{ id: displaySection.id, kind: 'contribution' }],
  permissions: { required: ['ui:settings'] },
}

if (!uiRegistry.has('settings.sections', displaySection.id)) {
  registerBuiltinUi(displayManifest, [
    {
      slot: 'settings.sections',
      id: displaySection.id,
      order: 10,
      value: displaySection,
    },
  ])
}
