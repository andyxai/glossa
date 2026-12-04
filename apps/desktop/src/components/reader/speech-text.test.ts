import assert from 'node:assert/strict'
import { test } from 'node:test'
import { speechLanguage, speechSpans } from './speech-text.ts'

test('speech respects explicit locales and guesses unlabelled passages in multilingual books', () => {
  assert.equal(speechLanguage('こんにちは。', 'ja_jp', 'en-US'), 'ja-JP')
  assert.equal(speechLanguage('This is a quoted sentence.', null, 'ja'), 'en')
  assert.equal(speechLanguage('これは日本語の文です。', null, 'en'), 'ja')
  assert.equal(speechLanguage('هذا نص عربي.', null, 'en'), 'ar')
  assert.equal(speechLanguage('Une phrase française.', 'fr-CA', 'en'), 'fr-CA')
  assert.equal(speechLanguage('同文', null, 'ja-JP'), 'ja-JP')
  assert.equal(speechLanguage('A short sentence.', 'not a locale', null), null)
})

test('speech spans keep source offsets and do not split Unicode surrogates', () => {
  const multilingual = '  This is one sentence.  これは二文目です。  اختبارٌ أخير. '
  const spans = Array.from(speechSpans(multilingual, 'en'))
  assert.deepEqual(
    spans.map(({ start, end }) => multilingual.slice(start, end)),
    ['This is one sentence.', 'これは二文目です。', 'اختبارٌ أخير.'],
  )

  const long = `a${'𠮷'.repeat(800)}b`
  const turns = Array.from(speechSpans(long, 'ja'), ({ start, end }) => long.slice(start, end))
  assert.ok(turns.length > 1)
  assert.ok(turns.every((turn) => turn.length <= 1000 && !/[\uD800-\uDFFF]/u.test(turn)))
  assert.equal(turns.join(''), long)
})
