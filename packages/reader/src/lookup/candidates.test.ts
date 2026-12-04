import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLookupCandidates, isLookupText, lemmatize } from './candidates.ts'

test('keeps original case and adds lowercase for English', () => {
  const candidates = buildLookupCandidates('Hello')
  assert.ok(candidates.includes('Hello'))
  assert.ok(candidates.includes('hello'))
})

test('trims surrounding whitespace and punctuation', () => {
  const candidates = buildLookupCandidates('world ')
  assert.ok(candidates.includes('world'))
  assert.ok(!candidates.includes('world '))
})

test('strips diacritics', () => {
  const candidates = buildLookupCandidates('café')
  assert.ok(candidates.includes('cafe'))
  assert.ok(candidates.includes('café'))
})

test('lemmatizes plural and past tense', () => {
  assert.ok(buildLookupCandidates('studies').includes('study'))
  assert.ok(buildLookupCandidates('went').includes('go'))
  assert.deepEqual(lemmatize('boxes'), ['box'])
})

test('handles Chinese phrases without conversion', () => {
  const candidates = buildLookupCandidates('学习 方法')
  assert.ok(candidates.includes('学习 方法'))
  assert.ok(candidates.includes('学习方法'))
  assert.ok(candidates.includes('学习'))
})

test('rejects over-long or multi-line selections', () => {
  assert.equal(isLookupText('word'), true)
  assert.equal(isLookupText('two words'), true)
  assert.equal(isLookupText('line\nbreak'), false)
  assert.equal(isLookupText('x'.repeat(65)), false)
  assert.equal(isLookupText('   '), false)
})
