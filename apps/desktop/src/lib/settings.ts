import { invoke } from '@tauri-apps/api/core'
import { resolveSetting } from '@glossa/core'
import type { TxtEncoding, TxtSplitRule } from '@glossa/reader'
import { normalizePageTurn, type PageTurnMode } from '@glossa/reader/page-turn'

export type { PageTurnMode }
import { TEXT_FLOW_SLOT } from '@glossa/text-flow'
import { isDesktop } from './api'
import { translate } from './i18n/catalog.ts'
import { normalizeHomeConfig } from './home/config'
import type { HomeConfig } from './home/types'
import {
  normalizePluginSlots,
  type PluginSlotSettings,
  type SlotSelectionSetting,
} from './plugin-slot-settings.ts'

export { normalizePluginSlots }
export type { PluginSlotSettings, SlotSelectionSetting }

export type ReadingFont = 'serif' | 'sans'
export type ReadingMode = 'paginated' | 'scrolled'
export type SettingsScope = 'global' | 'book'
export type BuiltinThemeName = 'light' | 'sepia' | 'green' | 'sky' | 'dark' | 'black'
/** 内置主题名或插件主题 id；插件主题 id 由清单校验限定字符集。 */
export type ThemeName = BuiltinThemeName | (string & {})
/** 系统界面配色只有浅色/深色两档；阅读页配色另走 reader.typography.theme。 */
export type UiTheme = 'light' | 'dark'
export type TextAlign = 'justify' | 'start' | 'center'
export type LibraryView = 'grid' | 'list'
export type LibrarySort = 'recent' | 'added' | 'title' | 'progress'
export type LayoutMode = 'desktop' | 'phone'

export type SettingKey =
  | 'reader.webSearch'
  | 'reader.externalAskTarget'
  | 'reader.resumeOnStart'
  | 'reader.androidDisplay'
  | 'reader.desktopDisplay'
  | 'reader.pageIndicators'
  | 'reader.speech'
  | 'reader.typography'
  | 'reader.mode'
  | 'reader.pdf'
  | 'txt.import'
  | 'ui.theme'
  | 'ui.home'
  | 'ui.layout'
  | 'ui.locale'
  | 'library.view'
  | 'library.sort'
  | 'plugins.enabled'
  | 'plugins.slots'
  | 'ai.providers'
  | 'ai.budget'
  | 'ai.assistant'
  | 'ai.onboarding'
  | 'ai.local'
  | 'ai.embedding'
  | 'content.outputLanguage'
  | 'compile.depth'
  | 'compile.runtime'
  | 'kb.snapshot'
  | 'lookup.order'
  | 'translate.glossary'
  | 'translate.target'
  | 'learning.review'
  | 'learning.mastery'
  | 'learning.quiz'
  | 'learning.feynman'

export interface TypographySettings {
  fontSize: number
  font: ReadingFont
  lineHeight: number
  margin: number
  letterSpacing: number
  textIndent: number
  align: TextAlign
  theme: ThemeName
  columns: 1 | 2
  spread: boolean
  /** 分页模式的翻页动画方案；滚动模式与 PDF 不受影响。 */
  pageTurn: PageTurnMode
  customCss: string
}

export interface PdfSettings {
  zoom: number | 'fit-width'
  spread: 'single' | 'double'
}

export interface TxtImportSettings {
  encoding: TxtEncoding
  splitRule: TxtSplitRule
}

/** 资源级启停覆盖：键为 `${pluginId}/${resourceId}`，只记录用户显式设置过的项。 */
export interface PluginSettings {
  version: 1
  enabled: Record<string, boolean>
}

export interface SettingsSnapshot {
  typography: TypographySettings
  mode: ReadingMode
  pdf: PdfSettings
  txt: TxtImportSettings
  hasReadingOverrides: boolean
}

export interface LearningReviewSettings {
  dailyCap: number
  paused: boolean
  reminder: 'none' | 'daily' | 'weekly'
}

export interface LearningMasterySettings {
  modelVersion: number
  halfLifeDays: number
}

