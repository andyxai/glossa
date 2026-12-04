import assert from 'node:assert/strict'
import test from 'node:test'
import type { PromptLanguage } from '@glossa/core'
import { createSocraticState } from './socratic/machine.ts'
import { buildSocraticPrompt } from './socratic/prompt.ts'
import { buildFeynmanQuestionPrompt } from './feynman/prompt.ts'
import { buildFeynmanScorePrompt } from './feynman/rubric.ts'
import { buildQuizPrompt } from './quiz/contracts.ts'
import { buildShortAnswerGradePrompt } from './quiz/grade.ts'

const SPANISH: PromptLanguage = {
  name: '西班牙语（Español, es）',
  unit: '词',
  ratio: 0.65,
}

const base = {
  bookTitle: 'Thermodynamics',
  conceptName: 'Entropy',
  definition: 'A measure of disorder.',
  points: ['Entropy grows'],
}

test('socratic prompt follows the output language and converts the budget', () => {
  const prompt = buildSocraticPrompt({
    ...base,
    state: createSocraticState(),
    outputLanguage: SPANISH,
  })
  assert.ok(prompt.includes('西班牙语（Español, es）'))
  assert.ok(prompt.includes('78 词'))
  assert.ok(!prompt.includes('用中文'))
})

test('feynman question prompt follows the output language', () => {
  const prompt = buildFeynmanQuestionPrompt({
    ...base,
    draft: '熵是混乱度',
    outputLanguage: SPANISH,
  })
  assert.ok(prompt.includes('西班牙语（Español, es）'))
  assert.ok(prompt.includes('52 词'))
})

test('feynman scoring writes gaps in the output language', () => {
  const prompt = buildFeynmanScorePrompt({
    ...base,
    draft: '熵是混乱度',
    strictness: 'standard',
    outputLanguage: SPANISH,
  })
  assert.ok(prompt.includes('西班牙语（Español, es）书写'))
  assert.ok(prompt.includes('quotes 必须逐字摘自讲述稿'))
})

test('quiz prompt localizes stems but keeps CFI and schema', () => {
  const prompt = buildQuizPrompt({
    bookTitle: 'Thermodynamics',
    chapterTitle: 'Chapter 1',
    conceptName: 'Entropy',
    definition: 'A measure of disorder.',
    points: ['Entropy grows'],
    excerpts: [{ cfi: 'epubcfi(/6/4!/4/2/1:0)', text: 'Entropy is …' }],
    count: 2,
    difficulty: 'standard',
    outputLanguage: SPANISH,
  })
  assert.ok(prompt.includes('一律用西班牙语（Español, es）'))
  assert.match(prompt, /epubcfi/)
  assert.match(prompt, /JSON Schema/)
})

test('short-answer grading localizes extra items only', () => {
  const prompt = buildShortAnswerGradePrompt({
    stem: 'Explain entropy',
    rubric: ['Entropy grows'],
    answer: 'It grows',
    outputLanguage: SPANISH,
  })
  assert.ok(prompt.includes('用西班牙语（Español, es）书写'))
  assert.ok(prompt.includes('逐字复制'))
})

test('prompts keep the original Chinese wording by default', () => {
  const prompt = buildSocraticPrompt({ ...base, state: createSocraticState() })
  assert.ok(prompt.includes('用中文'))
  assert.ok(prompt.includes('120 字'))
})
