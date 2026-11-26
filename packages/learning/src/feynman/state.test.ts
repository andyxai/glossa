import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendFeynmanTurn,
  completeFeynman,
  coveredDimensions,
  createFeynmanSession,
  missingDimensions,
  pauseFeynman,
  resumeFeynman,
  startFeynman,
  updateCoverage,
  updateDraft,
} from './state.ts'

const NOW = 1_800_000_000_000

const session = () => createFeynmanSession({ id: 's1', bookId: 'b1', entityId: 'e1', now: NOW })

test('新建会话是草稿，草稿可随时保存', () => {
  const created = session()
  assert.equal(created.status, 'draft')
  const typed = updateDraft(created, '机会成本是……', NOW + 1)
  assert.equal(typed.draft, '机会成本是……')
  assert.equal(typed.status, 'draft')
})

test('暂停与恢复不丢草稿', () => {
  const active = startFeynman(session(), NOW + 1)
  const typed = updateDraft(active, '已经写了一半', NOW + 2)
  const paused = pauseFeynman(typed, NOW + 3)
  assert.equal(paused.draft, '已经写了一半')
  assert.equal(paused.status, 'paused')
  const resumed = resumeFeynman(paused, NOW + 4)
  assert.equal(resumed.draft, '已经写了一半')
  assert.equal(resumed.status, 'active')
})

test('非法状态迁移被拒绝', () => {
  assert.throws(() => pauseFeynman(session(), NOW + 1), /不能从 draft/)
  assert.throws(() => resumeFeynman(session(), NOW + 1), /不能从 draft/)
})

test('只有 active 会话可以追加轮次', () => {
  assert.throws(
    () =>
      appendFeynmanTurn(session(), {
        id: 't1',
        role: 'user',
        content: 'x',
        createdAt: NOW + 1,
      }),
    /active/,
  )
  const active = startFeynman(session(), NOW + 1)
  const next = appendFeynmanTurn(active, {
    id: 't1',
    role: 'assistant',
    content: '你能举个例子吗？',
    dimension: 'counterexample',
    createdAt: NOW + 2,
  })
  assert.equal(next.turns.length, 1)
})

test('覆盖度按五维更新，越界被拒绝', () => {
  const active = startFeynman(session(), NOW + 1)
  const updated = updateCoverage(active, { definition: 80, mechanism: 40 }, NOW + 2)
  assert.equal(updated.coverage.definition, 80)
  assert.deepEqual(coveredDimensions(updated), ['definition'])
  assert.deepEqual(missingDimensions(updated), [
    'mechanism',
    'boundary',
    'counterexample',
    'connection',
  ])
  assert.throws(() => updateCoverage(active, { definition: 101 }, NOW + 2), /0\.\.100/)
})

test('空讲述不能完成评分；完成后不能再改', () => {
  const active = startFeynman(session(), NOW + 1)
  assert.throws(() => completeFeynman(active, NOW + 2), /空讲述/)
  const typed = updateDraft(active, '讲清楚了', NOW + 2)
  const done = completeFeynman(typed, NOW + 3)
  assert.equal(done.status, 'completed')
  assert.equal(done.completedAt, NOW + 3)
  assert.throws(() => updateDraft(done, '再改', NOW + 4), /已完成/)
  assert.throws(() => completeFeynman(done, NOW + 4), /不能从 completed/)
})
