import { LANGUAGE_NATIVE_LABELS, type BuiltinLanguage } from '@glossa/core'
import { ar } from './ar.ts'
import { en } from './en.ts'
import { es } from './es.ts'
import { ja } from './ja.ts'
import { ko } from './ko.ts'
import { ptBR } from './pt-BR.ts'
import { zhHant } from './zh-Hant.ts'

/** 简体中文原文用作消息键，复数类别由目标语言的 Intl 规则决定。 */
export type PluralForms = { other: string } & Partial<Record<Intl.LDMLPluralRule, string>>
export type Catalog = Record<string, string | PluralForms>

interface UiCatalog {
  label: string
  messages: Catalog
  listSeparator?: string
  detailSeparator?: string
  sentenceEnd?: string
  numberingSystem?: string
  outputLanguage?: BuiltinLanguage
  formatClockDate?: (date: Date, locale: string) => string
}

const chineseDate = (date: Date, locale: string): string => {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(date)
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${weekday}`
}

const chinese = {
  listSeparator: '、',
  detailSeparator: '；',
  sentenceEnd: '。',
  formatClockDate: chineseDate,
}

const catalogs = {
  'zh-Hans': { label: LANGUAGE_NATIVE_LABELS['zh-Hans'], messages: {}, ...chinese },
  'zh-Hant': { label: LANGUAGE_NATIVE_LABELS['zh-Hant'], messages: zhHant, ...chinese },
  en: { label: LANGUAGE_NATIVE_LABELS.en, messages: en },
  ja: { label: LANGUAGE_NATIVE_LABELS.ja, messages: ja, listSeparator: '、', sentenceEnd: '。' },
  ko: { label: LANGUAGE_NATIVE_LABELS.ko, messages: ko },
  ar: {
    label: LANGUAGE_NATIVE_LABELS.ar,
    messages: ar,
    listSeparator: '، ',
    detailSeparator: '؛ ',
    numberingSystem: 'arab',
  },
  es: { label: LANGUAGE_NATIVE_LABELS.es, messages: es },
  'pt-BR': { label: 'Português (Brasil)', messages: ptBR, outputLanguage: 'pt' },
} satisfies Record<string, UiCatalog>

export type CatalogLocale = keyof typeof catalogs
export const UI_CATALOG_LOCALES = Object.keys(catalogs) as readonly CatalogLocale[]
export const hasUiCatalog = (tag: string): tag is CatalogLocale => Object.hasOwn(catalogs, tag)
export const uiCatalog = (locale: CatalogLocale): UiCatalog => catalogs[locale]

export const matchUiCatalog = (tag: string | null | undefined): CatalogLocale | null => {
  if (!tag) return null
  try {
    const { baseName, language, script, region } = new Intl.Locale(tag.trim().replace(/_/g, '-'))
    if (hasUiCatalog(baseName)) return baseName
    if (language === 'zh') {
      if (script) return script === 'Hans' ? 'zh-Hans' : script === 'Hant' ? 'zh-Hant' : null
      return region && ['TW', 'HK', 'MO'].includes(region) ? 'zh-Hant' : 'zh-Hans'
    }
    const regional = `${language}-${region}`
    if (
      region &&
      hasUiCatalog(regional) &&
      (!script || script === new Intl.Locale(regional).maximize().script)
    ) {
      return regional
    }
    return hasUiCatalog(language) ? language : null
  } catch {
    return null
  }
}
