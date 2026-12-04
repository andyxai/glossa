import assert from 'node:assert/strict'
import test from 'node:test'
import {
  PAGE_TURN_DEFAULT,
  PAGE_TURN_MODES,
  TURN_TIMING,
  easeOutCubic,
  isOverlayTurn,
  normalizePageTurn,
  turnGeometry,
} from './page-turn.ts'

test('模式解析：合法值原样保留，未知值回落默认滑动', () => {
  for (const mode of PAGE_TURN_MODES) assert.equal(normalizePageTurn(mode), mode)
  assert.equal(normalizePageTurn(undefined), PAGE_TURN_DEFAULT)
  assert.equal(normalizePageTurn('spin'), 'slide')
  assert.equal(normalizePageTurn(42), 'slide')
  assert.equal(PAGE_TURN_DEFAULT, 'slide')
})

test('只有 fade/cover/curl 走快照图层', () => {
  assert.ok(isOverlayTurn('fade'))
  assert.ok(isOverlayTurn('cover'))
  assert.ok(isOverlayTurn('curl'))
  assert.ok(!isOverlayTurn('slide'))
  assert.ok(!isOverlayTurn('none'))
  assert.ok(!isOverlayTurn(undefined))
})

test('横排左起：下一页旧页向左折走，新页从右侧推入', () => {
  const next = turnGeometry(1, false, false)
  assert.equal(next.origin, '0% 50%')
  assert.equal(next.foldAxis, 'rotateY')
  assert.equal(next.foldAngle, -180)
  assert.equal(next.enterX, 100)
  assert.equal(next.enterY, 0)
  assert.equal(next.shade, 'to right')
  const prev = turnGeometry(-1, false, false)
  assert.equal(prev.origin, '100% 50%')
  assert.equal(prev.foldAngle, 180)
  assert.equal(prev.enterX, -100)
  assert.equal(prev.shade, 'to left')
})

test('右起横排方向镜像：下一页从左侧推入', () => {
  const next = turnGeometry(1, false, true)
  assert.equal(next.origin, '100% 50%')
  assert.equal(next.foldAngle, 180)
  assert.equal(next.enterX, -100)
  const prev = turnGeometry(-1, false, true)
  assert.equal(prev.enterX, 100)
  assert.equal(prev.foldAngle, -180)
})

test('竖排：下一页旧页向上折走，新页从下方推入', () => {
  const next = turnGeometry(1, true, false)
  assert.equal(next.origin, '50% 0%')
  assert.equal(next.foldAxis, 'rotateX')
  assert.equal(next.foldAngle, 180)
  assert.equal(next.enterX, 0)
  assert.equal(next.enterY, 100)
  assert.equal(next.shade, 'to bottom')
  const prev = turnGeometry(-1, true, false)
  assert.equal(prev.origin, '50% 100%')
  assert.equal(prev.foldAngle, -180)
  assert.equal(prev.enterY, -100)
})

test('时长落在 Apple Books 参考区间且缓动端点正确', () => {
  assert.ok(TURN_TIMING.slide.duration >= 240 && TURN_TIMING.slide.duration <= 300)
  assert.ok(TURN_TIMING.curl.duration >= 320 && TURN_TIMING.curl.duration <= 420)
  assert.ok(TURN_TIMING.fade.duration <= 200)
  for (const { ease } of Object.values(TURN_TIMING)) {
    assert.equal(ease(0), 0)
    assert.equal(ease(1), 1)
  }
  assert.ok(easeOutCubic(0.5) > 0.5) // 缓出：前半程走得更多
})
