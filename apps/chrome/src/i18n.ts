import { translate, type I18nParams } from '../../desktop/src/lib/i18n/catalog.ts'
import {
  resolveFormattingLocale,
  resolveUiLocale,
  setActiveUiLocale,
  type CatalogLocale,
} from '../../desktop/src/lib/language.ts'
import type { ChromeMessage } from './messages.ts'

export { UI_CATALOG_LOCALES, uiLocaleLabel } from '../../desktop/src/lib/language.ts'

type LocaleSetting = 'system' | CatalogLocale
const preferenceKey = 'glossa.chrome.language'

const chrome = (globalThis as { chrome?: { i18n?: { getUILanguage(): string } } }).chrome
const browserLanguage = () => chrome?.i18n?.getUILanguage() || navigator.language

export function browserLocale(): CatalogLocale {
  return resolveUiLocale('system', browserLanguage())
}

export function readLocaleSetting(): LocaleSetting {
  const value = localStorage.getItem(preferenceKey)
  return value && value !== 'system' ? resolveUiLocale('system', value) : 'system'
}

export function applyLocale(setting: LocaleSetting): void {
  const tag = browserLanguage()
  const locale = resolveUiLocale(setting, tag)
  setActiveUiLocale(locale, resolveFormattingLocale(locale, setting, tag))
}

export function saveLocaleSetting(setting: LocaleSetting): void {
  localStorage.setItem(preferenceKey, setting)
  applyLocale(setting)
}

export const t = (message: ChromeMessage, params?: I18nParams): string => translate(message, params)

export type { ChromeMessage } from './messages.ts'
