import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FLICK_STALE_MS,
  FLICK_WINDOW_MS,
  TOUCH_TURN_MIN_DISTANCE,
  flickVelocity,
  shouldSnapTurn,
  type FlickSample,
} from './touch-gesture.ts'

const samples = (points: [number, number, number][]): FlickSample[] =>
  points.map(([x, y, t]) => ({ x, y, t }))

test('释放速度取窗口内首尾样本，方向与 scrollBy 一致（左滑为正）', () => {
  const s = samples([
    [300, 0, 0],
    [260, 0, 20],
    [220, 0, 40],
    [180, 0, 60],
  ])
  const v = flickVelocity(s, 70, false)
  assert.ok(Math.abs(v - (300 - 180) / 60) < 1e-9)
})

test('窗口外的旧样本不参与计算', () => {
  const s = samples([
    [900, 0, 0],
    [200, 0, FLICK_WINDOW_MS + 10],
    [160, 0, FLICK_WINDOW_MS + 30],
  ])
  const v = flickVelocity(s, FLICK_WINDOW_MS + 40, false)
  assert.ok(Math.abs(v - (200 - 160) / 20) < 1e-9)
})

test('抬手前停顿超过阈值视为停稳，速度归零', () => {
  const s = samples([
    [300, 0, 100],
    [180, 0, 160],
  ])
  assert.equal(flickVelocity(s, 160 + FLICK_STALE_MS + 1, false), 0)
  // 停顿未超阈值：两样本都还在 90ms 窗口内，速度保留
  assert.ok(flickVelocity(s, 185, false) > 0)
})

test('纵向采样按 y 轴计算', () => {
  const s = samples([
    [0, 400, 0],
    [0, 300, 50],
  ])
  assert.ok(Math.abs(flickVelocity(s, 60, true) - 2) < 1e-9)
  assert.equal(flickVelocity(s, 60, false), 0)
})

test('空样本与单样本速度为 0', () => {
  assert.equal(flickVelocity([], 100, false), 0)
  assert.equal(flickVelocity(samples([[100, 0, 0]]), 10, false), 0)
})

test('位移过阈值或有速度才吸附；点按/抖动保持当前页', () => {
  assert.equal(shouldSnapTurn(TOUCH_TURN_MIN_DISTANCE, 0), true)
  assert.equal(shouldSnapTurn(-TOUCH_TURN_MIN_DISTANCE, 0), true)
  assert.equal(shouldSnapTurn(2, 0.5), true)
  assert.equal(shouldSnapTurn(2, 0), false)
  assert.equal(shouldSnapTurn(0, 0), false)
})
