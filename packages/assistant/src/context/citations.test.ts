import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CITATION_OVERLAP_THRESHOLD,
  numberPassages,
  overlapScore,
  verifyCitations,
} from './citations.ts'

const passage = (id: string, text: string) => ({ id, text })

test('片段按进入顺序编号为 S1…Sn，重复 id 只留一份', () => {
  const passages = numberPassages([
    passage('a', '海马体负责记忆巩固。'),
    passage('b', '睡眠有助于记忆巩固。'),
    { ...passage('a', '海马体负责记忆巩固。') },
    passage('c', '  '),
  ])
  assert.deepEqual(
    passages.map((item) => [item.label, item.id]),
    [
      ['S1', 'a'],
      ['S2', 'b'],
    ],
  )
})

test('重叠分：同义改写高于阈值，无关句子低于阈值', () => {
  const source = '海马体在记忆形成中负责把短期记忆转化为长期记忆。'
  assert.ok(
    overlapScore('海马体负责把短期记忆转化为长期记忆 [S1]。', source) > CITATION_OVERLAP_THRESHOLD,
  )
  assert.ok(overlapScore('线粒体是细胞的能量工厂 [S1]。', source) < CITATION_OVERLAP_THRESHOLD)
})

test('有效引用：编号存在且重叠足够', () => {
  const passages = numberPassages([
    passage('a', '海马体在记忆形成中负责把短期记忆转化为长期记忆。'),
    passage('b', '睡眠不足会削弱记忆巩固。'),
  ])
  const report = verifyCitations(
    '海马体负责把短期记忆转化为长期记忆 [S1]。睡眠不足会削弱这一过程 [S2]。',
    passages,
  )
  assert.equal(report.verdict, 'ok')
  assert.deepEqual(
    report.citations.map((citation) => citation.label),
    ['S1', 'S2'],
  )
  assert.deepEqual(report.invalidLabels, [])
  assert.deepEqual(report.unsupported, [])
  assert.deepEqual(report.uncited, [])
})

test('编号不存在：标为 unsupported，不伪造引用', () => {
  const passages = numberPassages([passage('a', '海马体负责记忆巩固。')])
  const report = verifyCitations('海马体负责记忆巩固 [S9]。', passages)
  assert.equal(report.verdict, 'unsupported')
  assert.deepEqual(report.citations, [])
  assert.deepEqual(report.invalidLabels, ['S9'])
})

test('编号存在但内容无关：不产生引用，标 unsupported', () => {
  const passages = numberPassages([passage('a', '海马体负责记忆巩固。')])
  const report = verifyCitations('线粒体是细胞的能量工厂 [S1]。', passages)
  assert.equal(report.verdict, 'unsupported')
  assert.deepEqual(report.citations, [])
  assert.equal(report.unsupported.length, 1)
  assert.deepEqual(report.unsupported[0]?.labels, ['S1'])
})

test('有实质内容未标注：verdict=partial，并列出未标句', () => {
  const passages = numberPassages([passage('a', '海马体负责记忆巩固。')])
  const report = verifyCitations('海马体负责记忆巩固 [S1]。另外，复习间隔也很重要。', passages)
  assert.equal(report.verdict, 'partial')
  assert.equal(report.citations.length, 1)
  assert.deepEqual(report.uncited, ['另外，复习间隔也很重要。'])
})

test('没有片段时出现编号：全部视为无效引用', () => {
  const report = verifyCitations('海马体负责记忆巩固 [S1]。', [])
  assert.equal(report.verdict, 'unsupported')
  assert.deepEqual(report.invalidLabels, ['S1'])
  assert.deepEqual(report.citations, [])
})

test('短句不当作事实性陈述', () => {
  const passages = numberPassages([passage('a', '海马体负责记忆巩固。')])
  const report = verifyCitations('好的。', passages)
  assert.equal(report.verdict, 'ok')
  assert.deepEqual(report.uncited, [])
})

test('标注写在句末标点之后仍算作该句的引用', () => {
  const passages = numberPassages([
    passage('a', '海马体在记忆形成中负责把短期记忆转化为长期记忆。'),
  ])
  const report = verifyCitations(
    '> "海马体在记忆形成中负责把短期记忆转化为长期记忆。" [S1]\n\n以上是原文。',
    passages,
  )
  assert.deepEqual(
    report.citations.map((citation) => citation.label),
    ['S1'],
  )
  assert.deepEqual(report.invalidLabels, [])
  assert.deepEqual(report.unsupported, [])
})

test('高重叠但否定相反：判 unsupported，不产生引用', () => {
  const passages = numberPassages([passage('a', '间隔复习能够提高长期记忆。')])
  const report = verifyCitations('间隔复习不能提高长期记忆。[S1]', passages)
  assert.equal(report.verdict, 'unsupported')
  assert.equal(report.support, 'unsupported')
  assert.equal(report.unsupported[0]?.reason, 'negation')
  assert.deepEqual(report.citations, [])
})

test('数字被篡改：句子数字在片段中找不到时判 number', () => {
  const passages = numberPassages([passage('a', '间隔复习能提高 20% 的长期记忆。')])
  const report = verifyCitations('间隔复习能提高 30% 的长期记忆。[S1]', passages)
  assert.equal(report.verdict, 'unsupported')
  assert.equal(report.unsupported[0]?.reason, 'number')
  assert.deepEqual(report.citations, [])

  const consistent = verifyCitations('间隔复习能提高 20% 的长期记忆。[S1]', passages)
  assert.equal(consistent.verdict, 'ok')
  assert.deepEqual(consistent.unsupported, [])
})

