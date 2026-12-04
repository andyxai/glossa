import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildShortAnswerGradePrompt,
  gradeScore,
  parseShortAnswerGrade,
  validateShortAnswerGrade,
} from './grade.ts'

const rubric = ['掌握度由证据聚合而来', '无证据时显示未检验', '置信度不足不进入复习']

test('命中与遗漏能对回 rubric，多余内容单独列出', () => {
  const grade = parseShortAnswerGrade(
    JSON.stringify({
      hits: ['掌握度由证据聚合而来。', '置信度不足不进入复习'],
      missed: ['无证据时显示未检验'],
      extra: ['还提到了衰减'],
      confidence: 0.8,
    }),
    rubric,
  )
  assert.deepEqual(grade.hits, ['掌握度由证据聚合而来', '置信度不足不进入复习'])
  assert.deepEqual(grade.missed, ['无证据时显示未检验'])
  assert.deepEqual(grade.extra, ['还提到了衰减'])
  assert.equal(grade.confidence, 0.8)
})

test('模型漏掉的要点自动归入遗漏', () => {
  const grade = validateShortAnswerGrade(
    { hits: ['掌握度由证据聚合而来'], missed: [], confidence: 0.6 },
    { rubric },
  )
  assert.deepEqual(grade.missed, ['无证据时显示未检验', '置信度不足不进入复习'])
})

test('对不上原文的条目被丢弃，不猜语义', () => {
  const grade = validateShortAnswerGrade(
    { hits: ['掌握度是证据聚合'], missed: [], confidence: 0.5 },
    { rubric },
  )
  assert.deepEqual(grade.hits, [])
  assert.deepEqual(grade.missed, rubric)
})

test('缺少置信度或越界即拒绝', () => {
  assert.throws(() =>
    validateShortAnswerGrade({ hits: [], missed: [], confidence: 1.5 }, { rubric }),
  )
  assert.throws(() => validateShortAnswerGrade({ hits: [], missed: [] }, { rubric }))
})

test('评分分数只是命中比例', () => {
  const grade = validateShortAnswerGrade(
    { hits: [rubric[0], rubric[1]], missed: [rubric[2]], confidence: 0.9 },
    { rubric },
  )
  assert.equal(gradeScore(grade, rubric), 2 / 3)
})

test('prompt 带上全部要点并要求逐字复制', () => {
  const prompt = buildShortAnswerGradePrompt({ stem: '说明掌握度', rubric, answer: '我的回答' })
  for (const item of rubric) assert.ok(prompt.includes(item))
  assert.ok(prompt.includes('逐字复制'))
  assert.ok(prompt.includes('不要给总分'))
})
