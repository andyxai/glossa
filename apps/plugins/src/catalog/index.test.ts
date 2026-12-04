import { strictEqual } from 'node:assert'
import { test } from 'node:test'
import { builtinCapabilityPlugin } from './index.ts'

const tools = builtinCapabilityPlugin.manifest.contributes?.tools ?? []

test('内置功能覆盖书库、书架、阅读、知识、学习五个模块', () => {
  const modules = new Set(tools.map((tool) => tool.module))
  strictEqual(modules.size, 5)
  for (const module of ['library', 'shelf', 'reader', 'knowledge', 'learning']) {
    strictEqual(modules.has(module as 'library'), true, module)
  }
})

test('内置条目只做界面目录，不进助手工具表', () => {
  for (const tool of tools) {
    strictEqual(tool.exposure, 'manual', tool.id)
    strictEqual(tool.provider, undefined, tool.id)
  }
})

test('工具 id 唯一且带命名空间', () => {
  const ids = tools.map((tool) => tool.id)
  strictEqual(new Set(ids).size, ids.length)
  for (const id of ids) {
    strictEqual(/^core\.[a-z]+(?:\.[a-z-]+)+$/.test(id), true, id)
  }
})
