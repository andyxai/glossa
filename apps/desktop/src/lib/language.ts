import {
  LANGUAGE_LIST as LOCALE_LIST,
  LANGUAGE_NATIVE_LABELS as LOCALE_LABELS,
  LANGUAGE_TAGS as UI_LOCALES,
  LANGUAGE_ZH_LABELS as LOCALE_ZH_LABELS,
  baseLanguage,
  detectTextDirection,
  detectTextLanguage as detectTextLocale,
  directionForLanguageTag,
  isLanguageTag as isUiLocale,
  isLatinDominant,
  isRtlLanguage as isRtlTag,
  languageDefinition,
  languageDirection as localeDirection,
  languageDisplayName as localeDisplayName,
  languageOf,
  lengthBudget,
  matchLanguage as matchLocale,
  normalizeLanguage as normalizeLocale,
  promptLanguage,
  promptLanguageName as promptLocaleName,
  registerLanguages,
  sameLanguage,
  type BuiltinLanguage,
  type LanguageDeclaration,
  type LanguageDefinition,
  type LanguageLength,
  type LanguageMeta,
  type LengthUnit,
  type ScriptKind,
  type TextDirection,
} from '@glossa/core'
import { hasUiCatalog, matchUiCatalog, uiCatalog, type CatalogLocale } from './i18n/locales.ts'

/**
 * 桌面侧只保留「设置与运行态」：系统语言、界面语言、AI 输出语言。
 * 语言表、标签归一、文字方向与长度预算在 @glossa/core 的系统语言能力里；
 * 插件通过 manifest.catalog.languages 传入语言参数，功能按注册信息选语言。
 */

export type UiLocale = BuiltinLanguage

export {
  LOCALE_LABELS,
  LOCALE_LIST,
  LOCALE_ZH_LABELS,
  UI_LOCALES,
  baseLanguage,
  detectTextDirection,
  detectTextLocale,
  directionForLanguageTag,
  isRtlTag,
  isUiLocale,
  isLatinDominant,
  languageDefinition,
  languageOf,
  lengthBudget,
  localeDirection,
  localeDisplayName,
  matchLocale,
  normalizeLocale,
  promptLanguage,
  promptLocaleName,
  registerLanguages,
  sameLanguage,
  type LanguageDeclaration,
  type LanguageDefinition,
  type LanguageLength,
  type LanguageMeta,
  type LengthUnit,
  type ScriptKind,
  type TextDirection,
}

let activeSystemLocale: UiLocale | null = null
let activeSystemTag: string | null | undefined

/**
 * 桌面壳的 WebView 不保证 navigator.language 等于系统语言，
 * 启动时用原生读取的结果覆盖；取不到时再退回 navigator。
 */
export const setSystemLocale = (
  tag: string | null | undefined,
  contentLocale: UiLocale | null = matchLocale(tag),
): void => {
  activeSystemTag = tag ?? undefined
  activeSystemLocale = contentLocale
}

export const systemLocale = (): UiLocale => {
  if (activeSystemLocale) return activeSystemLocale
  if (typeof navigator === 'undefined') return 'zh-Hans'
  return normalizeLocale(navigator.language)
}

export { hasUiCatalog, UI_CATALOG_LOCALES, type CatalogLocale } from './i18n/locales.ts'

export const UI_LOCALE_AUTO = 'system'
export type UiLocaleSetting = typeof UI_LOCALE_AUTO | UiLocale | CatalogLocale

export const uiLocaleLabel = (locale: CatalogLocale): string => uiCatalog(locale).label

export const primaryDeviceLocale = (): string | null =>
  activeSystemTag ??
  (typeof navigator === 'undefined'
    ? null
    : (navigator.languages?.[0] ?? navigator.language ?? null))

export const normalizeUiLocaleSetting = (raw: unknown): UiLocaleSetting => {
  if (typeof raw !== 'string') return UI_LOCALE_AUTO
  const value = raw.trim()
  if (!value || value === UI_LOCALE_AUTO) return UI_LOCALE_AUTO
  return matchUiCatalog(value) ?? matchLocale(value) ?? UI_LOCALE_AUTO
}

/** 没有文案目录的语种回落英文，避免出现整页中文。 */
export const resolveUiLocale = (
  setting: UiLocaleSetting,
  system: string | null = primaryDeviceLocale(),
): CatalogLocale => {
  const picked = setting === UI_LOCALE_AUTO ? system : setting
  return matchUiCatalog(picked) ?? 'en'
}

