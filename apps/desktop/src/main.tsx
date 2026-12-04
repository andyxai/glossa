import './lib/webview-compat'
import './components/home/modules'
import './composition/learning-modules'
import './composition/bootstrap'
import './components/settings/display'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { FeatureHintsProvider } from './components/FeatureHint'
import { I18nProvider } from './lib/i18n'
import { initLayoutMode } from './lib/phone-layout'
import {
  resolveFormattingLocale,
  resolveUiLocale,
  setActiveUiLocale,
  setSystemLocale,
} from './lib/language'
import { loadSystemLocale, loadUiLocaleSetting } from './lib/language-settings'
import { applyUiTheme, initUiTheme, initialUiTheme } from './lib/ui-theme'
import './styles.css'
import './phone-layout.css'

const container = document.getElementById('root')
if (!container) throw new Error('missing #root')

// 首帧前落 data-theme，避免浅色/深色闪烁；DB 对账在挂载前异步完成
applyUiTheme(initialUiTheme())

void initLayoutMode()

void (async () => {
  // 先确定界面语言再挂载，避免首屏闪一下中文
  const [setting, system] = await Promise.all([
    loadUiLocaleSetting(),
    loadSystemLocale(),
    initUiTheme(),
  ])
  setSystemLocale(system.tag, system.contentLocale)
  const locale = resolveUiLocale(setting, system.tag)
  setActiveUiLocale(locale, resolveFormattingLocale(locale, setting, system.tag))
  createRoot(container).render(
    <I18nProvider initialSetting={setting}>
      <FeatureHintsProvider>
        <App />
      </FeatureHintsProvider>
    </I18nProvider>,
  )
})()
