/**
 * LQ-0 夹具：10 道错题，逐题标注预期错因与变式形式。
 * 合成概念与题干，不引用任何书正文；供 LQ-4 变式与 LQ-6 错因回归使用。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ATTRIBUTIONS,
  answerIsWrong,
  attributionAllowed,
  type Attribution,
} from '../attribution.ts'
import {
  QUESTION_FORMS,
  validateGeneratedQuestions,
  type GeneratedQuestion,
  type QuestionForm,
} from './contracts.ts'

interface WrongFixture {
  id: string
  entity: string
  stem: string
  options: [string, string, string, string]
  answerIndex: 0 | 1 | 2 | 3
  chosenIndex: 0 | 1 | 2 | 3
  expectedAttribution: Attribution
  expectedForm: QuestionForm
  note: string
}

export const WRONG_FIXTURES: readonly WrongFixture[] = [
  {
    id: 'w01',
    entity: '机会成本',
    stem: '把「机会成本」与「沉没成本」混为一谈，主要属于哪种错因？',
    options: ['概念混淆', '细节遗忘', '审题偏差', '猜的'],
    answerIndex: 0,
    chosenIndex: 1,
    expectedAttribution: 'concept_confusion',
    expectedForm: 'comparison',
    note: '两个成本概念的定义边界没分清。',
  },
  {
    id: 'w02',
    entity: '机会成本',
    stem: '选择时放弃的最高价值选项称为什么？',
    options: ['边际成本', '机会成本', '固定成本', '沉没成本'],
    answerIndex: 1,
    chosenIndex: 3,
    expectedAttribution: 'concept_confusion',
    expectedForm: 'definition',
    note: '把机会成本套成了沉没成本。',
  },
  {
    id: 'w03',
    entity: '边际效用递减',
    stem: '边际效用递减成立的前提是什么？',
    options: ['偏好不变且连续消费', '收入持续增加', '商品价格下降', '存在替代品'],
    answerIndex: 0,
    chosenIndex: 2,
    expectedAttribution: 'detail_forgotten',
    expectedForm: 'mechanism',
    note: '只记得「越吃越不香」，忘了前提条件。',
  },
  {
    id: 'w04',
    entity: '边际效用递减',
    stem: '连续消费同一商品时，每单位新增满足感通常如何变化？',
    options: ['递增', '不变', '递减', '先降后升'],
    answerIndex: 2,
    chosenIndex: 0,
    expectedAttribution: 'detail_forgotten',
    expectedForm: 'application',
    note: '方向记反了。',
  },
  {
    id: 'w05',
    entity: '需求价格弹性',
    stem: '题干问的是「缺乏弹性」时降价对总收入的影响，正确判断是？',
    options: ['收入增加', '收入减少', '收入不变', '无法判断'],
    answerIndex: 1,
    chosenIndex: 0,
    expectedAttribution: 'misread',
    expectedForm: 'application',
    note: '把「缺乏弹性」读成了「富有弹性」。',
  },
  {
    id: 'w06',
    entity: '需求价格弹性',
    stem: '需求价格弹性大于 1 时，降价会怎样影响总收入？',
    options: ['增加', '减少', '不变', '先增后减'],
    answerIndex: 0,
    chosenIndex: 3,
    expectedAttribution: 'misread',
    expectedForm: 'counterexample',
    note: '把弹性大于 1 与小于 1 的条件看反。',
  },
  {
    id: 'w07',
    entity: '比较优势',
    stem: '两国应各自专业化生产什么？',
    options: ['绝对成本更低的产品', '机会成本更低的产品', '价格更高的产品', '产量更大的产品'],
    answerIndex: 1,
    chosenIndex: 2,
    expectedAttribution: 'guessed',
    expectedForm: 'comparison',
    note: '没把握，凭印象选的。',
  },
  {
    id: 'w08',
    entity: '比较优势',
    stem: '比较优势与绝对优势的关键差别是什么？',
    options: ['是否考虑机会成本', '是否考虑汇率', '是否考虑运输成本', '是否考虑关税'],
    answerIndex: 0,
    chosenIndex: 3,
    expectedAttribution: 'guessed',
    expectedForm: 'definition',
    note: '直接用常识猜的。',
  },
  {
    id: 'w09',
    entity: '外部性',
    stem: '负外部性导致市场产量相对社会最优如何偏离？',
    options: ['偏高', '偏低', '相等', '不确定'],
    answerIndex: 0,
    chosenIndex: 2,
    expectedAttribution: 'unclear',
    expectedForm: 'mechanism',
    note: '知道有偏离，但说不清方向。',
  },
  {
    id: 'w10',
    entity: '外部性',
    stem: '对负外部性征税的直观作用是什么？',
    options: ['提高私人成本至接近社会成本', '降低社会成本', '增加消费者剩余', '消除信息不对称'],
    answerIndex: 0,
    chosenIndex: 1,
    expectedAttribution: 'unclear',
    expectedForm: 'counterexample',
    note: '记不清税到底作用在哪一侧。',
  },
]

const validCfis = new Set(['epubcfi(/6/4!/4/2/1:0)'])

const asQuestion = (fixture: WrongFixture): GeneratedQuestion => ({
  type: 'single_choice',
  stem: fixture.stem,
  options: [...fixture.options],
  answerIndex: fixture.answerIndex,
  explanation: fixture.note,
  sourceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
  form: fixture.expectedForm,
})

test('错题夹具为 10 条，标注完整且确为错答', () => {
  assert.equal(WRONG_FIXTURES.length, 10)
  for (const fixture of WRONG_FIXTURES) {
    assert.notEqual(fixture.chosenIndex, fixture.answerIndex, fixture.id)
    assert.equal(answerIsWrong({ correct: false }), true, fixture.id)
    assert.ok(fixture.note.trim().length > 0, fixture.id)
  }
})

test('错题夹具覆盖五类错因与五种变式形式', () => {
  const attributions = new Set(WRONG_FIXTURES.map((item) => item.expectedAttribution))
  const forms = new Set(WRONG_FIXTURES.map((item) => item.expectedForm))
  assert.deepEqual([...attributions].sort(), [...ATTRIBUTIONS].sort())
  assert.deepEqual([...forms].sort(), [...QUESTION_FORMS].sort())
})

test('错题的预期错因可落库，答对时只允许「猜的」', () => {
  for (const fixture of WRONG_FIXTURES) {
    assert.equal(attributionAllowed(true, fixture.expectedAttribution), true, fixture.id)
    assert.equal(
      attributionAllowed(false, fixture.expectedAttribution),
      fixture.expectedAttribution === 'guessed',
      fixture.id,
    )
  }
})

test('每条错题作为变式题仍通过生成校验', () => {
  for (const fixture of WRONG_FIXTURES) {
    const result = validateGeneratedQuestions(
      { questions: [asQuestion(fixture)] },
      {
        bookId: 'book-fixture',
        chapterId: 'ch-fixture',
        entityId: fixture.entity,
        model: 'fixture',
        validCfis,
      },
    )
    assert.deepEqual(result.discarded, [], fixture.id)
    assert.equal(result.accepted.length, 1, fixture.id)
    assert.equal(result.accepted[0].form, fixture.expectedForm, fixture.id)
  }
})
