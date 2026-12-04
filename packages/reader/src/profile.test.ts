import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  TEXT_SAMPLE_MIN_CHARS,
  classifyTextSamples,
  nonWhitespaceLength,
  samplePageIndexes,
} from './profile.ts'

test('samples first, second, middle and last pages without repeats', () => {
  assert.deepEqual(samplePageIndexes(10), [0, 1, 5, 9])
  assert.deepEqual(samplePageIndexes(3), [0, 1, 2])
  assert.deepEqual(samplePageIndexes(1), [0])
})

test('returns no samples for empty or invalid totals', () => {
  assert.deepEqual(samplePageIndexes(0), [])
  assert.deepEqual(samplePageIndexes(-3), [])
  assert.deepEqual(samplePageIndexes(Number.NaN), [])
})

test('classifies text availability from sample character counts', () => {
  const cases: { name: string; counts: number[]; expected: string }[] = [
    { name: 'all pages readable', counts: [120, 80, 300, 40], expected: 'full' },
    { name: 'some pages empty', counts: [120, 0, 300, 0], expected: 'partial' },
    { name: 'no pages readable', counts: [0, 4, 0, 0], expected: 'none' },
    { name: 'no samples', counts: [], expected: 'none' },
  ]
  for (const { name, counts, expected } of cases) {
    assert.equal(classifyTextSamples(counts), expected, name)
  }
})

test('threshold is inclusive and configurable', () => {
  assert.equal(classifyTextSamples([TEXT_SAMPLE_MIN_CHARS]), 'full')
  assert.equal(classifyTextSamples([TEXT_SAMPLE_MIN_CHARS - 1]), 'none')
  assert.equal(classifyTextSamples([5], 5), 'full')
})

test('counts non-whitespace characters only', () => {
  assert.equal(nonWhitespaceLength(' 中 文\n\ttext '), 6)
})
