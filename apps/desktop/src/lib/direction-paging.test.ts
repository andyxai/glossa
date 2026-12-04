import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createWheelPageTurn,
  pageTurnForKey,
  pageTurnForSide,
  readingIsRtl,
} from './direction-paging.ts'

test('横排：右/下/空格向后，左/上向前', () => {
  assert.equal(pageTurnForKey('ArrowRight', false), 1)
  assert.equal(pageTurnForKey('ArrowLeft', false), -1)
  assert.equal(pageTurnForKey('PageDown', false), 1)
  assert.equal(pageTurnForKey('PageUp', false), -1)
  assert.equal(pageTurnForKey(' ', false), 1)
})

test('RTL：左右方向键互换，翻页键不变', () => {
  assert.equal(pageTurnForKey('ArrowRight', true), -1)
  assert.equal(pageTurnForKey('ArrowLeft', true), 1)
  assert.equal(pageTurnForKey('PageDown', true), 1)
  assert.equal(pageTurnForKey('PageUp', true), -1)
  assert.equal(pageTurnForKey(' ', true), 1)
})

test('非翻页键返回 0', () => {
  for (const key of ['a', 'Enter', 'Escape', 'Home', 'End']) {
    assert.equal(pageTurnForKey(key, false), 0)
    assert.equal(pageTurnForKey(key, true), 0)
  }
})

test('两侧按钮在 RTL 下对调', () => {
  assert.equal(pageTurnForSide('left', false), -1)
  assert.equal(pageTurnForSide('right', false), 1)
  assert.equal(pageTurnForSide('left', true), 1)
  assert.equal(pageTurnForSide('right', true), -1)
})

test('竖排按右起翻页，实际轴优先于预设计划', () => {
  assert.equal(readingIsRtl({ vertical: true, rtl: false }, 'ltr'), true)
  assert.equal(readingIsRtl({ vertical: true, rtl: false }, 'rtl'), true)
  assert.equal(readingIsRtl({ vertical: false, rtl: true }, 'ltr'), true)
  assert.equal(readingIsRtl({ vertical: false, rtl: false }, 'rtl'), false)
  assert.equal(readingIsRtl(null, 'rtl'), true)
  assert.equal(readingIsRtl(null, 'ltr'), false)
  assert.equal(readingIsRtl(null, 'auto'), false)
})

test('竖排上下方向键也翻页，横排不响应', () => {
  assert.equal(pageTurnForKey('ArrowDown', true, true), 1)
  assert.equal(pageTurnForKey('ArrowUp', true, true), -1)
  assert.equal(pageTurnForKey('ArrowLeft', true, true), 1)
  assert.equal(pageTurnForKey('ArrowRight', true, true), -1)
  assert.equal(pageTurnForKey('ArrowDown', false), 0)
  assert.equal(pageTurnForKey('ArrowUp', false), 0)
})

const collect = () => {
  const turns: (-1 | 1)[] = []
  let clock = 0
  const feed = createWheelPageTurn(
    (dir) => turns.push(dir),
    () => clock,
  )
  return {
    turns,
    swipe: (dx: number, dy: number, rtl = false, gapMs = 16) => {
      clock += gapMs
      feed(dx, dy, rtl)
    },
  }
}

test('wheel 横向滑动累积过阈值才翻页，左滑向后、右滑向前', () => {
  const { turns, swipe } = collect()
  swipe(20, 0)
  swipe(20, 0)
  assert.deepEqual(turns, [])
  swipe(20, 0)
  assert.deepEqual(turns, [1])
})

test('wheel 右滑（deltaX<0）向前，RTL 下左右对调', () => {
  const ltr = collect()
  ltr.swipe(-60, 0)
  assert.deepEqual(ltr.turns, [-1])
  const rtl = collect()
  rtl.swipe(-60, 0, true)
  assert.deepEqual(rtl.turns, [1])
  const rtlBack = collect()
  rtlBack.swipe(60, 0, true)
  assert.deepEqual(rtlBack.turns, [-1])
})

test('wheel 纵向滑动恒为下=后、上=前，不受 RTL 影响', () => {
  const down = collect()
  down.swipe(0, 60, true)
  assert.deepEqual(down.turns, [1])
  const up = collect()
  up.swipe(0, -60)
  assert.deepEqual(up.turns, [-1])
})

test('wheel 斜向滑动按位移大的轴定向', () => {
  const { turns, swipe } = collect()
  swipe(-40, 25)
  swipe(-40, 25)
  assert.deepEqual(turns, [-1])
})

test('wheel 一次手势只翻一页：惯性尾流不触发，静默后新手势可再翻', () => {
  const { turns, swipe } = collect()
  swipe(80, 0)
  assert.deepEqual(turns, [1])
  // 惯性阶段：事件持续到达但不再翻页
  for (let i = 0; i < 30; i += 1) swipe(40, 0)
  assert.deepEqual(turns, [1])
  // 同一手势内即使反向也不触发
  swipe(-200, 0)
  assert.deepEqual(turns, [1])
  // 静默超过间隔后的新手势
  swipe(80, 0, false, 400)
  assert.deepEqual(turns, [1, 1])
})

test('wheel 未过阈值的小位移不跨手势累积', () => {
  const { turns, swipe } = collect()
  swipe(30, 0)
  swipe(30, 0, false, 400)
  assert.deepEqual(turns, [])
})
