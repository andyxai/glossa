import { type UiTheme, loadGlobalSetting, saveSetting } from './settings'

/** 历史值里可能残留 sepia（旧系统主题与阅读主题共用过名单），一律收敛到浅色。 */
export const normalizeUiTheme = (value: unknown): UiTheme => (value === 'dark' ? 'dark' : 'light')

export const applyUiTheme = (theme: UiTheme): void => {
  document.documentElement.dataset.theme = theme
}

/** 首帧同步取值：legacy localStorage 与 DB 写入同步，读不到再按 OS 偏好解析。 */
export const initialUiTheme = (): UiTheme => {
  let stored: unknown
  try {
    const raw = window.localStorage.getItem('glossa.ui.theme')
    stored = raw === null ? null : JSON.parse(raw)
  } catch {
    stored = null
  }
  if (stored === 'light' || stored === 'dark') return stored
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** 启动后与 DB 对账；首次运行把 OS 解析结果落成显式设置，此后不再跟随 OS。 */
export const initUiTheme = async (): Promise<void> => {
  const stored = await loadGlobalSetting('ui.theme').catch(() => null)
  if (stored === null || stored === undefined) {
    const theme = initialUiTheme()
    applyUiTheme(theme)
    await saveSetting('ui.theme', 'global', theme).catch(() => undefined)
    return
  }
  applyUiTheme(normalizeUiTheme(stored))
}

export const setUiTheme = async (theme: UiTheme): Promise<void> => {
  applyUiTheme(theme)
  await saveSetting('ui.theme', 'global', theme)
}
