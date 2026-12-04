import test from 'node:test'
import assert from 'node:assert/strict'
import { pluginCommandViews, type CommandContributionEntry } from './plugin-commands.ts'
import type { CommandContext } from './commands'

const context = (overrides: Partial<CommandContext> = {}): CommandContext => ({
  ready: true,
  hasToc: true,
  assistantAvailable: true,
  learningAvailable: true,
  openPanel: () => {},
  turnPage: () => {},
  closeBook: () => {},
  openLearning: () => {},
  practice: () => {},
  ...overrides,
})

const entry = (
  value: Record<string, unknown>,
  overrides: Partial<CommandContributionEntry> = {},
): CommandContributionEntry => ({
  id: 'demo.note',
  pluginId: 'com.example.demo',
  enabled: true,
  value,
  ...overrides,
})

const names = (id: string) => (id === 'com.example.demo' ? '示例插件' : undefined)

test('插件命令转到命令面板并执行白名单动作', () => {
  const opened: string[] = []
  const views = pluginCommandViews(
    [entry({ title: '打开笔记', action: 'reader.notes', hint: '⌘N', keywords: ['note'] })],
    context({ openPanel: (panel) => opened.push(panel) }),
    names,
  )
  assert.equal(views.length, 1)
  assert.equal(views[0].label, '打开笔记')
  assert.equal(views[0].hint, '⌘N')
  assert.equal(views[0].source, '示例插件')
  assert.deepEqual(views[0].keywords, ['reader.notes', 'note'])
  views[0].onRun()
  assert.deepEqual(opened, ['notes'])
})

test('停用、未声明动作与不可用状态都不出现', () => {
  const entries = [
    entry({ title: '打开笔记', action: 'reader.notes' }, { enabled: false }),
    entry({ title: '打开笔记', action: 'reader.notes' }, { id: 'demo.off' }),
    entry({ title: '打开目录', action: 'reader.toc' }, { id: 'demo.toc' }),
  ]
  const views = pluginCommandViews(entries, context({ hasToc: false }), names)
  assert.deepEqual(
    views.map((view) => view.id),
    ['demo.off'],
  )
})

test('缺标题、未知动作与重复 id 被丢弃', () => {
  const views = pluginCommandViews(
    [
      entry({ action: 'reader.notes' }),
      entry({ title: '未知动作', action: 'reader.eval' }, { id: 'demo.unknown' }),
      entry({ title: '打开知识库', action: 'reader.knowledge' }, { id: 'demo.knowledge' }),
      entry({ title: '重复知识库', action: 'reader.knowledge' }, { id: 'demo.knowledge' }),
    ],
    context(),
    () => undefined,
  )
  assert.deepEqual(
    views.map((view) => view.id),
    ['demo.knowledge'],
  )
  assert.equal(views[0].source, 'com.example.demo')
})
