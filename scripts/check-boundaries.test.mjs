import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkBoundaries, cyclesOf, dependenciesOf } from './lib/boundaries.mjs'

test('AST 区分类型、混合、无绑定与动态导入，不匹配注释或字符串', () => {
  const refs = dependenciesOf(`
    // import 'bad-comment'
    const text = "import('bad-string')"
    import type { A } from 'types-a'
    import { type B } from 'types-b'
    export type { C } from 'types-c'
    import { type D, runtime } from 'mixed'
    import 'side-effect'
    const lazy = import('lazy')
    type T = import('type-query').T
    const cjs = require('cjs')
  `)
  assert.deepEqual(
    refs.map(({ specifier, typeOnly }) => [specifier, typeOnly]),
    [
      ['types-a', true],
      ['types-b', true],
      ['types-c', true],
      ['mixed', false],
      ['side-effect', false],
      ['lazy', false],
      ['type-query', true],
      ['cjs', false],
    ],
  )
})

test('相对路径、动态导入和反向依赖不能绕过分层检查', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-boundaries-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (name, text) => {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  write(
    'packages/knowledge/package.json',
    JSON.stringify({ name: '@glossa/knowledge', exports: { '.': './src/index.ts' } }),
  )
  write('packages/knowledge/src/index.ts', 'export const query = 1')
  write(
    'apps/desktop/src/components/Page.ts',
    "import '../../../../packages/knowledge/src/index.ts'",
  )
  write('apps/desktop/src/lib/port.ts', "void import('../services/session.ts')")
  write('apps/desktop/src/services/session.ts', "import '../components/Page.ts'")
  const result = checkBoundaries(root)
  assert.ok(result.violations.some((item) => item.includes('禁止相对路径穿透')))
  assert.ok(result.violations.some((item) => item.includes('领域运行时只能')))
  assert.ok(result.violations.some((item) => item.includes('底层端口与工具不得反向')))
  assert.ok(result.violations.some((item) => item.includes('应用服务不得反向')))
})

test('循环依赖报告完整回路，并允许无环共享依赖', () => {
  assert.deepEqual(
    cyclesOf(
      new Map([
        ['a', ['b']],
        ['b', ['a']],
      ]),
    ),
    [['a', 'b', 'a']],
  )
  assert.deepEqual(
    cyclesOf(
      new Map([
        ['a', ['c']],
        ['b', ['c']],
        ['c', []],
      ]),
    ),
    [],
  )
})
