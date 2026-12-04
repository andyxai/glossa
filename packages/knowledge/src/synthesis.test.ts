import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SYNTHESIS_DEGRADED_MARKER,
  TOPIC_SECTIONS,
  degradeToEvidenceList,
  renderTopicPage,
  validateClaims,
  type EvidenceItem,
  type SynthesisClaim,
} from './synthesis.ts'

const evidence: EvidenceItem[] = [
  {
    id: 'concept:泛化|b1|3',
    entityId: 'concept:泛化',
    bookId: 'b1',
    chapterIndex: 3,
    text: '作者把泛化定义为模型在未见数据上的表现。',
  },
  {
    id: 'concept:泛化|b2|1',
    entityId: 'concept:泛化',
    bookId: 'b2',
    chapterIndex: 1,
    text: '跨书都强调泛化与过拟合的对比，错误率下降 30%。',
  },
  {
    id: 'concept:过拟合|b1|4',
    entityId: 'concept:过拟合',
    bookId: 'b1',
    chapterIndex: 4,
    text: '过拟合指训练误差低而测试误差高。',
  },
]

const index = new Map(evidence.map((item) => [item.id as string, item]))

const claims: SynthesisClaim[] = [
  {
    text: '两书都把泛化视为未见数据上的表现。',
    evidence: ['concept:泛化|b1|3'],
  },
  {
    section: '共识',
    text: '两书都强调泛化与过拟合的对比。',
    evidence: ['concept:泛化|b2|1', 'concept:过拟合|b1|4'],
  },
  {
    heading: '## 机制与因果',
    text: '过拟合表现为训练误差低而测试误差高。',
    evidence: ['concept:过拟合|b1|4'],
  },
  {
    section: '开放问题',
    text: '小样本下这一结论是否仍成立？',
    evidence: ['concept:泛化|b2|1'],
  },
]

test('合法论断全部通过，页面引用率 100% 且每条带证据', () => {
  const result = validateClaims(claims, index)
  assert.equal(result.total, 4)
  assert.equal(result.dropped.length, 0)
  assert.equal(result.acceptedCount, 4)
  assert.equal(result.citationRate, 1)

  const page = renderTopicPage({ slug: 'fan-hua', title: '泛化' }, result.accepted)
  assert.ok(page.startsWith('# 泛化'))
  for (const claim of result.accepted) {
    assert.ok(page.includes(`${claim.text}（证据：`), `论断缺少引用：${claim.text}`)
  }
  const citedLines = page
    .split('\n')
    .filter((line) => line.startsWith('- ') && line.includes('（证据：'))
  assert.equal(citedLines.length, 4)
  assert.ok(citedLines.every((line) => line.endsWith('）')))
})

test('伪造证据整条论断被丢弃并保留原因', () => {
  const result = validateClaims(
    [
      { text: '这条来自书外的说法。', evidence: ['concept:泛化|b9|99'] },
      { text: '没有引用。', evidence: [] },
      { text: '   ', evidence: ['concept:泛化|b1|3'] },
    ],
    index,
  )
  assert.equal(result.acceptedCount, 0)
  assert.equal(result.droppedCount, 3)
  assert.equal(result.dropRate, 1)
  assert.deepEqual(
    result.dropped.map((item) => item.droppedReason),
    ['unknown_evidence', 'missing_evidence', 'empty_text'],
  )
  assert.equal(result.droppedReasonCounts.unknown_evidence, 1)
  assert.equal(result.droppedReasonCounts.missing_evidence, 1)
  assert.equal(result.droppedReasonCounts.empty_text, 1)
})

test('无来源数字被丢弃，有来源的数字保留', () => {
  const result = validateClaims(
    [
      {
        text: '错误率下降 42%。',
        evidence: ['concept:泛化|b1|3'],
      },
      {
        text: '错误率下降 30%。',
        evidence: ['concept:泛化|b2|1'],
      },
      {
        text: '2024 年的实验支持这一结论。',
        evidence: ['concept:泛化|b2|1'],
      },
    ],
    index,
  )
  assert.equal(result.acceptedCount, 1)
  assert.equal(result.accepted[0].text, '错误率下降 30%。')
  assert.equal(result.droppedCount, 2)
  assert.ok(result.dropped.every((item) => item.droppedReason === 'number_without_source'))
  assert.equal(result.droppedReasonCounts.number_without_source, 2)
  assert.ok(result.dropped[0].detail?.includes('42%'))
})

test('证据缺失超过 30% 时降级并标记 synthesis_degraded', () => {
  const page = degradeToEvidenceList({ slug: 'fan-hua', title: '泛化' }, [
    evidence[0],
    evidence[1],
    { id: 'concept:泛化|b3|2', missing: true },
  ])
  assert.equal(page.degraded, true)
  assert.equal(page.missingCount, 1)
  assert.equal(page.presentCount, 2)
  assert.equal(page.totalCount, 3)
  assert.ok(page.missingRatio > 0.3)
  assert.equal(page.degradedMarker, SYNTHESIS_DEGRADED_MARKER)
  assert.ok(page.markdown.includes('synthesis_degraded: true'))
  assert.ok(page.markdown.includes('降级为证据清单'))
  assert.ok(page.markdown.includes(evidence[0].text as string))
  assert.ok(!page.markdown.includes('b3|2`'))
})

test('证据缺失不超过 30% 时不标记降级', () => {
  const page = degradeToEvidenceList({ slug: 'fan-hua', title: '泛化' }, [
    ...evidence,
    { id: 'concept:泛化|b4|1', missing: true },
  ])
  assert.equal(page.degraded, false)
  assert.equal(page.missingRatio, 0.25)
  assert.equal(page.degradedMarker, null)
  assert.ok(!page.markdown.includes('synthesis_degraded'))
  assert.ok(page.markdown.includes('## 证据清单'))
})

test('页面包含 §8.3 全部节标题，空节按边界话术降级', () => {
  const page = renderTopicPage({ slug: 'fan-hua', title: '泛化' }, [])
  for (const section of TOPIC_SECTIONS) {
    assert.ok(page.includes(`## ${section}`), `缺少节：${section}`)
  }
  const positions = TOPIC_SECTIONS.map((section) => page.indexOf(`## ${section}`))
  assert.deepEqual(
    positions,
    [...positions].sort((left, right) => left - right),
  )
  assert.ok(page.includes('本书内成立、跨书证据不足。'))
  assert.ok(page.includes('证据不足，暂不给出跨书结论。'))
})

test('渲染时丢弃无证据或空文本的论断，保持引用完整', () => {
  const page = renderTopicPage({ slug: 'fan-hua', title: '泛化' }, [
    { text: '没有证据的论断。', evidence: [] },
    { text: '   ', evidence: ['concept:泛化|b1|3'] },
    { text: '有效论断。', evidence: ['concept:泛化|b1|3'] },
  ])
  assert.ok(!page.includes('没有证据的论断'))
  assert.ok(!page.includes('有效论断。\n- 有效论断'))
  assert.ok(page.includes('有效论断。（证据：concept:泛化|b1|3）'))
})