test('双方都含否定词时不误判为矛盾', () => {
  const passages = numberPassages([passage('a', '睡眠不足会削弱记忆巩固。')])
  const report = verifyCitations('睡眠不足会削弱记忆巩固 [S1]。', passages)
  assert.equal(report.verdict, 'ok')
  assert.equal(report.support, 'checked-consistent')
  assert.deepEqual(report.unsupported, [])
})

test('“非常”“无论”不当作否定表述', () => {
  const passages = numberPassages([passage('a', '睡眠对记忆巩固非常重要。')])
  const report = verifyCitations('睡眠对记忆巩固非常重要 [S1]。', passages)
  assert.equal(report.verdict, 'ok')
  assert.equal(report.unsupported.length, 0)
})

test('来源可解析性与陈述支持状态分开表达', () => {
  const passages = numberPassages([passage('a', '海马体负责记忆巩固。')])
  const resolved = verifyCitations('海马体负责记忆巩固 [S1]。', passages)
  assert.equal(resolved.sourceStatus, 'resolved')
  assert.equal(resolved.support, 'checked-consistent')
  const partial = verifyCitations('海马体负责记忆巩固 [S1]。杏仁核参与情绪加工 [S9]。', passages)
  assert.equal(partial.sourceStatus, 'partial')
  assert.equal(partial.support, 'unsupported')
  const missing = verifyCitations('海马体负责记忆巩固 [S9]。', passages)
  assert.equal(missing.sourceStatus, 'missing')
  assert.equal(missing.support, 'unsupported')
})

test('直接写片段 cfi 也算引用；cfi 对不上片段则算无依据', () => {
  const cfi = 'epubcfi(/6/16!/4/2[工具]/14/1:75)'
  const passages = numberPassages([
    { id: 'a', text: '当 Agent 频繁选错工具时，应优先检查工具描述而不是怀疑模型能力。', cfi },
  ])
  const cited = verifyCitations(
    `> "当 Agent 频繁选错工具时，应优先检查工具描述而不是怀疑模型能力。"\n（cfi: ${cfi}）`,
    passages,
  )
  assert.deepEqual(
    cited.citations.map((citation) => citation.cfi),
    [cfi],
  )
  assert.deepEqual(cited.unsupported, [])

  const unknown = verifyCitations(
    '海马体负责把短期记忆转化为长期记忆。\n（cfi: epubcfi(/6/99!/4/2:1)）',
    passages,
  )
  assert.equal(unknown.citations.length, 0)
  assert.equal(unknown.unsupported.length, 1)
})

test('multilingual negations cannot pass through a matching citation', () => {
  const cases = [
    ['The process reduces energy use.', "The process doesn't reduce energy use. [S1]"],
    ['El proceso reduce el consumo.', 'El proceso no reduce el consumo. [S1]'],
    ['O processo reduz o consumo.', 'O processo não reduz o consumo. [S1]'],
    ['この工程はエネルギーを削減します。', 'この工程はエネルギーを削減しません。[S1]'],
    ['이 공정은 에너지 사용을 줄인다.', '이 공정은 에너지 사용을 줄이지 않는다. [S1]'],
    ['تقلل العملية استهلاك الطاقة.', 'لا تقلل العملية استهلاك الطاقة. [S1]'],
  ]
  for (const [source, answer] of cases) {
    const passages = numberPassages([passage('a', source)])
    const report = verifyCitations(answer, passages)
    assert.equal(report.sourceStatus, 'resolved', answer)
    assert.equal(report.support, 'unsupported', answer)
    assert.equal(report.unsupported[0]?.reason, 'negation', answer)
    assert.deepEqual(report.citations, [], answer)
  }
})

test('sentence boundaries keep suffix citations with the correct claim', () => {
  const passages = numberPassages([passage('a', 'Dr. Rivera recorded 2.5 kWh.')])
  const report = verifyCitations(
    'Dr. Rivera recorded 2.5 kWh. [S1] The experiment was repeated.',
    passages,
  )
  assert.equal(report.verdict, 'partial')
  assert.deepEqual(report.uncited, ['The experiment was repeated.'])
  assert.equal(report.citations[0]?.label, 'S1')
  const misplaced = verifyCitations(
    'Dr. Rivera recorded 2.5 kWh. The experiment was repeated. [S1]',
    passages,
  )
  assert.deepEqual(misplaced.uncited, ['Dr. Rivera recorded 2.5 kWh.'])
  assert.equal(misplaced.verdict, 'unsupported')

  const arabic = numberPassages([passage('ar', 'بلغ الانخفاض ٢٫٥٪ في التجربة.')])
  assert.equal(
    verifyCitations('بلغ الانخفاض 2.5% في التجربة [S1]؟ ثم تغيرت الطريقة.', arabic).verdict,
    'partial',
  )
  assert.equal(
    verifyCitations('بلغ الانخفاض ٣٫٥٪ في التجربة [S1].', arabic).unsupported[0]?.reason,
    'number',
  )
})
