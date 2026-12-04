import type { CommandAction } from '@glossa/plugin-api'
import type { CommandContext, CommandView } from './commands'

/** 宿主命令面板里的动作实现；插件只能按 `COMMAND_ACTIONS` 选一个，不能自带代码。 */
export const COMMAND_ACTION_RUNNERS: Record<CommandAction, (context: CommandContext) => void> = {
  'reader.search': ({ openPanel }) => openPanel('search'),
  'reader.notes': ({ openPanel }) => openPanel('notes'),
  'reader.bookmarks': ({ openPanel }) => openPanel('bookmarks'),
  'reader.toc': ({ openPanel }) => openPanel('toc'),
  'reader.settings': ({ openPanel }) => openPanel('settings'),
  'reader.shortcuts': ({ openPanel }) => openPanel('shortcuts'),
  'reader.dictionary': ({ openPanel }) => openPanel('dictionary'),
  'reader.assistant': ({ openPanel }) => openPanel('assistant'),
  'reader.knowledge': ({ openPanel }) => openPanel('knowledge'),
  'reader.learning': ({ openLearning }) => openLearning(),
  'reader.quiz': ({ practice }) => practice('quiz'),
  'reader.feynman': ({ practice }) => practice('feynman'),
  'reader.socratic': ({ practice }) => practice('socratic'),
  'reader.nextPage': ({ turnPage }) => turnPage(1),
  'reader.prevPage': ({ turnPage }) => turnPage(-1),
  'reader.library': ({ closeBook }) => closeBook(),
}

export interface CommandContributionEntry {
  id: string
  pluginId: string
  enabled: boolean
  value: unknown
}

/** 与内置命令同一套可用性判断：无目录、未就绪或功能不可用时命令不出现。 */
const actionAvailable = (action: CommandAction, context: CommandContext): boolean => {
  switch (action) {
    case 'reader.toc':
      return context.hasToc
    case 'reader.assistant':
      return context.assistantAvailable
    case 'reader.search':
      return context.searchAvailable !== false
    case 'reader.knowledge':
      return context.knowledgeAvailable !== false
    case 'reader.quiz':
    case 'reader.feynman':
    case 'reader.socratic':
      return context.ready && context.learningAvailable
    case 'reader.nextPage':
    case 'reader.prevPage':
      return context.ready
    default:
      return true
  }
}

const text = (value: unknown, limit: number): string | undefined =>
  typeof value === 'string' && value.trim() !== '' && value.length <= limit ? value : undefined

/**
 * 把插件声明的命令转成命令面板条目。
 * 只接受白名单动作与完整字段；同一 id 只保留首个启用项，坏条目静默丢弃
 * （清单校验已经拦过一轮，这里防的是运行期贡献表被别的模块塞入）。
 */
export const pluginCommandViews = (
  entries: readonly CommandContributionEntry[],
  context: CommandContext,
  nameOf: (pluginId: string) => string | undefined,
  localize: (pluginId: string, key: string, fallback: string) => string = (_, __, fallback) =>
    fallback,
): CommandView[] => {
  const seen = new Set<string>()
  const views: CommandView[] = []
  for (const entry of entries) {
    if (!entry.enabled || seen.has(entry.id)) continue
    const value =
      entry.value && typeof entry.value === 'object' && !Array.isArray(entry.value)
        ? (entry.value as Record<string, unknown>)
        : {}
    const title = text(value.title, 40)
    const action = value.action
    if (typeof action !== 'string' || !(action in COMMAND_ACTION_RUNNERS)) continue
    if (!title || !actionAvailable(action as CommandAction, context)) continue
    seen.add(entry.id)
    const keywords = Array.isArray(value.keywords)
      ? value.keywords.filter(
          (item): item is string => typeof item === 'string' && item.length <= 24,
        )
      : []
    const hint = text(value.hint, 24)
    views.push({
      id: entry.id,
      label: localize(entry.pluginId, `commands.${entry.id}.title`, title),
      hint: hint && localize(entry.pluginId, `commands.${entry.id}.hint`, hint),
      keywords: [action, ...keywords],
      source: nameOf(entry.pluginId) ?? entry.pluginId,
      onRun: () => COMMAND_ACTION_RUNNERS[action as CommandAction](context),
    })
  }
  return views
}
