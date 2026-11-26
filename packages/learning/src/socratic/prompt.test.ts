import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSocraticPrompt, socraticEvidence } from './prompt.ts'
import { createSocraticState, socraticTurn } from './machine.ts'

const base = {
  bookTitle: '热力学',
  conceptName: '熵',
  definition: '混乱度',
  points: ['熵增', '热力学第二定律'],
}

test('引导模式只问一个问题，并显示轮次', () => {
  const state = createSocraticState()
  const prompt = buildSocraticPrompt({ ...base, state })
  assert.ok(prompt.includes('这一轮只问一个问题'))
  assert.ok(prompt.includes('第 1 轮'))
  assert.ok(prompt.includes('最多 3 轮'))
})

test('接近上限时提示更具体', () => {
  let state = createSocraticState(5)
  state = socraticTurn(state, { kind: 'stuck' }).state
  state = socraticTurn(state, { kind: 'stuck' }).state
  assert.equal(state.hintLevel, 2)
  const prompt = buildSocraticPrompt({ ...base, state })
  assert.ok(prompt.includes('二选一'))
})

test('用户要求直答时不再反问', () => {
  let state = createSocraticState()
  state = socraticTurn(state, { kind: 'ask_direct' }).state
  const prompt = buildSocraticPrompt({ ...base, state })
  assert.ok(prompt.includes('不再反问'))
  assert.ok(!prompt.includes('这一轮只问一个问题'))
})

test('只有确认且有推理时才沉淀证据', () => {
  let state = createSocraticState()
  assert.equal(socraticEvidence(state, true), null)
  state = socraticTurn(state, { kind: 'reply', content: '熵衡量混乱度' }).state
  assert.equal(socraticEvidence(state, false), null)
  const evidence = socraticEvidence(state, true)
  assert.deepEqual(evidence, { polarity: 1, confidence: 0.8 })
})
