import assert from 'node:assert/strict'
import test from 'node:test'
import {
  detectTextLocale,
  isLatinDominant,
  isRtlTag,
  lengthBudget,
  LOCALE_LIST,
  localeDisplayName,
  localeDirection,
  matchLocale,
  normalizeLocale,
  normalizeOutputLanguage,
  OUTPUT_LANGUAGE_AUTO,
  promptLocaleName,
  resolveOutputLanguage,
  resolveFormattingLocale,
  resolveUiLocale,
  resolveTranslationMode,
  sameLanguage,
  setSystemLocale,
  systemLocale,
  UI_LOCALES,
  UI_LOCALE_AUTO,
} from './language.ts'

test('registry covers the shipping locales in picker order', () => {
  assert.deepEqual(
    [...UI_LOCALES],
    ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'es', 'fr', 'pt', 'ru', 'ar', 'th'],
  )
  assert.equal(LOCALE_LIST.length, UI_LOCALES.length)
  assert.equal(localeDisplayName('es'), 'Español（西班牙语）')
  assert.equal(localeDisplayName('zh-Hant'), '繁體中文')
})

test('normalizes BCP-47 tags onto supported locales', () => {
  assert.equal(normalizeLocale('zh-TW'), 'zh-Hant')
  assert.equal(normalizeLocale('zh-HK'), 'zh-Hant')
  assert.equal(normalizeLocale('zh-Hant-CN'), 'zh-Hant')
  assert.equal(normalizeLocale('zh-CN'), 'zh-Hans')
  assert.equal(normalizeLocale('zh'), 'zh-Hans')
  assert.equal(normalizeLocale('pt-BR'), 'pt')
  assert.equal(normalizeLocale('es-419'), 'es')
  assert.equal(normalizeLocale('fr-CA'), 'fr')
  assert.equal(normalizeLocale('ru-RU'), 'ru')
  assert.equal(normalizeLocale('ar-EG'), 'ar')
  assert.equal(normalizeLocale('ko-KR'), 'ko')
  assert.equal(normalizeLocale('th-TH'), 'th')
  assert.equal(normalizeLocale('ja-JP'), 'ja')
  assert.equal(normalizeLocale('en-GB'), 'en')
  assert.equal(normalizeLocale('it-IT'), 'en')
  assert.equal(normalizeLocale(''), 'zh-Hans')
  assert.equal(matchLocale('it-IT'), null)
})

test('auto output language follows the UI locale', () => {
  assert.equal(normalizeOutputLanguage('auto'), OUTPUT_LANGUAGE_AUTO)
  assert.equal(normalizeOutputLanguage('unknown'), OUTPUT_LANGUAGE_AUTO)
  assert.equal(normalizeOutputLanguage('zh-Hant-TW'), 'zh-Hant')
  assert.equal(normalizeOutputLanguage('pt-PT'), 'pt')
  assert.equal(resolveOutputLanguage(OUTPUT_LANGUAGE_AUTO, 'ja'), 'ja')
  assert.equal(resolveOutputLanguage(OUTPUT_LANGUAGE_AUTO, 'pt-BR'), 'pt')
  assert.equal(resolveOutputLanguage('ar', 'ja'), 'ar')
})

test('formatting preserves the matched device region and uses English on unmatched languages', () => {
  assert.equal(resolveFormattingLocale('en', UI_LOCALE_AUTO, 'en_GB'), 'en-GB')
  assert.equal(resolveFormattingLocale('ja', UI_LOCALE_AUTO, 'ja-JP'), 'ja-JP')
  assert.equal(resolveFormattingLocale('ar', UI_LOCALE_AUTO, 'ar-SD'), 'ar-SD-u-nu-arab')
  assert.equal(resolveFormattingLocale('ar', 'ar', 'en-US'), 'ar-u-nu-arab')
  assert.equal(resolveFormattingLocale('ar', UI_LOCALE_AUTO, 'ar-AE-u-nu-latn'), 'ar-AE-u-nu-latn')
  assert.equal(resolveFormattingLocale('es', UI_LOCALE_AUTO, 'es-MX'), 'es-MX')
  assert.equal(resolveFormattingLocale('en', UI_LOCALE_AUTO, 'ne-NP'), 'en')
  assert.equal(resolveFormattingLocale('en', 'en', 'en-GB'), 'en')
})

test('interface locale matches the device tag and defaults to English for missing catalogs', () => {
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'ja-JP'), 'ja')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'zh-TW'), 'zh-Hant')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'zh-Hans-HK'), 'zh-Hans')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'ko-KR'), 'ko')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'ar-AE'), 'ar')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'ar-KW'), 'ar')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'es-419'), 'es')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'pt-Latn-BR'), 'pt-BR')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'pt-PT'), 'en')
  assert.equal(resolveUiLocale('en', 'ko-KR'), 'en')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, 'ne-NP'), 'en')
  assert.equal(resolveUiLocale(UI_LOCALE_AUTO, null), 'en')
  assert.equal(resolveUiLocale('zh-Hant', 'en-US'), 'zh-Hant')
})

