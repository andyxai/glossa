import { registerBuiltin, registry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import { createDefaultGraphLayoutProvider, type GraphLayoutProvider } from '@glossa/learning'

export const BUILTIN_GRAPH_LAYOUT_ID = 'layout.force'

const layoutManifest: PluginManifest = {
  id: 'builtin.graph-layout',
  name: '内置力导布局',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/graph-layout.js',
  provides: [{ slot: 'graph.layout', id: BUILTIN_GRAPH_LAYOUT_ID, contract: 1 }],
  permissions: { required: [] },
}

/** 组件只读布局计划；力导参数与簇心算法都留在 provider 内。 */
export const registerBuiltinGraphLayoutPlugin = (): void => {
  if (registry.has('graph.layout', BUILTIN_GRAPH_LAYOUT_ID)) return
  registerBuiltin(layoutManifest, [
    {
      slot: 'graph.layout',
      id: BUILTIN_GRAPH_LAYOUT_ID,
      contract: 1,
      order: 10,
      value: createDefaultGraphLayoutProvider() satisfies GraphLayoutProvider,
    },
  ])
}
