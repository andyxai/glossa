import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopAskUrl, desktopDictionaryUrl } from './desktop-reader-targets.ts'

test('chat destinations open their home pages with no prompt parameter', () => {
  assert.equal(desktopAskUrl('deepseek'), 'https://chat.deepseek.com/')
  assert.equal(desktopAskUrl('https://invalid.example/'), undefined)
})

test('external dictionary preserves the term and uses the book language for Wiktionary', () => {
  const term = '用語 + 説明 & #1'
  const url = new URL(desktopDictionaryUrl('wiktionary', term, 'ja-JP', 'ar-AE')!)
  assert.equal(url.origin, 'https://ja.wiktionary.org')
  assert.equal(url.searchParams.get('search'), term)
  assert.equal(url.searchParams.get('title'), 'Special:Search')
  assert.equal(desktopDictionaryUrl('jisho', 'a/b'), 'https://jisho.org/search/a%2Fb')
  assert.equal(desktopDictionaryUrl('merriam-webster', '  '), undefined)
})
