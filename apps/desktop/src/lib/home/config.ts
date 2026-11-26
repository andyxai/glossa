import {
  ACCENTS,
  type AccentId,
  type CustomScreen,
  type HomeConfig,
  type HomePage,
  type HomePreset,
  type ModuleId,
  type ModuleSettings,
  type ScreenLayout,
  type Span,
} from './types'
import { FULL, isSpan } from './layout'
import { defaultSpanOf, isHomeModule } from './registry'
import { translate } from '../i18n/catalog'

const ACCENT_SET = new Set<string>(ACCENTS)

const MAX_PAGES = 12
const MAX_MODULES_PER_PAGE = 30
const MAX_SCREENS = 20
const MAX_PRESETS = 30
const MAX_SETTING_KEYS = 24
const MAX_STRING = 240

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown, fallback: string, limit = MAX_STRING): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, limit) : fallback

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

export const createId = (prefix: string): string => {
  const random = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}${random}`
}

const pageName = (index: number): string => translate('第 {index} 页', { index: index + 1 })

export const createPage = (index: number): HomePage => ({
  id: createId('page'),
  name: pageName(index),
  modules: [],
})

export const defaultSpans = (modules: readonly string[]): Record<string, Span> => {
  const spans: Record<string, Span> = {}
  for (const id of modules) spans[id] = FULL
  return spans
}
/** 旧模块 id 不符合贡献 id 契约；读已保存的配置时映射到新 id。 */
const MODULE_ID_ALIASES: Record<string, string> = { quick_actions: 'quick-actions' }

const canonicalModuleId = (id: string): string => MODULE_ID_ALIASES[id] ?? id

const storedSpan = (rawSpans: Record<string, unknown>, id: string): unknown => {
  const legacy = Object.keys(MODULE_ID_ALIASES).find((key) => MODULE_ID_ALIASES[key] === id)
  return rawSpans[id] ?? (legacy ? rawSpans[legacy] : undefined)
}

const createDefaultLayout = (): ScreenLayout => {
  const modules: ModuleId[] = ['continue', 'recent', 'quote', 'clock', 'stats', 'quick-actions']
  return {
    pages: [{ id: createId('page'), name: pageName(0), modules }],
    spans: { ...defaultSpans(modules), quote: 3, clock: 3 },
    settings: {},
  }
}

export const emptyLayout = (): ScreenLayout => ({
  pages: [createPage(0)],
  spans: {},
  settings: {},
})

export const createDefaultConfig = (): HomeConfig => ({
  version: 1,
  startOnHome: true,
  accent: 'sky',
  home: createDefaultLayout(),
  screens: [],
  presets: [],
})

const normalizeSettings = (value: unknown): Record<string, ModuleSettings> => {
  if (!isRecord(value)) return {}
  const out: Record<string, ModuleSettings> = {}
  for (const [rawId, raw] of Object.entries(value)) {
    const moduleId = canonicalModuleId(rawId)
    if (!isHomeModule(moduleId) || !isRecord(raw)) continue
    const settings: ModuleSettings = {}
    let count = 0
    for (const [key, entry] of Object.entries(raw)) {
      if (count >= MAX_SETTING_KEYS) break
      if (
        typeof entry === 'boolean' ||
        (typeof entry === 'number' && Number.isFinite(entry)) ||
        (typeof entry === 'string' && entry.length <= MAX_STRING)
      ) {
        settings[key] = entry
        count += 1
      }
    }
    if (Object.keys(settings).length > 0) out[moduleId] = settings
  }
  return out
}

const normalizeLayout = (value: unknown, fallback: ScreenLayout): ScreenLayout => {
  if (!isRecord(value)) return clone(fallback)

  const placed = new Set<string>()
  const pages: HomePage[] = []
  const rawPages = Array.isArray(value.pages) ? value.pages : []
  for (const [index, raw] of rawPages.slice(0, MAX_PAGES).entries()) {
    if (!isRecord(raw)) continue
    const modules: string[] = []
    const rawModules = Array.isArray(raw.modules) ? raw.modules : []
    for (const entry of rawModules.slice(0, MAX_MODULES_PER_PAGE)) {
      if (typeof entry !== 'string') continue
      const moduleId = canonicalModuleId(entry)
      if (!isHomeModule(moduleId) || placed.has(moduleId)) continue
      placed.add(moduleId)
      modules.push(moduleId)
    }
    pages.push({
      id: text(raw.id, createId('page'), 60),
      name: text(raw.name, pageName(index), 40),
      modules,
    })
  }
  if (pages.length === 0) pages.push(createPage(0))

  const spans: Record<string, Span> = {}
  const rawSpans = isRecord(value.spans) ? value.spans : {}
  for (const id of placed) {
    const span = storedSpan(rawSpans, id)
    spans[id] = isSpan(span) ? span : defaultSpanOf(id)
  }

  return { pages, spans, settings: normalizeSettings(value.settings) }
}

const normalizeScreen = (value: unknown): CustomScreen | null => {
  if (!isRecord(value)) return null
  return {
    id: text(value.id, createId('screen'), 60),
    name: text(value.name, translate('自定义屏'), 40),
    layout: normalizeLayout(value.layout, emptyLayout()),
  }
}

const normalizePreset = (value: unknown): HomePreset | null => {
  if (!isRecord(value)) return null
  return {
    id: text(value.id, createId('preset'), 60),
    name: text(value.name, translate('未命名预设'), 40),
    layout: normalizeLayout(value.layout, createDefaultLayout()),
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : Date.now(),
  }
}

export const normalizeHomeConfig = (value: unknown): HomeConfig => {
  const fallback = createDefaultConfig()
  if (!isRecord(value)) return fallback

  const screens: CustomScreen[] = []
  if (Array.isArray(value.screens)) {
    for (const raw of value.screens.slice(0, MAX_SCREENS)) {
      const screen = normalizeScreen(raw)
      if (screen) screens.push(screen)
    }
  }

  const presets: HomePreset[] = []
  if (Array.isArray(value.presets)) {
    for (const raw of value.presets.slice(0, MAX_PRESETS)) {
      const preset = normalizePreset(raw)
      if (preset) presets.push(preset)
    }
  }

  return {
    version: 1,
    startOnHome: typeof value.startOnHome === 'boolean' ? value.startOnHome : true,
    accent:
      typeof value.accent === 'string' && ACCENT_SET.has(value.accent)
        ? (value.accent as AccentId)
        : 'sky',
    home: normalizeLayout(value.home, fallback.home),
    screens,
    presets,
  }
}

export const getScreenLayout = (config: HomeConfig, screenId: string): ScreenLayout =>
  screenId === 'home'
    ? config.home
    : (config.screens.find((screen) => screen.id === screenId)?.layout ?? config.home)

export const screenName = (config: HomeConfig, screenId: string): string =>
  screenId === 'home'
    ? translate('书房')
    : (config.screens.find((screen) => screen.id === screenId)?.name ?? translate('书房'))

export const withScreenLayout = (
  config: HomeConfig,
  screenId: string,
  layout: ScreenLayout,
): HomeConfig => {
  if (screenId === 'home') return { ...config, home: layout }
  return {
    ...config,
    screens: config.screens.map((screen) =>
      screen.id === screenId ? { ...screen, layout } : screen,
    ),
  }
}

export const createScreen = (name: string): CustomScreen => ({
  id: createId('screen'),
  name: text(name, translate('自定义屏'), 40),
  layout: emptyLayout(),
})

export const createPreset = (name: string, layout: ScreenLayout): HomePreset => ({
  id: createId('preset'),
  name: text(name, translate('未命名预设'), 40),
  layout: clone(layout),
  createdAt: Date.now(),
})

interface BuiltinPreset {
  id: string
  name: string
  description: string
  layout: ScreenLayout
}

const builtin = (
  id: string,
  name: string,
  description: string,
  modules: ModuleId[],
  spans: Record<string, Span> = {},
): BuiltinPreset => ({
  id,
  name,
  description,
  layout: {
    pages: [{ id: `builtin_${id}`, name: '第 1 页', modules }],
    spans: { ...defaultSpans(modules), ...spans },
    settings: {},
  },
})

export const BUILTIN_PRESETS: readonly BuiltinPreset[] = [
  builtin('simple', '简洁', '继续阅读 + 最近在读', ['continue', 'recent']),
  builtin('reading', '阅读优先', '继续阅读 + 每日一句 + 阅读统计', ['continue', 'quote', 'stats']),
  builtin('shelf', '书架', '全部书籍 + 最近在读', ['library', 'recent']),
  builtin(
    'overview',
    '概览',
    '阅读统计 + 每日一句 + 时钟 + 快捷操作',
    ['stats', 'quote', 'clock', 'quick-actions'],
    { quote: 3, clock: 3, 'quick-actions': 6 },
  ),
]

export const layoutModuleCount = (layout: ScreenLayout): number =>
  layout.pages.reduce((total, page) => total + page.modules.length, 0)
