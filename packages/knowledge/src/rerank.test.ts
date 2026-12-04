import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderByScores } from './rerank.ts'

const hits = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

test('按分数降序重排，同分保持原序', () => {
  assert.deepEqual(
    orderByScores(hits, [0.2, 0.9, 0.9]).map((hit) => hit.id),
    ['b', 'c', 'a'],
  )
})

test('分数数量与候选不符时原序返回，不猜缺失分数', () => {
  assert.deepEqual(
    orderByScores(hits, [0.9]).map((hit) => hit.id),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(orderByScores([], []), [])
})

test('非有限分数（NaN/Infinity）视为无效并排到最后', () => {
  assert.deepEqual(
    orderByScores(hits, [Number.NaN, 0.4, Number.POSITIVE_INFINITY]).map((hit) => hit.id),
    ['b', 'a', 'c'],
  )
})
