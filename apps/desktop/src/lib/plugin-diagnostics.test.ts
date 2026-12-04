import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PLUGIN_DIAGNOSTICS_LIMIT,
  clearPluginDiagnostics,
  listPluginDiagnostics,
  recordPluginDiagnostic,
  resetPluginDiagnostics,
  subscribePluginDiagnostics,
} from './plugin-diagnostics.ts'

test('运行记录按最新在前排列且只保留最近 20 条', () => {
  resetPluginDiagnostics()
  for (let index = 0; index < PLUGIN_DIAGNOSTICS_LIMIT + 5; index += 1) {
    recordPluginDiagnostic({
      pluginId: 'demo',
      level: 'info',
      kind: 'log',
      message: `第 ${index} 条`,
    })
  }
  const events = listPluginDiagnostics('demo')
  assert.equal(events.length, PLUGIN_DIAGNOSTICS_LIMIT)
  assert.equal(events[0]?.message, `第 ${PLUGIN_DIAGNOSTICS_LIMIT + 4} 条`)
  assert.equal(events.at(-1)?.message, '第 5 条')
})

test('消息压平空白并截断到 500 字符', () => {
  resetPluginDiagnostics()
  recordPluginDiagnostic({
    pluginId: 'demo',
    level: 'warn',
    kind: 'call',
    message: `  第一行\n\n第二行\t${'x'.repeat(600)}  `,
  })
  const [event] = listPluginDiagnostics('demo')
  assert.equal(event?.message.length, 500)
  assert.ok(event?.message.startsWith('第一行 第二行 x'))
  assert.equal(event?.message.includes('\n'), false)
})

test('不同插件互不串记录，清空只影响目标插件', () => {
  resetPluginDiagnostics()
  recordPluginDiagnostic({ pluginId: 'a', level: 'info', kind: 'ready', message: 'a' })
  recordPluginDiagnostic({ pluginId: 'b', level: 'error', kind: 'fatal', message: 'b' })
  assert.equal(listPluginDiagnostics('a').length, 1)
  assert.equal(listPluginDiagnostics('b').length, 1)
  clearPluginDiagnostics('a')
  assert.equal(listPluginDiagnostics('a').length, 0)
  assert.equal(listPluginDiagnostics('b').length, 1)
})

test('订阅者在记录、清空与重置时收到通知', () => {
  resetPluginDiagnostics()
  let calls = 0
  const unsubscribe = subscribePluginDiagnostics(() => {
    calls += 1
  })
  recordPluginDiagnostic({ pluginId: 'a', level: 'info', kind: 'log', message: '可用' })
  assert.equal(calls, 1)
  clearPluginDiagnostics('a')
  assert.equal(calls, 2)
  clearPluginDiagnostics('a')
  assert.equal(calls, 2)
  resetPluginDiagnostics()
  assert.equal(calls, 3)
  unsubscribe()
  recordPluginDiagnostic({ pluginId: 'a', level: 'info', kind: 'log', message: '不再通知' })
  assert.equal(calls, 3)
})

test('空消息使用占位文案', () => {
  resetPluginDiagnostics()
  recordPluginDiagnostic({ pluginId: 'a', level: 'info', kind: 'log', message: ' \n ' })
  assert.equal(listPluginDiagnostics('a')[0]?.message, '（空消息）')
})
