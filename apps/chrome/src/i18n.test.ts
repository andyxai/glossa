import assert from 'node:assert/strict'
import { test } from 'node:test'
import { translate } from '../../desktop/src/lib/i18n/catalog.ts'
import { uiCatalog, UI_CATALOG_LOCALES } from '../../desktop/src/lib/i18n/locales.ts'
import { resolveUiLocale, setActiveUiLocale } from '../../desktop/src/lib/language.ts'
import { CHROME_MESSAGES } from './messages.ts'

test('Chrome controls use a complete translation in all bundled languages', () => {
  for (const locale of UI_CATALOG_LOCALES) {
    setActiveUiLocale(locale)
    for (const message of CHROME_MESSAGES) {
      if (locale === 'zh-Hans') {
        assert.equal(translate(message), message)
      } else {
        assert.ok(Object.hasOwn(uiCatalog(locale).messages, message), `${locale} · ${message}`)
      }
    }
  }
})

test('Chrome locale selection matches supported browser regions and falls back to English', () => {
  assert.equal(resolveUiLocale('system', 'zh-CN'), 'zh-Hans')
  assert.equal(resolveUiLocale('system', 'zh-HK'), 'zh-Hant')
  assert.equal(resolveUiLocale('system', 'pt-BR'), 'pt-BR')
  assert.equal(resolveUiLocale('system', 'de-DE'), 'en')
  assert.equal(resolveUiLocale('system', null), 'en')
  assert.equal(resolveUiLocale('ja', 'en-US'), 'ja')
})
