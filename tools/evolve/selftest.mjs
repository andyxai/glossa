import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parseExport, readExport } from './export-reader.mjs'
import { computeMetrics } from './metrics.mjs'
import { diagnose, clusterFailures, adjacentToolPairs, buildProposals, findCandidates } from './diagnose.mjs'

const fixturePath = fileURLToPath(new URL('./fixtures/sample.jsonl', import.meta.url))

test('reader 聚合 run/event/feedback/manifest，坏行跳过', () => {
  const data = readExport(fixturePath)
  assert.equal(data.runs.length, 4)
  assert.equal(data.events.length, 12)
  assert.equal(data.feedback.length, 3)
  assert.equal(data.manifest.schema, 1)
  assert.equal(data.badLines, 0)
  const withBad = parseExport(readFileSync(fixturePath, 'utf8') + '\n{not json\n')
  assert.equal(withBad.badLines, 1)
  assert.equal(withBad.runs.length, 4)
})

test('小样本（<30）只给计数不给比率/分位', () => {
  const { runs, events, feedback } = readExport(fixturePath)
  const m = computeMetrics(runs, events, feedback)
  assert.equal(m.successRate.n, 3)
  assert.equal(m.successRate.value, null)
  assert.equal(m.toolErrorRate.n, 5)
  assert.equal(m.toolErrorRate.value, null)
  assert.equal(m.redundancyRate.n, 5)
  assert.equal(m.durationMs.value, null)
  assert.equal(m.citationRetention.n, 1)
  assert.equal(m.citationRetention.value, null)
  assert.deepEqual(m.statusCounts, { completed: 2, failed: 1, interrupted: 1 })
  assert.deepEqual(m.windowDistribution, { chapter: 1, book: 1 })
})

test('小样本计数口径正确', () => {
  const { runs, events, feedback } = readExport(fixturePath)
  const m = computeMetrics(runs, events, feedback)
  assert.equal(m.emptyRecallRate.n, 2)
  assert.equal(m.expandTriggerRate.n, 2)
  assert.equal(m.repairTriggerRate.n, 2)
  assert.equal(m.noEvidenceRate.n, 2)
  assert.equal(m.budgetHitRate.n, 4)
  assert.equal(m.downvoteRate.n, 3)
  assert.equal(m.selfHealRate.n, 2)
})

test('失败聚类与相邻工具对', () => {
  const { runs, events } = readExport(fixturePath)
  const clusters = clusterFailures(runs, events)
  assert.deepEqual(clusters, [
    { errorCode: 'INDEX', tool: 'search', count: 1 },
    { errorCode: 'TIMEOUT', tool: 'write', count: 1 },
  ])
  const pairs = adjacentToolPairs(runs, events)
  assert.ok(pairs.some((p) => p.pair === 'search -> read' && p.count === 1))
  assert.ok(pairs.some((p) => p.pair === 'search -> search' && p.count === 1))
})

// 构造 >=30 样本的大集合，验证比率/分位/阈值/去重。
function largeSet() {
  const runs = []
  const events = []
  const feedback = []
  for (let i = 0; i < 40; i += 1) {
    const id = `L${i}`
    runs.push({ id, status: 'completed', needs_recall: 0, context_chars: 1000 + i, cost_cny: 0.01, duration_ms: 1000, recall_ms: 0, recall_chars: 0 })
    events.push({ runId: id, seq: 1, type: 'tool.started', payload: { name: 'search', argsHash: `h${i}` } })
    events.push({ runId: id, seq: 2, type: 'tool.finished', payload: { name: 'search', ok: true } })
    events.push({ runId: id, seq: 3, type: 'tool.started', payload: { name: 'search', argsHash: `h${i}` } })
    events.push({ runId: id, seq: 4, type: 'tool.finished', payload: { name: 'search', ok: true } })
    if (i < 5) {
      events.push({ runId: id, seq: 5, type: 'tool.started', payload: { name: 'extra', argsHash: `x${i}` } })
      events.push({ runId: id, seq: 6, type: 'tool.finished', payload: { name: 'extra', ok: false, code: 'E' } })
    }
    feedback.push({ run_id: id, rating: i < 6 ? 'down' : 'up' })
  }
  return { runs, events, feedback }
}

test('大样本比率/分位口径（type-7 插值）', () => {
  const { runs, events, feedback } = largeSet()
  const m = computeMetrics(runs, events, feedback)
  assert.equal(m.successRate.n, 40)
  assert.equal(m.successRate.value, 1)
  assert.equal(m.toolErrorRate.n, 85)
  assert.ok(Math.abs(m.toolErrorRate.value - 5 / 85) < 1e-9)
  assert.equal(m.redundancyRate.n, 85)
  assert.ok(Math.abs(m.redundancyRate.value - 40 / 85) < 1e-9)
  assert.equal(m.selfHealRate.n, 5)
  assert.equal(m.selfHealRate.value, null)
  assert.ok(Math.abs(m.downvoteRate.value - 6 / 40) < 1e-9)
  const dur = computeMetrics(runs.map((r, i) => ({ ...r, duration_ms: i + 1 })), [], [])
  assert.ok(Math.abs(dur.durationMs.value - 20.5) < 1e-9)
  assert.ok(Math.abs(dur.durationMsP95.value - 38.05) < 1e-9)
})

test('阈值触发与配置面提案、去重', () => {
  const data = largeSet()
  const baseline = { metrics: { durationMsP95: { n: 40, value: 700 } } }
  const result = diagnose(data, baseline, '/nonexistent/DECISIONS.md')
  const metricsHit = result.candidates.map((c) => c.metric)
  assert.ok(metricsHit.includes('toolErrorRate'))
  assert.ok(metricsHit.includes('redundancyRate'))
  assert.ok(metricsHit.includes('downvoteRate'))
  assert.ok(metricsHit.includes('durationMsP95'))
  assert.ok(!metricsHit.includes('selfHealRate'))
  for (const p of result.proposals) {
    assert.ok(['系统提示规则', '工具描述', '上下文策略', '路由与超时', '工具合并/别名'].includes(p.face))
    assert.equal(p.hash.length, 16)
  }
  const first = result.proposals[0]
  const hash = createHash('sha256').update(`${first.face}|${first.hypothesis}`).digest('hex').slice(0, 16)
  assert.equal(hash, first.hash)
  const again = buildProposals(result.candidates, new Set([hash]))
  assert.ok(again.skipped.some((s) => s.hash === hash && s.reason === 'rejected-before'))
  assert.ok(!again.proposals.some((p) => p.hash === hash))
})

test('样本<30 不触发阈值告警', () => {
  const { runs, events, feedback } = readExport(fixturePath)
  const m = computeMetrics(runs, events, feedback)
  assert.deepEqual(findCandidates(m, {}), [])
})