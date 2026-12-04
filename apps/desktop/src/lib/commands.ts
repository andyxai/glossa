import { pluginUiName, pluginUiText } from './plugin-localization.ts'
import { contributions, registerBuiltinUi, uiRegistry, type PluginManifest } from '@glossa/core'
import { pluginCommandViews } from './plugin-commands.ts'
import { userPluginCatalog } from './user-plugins'

export type ReaderPanel =
  | 'search'
  | 'notes'
  | 'bookmarks'
  | 'settings'
  | 'toc'
  | 'shortcuts'
  | 'dictionary'
  | 'assistant'
  | 'knowledge'

export interface CommandContext {
  ready: boolean
  hasToc: boolean
  assistantAvailable: boolean
  learningAvailable: boolean
  /** 平台是否有学习域；移动壳为 false，学习页与练习命令都不出现。 */
  learningPageAvailable?: boolean
  /** 纯图片 / 无文字层时命令直接不出现，避免面板里还能点到已禁用的入口。 */
  searchAvailable?: boolean
  knowledgeAvailable?: boolean
  openPanel(panel: ReaderPanel): void
  turnPage(direction: 1 | -1): void
  closeBook(): void
  openLearning(): void
  practice(kind: 'quiz' | 'feynman' | 'socratic'): void
}

export interface ReaderCommand {
  id: string
  label: string
  hint?: string
  keywords: string[]
  isAvailable?(context: CommandContext): boolean
  run(context: CommandContext): void
}

export interface CommandView {
  id: string
  label: string
  hint?: string
  keywords: string[]
  /** 插件贡献的命令标注来源插件名；宿主内置命令留空。 */
  source?: string
  onRun(): void
}

