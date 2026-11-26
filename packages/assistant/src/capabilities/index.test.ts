import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GENERATED_QUIZ_SCHEMA,
  QUIZ_PROMPT_VERSION,
  SHORT_ANSWER_GRADE_SCHEMA,
  GRADE_PROMPT_VERSION,
} from '@glossa/learning'
import {
  CAPABILITY_DESCRIPTORS,
  capabilityByName,
  gradeCapability,
  quizCapability,
} from './index.ts'

test('descriptor 注册了 quiz/grade，名字唯一', () => {
  const names = CAPABILITY_DESCRIPTORS.map((d) => d.name)
  assert.deepEqual(names, ['quiz.generate', 'quiz.grade'])
  assert.equal(new Set(names).size, names.length)
})

test('quiz descriptor 复用 learning 内核 schema 与版本', () => {
  assert.equal(quizCapability.task, 'quiz')
  assert.equal(quizCapability.role, 'practice.generate')
  assert.equal(quizCapability.schemaVersion, QUIZ_PROMPT_VERSION)
  assert.equal(quizCapability.outputSchema, GENERATED_QUIZ_SCHEMA)
  assert.equal(quizCapability.permission, 'read')
  const params = quizCapability.parameters as {
    required: string[]
    properties: Record<string, unknown>
  }
  assert.ok(params.required.includes('conceptName'))
  assert.ok(params.required.includes('count'))
  assert.ok(params.properties.conceptName)
})

test('grade descriptor 复用 learning 评分 schema 与版本', () => {
  assert.equal(gradeCapability.task, 'grade')
  assert.equal(gradeCapability.role, 'practice.grade')
  assert.equal(gradeCapability.schemaVersion, GRADE_PROMPT_VERSION)
  assert.equal(gradeCapability.outputSchema, SHORT_ANSWER_GRADE_SCHEMA)
  const params = gradeCapability.parameters as { required: string[] }
  assert.deepEqual(params.required, ['stem', 'rubric', 'answer'])
})

test('capabilityByName 命中与未命中', () => {
  assert.equal(capabilityByName('quiz.generate'), quizCapability)
  assert.equal(capabilityByName('quiz.grade'), gradeCapability)
  assert.equal(capabilityByName('nope'), undefined)
})

test('每个 descriptor 契约字段齐全', () => {
  for (const d of CAPABILITY_DESCRIPTORS) {
    assert.ok(d.description.length > 0)
    assert.ok(d.whenToUse.length > 0)
    assert.ok(d.scope.length > 0)
    assert.ok(Number.isInteger(d.schemaVersion) && d.schemaVersion > 0)
    assert.equal((d.parameters as { type: string }).type, 'object')
    assert.equal((d.outputSchema as { type: string }).type, 'object')
  }
})
