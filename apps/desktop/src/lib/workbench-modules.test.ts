import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeWorkbench, isHostWorkbench, selectWorkbenchModule } from './workbench-modules.ts'

const frameValue = {
  kind: 'frame',
  pluginId: 'com.example.workbench',
  version: '1.0.0',
  entry: './workbench.html',
  title: '插件工作台',
  manifest: { id: 'com.example.workbench' },
}

const hostValue = {
  kind: 'host',
  moduleId: 'module.builtin.feynman',
  title: '费曼讲述',
  render: () => null,
}

test('工作台槽位只收可挂载的 host/frame 模块', () => {
  const modules = describeWorkbench([
    { id: 'module.builtin.feynman', value: hostValue },
    { id: 'com.example.workbench', value: frameValue },
    { id: 'broken.host', value: { kind: 'host', moduleId: 'x' } },
    { id: 'broken.frame', value: { ...frameValue, entry: 42 } },
    { id: 'other', value: { kind: 'settings-section' } },
    { id: 'empty', value: null },
  ])
  assert.deepEqual(
    modules.map((module) => [module.id, module.kind, module.title]),
    [
      ['module.builtin.feynman', 'host', '费曼讲述'],
      ['com.example.workbench', 'frame', '插件工作台'],
    ],
  )
  const host = modules[0]
  assert.equal(host.kind, 'host')
  if (host.kind === 'host') assert.equal(host.module.moduleId, 'module.builtin.feynman')
})

test('host 模块缺标题时回退到注册 id', () => {
  const [module] = describeWorkbench([
    {
      id: 'module.untitled',
      value: { kind: 'host', moduleId: 'module.untitled', render: () => null },
    },
  ])
  assert.equal(module.title, 'module.untitled')
})

test('host 判定要求 render 可调用，避免挂载期崩溃', () => {
  assert.equal(isHostWorkbench(hostValue), true)
  assert.equal(isHostWorkbench({ kind: 'host', moduleId: 'x', render: null }), false)
  assert.equal(isHostWorkbench(frameValue), false)
})

test('选择保留当前模块，否则优先内置模块，最后回退首个', () => {
  const modules = describeWorkbench([
    { id: 'com.example.workbench', value: frameValue },
    { id: 'module.builtin.feynman', value: hostValue },
  ])
  assert.equal(
    selectWorkbenchModule(modules, 'module.builtin.feynman', null),
    'module.builtin.feynman',
  )
  assert.equal(
    selectWorkbenchModule(modules, 'module.builtin.feynman', 'com.example.workbench'),
    'com.example.workbench',
  )
  assert.equal(
    selectWorkbenchModule(modules, 'module.builtin.feynman', 'module.removed'),
    'module.builtin.feynman',
  )
  assert.equal(selectWorkbenchModule(modules, 'module.absent', null), 'com.example.workbench')
  assert.equal(selectWorkbenchModule([], 'module.builtin.feynman', null), null)
})
