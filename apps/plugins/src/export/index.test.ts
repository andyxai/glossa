import { deepStrictEqual, strictEqual } from 'node:assert'
import { test } from 'node:test'
import { listExportTargets, registerBuiltinExportPlugins, resolveExportTarget } from './index.ts'

registerBuiltinExportPlugins({
  renderAnnotations: async (_bookId, format) => (format === 'md' ? '- 标注数：3' : '{}'),
  renderExport: async () => ({ content: '', count: 0 }),
})

test('注册五个导出目标，按声明顺序排列', () => {
  deepStrictEqual(
    listExportTargets().map((target) => target.id),
    ['export.markdown', 'export.json', 'export.anki', 'export.obsidian', 'export.readwise'],
  )
})

test('按 id 解析目标，保留扩展名与二进制标记', () => {
  strictEqual(resolveExportTarget('export.anki')?.extension, 'csv')
  strictEqual(resolveExportTarget('export.obsidian')?.binary, true)
  strictEqual(resolveExportTarget('export.missing'), undefined)
})

test('目标自带的计数规则随注册一起生效', () => {
  const markdown = resolveExportTarget('export.markdown')
  strictEqual(markdown?.count?.('- 标注数：3'), 3)
  const json = resolveExportTarget('export.json')
  strictEqual(json?.count?.('{"annotations":[{},{}]}'), 2)
})
