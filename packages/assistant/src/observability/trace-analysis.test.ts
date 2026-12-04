import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  buildProposals,
  clusterFailures,
  computeTraceMetrics,
  diagnoseTrace,
  findCandidates,
  parseTraceExport,
  rejectedHashes,
} from './trace-analysis.ts'

const fixturePath = fileURLToPath(
  new URL('../../../../tools/evolve/fixtures/sample.jsonl', import.meta.url),
)

const readFixture = () => parseTraceExport(readFileSync(fixturePath, 'utf8'))

test('parseTraceExport：信封 type 归一化，坏行计数', () => {
  const data = readFixture()
  assert.equal(data.runs.length, 4)
  assert.equal(data.events.length, 12)
  assert.equal(data.feedback.length, 3)
  assert.equal(data.manifest?.schema, 1)
  assert.equal(data.badLines, 0)
  assert.equal(data.events[0]?.type, 'tool.started')

  const withBad = parseTraceExport(`${readFileSync(fixturePath, 'utf8')}\n{not json\n`)
  assert.equal(withBad.badLines, 1)
  assert.equal(withBad.runs.length, 4)
})

test('小样本只给计数，差评原因单独聚合', () => {
  const { runs, events, feedback } = readFixture()
  const metrics = computeTraceMetrics(runs, events, feedback)
  assert.equal(metrics.successRate.n, 3)
  assert.equal(metrics.successRate.value, null)
  assert.equal(metrics.toolErrorRate.n, 5)
  assert.equal(metrics.toolErrorRate.value, null)
  assert.equal(metrics.downvoteRate.n, 3)
  assert.deepEqual(metrics.downvoteReasons, { unspecified: 2 })
  assert.equal(metrics.downvoteNotes, 0)
  assert.deepEqual(metrics.windowDistribution, { chapter: 1, book: 1 })
})

test('失败聚类与相邻工具对', () => {
  const { runs, events } = readFixture()
  assert.deepEqual(clusterFailures(runs, events), [
    { errorCode: 'INDEX', tool: 'search', count: 1 },
    { errorCode: 'TIMEOUT', tool: 'write', count: 1 },
  ])
  const pairs = diagnoseTrace({ runs, events, feedback: [] }, null).adjacentPairs
  assert.ok(pairs.some((item) => item.pair === 'search -> read' && item.count === 1))
})

test('30 样本以上触发阈值，提案哈希可去重', () => {
  const runs = []
  const events = []
  const feedback = []
  for (let i = 0; i < 40; i += 1) {
    const id = `L${i}`
    runs.push({
      id,
      status: 'completed',
      needs_recall: 0,
      context_chars: 1000 + i,
      cost_cny: 0.01,
      duration_ms: 1000,
      recall_ms: 0,
      recall_chars: 0,
    })
    events.push({
      runId: id,
      seq: 1,
      type: 'tool.started',
      payload: { name: 'search', argsHash: `h${i}` },
    })
    events.push({ runId: id, seq: 2, type: 'tool.finished', payload: { name: 'search', ok: true } })
    events.push({
      runId: id,
      seq: 3,
      type: 'tool.started',
      payload: { name: 'search', argsHash: `h${i}` },
    })
    events.push({ runId: id, seq: 4, type: 'tool.finished', payload: { name: 'search', ok: true } })
    if (i < 5) {
      events.push({
        runId: id,
        seq: 5,
        type: 'tool.started',
        payload: { name: 'extra', argsHash: `x${i}` },
      })
      events.push({
        runId: id,
        seq: 6,
        type: 'tool.finished',
        payload: { name: 'extra', ok: false, code: 'E' },
      })
    }
    feedback.push({ run_id: id, rating: i < 6 ? 'down' : 'up', reason: i < 6 ? 'too_slow' : null })
  }
  const result = diagnoseTrace(
    { runs, events, feedback },
    { metrics: { durationMsP95: { n: 40, value: 700 } } },
  )
  const hit = result.candidates.map((item) => item.metric)
  assert.ok(hit.includes('toolErrorRate'))
  assert.ok(hit.includes('redundancyRate'))
  assert.ok(hit.includes('downvoteRate'))
  assert.ok(hit.includes('durationMsP95'))
  assert.deepEqual(result.metrics.downvoteReasons, { too_slow: 6 })
  assert.equal(result.proposals.length > 0, true)
  const first = result.proposals[0]
  assert.equal(first.hash.length, 16)
  const again = buildProposals(result.candidates, new Set([first.hash]))
  assert.ok(
    again.skipped.some((item) => item.hash === first.hash && item.reason === 'rejected-before'),
  )
  assert.ok(!again.proposals.some((item) => item.hash === first.hash))
})

test('样本 <30 不触发阈值告警', () => {
  const { runs, events, feedback } = readFixture()
  assert.deepEqual(findCandidates(computeTraceMetrics(runs, events, feedback), {}), [])
})

test('rejectedHashes 只提取 16 位哈希', () => {
  const hashes = rejectedHashes('abc 0123456789abcdef deadline 2026-11-17')
  assert.deepEqual([...hashes], ['0123456789abcdef'])
})
