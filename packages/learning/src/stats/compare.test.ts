import assert from 'node:assert/strict'
import test from 'node:test'
import { compareFeynmanRuns, snapshotFromReportStats } from './compare.ts'

const run = (
  coverage: Record<string, number>,
  gaps: string[],
  createdAt: number,
): Parameters<typeof compareFeynmanRuns>[0] => ({
  coverage: {
    definition: 0,
    mechanism: 0,
    boundary: 0,
    counterexample: 0,
    connection: 0,
    ...coverage,
  },
  gaps,
  createdAt,
})

test('marks dimensions that gained at least 10 points and resolves old gaps', () => {
  const comparison = compareFeynmanRuns(
    run({ definition: 60, mechanism: 40 }, ['没有说清适用边界'], 1),
    run({ definition: 75, mechanism: 45 }, [], 2),
  )
  assert.deepEqual(
    comparison.improved.map((row) => row.dimension),
    ['definition'],
  )
  assert.equal(comparison.improved[0].delta, 15)
  assert.deepEqual(comparison.resolvedGaps, ['没有说清适用边界'])
  assert.deepEqual(comparison.newGaps, [])
  assert.equal(comparison.headline, '上次漏了「没有说清适用边界」，这次说清了「定义」')
})

test('ignores deltas below the threshold and reports new gaps', () => {
  const comparison = compareFeynmanRuns(
    run({ mechanism: 50 }, [], 1),
    run({ mechanism: 55 }, ['缺少反例'], 2),
  )
  assert.equal(comparison.improved.length, 0)
  assert.equal(comparison.regressed.length, 0)
  assert.deepEqual(comparison.newGaps, ['缺少反例'])
  assert.equal(comparison.headline, '这次多了一个漏洞「缺少反例」')
})

test('reports regressions honestly', () => {
  const comparison = compareFeynmanRuns(run({ boundary: 80 }, [], 1), run({ boundary: 60 }, [], 2))
  assert.deepEqual(
    comparison.regressed.map((row) => row.dimension),
    ['boundary'],
  )
  assert.equal(comparison.headline, '这次「边界」比上次弱了')
})

test('says no obvious change when nothing crosses the threshold', () => {
  const comparison = compareFeynmanRuns(
    run({ definition: 70 }, [], 1),
    run({ definition: 72 }, [], 2),
  )
  assert.equal(comparison.headline, '和上次相比没有明显变化')
})

test('restores snapshots from saved report stats and tolerates old reports', () => {
  const snapshot = snapshotFromReportStats({
    coverage: { definition: 88, mechanism: 'bad', boundary: 200 },
    gaps: ['遗漏定义', 42, '  '],
    createdAt: 99,
  })
  assert.equal(snapshot.coverage.definition, 88)
  assert.equal(snapshot.coverage.mechanism, 0)
  assert.equal(snapshot.coverage.boundary, 100)
  assert.deepEqual(snapshot.gaps, ['遗漏定义'])
  assert.equal(snapshot.createdAt, 99)

  const empty = snapshotFromReportStats({})
  assert.equal(empty.createdAt, 0)
  assert.deepEqual(empty.gaps, [])
  assert.equal(empty.coverage.counterexample, 0)
})
