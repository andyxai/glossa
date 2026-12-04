import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FEYNMAN_SCORE_SCHEMA,
  buildFeynmanScorePrompt,
  feynmanEvidence,
  feynmanOutputPath,
  parseFeynmanScore,
  renderFeynmanReport,
  validateFeynmanScore,
} from './rubric.ts'
import { validateSchema } from '../quiz/schema.ts'

const draft =
  '熵是系统混乱度的度量。系统越混乱，熵越大；反过来，熵减需要外部做功。比如冰箱内部变冷，是把热量排到外部。'

const validScore = {
  coverage: {
    definition: 80,
    mechanism: 70,
    boundary: 40,
    counterexample: 20,
    connection: 30,
  },
  confidence: 0.8,
  gaps: ['没有说明熵与信息量的关系'],
  quotes: [{ text: '熵是系统混乱度的度量', dimension: 'definition' }],
}

test('评分 prompt 覆盖五维并带上讲述稿', () => {
  const prompt = buildFeynmanScorePrompt({
    bookTitle: '热力学',
    conceptName: '熵',
    definition: '混乱度',
    points: ['熵增', '可逆过程'],
    draft,
    strictness: 'strict',
  })
  for (const dimension of ['definition', 'mechanism', 'boundary', 'counterexample', 'connection']) {
    assert.ok(prompt.includes(dimension))
  }
  assert.ok(prompt.includes('严格'))
  assert.ok(prompt.includes(draft))
})

test('评分 schema 与 validator 一致', () => {
  assert.deepEqual(validateSchema(validScore, FEYNMAN_SCORE_SCHEMA), [])
  const missing = { ...validScore, coverage: { definition: 80 } }
  assert.ok(validateSchema(missing, FEYNMAN_SCORE_SCHEMA).length > 0)
})

test('引用必须在讲述稿里逐字出现，否则丢弃', () => {
  const result = validateFeynmanScore(
    {
      ...validScore,
      quotes: [...validScore.quotes, { text: '这句话用户没说', dimension: 'mechanism' }],
    },
    draft,
  )
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.score.quotes.length, 1)
})

test('所有引用都找不到原话时拒绝整份评分', () => {
  const result = validateFeynmanScore(
    { ...validScore, quotes: [{ text: '不是原话', dimension: 'mechanism' }] },
    draft,
  )
  assert.equal(result.ok, false)
})

test('低置信评分只存报告，不产生掌握度证据', () => {
  const parsed = parseFeynmanScore(JSON.stringify({ ...validScore, confidence: 0.3 }), draft)
  const evidence = feynmanEvidence(parsed)
  assert.equal(evidence.confidence, 0.3)
  // 0.3 < 0.5，调用方据此跳过写证据。
})

test('平均覆盖度决定证据极性', () => {
  // 80/70/40/20/30 平均 48，落在 40–60 之间，不给正负证据。
  assert.equal(feynmanEvidence(parseFeynmanScore(JSON.stringify(validScore), draft)).polarity, 0)
  const strong = {
    ...validScore,
    coverage: { definition: 80, mechanism: 70, boundary: 70, counterexample: 60, connection: 60 },
  }
  assert.equal(feynmanEvidence(parseFeynmanScore(JSON.stringify(strong), draft)).polarity, 1)
  const weak = {
    ...validScore,
    coverage: { definition: 20, mechanism: 20, boundary: 20, counterexample: 20, connection: 20 },
  }
  assert.equal(feynmanEvidence(parseFeynmanScore(JSON.stringify(weak), draft)).polarity, -1)
})

test('输出路径按日期与概念名生成并清洗非法字符', () => {
  assert.equal(feynmanOutputPath('2026-11-06', '熵 / Entropy'), 'feynman/2026-11-06-熵-entropy.md')
  assert.throws(() => feynmanOutputPath('2026/11/06', '熵'))
})

test('报告包含原话、漏洞清单与讲述稿', () => {
  const report = renderFeynmanReport({
    bookTitle: '热力学',
    conceptName: '熵',
    definition: '混乱度',
    draft,
    score: parseFeynmanScore(JSON.stringify(validScore), draft),
    createdAt: Date.UTC(2026, 10, 6),
  })
  assert.ok(report.includes('熵是系统混乱度的度量'))
  assert.ok(report.includes('没有说明熵与信息量的关系'))
  assert.ok(report.includes('## 讲述稿'))
  assert.ok(report.includes('2026-11-06'))
})