const commands: ReaderCommand[] = [
  {
    id: 'command.search',
    label: '书内搜索',
    hint: '⌘/Ctrl F',
    keywords: ['search', 'find', '搜索', '查找'],
    isAvailable: ({ searchAvailable }) => searchAvailable !== false,
    run: ({ openPanel }) => openPanel('search'),
  },
  {
    id: 'command.notes',
    label: '笔记与摘录',
    keywords: ['notes', 'annotation', '笔记', '摘录', '标注'],
    run: ({ openPanel }) => openPanel('notes'),
  },
  {
    id: 'command.bookmarks',
    label: '书签',
    keywords: ['bookmark', '书签'],
    run: ({ openPanel }) => openPanel('bookmarks'),
  },
  {
    id: 'command.toc',
    label: '目录',
    keywords: ['toc', 'contents', '目录', '章节'],
    isAvailable: ({ hasToc }) => hasToc,
    run: ({ openPanel }) => openPanel('toc'),
  },
  {
    id: 'command.settings',
    label: '阅读设置',
    keywords: ['settings', 'typography', '设置', '排版', '字号'],
    run: ({ openPanel }) => openPanel('settings'),
  },
  {
    id: 'command.shortcuts',
    label: '键盘快捷键',
    hint: '?',
    keywords: ['keyboard', 'shortcut', '快捷键'],
    run: ({ openPanel }) => openPanel('shortcuts'),
  },
  {
    id: 'command.assistant',
    label: '问助手',
    keywords: ['assistant', 'ask', 'ai', '助手', '问答', '提问'],
    isAvailable: ({ assistantAvailable }) => assistantAvailable,
    run: ({ openPanel }) => openPanel('assistant'),
  },
  {
    id: 'command.knowledge',
    label: '知识库',
    keywords: ['knowledge', 'wiki', 'concept', 'graph', '知识库', '编译', '概念', '图谱'],
    isAvailable: ({ knowledgeAvailable }) => knowledgeAvailable !== false,
    run: ({ openPanel }) => openPanel('knowledge'),
  },
  {
    id: 'command.dictionary',
    label: '本地词典',
    keywords: ['dictionary', 'lookup', '词典', '查词'],
    run: ({ openPanel }) => openPanel('dictionary'),
  },
  {
    id: 'command.learning',
    label: '学习页',
    keywords: ['learning', 'review', 'mastery', 'stats', '学习', '复习', '掌握度', '统计'],
    isAvailable: ({ learningPageAvailable }) => learningPageAvailable !== false,
    run: ({ openLearning }) => openLearning(),
  },
  {
    id: 'command.practice-quiz',
    label: '考我',
    hint: '选中原文',
    keywords: ['quiz', 'test', '考', '出题', '检验'],
    isAvailable: ({ ready, learningAvailable, learningPageAvailable }) =>
      ready && learningAvailable && learningPageAvailable !== false,
    run: ({ practice }) => practice('quiz'),
  },
  {
    id: 'command.practice-feynman',
    label: '讲一遍',
    hint: '选中原文',
    keywords: ['feynman', 'explain', '费曼', '讲一遍', '讲述', '复述'],
    isAvailable: ({ ready, learningAvailable, learningPageAvailable }) =>
      ready && learningAvailable && learningPageAvailable !== false,
    run: ({ practice }) => practice('feynman'),
  },
  {
    id: 'command.practice-socratic',
    label: '苏格拉底',
    hint: '选中原文',
    keywords: ['socratic', 'question', '苏格拉底', '追问', '引导'],
    isAvailable: ({ ready, learningAvailable, learningPageAvailable }) =>
      ready && learningAvailable && learningPageAvailable !== false,
    run: ({ practice }) => practice('socratic'),
  },
  {
    id: 'command.next-page',
    label: '下一页',
    hint: '→',
    keywords: ['next', 'page', '下一页', '翻页'],
    isAvailable: ({ ready }) => ready,
    run: ({ turnPage }) => turnPage(1),
  },
  {
    id: 'command.prev-page',
    label: '上一页',
    hint: '←',
    keywords: ['previous', 'page', '上一页', '翻页'],
    isAvailable: ({ ready }) => ready,
    run: ({ turnPage }) => turnPage(-1),
  },
  {
    id: 'command.back-library',
    label: '返回书库',
    hint: 'Esc',
    keywords: ['library', 'back', '书库', '返回'],
    run: ({ closeBook }) => closeBook(),
  },
]

const commandManifest: PluginManifest = {
  id: 'builtin.reader-commands',
  name: '阅读器命令',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/reader-commands.js',
  provides: [],
  contributes: {
    ui: commands.map((command) => ({ slot: 'command.palette', id: command.id })),
  },
  permissions: { required: [] },
}

const pending = commands
  .filter((command) => !uiRegistry.has('command.palette', command.id))
  .map((command, index) => ({
    slot: 'command.palette' as const,
    id: command.id,
    order: (index + 1) * 10,
    value: command,
  }))

if (pending.length > 0) {
  registerBuiltinUi(commandManifest, pending)
}

/** 按当前阅读状态解析命令面板条目；不可用命令（无目录、未就绪）直接不出现。 */
export const commandPaletteItems = (context: CommandContext): CommandView[] => {
  const plugins = new Map(userPluginCatalog().map((plugin) => [plugin.id, plugin]))
  const pluginCommands = pluginCommandViews(
    contributions.listEnabled('commands'),
    context,
    (pluginId) => {
      const plugin = plugins.get(pluginId)
      return plugin && pluginUiName(plugin.manifest, plugin.name)
    },
    (pluginId, id, fallback) => pluginUiText(plugins.get(pluginId)?.manifest, id, fallback),
  )
  return [
    ...uiRegistry
      .listEnabledOrdered<ReaderCommand>('command.palette')
      .map((entry) => entry.value)
      .filter((command) => command.isAvailable?.(context) !== false)
      .map((command) => ({
        id: command.id,
        label: command.label,
        hint: command.hint,
        keywords: command.keywords,
        onRun: () => command.run(context),
      })),
    ...pluginCommands,
  ]
}
