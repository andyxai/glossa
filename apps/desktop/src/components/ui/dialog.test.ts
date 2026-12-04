import assert from 'node:assert/strict'
import test from 'node:test'
import { dialogPanelWidth, tabNavigationIndex, wrapFocusIndex } from './dialog.ts'

test('Tab 在末尾绕回第一个，Shift+Tab 在开头绕回最后一个', () => {
  assert.equal(wrapFocusIndex(3, 2, false), 0)
  assert.equal(wrapFocusIndex(3, 0, true), 2)
  assert.equal(wrapFocusIndex(1, 0, false), 0)
  assert.equal(wrapFocusIndex(1, 0, true), 0)
})

test('不在边界时交给浏览器默认行为', () => {
  assert.equal(wrapFocusIndex(3, 1, false), null)
  assert.equal(wrapFocusIndex(3, 1, true), null)
  assert.equal(wrapFocusIndex(3, 0, false), null)
  assert.equal(wrapFocusIndex(3, 2, true), null)
})

test('焦点在列表外（面板容器）时正向取首、反向取尾', () => {
  assert.equal(wrapFocusIndex(3, -1, false), 0)
  assert.equal(wrapFocusIndex(3, -1, true), 2)
  assert.equal(wrapFocusIndex(3, 99, false), 0)
})

test('空列表不产生绕回目标', () => {
  assert.equal(wrapFocusIndex(0, -1, false), null)
  assert.equal(wrapFocusIndex(0, 0, true), null)
  assert.equal(wrapFocusIndex(-2, 0, false), null)
})

test('知识面板方向键切换相邻 tab，并按可见 tab 数量循环', () => {
  assert.equal(tabNavigationIndex('ArrowLeft', 4, 2), 1)
  assert.equal(tabNavigationIndex('ArrowRight', 4, 2), 3)
  assert.equal(tabNavigationIndex('ArrowLeft', 3, 0), 2)
  assert.equal(tabNavigationIndex('ArrowRight', 3, 2), 0)
  assert.equal(tabNavigationIndex('ArrowLeft', 1, 0), 0)
})

test('知识面板 Home/End 跳首尾，Tab、其他按键和非 tab 的焦点交给浏览器', () => {
  assert.equal(tabNavigationIndex('Home', 4, 2), 0)
  assert.equal(tabNavigationIndex('End', 4, 2), 3)
  assert.equal(tabNavigationIndex('End', 3, 1), 2)
  assert.equal(tabNavigationIndex('Tab', 4, 2), null)
  assert.equal(tabNavigationIndex('ArrowDown', 4, 2), null)
  assert.equal(tabNavigationIndex('ArrowRight', 4, -1), null)
  assert.equal(tabNavigationIndex('Home', 0, 0), null)
})

test('数字宽度夹在视口内，字符串原样透传', () => {
  assert.equal(dialogPanelWidth(560), 'min(560px, 100%)')
  assert.equal(dialogPanelWidth(440.5), 'min(440.5px, 100%)')
  assert.equal(dialogPanelWidth('min(720px, 92vw)'), 'min(720px, 92vw)')
  assert.equal(dialogPanelWidth('80%'), '80%')
})

test('缺省与非法宽度回退到 CSS 默认值', () => {
  assert.equal(dialogPanelWidth(), undefined)
  assert.equal(dialogPanelWidth(undefined), undefined)
  assert.equal(dialogPanelWidth(''), undefined)
  assert.equal(dialogPanelWidth('   '), undefined)
  assert.equal(dialogPanelWidth(0), undefined)
  assert.equal(dialogPanelWidth(-100), undefined)
  assert.equal(dialogPanelWidth(Number.NaN), undefined)
  assert.equal(dialogPanelWidth(Number.POSITIVE_INFINITY), undefined)
})