export interface LearningQuizSettings {
  difficulty: 'easy' | 'standard' | 'hard'
  count: number
  cacheTtlDays: number
  /** 读完一章是否在阅读器底部提示做章末检验；关掉后仍可从复习页进入。 */
  chapterPrompt: boolean
}

export interface LearningFeynmanSettings {
  strictness: 'gentle' | 'standard' | 'strict'
}

interface SettingsPayload {
  global: Record<string, unknown>
  book: Record<string, unknown>
}

export const TYPOGRAPHY_DEFAULTS: TypographySettings = {
  fontSize: 17,
  font: 'serif',
  lineHeight: 1.9,
  margin: 48,
  letterSpacing: 0,
  textIndent: 2,
  align: 'justify',
  theme: 'light',
  columns: 2,
  spread: false,
  pageTurn: 'slide',
  customCss: '',
}

export const PDF_DEFAULTS: PdfSettings = { zoom: 1, spread: 'double' }
export const TXT_IMPORT_DEFAULT: TxtImportSettings = { encoding: 'auto', splitRule: 'auto' }
export const PLUGIN_SETTINGS_DEFAULT: PluginSettings = { version: 1, enabled: {} }
export const MODE_DEFAULT: ReadingMode = 'paginated'
export const LIBRARY_VIEW_DEFAULT: LibraryView = 'grid'
export const LIBRARY_SORT_DEFAULT: LibrarySort = 'recent'
export const LAYOUT_DEFAULT: LayoutMode = 'desktop'
export const CUSTOM_CSS_LIMIT = 32 * 1024

export const LEARNING_REVIEW_DEFAULT: LearningReviewSettings = {
  dailyCap: 5,
  paused: false,
  reminder: 'none',
}
export const LEARNING_MASTERY_DEFAULT: LearningMasterySettings = {
  modelVersion: 1,
  halfLifeDays: 45,
}
export const LEARNING_QUIZ_DEFAULT: LearningQuizSettings = {
  difficulty: 'standard',
  count: 5,
  cacheTtlDays: 30,
  chapterPrompt: true,
}
export const LEARNING_FEYNMAN_DEFAULT: LearningFeynmanSettings = { strictness: 'standard' }

const SETTING_KEYS: readonly SettingKey[] = [
  'reader.webSearch',
  'reader.externalAskTarget',
  'reader.resumeOnStart',
  'reader.androidDisplay',
  'reader.desktopDisplay',
  'reader.pageIndicators',
  'reader.speech',
  'reader.typography',
  'reader.mode',
  'reader.pdf',
  'txt.import',
  'ui.theme',
  'ui.home',
  'ui.layout',
  'ui.locale',
  'library.view',
  'library.sort',
  'plugins.enabled',
  'plugins.slots',
  'ai.providers',
  'ai.budget',
  'ai.assistant',
  'ai.onboarding',
  'ai.local',
  'ai.embedding',
  'content.outputLanguage',
  'compile.depth',
  'compile.runtime',
  'kb.snapshot',
  'lookup.order',
  'translate.glossary',
  'translate.target',
  'learning.review',
  'learning.mastery',
  'learning.quiz',
  'learning.feynman',
]

