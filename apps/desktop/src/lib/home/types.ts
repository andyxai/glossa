export type Span = 2 | 3 | 4 | 6

export const SPANS: readonly Span[] = [2, 3, 4, 6]

/** 模块 id 由注册表决定；插件可追加，未知 id 在加载时丢弃。 */
export type ModuleId = string

export type ModuleSettingValue = string | number | boolean

export type ModuleSettings = Record<string, ModuleSettingValue>

export interface HomePage {
  id: string
  name: string
  modules: string[]
}

export interface ScreenLayout {
  pages: HomePage[]
  spans: Record<string, Span>
  settings: Record<string, ModuleSettings>
}

export interface CustomScreen {
  id: string
  name: string
  layout: ScreenLayout
}

export interface HomePreset {
  id: string
  name: string
  layout: ScreenLayout
  createdAt: number
}

export const ACCENTS = ['sky', 'jade', 'cinnabar', 'indigo', 'ochre', 'ink'] as const

export type AccentId = (typeof ACCENTS)[number]

export const ACCENT_LABELS: Record<AccentId, string> = {
  sky: '晴蓝',
  jade: '青玉',
  cinnabar: '朱砂',
  indigo: '黛蓝',
  ochre: '赭石',
  ink: '墨色',
}

export interface HomeConfig {
  version: 1
  startOnHome: boolean
  accent: AccentId
  home: ScreenLayout
  screens: CustomScreen[]
  presets: HomePreset[]
}
