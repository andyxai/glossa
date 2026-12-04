import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  formatPluginMessage,
  pluginLocaleFallbacks,
  resolvePluginMessages,
  translatePluginMessage,
  validatePluginLocalization,
  validatePluginManifestLocalization,
  type PluginLocalization,
} from './localization.ts'
import { validateManifest } from './manifest.ts'

const localization: PluginLocalization = {
  version: 1,
  messages: {
    en: { 'plugin.name': 'Demo', 'panel.items': { one: '{count} item', other: '{count} items' } },
    'en-GB': { 'plugin.name': 'Demonstration' },
    'zh-Hans': { 'plugin.name': '示例' },
    'zh-Hant': { 'plugin.name': '範例' },
    'pt-BR': { 'plugin.name': 'Demonstração' },
    pt: { 'plugin.name': 'Exemplo' },
  },
}

test('plugin messages use regional, language, and English fallbacks without crossing Chinese scripts', () => {
  assert.deepEqual(pluginLocaleFallbacks('zh-TW'), ['zh-TW', 'zh-Hant', 'en'])
  assert.equal(translatePluginMessage(localization, 'plugin.name', 'zh-TW'), '範例')
  assert.equal(translatePluginMessage(localization, 'plugin.name', 'zh-CN'), '示例')
  assert.equal(translatePluginMessage(localization, 'plugin.name', 'pt-BR'), 'Demonstração')
  assert.equal(translatePluginMessage(localization, 'plugin.name', 'pt-PT'), 'Exemplo')
  assert.equal(
    translatePluginMessage(localization, 'plugin.name', 'en-GB-u-nu-latn'),
    'Demonstration',
  )
  assert.equal(translatePluginMessage(localization, 'plugin.name', 'fr-CA'), 'Demo')
  assert.equal(translatePluginMessage(localization, 'constructor', 'en'), undefined)

  const fallback = resolvePluginMessages(localization, 'ar')['panel.items']
  assert.equal(fallback.locale, 'en')
  assert.equal(formatPluginMessage(fallback, 'ar-EG-u-nu-arab', { count: 2 }), '٢ items')
})

test('versioned catalogs reject missing English entries, mismatched parameters and noncanonical locales', () => {
  assert.deepEqual(validatePluginLocalization(localization), [])
  assert.match(validatePluginLocalization({ ...localization, version: 2 }).join(), /version 1/)
  assert.match(
    validatePluginLocalization({ version: 1, messages: { 'zh-Hans': {} } }).join(),
    /messages.en/,
  )
  const invalid = {
    version: 1,
    messages: {
      en: { 'panel.status': 'Hello {name}', 'panel.items': { one: 'An item' } },
      'en-us': {},
      'zh-Hans': { 'panel.status': '你好 {person}', unknown: '无英文文案' },
    },
  }
  const issues = validatePluginLocalization(invalid).join('\n')
  assert.match(issues, /canonical locale/)
  assert.match(issues, /same parameters/)
  assert.match(issues, /no English fallback/)
  assert.match(issues, /other branch/)
})

test('hello-frame includes English for all runtime and manifest display message IDs', () => {
  const directory = new URL('../../../extensions/plugins/hello-frame/', import.meta.url)
  const input = JSON.parse(readFileSync(new URL('manifest.json', directory), 'utf8'))
  assert.equal(validateManifest(input).ok, true)
  for (const file of ['dist/frame.js', 'dist/frame.html']) {
    const source = readFileSync(new URL(file, directory), 'utf8')
    for (const [id] of source.matchAll(/panel\.[a-z-]+/g)) {
      assert.ok(Object.hasOwn(input.i18n.messages.en, id), `${file}: ${id}`)
    }
  }
  for (const [tag, messages] of Object.entries(input.i18n.messages)) {
    assert.deepEqual(
      Object.keys(messages as object).sort(),
      Object.keys(input.i18n.messages.en).sort(),
      tag,
    )
  }
  assert.doesNotMatch(JSON.stringify(input.i18n.messages.en), /\p{Script=Han}/u)
  assert.match(
    validatePluginManifestLocalization({ ...input, name: 'Changed' }).join(),
    /plugin.name/,
  )
  assert.deepEqual(validatePluginManifestLocalization({ ...input, i18n: undefined }), [])
})
