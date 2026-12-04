import assert from 'node:assert/strict'
import test from 'node:test'
import { TEXT_FLOW_PRESETS, type TextFlowPreset } from '@glossa/text-flow'
import { epubContentStyles } from './reading-settings.ts'
import type { TypographySettings } from './settings.ts'

const BASE: TypographySettings = {
  fontSize: 17,
  font: 'serif',
  lineHeight: 1.9,
  margin: 48,
  letterSpacing: 0,
  textIndent: 2,
  align: 'justify',
  theme: 'light',
  columns: 2,
  spread: false,
  pageTurn: 'slide',
  customCss: '',
}

const preset = (id: string): TextFlowPreset => {
  const found = TEXT_FLOW_PRESETS.find((item) => item.id === id)
  assert.ok(found, `missing preset ${id}`)
  return found
}

const count = (css: string, needle: string): number => css.split(needle).length - 1

test('未选择预设或跟随原书时不写排版轴，交给书籍自身排版', () => {
  for (const css of [epubContentStyles(BASE), epubContentStyles(BASE, preset('flow.auto'))]) {
    assert.equal(count(css, 'writing-mode'), 0)
    assert.equal(count(css, 'direction:'), 0)
  }
})

test('竖排预设时 html 与 body 都声明 vertical-rl，且不叠加 bidi 方向', () => {
  const css = epubContentStyles(BASE, preset('flow.vertical-rl'))
  assert.equal(count(css, 'writing-mode: vertical-rl !important'), 2)
  assert.equal(count(css, 'direction:'), 0)
})

test('显式横排右起会覆盖原书竖排并声明 direction: rtl', () => {
  const css = epubContentStyles(BASE, preset('flow.horizontal-rtl'))
  assert.equal(count(css, 'writing-mode: horizontal-tb !important'), 2)
  assert.equal(count(css, 'direction: rtl !important'), 2)
})

test('显式横排左起同时覆盖书写模式与方向', () => {
  const css = epubContentStyles(BASE, preset('flow.horizontal-ltr'))
  assert.equal(count(css, 'writing-mode: horizontal-tb !important'), 2)
  assert.equal(count(css, 'direction: ltr !important'), 2)
})
