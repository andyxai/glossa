import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluateRetrievalCase, summarizeRetrievalEval } from './eval.ts'

test('检索评测按 top-k 计算 precision/recall/MRR', () => {
  const metrics = evaluateRetrievalCase(
    { id: 'c1', query: 'q', relevantIds: ['a', 'b'] },
    ['x', 'a', 'b', 'y'],
    3,
  )
  assert.equal(metrics.hits, 2)
  assert.equal(metrics.precisionAtK, 2 / 3)
  assert.equal(metrics.recallAtK, 1)
  assert.equal(metrics.mrr, 0.5)
})

test('空结果与空相关集退化为 0，汇总取均值', () => {
  const empty = evaluateRetrievalCase({ id: 'c0', query: 'q', relevantIds: [] }, [], 5)
  assert.equal(empty.precisionAtK, 0)
  assert.equal(empty.recallAtK, 0)
  assert.equal(empty.mrr, 0)
  const summary = summarizeRetrievalEval([
    empty,
    evaluateRetrievalCase({ id: 'c1', query: 'q', relevantIds: ['a'] }, ['a'], 5),
  ])
  assert.equal(summary.cases, 2)
  assert.equal(summary.meanMrr, 0.5)
  assert.equal(summary.meanRecallAtK, 0.5)
})
