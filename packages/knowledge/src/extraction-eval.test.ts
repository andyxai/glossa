import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluateConceptExtraction,
  evaluateRelationExtraction,
  normalizeConceptKey,
  type GoldRelation,
} from './extraction-eval.ts'

const relation = (over: Partial<GoldRelation> & { src: string; dst: string }): GoldRelation => ({
  id: `${over.src}->${over.dst}`,
  label: '前置',
  type: '前置',
  direction: 'directed',
  ...over,
})

test('概念键忽略书名号、分隔符与全半角差异', () => {
  assert.equal(
    normalizeConceptKey('《ReAct：最经典的 Agent 循环》'),
    normalizeConceptKey('react 最经典的agent循环'),
  )
  assert.equal(normalizeConceptKey('Plan-Execute'), normalizeConceptKey('plan execute'))
  assert.equal(normalizeConceptKey('　'), '')
})

test('概念按别名命中，大小写与标点不影响', () => {
  const metrics = evaluateConceptExtraction(
    [{ name: 'ReAct', aliases: ['Reason + Act'] }, { name: '思维链' }],
    ['reason+act', '注意力机制'],
  )
  assert.equal(metrics.gold, 2)
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.recall, 0.5)
  assert.equal(metrics.precision, 0.5)
  assert.equal(metrics.f1, 0.5)
  assert.deepEqual(metrics.missed, ['思维链'])
  assert.deepEqual(metrics.extra, ['注意力机制'])
})

test('外部别名表补齐真值未写的同义名', () => {
  const metrics = evaluateConceptExtraction([{ name: '思维链' }], ['Chain of Thought'], {
    aliases: { 思维链: ['Chain of Thought'] },
  })
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.recall, 1)
  assert.deepEqual(metrics.extra, [])
})

test('真值里的别名可被预测直接命中', () => {
  const metrics = evaluateConceptExtraction(
    [{ name: '思维链', aliases: ['Chain of Thought'] }],
    ['chain-of-thought'],
  )
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.recall, 1)
})

test('重复概念预测不放大精确率分母', () => {
  const metrics = evaluateConceptExtraction([{ name: 'ReAct' }], ['ReAct', 'react', 'ReAct '])
  assert.equal(metrics.predicted, 1)
  assert.equal(metrics.precision, 1)
})

test('空概念输入不产生 NaN', () => {
  const metrics = evaluateConceptExtraction([], [])
  assert.equal(metrics.precision, 0)
  assert.equal(metrics.recall, 0)
  assert.equal(metrics.f1, 0)
  assert.equal(metrics.matched, 0)
})

test('方向正确的有向关系计入命中与类型正确', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: '概率', dst: '贝叶斯' })],
    [{ src: '概率', dst: '贝叶斯', type: '前提' }],
  )
  assert.equal(metrics.gold, 1)
  assert.equal(metrics.predicted, 1)
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.precision, 1)
  assert.equal(metrics.recall, 1)
  assert.equal(metrics.typeChecked, 1)
  assert.equal(metrics.typeCorrect, 1)
  assert.equal(metrics.typeAccuracy, 1)
  assert.equal(metrics.reversed, 0)
})

test('有向关系写反按未命中计并单列 reversed', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: '概率', dst: '贝叶斯' })],
    [{ src: '贝叶斯', dst: '概率', type: '前置' }],
  )
  assert.equal(metrics.matched, 0)
  assert.equal(metrics.recall, 0)
  assert.equal(metrics.precision, 0)
  assert.equal(metrics.reversed, 1)
  assert.equal(metrics.missed.length, 1)
  assert.equal(metrics.extra.length, 1)
})

test('对称关系两个方向都算命中', () => {
  const metrics = evaluateRelationExtraction(
    [
      relation({
        src: 'ReAct',
        dst: 'Plan-Execute',
        label: '对比',
        type: '对比',
        direction: 'symmetric',
      }),
    ],
    [{ src: 'plan execute', dst: 'react', type: '对照' }],
  )
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.reversed, 0)
  assert.equal(metrics.typeAccuracy, 1)
})

test('类型写错只扣类型准确率，不扣存在性', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: '概率', dst: '贝叶斯' })],
    [{ src: '概率', dst: '贝叶斯', type: '应用' }],
  )
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.typeChecked, 1)
  assert.equal(metrics.typeCorrect, 0)
  assert.equal(metrics.typeAccuracy, 0)
})

test('管线表达不了的真值类型不进类型分母', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: 'ReAct', dst: '异常治理', label: '风险', type: null })],
    [{ src: 'ReAct', dst: '异常治理', type: '应用' }],
  )
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.typeChecked, 0)
  assert.equal(metrics.typeAccuracy, 0)
})

test('同端点多类型预测只消费一条，其余记误报', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: '概率', dst: '贝叶斯' })],
    [
      { src: '概率', dst: '贝叶斯', type: '前置' },
      { src: '概率', dst: '贝叶斯', type: '包含' },
    ],
  )
  assert.equal(metrics.matched, 1)
  assert.equal(metrics.predicted, 2)
  assert.equal(metrics.precision, 0.5)
  assert.equal(metrics.typeCorrect, 1)
  assert.deepEqual(metrics.extra, [{ src: '概率', dst: '贝叶斯', type: '包含' }])
})

test('按原始标注分组给召回，便于定位哪类关系抽不出来', () => {
  const metrics = evaluateRelationExtraction(
    [
      relation({ src: 'a', dst: 'b', label: '前置' }),
      relation({ src: 'c', dst: 'd', label: '前置' }),
      relation({ src: 'e', dst: 'f', label: '协作', type: null, direction: 'symmetric' }),
    ],
    [{ src: 'a', dst: 'b', type: '前置' }],
  )
  assert.deepEqual(metrics.byLabel, [
    { label: '前置', gold: 2, matched: 1, recall: 0.5 },
    { label: '协作', gold: 1, matched: 0, recall: 0 },
  ])
})

test('关系端点走别名表解析', () => {
  const metrics = evaluateRelationExtraction(
    [relation({ src: 'ReAct', dst: 'Plan-Execute' })],
    [{ src: 'reason+act', dst: '计划执行', type: '前置' }],
    { aliases: { ReAct: ['Reason + Act'], 'Plan-Execute': ['计划执行'] } },
  )
  assert.equal(metrics.matched, 1)
})

test('空真值与空预测都不产生 NaN', () => {
  const metrics = evaluateRelationExtraction([], [])
  assert.equal(metrics.precision, 0)
  assert.equal(metrics.recall, 0)
  assert.equal(metrics.f1, 0)
  assert.equal(metrics.typeAccuracy, 0)
})
