import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildModeBlock,
  parseModeState,
  resolveModeTurn,
  type FeynmanModeState,
  type SocraticModeState,
} from './modes.ts'

const socratic = (round: number, extra: Partial<SocraticModeState> = {}): SocraticModeState => ({
  kind: 'socratic',
  round,
  maxRounds: 3,
  hintLevel: 0,
  status: 'guiding',
  ...extra,
})

test('模式：苏格拉底从第一轮开始，第三轮收口', () => {
  const first = resolveModeTurn({ mode: 'socratic', query: '我想练一下海马体' })
  assert.equal(first.mode, 'socratic')
  assert.deepEqual(first.current, socratic(1))
  assert.deepEqual(first.next, socratic(1))

  const second = resolveModeTurn({ mode: 'socratic', prior: socratic(1), query: '它负责巩固' })
  assert.deepEqual(second.next, socratic(2))

  const third = resolveModeTurn({ mode: 'socratic', prior: socratic(2), query: '还会转成长期记忆' })
  assert.equal(third.mode, 'socratic')
  assert.equal(third.next?.kind === 'socratic' ? third.next.status : '', 'concluded')

  const fourth = resolveModeTurn({ mode: 'socratic', prior: socratic(3), query: '然后呢' })
  assert.equal(fourth.mode, 'direct')
})

test('模式：用户要直答当轮退出引导，不推进轮次', () => {
  const turn = resolveModeTurn({
    mode: 'socratic',
    prior: socratic(1),
    query: '别问了，直接告诉我答案',
  })
  assert.equal(turn.mode, 'direct')
  assert.equal(turn.next, undefined)
})

test('模式：说不会会提高苏格拉底提示档位，最高两档', () => {
  const first = resolveModeTurn({ mode: 'socratic', prior: socratic(1), query: '我不知道' })
  assert.equal(first.next?.kind === 'socratic' ? first.next.hintLevel : -1, 1)
  const second = resolveModeTurn({
    mode: 'socratic',
    prior: socratic(2, { hintLevel: 2 }),
    query: '还是卡住了',
  })
  assert.equal(second.next?.kind === 'socratic' ? second.next.hintLevel : -1, 2)
})

test('模式：费曼先讲定义，讲完一维才推进', () => {
  const initial = resolveModeTurn({ mode: 'feynman', query: '我想费曼学习记忆巩固' })
  assert.equal(initial.current?.kind === 'feynman' ? initial.current.dimension : '', 'definition')
  assert.deepEqual(initial.current?.kind === 'feynman' ? initial.current.completed : [], [])

  const explained = resolveModeTurn({
    mode: 'feynman',
    prior: { kind: 'feynman', dimension: 'definition', completed: [] },
    query: '记忆巩固是把短期记忆转成长期记忆的过程。',
  })
  assert.equal(explained.mode, 'feynman')
  assert.equal(
    explained.current?.kind === 'feynman' ? explained.current.dimension : '',
    'mechanism',
  )
  assert.deepEqual(explained.next?.kind === 'feynman' ? explained.next.completed : [], [
    'definition',
  ])
})

test('模式：费曼遇到提问或卡住停在当前维度', () => {
  const prior: FeynmanModeState = {
    kind: 'feynman',
    dimension: 'mechanism',
    completed: ['definition'],
  }
  for (const query of ['什么是机制？', '我不太会']) {
    const turn = resolveModeTurn({ mode: 'feynman', prior, query })
    assert.equal(turn.mode, 'feynman')
    assert.equal(turn.current?.kind === 'feynman' ? turn.current.dimension : '', 'mechanism')
    assert.deepEqual(turn.next, prior)
  }
})

test('模式：费曼说停止立即直答；五维讲完也收口', () => {
  const stopped = resolveModeTurn({
    mode: 'feynman',
    prior: { kind: 'feynman', dimension: 'boundary', completed: ['definition'] },
    query: '先这样',
  })
  assert.equal(stopped.mode, 'direct')

  const allButOne = resolveModeTurn({
    mode: 'feynman',
    prior: {
      kind: 'feynman',
      dimension: 'connection',
      completed: ['definition', 'mechanism', 'boundary', 'counterexample'],
    },
    query: '它是把相邻概念连起来的桥梁。',
  })
  assert.equal(allButOne.mode, 'direct')
  assert.deepEqual(allButOne.next?.kind === 'feynman' ? allButOne.next.completed : [], [
    'definition',
    'mechanism',
    'boundary',
    'counterexample',
    'connection',
  ])
})

test('模式：读回脏数据当新会话，合法数据保留', () => {
  assert.equal(parseModeState(''), undefined)
  assert.equal(parseModeState('{'), undefined)
  assert.equal(parseModeState({ kind: 'socratic', round: 0, maxRounds: 3 }), undefined)
  assert.equal(parseModeState({ kind: 'feynman', dimension: 'other' }), undefined)
  assert.deepEqual(
    parseModeState(
      '{"kind":"feynman","dimension":"definition","completed":["connection","definition"]}',
    ),
    { kind: 'feynman', dimension: 'definition', completed: ['definition', 'connection'] },
  )
  assert.deepEqual(parseModeState(JSON.stringify(socratic(2))), socratic(2))
})

test('模式：提示块只在对应模式追加', () => {
  assert.equal(buildModeBlock(undefined, 'socratic'), '')
  assert.equal(buildModeBlock(socratic(1), 'direct'), '')
  const guiding = buildModeBlock(socratic(1), 'socratic')
  assert.match(guiding, /第 1 轮/)
  assert.match(guiding, /只提一个问题/)
  const concluded = buildModeBlock(socratic(3, { status: 'concluded' }), 'socratic')
  assert.match(concluded, /完整答案/)
  const feynman = buildModeBlock(
    { kind: 'feynman', dimension: 'boundary', completed: ['definition', 'mechanism'] },
    'feynman',
  )
  assert.match(feynman, /「边界」/)
  assert.match(feynman, /定义 → 机制/)
})
