import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginManifest } from '@glossa/plugin-api'
import { activatePlugin } from './host.ts'
import { registerBuiltinModules, uiRegistry } from './index.ts'

const manifest = (overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  id: 'builtin.test.module',
  name: '测试业务模块',
  type: 'business-module',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './module.js',
  contributes: {
    modules: [{ id: 'module.test', title: '测试模块', uiSlot: 'learning.workbench' }],
  },
  resources: [{ id: 'module.test', kind: 'contribution' }],
  permissions: { required: ['data:write:learning'] },
  ...overrides,
})

test('registerBuiltinModules 按模块声明落入工作台槽位', () => {
  const disposable = registerBuiltinModules(manifest(), [
    { id: 'module.test', order: 5, value: { kind: 'host', moduleId: 'module.test' } },
  ])
  try {
    const entry = uiRegistry
      .listOrdered('learning.workbench')
      .find((item) => item.id === 'module.test')
    assert.ok(entry)
    assert.equal(entry.pluginId, 'builtin.test.module')
    assert.equal(entry.order, 5)
  } finally {
    disposable.dispose()
  }
  assert.equal(uiRegistry.has('learning.workbench', 'module.test'), false)
})

test('声明式业务模块经执行面物化为 frame 工作台贡献', async () => {
  const plugin = {
    id: 'user.test.module',
    version: '1.0.0',
    root: '/plugins/user.test.module',
    manifest: manifest({
      id: 'user.test.module',
      execution: 'iframe',
      contributes: {
        modules: [
          {
            id: 'module.user',
            title: '用户模块',
            uiSlot: 'learning.workbench',
            entry: './workbench.html',
          },
        ],
      },
      resources: [{ id: 'module.user', kind: 'contribution' }],
    }),
    origin: 'user' as const,
    trustTier: 'tofu' as const,
  }
  const activation = await activatePlugin(plugin, {
    surfaces: { iframe: { ui: () => ({ kind: 'frame', entry: './workbench.html' }) } },
  })
  try {
    assert.equal(activation.contributions, 1)
    const entry = uiRegistry
      .listOrdered('learning.workbench')
      .find((item) => item.id === 'module.user')
    assert.ok(entry)
    assert.deepEqual(entry.value, { kind: 'frame', entry: './workbench.html' })
  } finally {
    for (const disposable of activation.disposables.reverse()) disposable.dispose()
  }
  assert.equal(uiRegistry.has('learning.workbench', 'module.user'), false)
})
