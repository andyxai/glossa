import { currentFormattingLocale, currentUiLocale } from '../language.ts'
import { uiCatalog, type PluralForms } from './locales.ts'

export type { Catalog, PluralForms } from './locales.ts'

export interface I18nParams {
  [name: string]: string | number
}

/** 兼容旧目录的 `单数|复数` 写法，新目录可指定语言所需的多个类别。 */
export const selectPlural = (
  template: string | PluralForms,
  countParam: string | number | undefined,
  locale: string,
): string => {
  if (typeof template === 'string' && !template.includes('|')) return template
  const count = Number(countParam)
  const category = Number.isFinite(count) ? new Intl.PluralRules(locale).select(count) : 'other'
  if (typeof template !== 'string') return template[category] ?? template.other
  const [one = template, other = template] = template.split('|')
  return category === 'one' ? one : other
}

export const translate = (source: string, params?: I18nParams): string => {
  const locale = currentUiLocale()
  const catalog = uiCatalog(locale).messages
  const en = uiCatalog('en').messages
  const local = Object.hasOwn(catalog, source) ? catalog[source] : undefined
  const fallback = locale !== 'zh-Hans' && Object.hasOwn(en, source) ? en[source] : source
  const template =
    local === undefined
      ? selectPlural(fallback, params?.count, locale === 'zh-Hans' ? locale : 'en')
      : selectPlural(local, params?.count, locale)
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    if (!Object.hasOwn(params, name)) return match
    const value = params[name]
    if (name === 'count' && typeof value === 'number') {
      return new Intl.NumberFormat(currentFormattingLocale()).format(value)
    }
    return String(value)
  })
}

export const txtChapterLabels = () => ({
  body: translate('正文'),
  preface: translate('前言'),
  section: (count: number) => translate('第 {count} 节', { count }),
})

export const uiListSeparator = (): string => uiCatalog(currentUiLocale()).listSeparator ?? ', '

export const uiDetailSeparator = (): string => uiCatalog(currentUiLocale()).detailSeparator ?? '; '

export const uiSentenceEnd = (): string => uiCatalog(currentUiLocale()).sentenceEnd ?? '.'

export const formatUiClockDate = (date: Date): string => {
  const locale = currentFormattingLocale()
  const { formatClockDate } = uiCatalog(currentUiLocale())
  return (
    formatClockDate?.(date, locale) ??
    date.toLocaleDateString(locale, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      weekday: 'long',
    })
  )
}
