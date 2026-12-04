import test from 'node:test'
import assert from 'node:assert/strict'
import { registry } from '@glossa/core'
import {
  DEFAULT_TEXT_FLOW_ID,
  TEXT_FLOW_PRESETS,
  TEXT_FLOW_SLOT,
  detectTextDirection,
  directionForLanguageTag,
  listTextFlowPresets,
  resolveTextFlow,
  resolveTextFlowPreset,
  textFlowDeclarations,
  type TextFlowPreset,
} from './index.ts'

const preset = (id: string): TextFlowPreset => {
  const found = TEXT_FLOW_PRESETS.find((item) => item.id === id)
  assert.ok(found, `missing preset ${id}`)
  return found
}

test('内置预设全部注册并按默认顺序解析', () => {
  assert.equal(registry.list(TEXT_FLOW_SLOT).length, 4)
  assert.deepEqual(
    listTextFlowPresets().map((item) => item.id),
    TEXT_FLOW_PRESETS.map((item) => item.id),
  )
  assert.equal(resolveTextFlowPreset()?.id, DEFAULT_TEXT_FLOW_ID)
})

test('面板顺序固定，不随槽位选择顺序跳动', () => {
  registry.setConfig({
    global: { [TEXT_FLOW_SLOT]: { order: ['flow.vertical-rl'] } },
  })
  try {
    assert.deepEqual(
      listTextFlowPresets().map((item) => item.id),
      TEXT_FLOW_PRESETS.map((item) => item.id),
    )
    assert.equal(resolveTextFlowPreset()?.id, 'flow.vertical-rl')
  } finally {
    registry.setConfig({})
  }
})

test('跟随原书按书的行进方向解析', () => {
  assert.equal(resolveTextFlow(preset('flow.auto'), 'rtl').progression, 'rtl')
  assert.equal(resolveTextFlow(preset('flow.auto'), 'ltr').progression, 'ltr')
  assert.equal(resolveTextFlow(preset('flow.auto'), null).direction, 'ltr')
})

test('显式横排不受原书方向影响', () => {
  const ltr = resolveTextFlow(preset('flow.horizontal-ltr'), 'rtl')
  assert.equal(ltr.direction, 'ltr')
  assert.equal(ltr.progression, 'ltr')
  assert.equal(ltr.vertical, false)

  const rtl = resolveTextFlow(preset('flow.horizontal-rtl'), 'ltr')
  assert.equal(rtl.direction, 'rtl')
  assert.equal(rtl.progression, 'rtl')
})

test('竖排右起固定为右起推进', () => {
  const plan = resolveTextFlow(preset('flow.vertical-rl'), 'ltr')
  assert.equal(plan.vertical, true)
  assert.equal(plan.writingMode, 'vertical-rl')
  assert.equal(plan.progression, 'rtl')
})

test('auto 不覆盖原书声明，显式方向才写入', () => {
  assert.equal(textFlowDeclarations(preset('flow.auto')), '')
  assert.match(
    textFlowDeclarations(preset('flow.horizontal-rtl')),
    /writing-mode: horizontal-tb !important;[\s\S]*direction: rtl !important;/,
  )
  const vertical = textFlowDeclarations(preset('flow.vertical-rl'))
  assert.match(vertical, /writing-mode: vertical-rl !important;/)
  assert.match(vertical, /text-orientation: mixed !important;/)
  assert.doesNotMatch(vertical, /direction:/)
})

test('语言标签识别右起文字，未知语言留给正文判断', () => {
  assert.equal(directionForLanguageTag('ar'), 'rtl')
  assert.equal(directionForLanguageTag('ar-EG'), 'rtl')
  assert.equal(directionForLanguageTag('he_IL'), 'rtl')
  assert.equal(directionForLanguageTag('iw'), 'rtl')
  assert.equal(directionForLanguageTag('fa-IR'), 'rtl')
  assert.equal(directionForLanguageTag('ur'), 'rtl')
  assert.equal(directionForLanguageTag('az-Arab'), 'rtl')
  assert.equal(directionForLanguageTag('ja-JP'), null)
  assert.equal(directionForLanguageTag('en'), null)
  assert.equal(directionForLanguageTag(''), null)
  assert.equal(directionForLanguageTag(null), null)
})

test('纯文本按首个强字符判断左右起', () => {
  assert.equal(detectTextDirection('العربية كتاب'), 'rtl')
  assert.equal(detectTextDirection('123، שלום עולם'), 'rtl')
  assert.equal(detectTextDirection('123 English book'), 'ltr')
  assert.equal(detectTextDirection('『吾輩は猫である』'), 'ltr')
  assert.equal(detectTextDirection('123 456。'), 'ltr')
})