const LEGACY_KEYS: Record<SettingKey, string> = {
  'reader.webSearch': 'glossa.reader.webSearch',
  'reader.externalAskTarget': 'glossa.reader.externalAskTarget',
  'reader.resumeOnStart': 'glossa.reader.resumeOnStart',
  'reader.androidDisplay': 'glossa.reader.androidDisplay',
  'reader.desktopDisplay': 'glossa.reader.desktopDisplay',
  'reader.pageIndicators': 'glossa.reader.pageIndicators',
  'reader.speech': 'glossa.reader.speech',
  'reader.typography': 'glossa.reading.settings',
  'reader.mode': 'glossa.reader.mode',
  'reader.pdf': 'glossa.reader.pdf',
  'txt.import': 'glossa.txt.import',
  'ui.theme': 'glossa.ui.theme',
  'ui.home': 'glossa.ui.home',
  'ui.layout': 'glossa.ui.layout',
  'ui.locale': 'glossa.ui.locale',
  'library.view': 'glossa.library.view',
  'library.sort': 'glossa.library.sort',
  'plugins.enabled': 'glossa.plugins.enabled',
  'plugins.slots': 'glossa.plugins.slots',
  'ai.providers': 'glossa.ai.providers',
  'ai.budget': 'glossa.ai.budget',
  'ai.assistant': 'glossa.ai.assistant',
  'ai.onboarding': 'glossa.ai.onboarding',
  'ai.local': 'glossa.ai.local',
  'ai.embedding': 'glossa.ai.embedding',
  'content.outputLanguage': 'glossa.content.outputLanguage',
  'compile.depth': 'glossa.compile.depth',
  'compile.runtime': 'glossa.compile.runtime',
  'kb.snapshot': 'glossa.kb.snapshot',
  'lookup.order': 'glossa.lookup.order',
  'translate.glossary': 'glossa.translate.glossary',
  'translate.target': 'glossa.translate.target',
  'learning.review': 'glossa.learning.review',
  'learning.mastery': 'glossa.learning.mastery',
  'learning.quiz': 'glossa.learning.quiz',
  'learning.feynman': 'glossa.learning.feynman',
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const numberOr = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  digits = 2,
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const factor = 10 ** digits
  return Math.round(clamp(value, min, max) * factor) / factor
}