export const resolveFormattingLocale = (
  locale: CatalogLocale,
  setting: UiLocaleSetting,
  system: string | null = primaryDeviceLocale(),
): string => {
  const tag =
    setting === UI_LOCALE_AUTO && system && matchUiCatalog(system) === locale
      ? new Intl.Locale(system.trim().replace(/_/g, '-'))
      : new Intl.Locale(locale)
  const { numberingSystem } = uiCatalog(locale)
  if (numberingSystem && !tag.numberingSystem) {
    return new Intl.Locale(tag, { numberingSystem }).toString()
  }
  return tag.toString()
}

export type TranslationMode = 'translate' | 'explain'

const CJK_ORIGIN = new Set(['zh', 'ja', 'ko'])

/**
 * 原文与目标语言一致时改为释义，避免「中译中」。
 * 汉字繁简与拉丁语种都先信书籍元数据，脚本判定只作兜底。
 */
export function resolveTranslationMode(input: {
  text: string
  bookLanguage?: string | null
  targetLang: string
}): TranslationMode {
  const book = matchLocale(input.bookLanguage)
  const detected = detectTextLocale(input.text)
  const hasHan = /[\u3400-\u9fff]/.test(input.text)
  let source: string | null
  if (detected) {
    source = book && baseLanguage(book) === baseLanguage(detected) ? book : detected
  } else if (hasHan) {
    // 汉字但无繁简特征：同语种按书籍元数据，否则按简体处理
    source = book && CJK_ORIGIN.has(baseLanguage(book)) ? book : 'zh-Hans'
  } else if (isLatinDominant(input.text)) {
    source = book && !CJK_ORIGIN.has(baseLanguage(book)) ? book : 'en'
  } else {
    source = book
  }
  if (!source) return 'translate'
  return sameLanguage(source, input.targetLang) ? 'explain' : 'translate'
}

const uiLocaleListeners = new Set<() => void>()

export const subscribeUiLocale = (listener: () => void): (() => void) => {
  uiLocaleListeners.add(listener)
  return () => {
    uiLocaleListeners.delete(listener)
  }
}

let activeUiLocale: CatalogLocale = 'en'
let activeFormattingLocale: string = 'en'
const makePercentFormatter = (locale: string): Intl.NumberFormat =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
let percentFormatter = makePercentFormatter(activeFormattingLocale)

/** 当前生效的界面语言；AI 输出语言设为 auto 时也以它为准。 */
export const currentUiLocale = (): CatalogLocale => activeUiLocale
export const currentFormattingLocale = (): string => activeFormattingLocale

export const formatUiPercent = (fraction: number): string => percentFormatter.format(fraction)

export const setActiveUiLocale = (
  locale: CatalogLocale,
  formattingLocale: string = locale,
): void => {
  const changed = locale !== activeUiLocale || formattingLocale !== activeFormattingLocale
  activeUiLocale = locale
  if (formattingLocale !== activeFormattingLocale) {
    percentFormatter = makePercentFormatter(formattingLocale)
  }
  activeFormattingLocale = formattingLocale
  applyDocumentLocale(locale)
  if (changed) uiLocaleListeners.forEach((listener) => listener())
}

export const OUTPUT_LANGUAGE_AUTO = 'auto'
export type OutputLanguage = typeof OUTPUT_LANGUAGE_AUTO | UiLocale

export const normalizeOutputLanguage = (raw: unknown): OutputLanguage => {
  if (typeof raw !== 'string') return OUTPUT_LANGUAGE_AUTO
  const value = raw.trim()
  if (!value || value === OUTPUT_LANGUAGE_AUTO) return OUTPUT_LANGUAGE_AUTO
  return matchLocale(value) ?? OUTPUT_LANGUAGE_AUTO
}

export const resolveOutputLanguage = (
  setting: OutputLanguage,
  uiLocale: UiLocale | CatalogLocale = currentUiLocale(),
): UiLocale =>
  setting === OUTPUT_LANGUAGE_AUTO
    ? ((hasUiCatalog(uiLocale) ? uiCatalog(uiLocale).outputLanguage : undefined) ??
      normalizeLocale(uiLocale))
    : setting

/** 界面语言接入切换后调用，让 `<html lang dir>` 跟着变（含 RTL 骨架）。 */
export const applyDocumentLocale = (locale: UiLocale | CatalogLocale): void => {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.lang = locale
  root.dir = directionForLanguageTag(locale) ?? 'ltr'
}
