import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSocraticState, socraticTurn } from './machine.ts'

test('默认最多引导三轮，第三轮收束', () => {
  let state = createSocraticState()
  const first = socraticTurn(state, { kind: 'reply', content: '先想想定义' })
  assert.equal(first.action, 'hint')
  assert.equal(first.state.round, 1)

  const second = socraticTurn(first.state, { kind: 'reply', content: '再想想边界' })
  assert.equal(second.action, 'hint')
  assert.equal(second.state.round, 2)

  const third = socraticTurn(second.state, { kind: 'reply', content: '最后关联一下' })
  assert.equal(third.action, 'conclude')
  assert.equal(third.state.status, 'concluded')
})

test('收束后不再引导，直接给答案', () => {
  let state = createSocraticState(1)
  const first = socraticTurn(state, { kind: 'reply' })
  assert.equal(first.action, 'conclude')
  const after = socraticTurn(first.state, { kind: 'reply' })
  assert.equal(after.action, 'answer')
  assert.equal(after.state.mode, 'direct')
})

test('随时要求直答，当轮退出引导', () => {
  const state = createSocraticState()
  const result = socraticTurn(state, { kind: 'ask_direct' })
  assert.equal(result.action, 'answer')
  assert.equal(result.state.mode, 'direct')
  assert.equal(result.state.status, 'answered')
  assert.equal(result.state.round, 0)
})

test('卡住时提示更具体，并计入轮次', () => {
  const state = createSocraticState()
  const first = socraticTurn(state, { kind: 'stuck' })
  assert.equal(first.action, 'hint')
  assert.equal(first.state.hintLevel, 1)
  assert.equal(first.state.round, 1)
  const second = socraticTurn(first.state, { kind: 'stuck' })
  assert.equal(second.state.hintLevel, 2)
  const third = socraticTurn(second.state, { kind: 'stuck' })
  assert.equal(third.action, 'conclude')
})

test('推理链只记录用户实际输入的内容', () => {
  const state = createSocraticState()
  const result = socraticTurn(state, { kind: 'reply', content: '我认为是稀缺性' })
  assert.deepEqual(result.state.reasoning, ['我认为是稀缺性'])
})

test('最大轮数必须是 1..5 的整数', () => {
  assert.throws(() => createSocraticState(0), /1\.\.5/)
  assert.throws(() => createSocraticState(6), /1\.\.5/)
  assert.throws(() => createSocraticState(2.5), /1\.\.5/)
})
