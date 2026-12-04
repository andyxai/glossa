import test from 'node:test'
import assert from 'node:assert/strict'
import { compileSearch, findTextMatches } from './query.ts'
import { SearchQueryError } from './types.ts'

test('matches literally and ignores case by default', () => {
  assert.deepEqual(findTextMatches('Hello hello HELLO', { query: 'hello' }), [
    { start: 0, end: 5 },
    { start: 6, end: 11 },
    { start: 12, end: 17 },
  ])
})

test('matchCase restricts to exact case', () => {
  assert.deepEqual(findTextMatches('Hello hello', { query: 'hello', matchCase: true }), [
    { start: 6, end: 11 },
  ])
})

test('treats regex metacharacters as plain text in literal mode', () => {
  assert.deepEqual(findTextMatches('a.b axb', { query: 'a.b' }), [{ start: 0, end: 3 }])
})

test('matchWholeWords skips substrings inside words', () => {
  const text = 'cat concatenate cat.'
  assert.deepEqual(
    findTextMatches(text, { query: 'cat', matchWholeWords: true }).map((m) =>
      text.slice(m.start, m.end),
    ),
    ['cat', 'cat'],
  )
})

test('regex mode compiles the query as a pattern', () => {
  assert.deepEqual(findTextMatches('in 2024 and 1999', { query: '\\d{4}', regex: true }), [
    { start: 3, end: 7 },
    { start: 12, end: 16 },
  ])
})

test('regex mode respects matchCase', () => {
  assert.equal(findTextMatches('Ab ab', { query: 'ab', regex: true, matchCase: true }).length, 1)
})

test('regex zero-length matches do not loop forever', () => {
  const matches = findTextMatches('bbb', { query: 'a*', regex: true })
  assert.deepEqual(matches, [])
})

test('invalid regex reports a Chinese error', () => {
  assert.throws(
    () => compileSearch({ query: '([', regex: true }),
    (cause: unknown) => {
      assert.ok(cause instanceof SearchQueryError)
      assert.match((cause as Error).message, /正则表达式有误/)
      return true
    },
  )
})

test('proximity finds both orders within distance', () => {
  const text = 'alpha 123 beta; beta 456 alpha; alpha 123456789012345678901234567890123456789 beta'
  const matches = findTextMatches(text, {
    proximity: { a: 'alpha', b: 'beta', distance: 10 },
  }).map((m) => text.slice(m.start, m.end))
  assert.equal(matches.length, 2)
  assert.equal(matches[0], 'alpha 123 beta')
  assert.equal(matches[1], 'beta 456 alpha')
})

test('proximity requires both words', () => {
  assert.throws(
    () => compileSearch({ proximity: { a: 'alpha', b: '  ', distance: 10 } }),
    /邻近词需要填写两个词/,
  )
})

test('empty query yields no matches', () => {
  assert.deepEqual(findTextMatches('anything', { query: '' }), [])
})