test('text direction covers built-in and future RTL languages', () => {
  assert.equal(localeDirection('ar'), 'rtl')
  assert.equal(isRtlTag('ar-EG'), true)
  assert.equal(isRtlTag('he'), true)
  assert.equal(isRtlTag('fa-IR'), true)
  assert.equal(isRtlTag('ur'), true)
  assert.equal(isRtlTag('es'), false)
  assert.equal(isRtlTag('th'), false)
})

test('length budgets switch unit and ratio by script', () => {
  assert.deepEqual(lengthBudget('zh-Hans', 120), { value: 120, unit: '字' })
  assert.deepEqual(lengthBudget('ja', 120), { value: 132, unit: '字' })
  assert.deepEqual(lengthBudget('en', 120), { value: 72, unit: '词' })
  assert.deepEqual(lengthBudget('ru', 120), { value: 60, unit: '词' })
  assert.deepEqual(lengthBudget('ar', 120), { value: 60, unit: '词' })
  assert.deepEqual(lengthBudget('ko', 120), { value: 132, unit: '字符' })
  assert.deepEqual(lengthBudget('th', 120), { value: 156, unit: '字符' })
  assert.deepEqual(lengthBudget('en', 1), { value: 20, unit: '词' })
})

test('prompt language names carry Chinese, native and tag', () => {
  assert.equal(promptLocaleName('en'), '英语（English, en）')
  assert.equal(promptLocaleName('es-ES'), '西班牙语（Español, es）')
  assert.equal(promptLocaleName('zh-Hant'), '繁体中文（zh-Hant）')
  assert.equal(promptLocaleName('it'), 'it')
})

test('native locale overrides the webview language', () => {
  setSystemLocale('ko-KR')
  assert.equal(systemLocale(), 'ko')
  setSystemLocale('zh-HK')
  assert.equal(systemLocale(), 'zh-Hant')
  // 未内置的系统语言不覆盖，回落到 navigator
  setSystemLocale('it-IT')
  assert.equal(systemLocale(), normalizeLocale(navigator.language))
  setSystemLocale(null)
})

test('detects text locale from script and Han variants', () => {
  assert.equal(detectTextLocale('这是简体中文的说明'), 'zh-Hans')
  assert.equal(detectTextLocale('這是繁體中文的說明'), 'zh-Hant')
  assert.equal(detectTextLocale('これは日本語の文章です'), 'ja')
  assert.equal(detectTextLocale('한국어 문장입니다'), 'ko')
  assert.equal(detectTextLocale('ข้อความภาษาไทย'), 'th')
  assert.equal(detectTextLocale('This is an English sentence.'), null)
  assert.equal(detectTextLocale('中文 English mixed'), null)
  assert.equal(isLatinDominant('This is an English sentence.'), true)
  assert.equal(isLatinDominant('使用 AI 辅助阅读'), false)
})

test('sameLanguage compares resolved tags, including Han variants', () => {
  assert.equal(sameLanguage('zh-CN', 'zh-Hans'), true)
  assert.equal(sameLanguage('zh-TW', 'zh-Hans'), false)
  assert.equal(sameLanguage('en-US', 'en'), true)
  assert.equal(sameLanguage(null, 'en'), false)
  assert.equal(sameLanguage('unknown', 'unknown'), false)
})

test('same-language selections ask for meaning instead of translation', () => {
  assert.equal(
    resolveTranslationMode({
      text: '这段话的意思是……',
      bookLanguage: 'zh-CN',
      targetLang: 'zh-Hans',
    }),
    'explain',
  )
  assert.equal(
    resolveTranslationMode({
      text: '這段話的意思是……',
      bookLanguage: 'zh-TW',
      targetLang: 'zh-Hans',
    }),
    'translate',
  )
  assert.equal(
    resolveTranslationMode({
      text: 'The method described in this book',
      bookLanguage: 'en-US',
      targetLang: 'zh-Hans',
    }),
    'translate',
  )
  assert.equal(
    resolveTranslationMode({
      text: 'The method described in this book',
      bookLanguage: 'en-US',
      targetLang: 'en',
    }),
    'explain',
  )
  // 中文书里的英文引文仍应翻译成中文
  assert.equal(
    resolveTranslationMode({
      text: 'The method described in this book',
      bookLanguage: 'zh-CN',
      targetLang: 'zh-Hans',
    }),
    'translate',
  )
  assert.equal(
    resolveTranslationMode({ text: '中文', bookLanguage: null, targetLang: 'zh-Hans' }),
    'explain',
  )
})