const DANGEROUS_CSS: Array<{ pattern: RegExp; message: string }> = [
  { pattern: /@import\b/i, message: '自定义 CSS 不允许 @import' },
  { pattern: /expression\s*\(/i, message: '自定义 CSS 不允许 expression()' },
  { pattern: /javascript\s*:/i, message: '自定义 CSS 不允许 javascript: 协议' },
  {
    pattern: /url\(\s*['"]?\s*(?:https?:)?\/\//i,
    message: '自定义 CSS 不允许加载远程资源',
  },
]

/** 返回错误信息；合法时返回 null。 */
export const validateCustomCss = (css: string): string | null => {
  if (css.length > CUSTOM_CSS_LIMIT) {
    return translate('自定义 CSS 不能超过 {size} KB', { size: CUSTOM_CSS_LIMIT / 1024 })
  }
  for (const rule of DANGEROUS_CSS) {
    if (rule.pattern.test(css)) return translate(rule.message)
  }
  return null
}

const THEME_SETTING_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/

/** 保留插件主题 id，插件卸载后由 paletteOf 回落纸白，避免读到未知主题名。 */
const themeOf = (value: unknown): ThemeName =>
  typeof value === 'string' && value.length <= 64 && THEME_SETTING_PATTERN.test(value)
    ? value
    : 'light'

export const normalizeTypography = (value: unknown): TypographySettings => {
  const record = isRecord(value) ? value : {}
  const columns = record.columns === 1 ? 1 : 2
  return {
    fontSize: Math.round(numberOr(record.fontSize, TYPOGRAPHY_DEFAULTS.fontSize, 12, 40, 0)),
    font: record.font === 'sans' ? 'sans' : 'serif',
    lineHeight: numberOr(record.lineHeight, TYPOGRAPHY_DEFAULTS.lineHeight, 1.2, 2.6),
    margin: Math.round(numberOr(record.margin, TYPOGRAPHY_DEFAULTS.margin, 0, 96, 0)),
    letterSpacing: numberOr(record.letterSpacing, TYPOGRAPHY_DEFAULTS.letterSpacing, -0.05, 0.2, 3),
    textIndent: numberOr(record.textIndent, TYPOGRAPHY_DEFAULTS.textIndent, 0, 4),
    align: record.align === 'start' || record.align === 'center' ? record.align : 'justify',
    theme: themeOf(record.theme),
    columns,
    spread: record.spread === true,
    pageTurn: normalizePageTurn(record.pageTurn),
    customCss:
      typeof record.customCss === 'string' && validateCustomCss(record.customCss) === null
        ? record.customCss
        : '',
  }
}

export const normalizePdf = (value: unknown): PdfSettings => {
  const record = isRecord(value) ? value : {}
  const zoom = record.zoom === 'fit-width' ? 'fit-width' : numberOr(record.zoom, 1, 0.5, 3)
  return {
    zoom: typeof zoom === 'number' ? zoom : 'fit-width',
    spread: record.spread === 'single' ? 'single' : 'double',
  }
}

export const normalizeMode = (value: unknown): ReadingMode =>
  value === 'scrolled' ? 'scrolled' : MODE_DEFAULT

export const normalizeLayoutMode = (value: unknown): LayoutMode =>
  value === 'phone' ? 'phone' : LAYOUT_DEFAULT

const cachedLayoutMode = (): LayoutMode => {
  const raw = readScalar(LEGACY_KEYS['ui.layout'])
  return normalizeLayoutMode(raw)
}

export const loadLayoutMode = async (): Promise<LayoutMode> => {
  const payload = await loadPayload()
  return normalizeLayoutMode(payload.global['ui.layout'])
}

export const saveLayoutMode = async (mode: LayoutMode): Promise<void> => {
  await saveSetting('ui.layout', 'global', mode)
}

export const initialLayoutMode = (): LayoutMode => cachedLayoutMode()

const TXT_ENCODINGS: readonly TxtEncoding[] = [
  'auto',
  'utf-8',
  'utf-16le',
  'utf-16be',
  'gb18030',
  'big5',
]

export const normalizeTxtImport = (value: unknown): TxtImportSettings => {
  const record = isRecord(value) ? value : {}
  const encoding = TXT_ENCODINGS.includes(record.encoding as TxtEncoding)
    ? (record.encoding as TxtEncoding)
    : TXT_IMPORT_DEFAULT.encoding
  const splitRule =
    record.splitRule === 'single' || record.splitRule === 'formfeed'
      ? record.splitRule
      : TXT_IMPORT_DEFAULT.splitRule
  return { encoding, splitRule }
}

export const normalizeLearningReview = (value: unknown): LearningReviewSettings => {
  const record = isRecord(value) ? value : {}
  return {
    dailyCap: Math.round(numberOr(record.dailyCap, LEARNING_REVIEW_DEFAULT.dailyCap, 1, 50, 0)),
    paused: record.paused === true,
    reminder:
      record.reminder === 'daily' || record.reminder === 'weekly'
        ? record.reminder
        : LEARNING_REVIEW_DEFAULT.reminder,
  }
}

export const normalizeLearningMastery = (value: unknown): LearningMasterySettings => {
  const record = isRecord(value) ? value : {}
  return {
    modelVersion: Math.round(
      numberOr(record.modelVersion, LEARNING_MASTERY_DEFAULT.modelVersion, 1, 100, 0),
    ),
    halfLifeDays: numberOr(record.halfLifeDays, LEARNING_MASTERY_DEFAULT.halfLifeDays, 7, 365),
  }
}

export const normalizeLearningQuiz = (value: unknown): LearningQuizSettings => {
  const record = isRecord(value) ? value : {}
  return {
    difficulty:
      record.difficulty === 'easy' || record.difficulty === 'hard'
        ? record.difficulty
        : LEARNING_QUIZ_DEFAULT.difficulty,
    count: Math.round(numberOr(record.count, LEARNING_QUIZ_DEFAULT.count, 1, 20, 0)),
    cacheTtlDays: numberOr(record.cacheTtlDays, LEARNING_QUIZ_DEFAULT.cacheTtlDays, 0, 3650),
    chapterPrompt: record.chapterPrompt !== false,
  }
}

export const normalizeLearningFeynman = (value: unknown): LearningFeynmanSettings => {
  const record = isRecord(value) ? value : {}
  return {
    strictness:
      record.strictness === 'gentle' || record.strictness === 'strict'
        ? record.strictness
        : LEARNING_FEYNMAN_DEFAULT.strictness,
  }
}

const PLUGIN_KEY_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*\/[a-z0-9]+(?:[.-][a-z0-9]+)*$/
const PLUGIN_SETTINGS_LIMIT = 512

export const normalizePluginSettings = (value: unknown): PluginSettings => {
  const record = isRecord(value) ? value : {}
  if (record.version !== 1) return { ...PLUGIN_SETTINGS_DEFAULT }
  const enabledRecord = isRecord(record.enabled) ? record.enabled : {}
  const enabled: Record<string, boolean> = {}
  let count = 0
  for (const [key, flag] of Object.entries(enabledRecord)) {
    if (count >= PLUGIN_SETTINGS_LIMIT) break
    if (!PLUGIN_KEY_PATTERN.test(key) || typeof flag !== 'boolean') continue
    enabled[key] = flag
    count += 1
  }
  return { version: 1, enabled }
}

const normalizeView = (value: unknown): LibraryView =>
  value === 'list' ? 'list' : LIBRARY_VIEW_DEFAULT

const normalizeSort = (value: unknown): LibrarySort =>
  value === 'added' || value === 'title' || value === 'progress' ? value : LIBRARY_SORT_DEFAULT

const pick = <T>(
  payload: SettingsPayload,
  bookId: string | undefined,
  key: SettingKey,
  normalize: (value: unknown) => T,
): T => resolveSetting(payload, key, normalize, { bookId })

const readJson = (key: string): unknown => {
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

const readScalar = (key: string): unknown => {
  try {
    const raw = window.localStorage.getItem(key)
    if (raw === null) return undefined
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  } catch {
    return undefined
  }
}

const fallbackPayload = (): SettingsPayload => ({
  global: {
    'reader.typography': readJson(LEGACY_KEYS['reader.typography']),
    'reader.mode': readJson(LEGACY_KEYS['reader.mode']),
    'reader.pdf': readJson(LEGACY_KEYS['reader.pdf']),
    'txt.import': readJson(LEGACY_KEYS['txt.import']),
    'ui.theme': readScalar(LEGACY_KEYS['ui.theme']),
    'ui.home': readJson(LEGACY_KEYS['ui.home']),
    'ui.layout': readScalar(LEGACY_KEYS['ui.layout']),
    'library.view': readScalar(LEGACY_KEYS['library.view']),
    'library.sort': readScalar(LEGACY_KEYS['library.sort']),
    'plugins.enabled': readJson(LEGACY_KEYS['plugins.enabled']),
  },
  book: {},
})

const loadPayload = async (bookId?: string): Promise<SettingsPayload> => {
  if (!isDesktop()) return fallbackPayload()
  try {
    return await invoke<SettingsPayload>('get_settings', { bookId: bookId ?? null })
  } catch {
    return fallbackPayload()
  }
}

/** 读取单个全局设置；二期 AI/编译设置走这里，避免为每个键各写一套加载器。 */
export const loadGlobalSetting = async (key: SettingKey): Promise<unknown> => {
  const payload = await loadPayload()
  return payload.global[key]
}

/** 一次取回全局与单书的槽位配置，供注册表按三级优先级解析。 */
export const loadPluginSlots = async (
  bookId?: string | null,
): Promise<{ global: PluginSlotSettings; book: PluginSlotSettings }> => {
  const payload = await loadPayload(bookId ?? undefined)
  return {
    global: normalizePluginSlots(payload.global['plugins.slots']),
    book: normalizePluginSlots(payload.book['plugins.slots']),
  }
}

/** 按 scope 读取：单书覆盖优先，其次全局。 */
export const loadScopedSetting = async (
  key: SettingKey,
  bookId?: string | null,
): Promise<unknown> => {
  const payload = await loadPayload(bookId ?? undefined)
  const scoped = bookId ? payload.book[key] : undefined
  return scoped !== undefined ? scoped : payload.global[key]
}

/** 是否显式写过单书覆盖（区别于从全局继承的值）。 */
export const hasBookSetting = async (key: SettingKey, bookId?: string | null): Promise<boolean> => {
  if (!bookId) return false
  const payload = await loadPayload(bookId)
  return payload.book[key] !== undefined
}

const readingSettingsSnapshot = (payload: SettingsPayload, bookId?: string): SettingsSnapshot => ({
  typography: pick(payload, bookId, 'reader.typography', normalizeTypography),
  mode: pick(payload, bookId, 'reader.mode', normalizeMode),
  pdf: pick(payload, bookId, 'reader.pdf', normalizePdf),
  txt: pick(payload, bookId, 'txt.import', normalizeTxtImport),
  hasReadingOverrides: Boolean(
    bookId &&
    (payload.book['reader.typography'] !== undefined ||
      payload.book['reader.mode'] !== undefined ||
      normalizePluginSlots(payload.book['plugins.slots'])[TEXT_FLOW_SLOT]),
  ),
})

export const loadSettings = async (bookId?: string): Promise<SettingsSnapshot> =>
  readingSettingsSnapshot(await loadPayload(bookId), bookId)

export const setReaderSettingsScope = async (
  bookId: string,
  overrides: (Pick<SettingsSnapshot, 'typography' | 'mode'> & { textFlowId: string }) | null,
): Promise<SettingsSnapshot> => {
  if (!isDesktop()) {
    const snapshot = await loadSettings(bookId)
    return overrides
      ? {
          ...snapshot,
          typography: overrides.typography,
          mode: overrides.mode,
          hasReadingOverrides: true,
        }
      : snapshot
  }
  const payload = await invoke<SettingsPayload>('set_reader_settings_scope', { bookId, overrides })
  return readingSettingsSnapshot(payload, bookId)
}

export interface LearningSettings {
  review: LearningReviewSettings
  mastery: LearningMasterySettings
  quiz: LearningQuizSettings
  feynman: LearningFeynmanSettings
}

/** 学习设置一次读全：卡片节奏、掌握度参数、出题缓存与费曼严格度共用同一份覆盖规则。 */
export const loadLearningSettings = async (bookId?: string | null): Promise<LearningSettings> => {
  const payload = await loadPayload(bookId ?? undefined)
  return {
    review: pick(payload, bookId ?? undefined, 'learning.review', normalizeLearningReview),
    mastery: pick(payload, bookId ?? undefined, 'learning.mastery', normalizeLearningMastery),
    quiz: pick(payload, bookId ?? undefined, 'learning.quiz', normalizeLearningQuiz),
    feynman: pick(payload, bookId ?? undefined, 'learning.feynman', normalizeLearningFeynman),
  }
}

export const loadLibraryPreferences = async (): Promise<{
  view: LibraryView
  sort: LibrarySort
}> => {
  const payload = await loadPayload()
  return {
    view: normalizeView(payload.global['library.view']),
    sort: normalizeSort(payload.global['library.sort']),
  }
}

export const loadHomeConfig = async (): Promise<HomeConfig> => {
  const payload = await loadPayload()
  return normalizeHomeConfig(payload.global['ui.home'])
}

export const saveHomeConfig = async (config: HomeConfig): Promise<void> => {
  await saveSetting('ui.home', 'global', config)
}

export const loadPluginSettings = async (): Promise<PluginSettings> => {
  const payload = await loadPayload()
  return normalizePluginSettings(payload.global['plugins.enabled'])
}

export const savePluginSettings = async (settings: PluginSettings): Promise<void> => {
  await saveSetting('plugins.enabled', 'global', settings)
}

const writeLegacy = (key: SettingKey, value: unknown): void => {
  try {
    window.localStorage.setItem(LEGACY_KEYS[key], JSON.stringify(value))
  } catch {
    // 隐私模式或配额不足时放弃持久化
  }
}

export const saveSetting = async (
  key: SettingKey,
  scope: string,
  value: unknown,
): Promise<void> => {
  // 单书覆盖不能写回全局 legacy，否则会污染其他书籍
  if (scope === 'global') writeLegacy(key, value)
  if (!isDesktop()) return
  await invoke('set_setting', { key, scope, value })
}

export const deleteSetting = async (key: SettingKey, scope: string): Promise<void> => {
  if (!isDesktop()) {
    if (scope !== 'global') return
    try {
      window.localStorage.removeItem(LEGACY_KEYS[key])
    } catch {
      // 忽略存储失败
    }
    return
  }
  await invoke('delete_setting', { key, scope })
}

interface LegacyMigration {
  key: SettingKey
  convert(raw: string): unknown
}

const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

const LEGACY_MIGRATIONS: LegacyMigration[] = [
  {
    key: 'reader.typography',
    convert: (raw) => {
      const parsed = parseJson(raw)
      if (!isRecord(parsed)) return undefined
      const partial: Record<string, unknown> = {}
      for (const field of ['fontSize', 'lineHeight', 'font']) {
        if (parsed[field] !== undefined) partial[field] = parsed[field]
      }
      return Object.keys(partial).length > 0 ? partial : undefined
    },
  },
  {
    key: 'reader.pdf',
    convert: (raw) => {
      const parsed = parseJson(raw)
      return isRecord(parsed) ? parsed : undefined
    },
  },
  {
    key: 'library.view',
    convert: (raw) => {
      const parsed = parseJson(raw)
      const value = typeof parsed === 'string' ? parsed : raw
      return value === 'grid' || value === 'list' ? value : undefined
    },
  },
  {
    key: 'library.sort',
    convert: (raw) => {
      const parsed = parseJson(raw)
      const value = typeof parsed === 'string' ? parsed : raw
      return value === 'recent' || value === 'added' || value === 'title' || value === 'progress'
        ? value
        : undefined
    },
  },
]

const removeLegacy = (storageKey: string): void => {
  try {
    window.localStorage.removeItem(storageKey)
  } catch {
    // 忽略存储失败
  }
}

const SPREAD_DEFAULT_MARKER = 'glossa.spread-default.v2'

/**
 * 一期默认版式由单页改为横屏双页。只迁移全局设置里仍是旧默认值的条目，
 * 单书覆盖不动；迁移一次后打标记，之后尊重用户自己的选择。
 */
export const migrateSpreadDefaults = async (): Promise<void> => {
  if (!isDesktop()) return
  try {
    if (window.localStorage.getItem(SPREAD_DEFAULT_MARKER) !== null) return
  } catch {
    return
  }
  try {
    const payload = await invoke<SettingsPayload>('get_settings', { bookId: null })
    const typography = payload.global['reader.typography']
    if (isRecord(typography) && typography.columns === 1) {
      await invoke('set_setting', {
        key: 'reader.typography',
        scope: 'global',
        value: { ...typography, columns: 2 },
      })
    }
    const pdf = payload.global['reader.pdf']
    if (isRecord(pdf) && (pdf.spread === 'single' || pdf.spread === undefined)) {
      await invoke('set_setting', {
        key: 'reader.pdf',
        scope: 'global',
        value: { ...pdf, spread: 'double' },
      })
    }
    window.localStorage.setItem(SPREAD_DEFAULT_MARKER, '1')
  } catch {
    // 保留未打标记状态，下次启动再试
  }
}

export const migrateLegacySettings = async (): Promise<void> => {
  if (!isDesktop()) return
  const pending: Array<{ key: SettingKey; storageKey: string; value: unknown }> = []
  for (const migration of LEGACY_MIGRATIONS) {
    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(LEGACY_KEYS[migration.key])
    } catch {
      raw = null
    }
    if (raw === null) continue
    const value = migration.convert(raw)
    pending.push({
      key: migration.key,
      storageKey: LEGACY_KEYS[migration.key],
      value,
    })
  }
  if (pending.length === 0) return

  let payload: SettingsPayload
  try {
    payload = await invoke<SettingsPayload>('get_settings', { bookId: null })
  } catch {
    return
  }

  for (const item of pending) {
    if (!SETTING_KEYS.includes(item.key)) {
      removeLegacy(item.storageKey)
      continue
    }
    if (payload.global[item.key] !== undefined || item.value === undefined) {
      removeLegacy(item.storageKey)
      continue
    }
    try {
      await invoke('set_setting', { key: item.key, scope: 'global', value: item.value })
      removeLegacy(item.storageKey)
    } catch {
      // 保留旧键，下次启动再试
    }
  }
}
