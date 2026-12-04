import { ok, strictEqual } from 'node:assert'
import { test } from 'node:test'
import { registry } from '@glossa/core'
import type { GraphLayoutProvider } from '@glossa/learning'
import { BUILTIN_GRAPH_LAYOUT_ID, registerBuiltinGraphLayoutPlugin } from './index.ts'

test('内置图谱布局 provider 注册幂等且可解析', () => {
  registerBuiltinGraphLayoutPlugin()
  registerBuiltinGraphLayoutPlugin()

  const entries = registry.list<GraphLayoutProvider>('graph.layout')
  strictEqual(entries.length, 1)
  strictEqual(entries[0].pluginId, 'builtin.graph-layout')

  const provider = registry.resolve<GraphLayoutProvider>('graph.layout')
  ok(provider)
  strictEqual(provider.id, BUILTIN_GRAPH_LAYOUT_ID)
  strictEqual(provider.label, '内置力导布局')
  strictEqual(typeof provider.plan, 'function')
  strictEqual(typeof provider.step2d, 'function')
})
