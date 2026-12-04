import { pluginUiName, pluginUiText } from '../../lib/plugin-localization.ts'
import { userPluginCatalog } from '../../lib/user-plugins'
import { pluginToolModelName } from '../../lib/plugin-tool-names.ts'
import {
  type AssistantRunScope,
  type AssistantHistoryMessage,
} from '../../services/assistant/contracts.ts'
import { type AssistantPractice, type UiMessage, type Citation, type ToolRun } from './contracts.ts'
import { translate } from '../../lib/i18n'
import { type ReactNode, useMemo } from 'react'
import { type ToolAuditRow } from '../../lib/learning-api'
import { type AiGateResult } from '../../services/ai/settings.ts'
import { renderAssistantMarkdown } from '../../lib/knowledge-markdown'

export const TOOL_LABELS: Record<string, string> = {
  search_text: '检索原文',
  search_annotations: '检索标注',
  read_wiki: '读取知识库',
  get_context: '读取上下文',
  lookup_concept: '查找概念',
  project_list: '读项目列表',
  project_get: '读项目详情',
  library_books: '查书库',
  book_chapters: '读章目录',
  compile_status: '查看编译进度',
  add_to_review: '加入复习',
  create_concept_card: '建概念卡',
  update_wiki: '改写知识页',
  save_note: '保存笔记',
  start_compile: '发起编译',
  project_create: '新建项目',
  project_update: '修改项目',
  project_books_set: '调整书单',
  project_scan: '读文件夹预览',
  project_import_folder: '导入文件夹',
}

/** 第三方能力的模型函数名带哈希后缀，界面按清单换回可读名称。 */
export const pluginToolLabel = (name: string): string | undefined => {
  for (const plugin of userPluginCatalog()) {
    for (const tool of plugin.manifest.contributes?.tools ?? []) {
      if (typeof tool?.id !== 'string') continue
      if (pluginToolModelName(tool.id) !== name) continue
      return translate('{message}（{detail}）', {
        message: pluginUiText(plugin.manifest, `tools.${tool.id}.displayname`, tool.displayName),
        detail: pluginUiName(plugin.manifest, plugin.name),
      })
    }
  }
  return undefined
}

export const approvalArgsPreview = (args: Record<string, unknown>): string => {
  try {
    const text = JSON.stringify(args)
    return text.length > 300 ? `${text.slice(0, 300)}…` : text
  } catch {
    return '{}'
  }
}

export const WRITE_TOOL_LABELS: Record<string, string> = {
  add_to_review: '加入复习',
  create_concept_card: '建概念卡',
  update_wiki: '改写知识页',
  save_note: '保存笔记',
  start_compile: '发起编译',
  project_create: '新建项目',
  project_update: '修改项目',
  project_books_set: '调整书单',
  project_import_folder: '导入文件夹',
}

export const SCOPE_LABELS: Record<AssistantRunScope, string> = {
  paragraph: '选中段落',
  chapter: '当前章节',
  book: '本书',
  library: '书库',
}

/** 本期只开放「答 / 练 / 部分写」；其余动作按设计稿占位，灰显并说明原因。 */
export const FUTURE_ACTION_GROUPS: Array<{ group: string; items: string[] }> = [
  { group: '办', items: ['整理本章疑问', '跨书对照', '生成学习计划'] },
]

export const PRACTICE_ITEMS: Array<{ id: AssistantPractice; label: string; hint: string }> = [
  { id: 'quiz', label: '考我 1 题', hint: '用当前选区或本章出题' },
  { id: 'explain', label: '讲一遍', hint: '进入费曼工作台' },
  { id: 'socratic', label: '苏格拉底', hint: '先追问，答不出再直答' },
]

export const SUGGESTIONS: Record<AssistantRunScope, string[]> = {
  paragraph: ['解释这段原文', '这段论证的关键前提是什么', '给我一个生活化的例子'],
  chapter: ['总结这一章的要点', '列出本章出现的概念', '这一章和前面哪里呼应'],
  book: ['这本书的核心概念是什么', '梳理主要论证脉络', '哪些观点有原文支撑'],
  library: ['帮我回顾最近在读的书', '书库里哪些书讲同一主题', '下一步该复习什么'],
}

/** 复习排期属学习域，移动端不读学习记录，这些快捷提问不出现。 */
export const LEARNING_SUGGESTIONS = new Set(['下一步该复习什么'])

export const historyToMessages = (history: AssistantHistoryMessage[]): UiMessage[] =>
  history.map((message, index) => ({
    // 保留存储 id，请求期压缩据此判断会话摘要是否已覆盖到切点。
    id: message.id ?? `history-${index}`,
    role: message.role as 'user' | 'assistant',
    content: message.content,
    sourceLabel: message.sourceLabel,
    citationAssessment: message.citationAssessment,
    tools: [],
    citations: message.sources ? citationsOf({ sources: message.sources }) : [],
    status: 'done',
  }))

export const chapterLabel = (index?: number): string =>
  typeof index === 'number'
    ? translate('第 {chapter} 章', { chapter: index + 1 })
    : translate('原文')

/**
 * 确认弹窗里需要强调参数值（<strong>）。用标记占位翻译后再切分，
 * 保证不同语序下强调位置仍然正确。
 */
const EMPHASIS_MARKER = '\u0000'

export const emphasized = (source: string, param: string, value: ReactNode): ReactNode => {
  const [before, after = ''] = translate(source, { [param]: EMPHASIS_MARKER }).split(
    EMPHASIS_MARKER,
  )
  return (
    <>
      {before}
      <strong>{value}</strong>
      {after}
    </>
  )
}

export const snippetOf = (text?: string): string => {
  if (!text) return ''
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > 60 ? `${single.slice(0, 60)}…` : single
}

export const hitsOf = (result: unknown): number | undefined => {
  if (!result || typeof result !== 'object') return undefined
  const record = result as { hits?: unknown; sources?: unknown }
  if (Array.isArray(record.hits)) return record.hits.length
  if (Array.isArray(record.sources)) return record.sources.length
  return undefined
}

/** 工具结果里的 sources 是唯一可信的引用来源；正文里出现 CFI 不算引用。 */
export const citationsOf = (result: unknown): Citation[] => {
  if (!result || typeof result !== 'object') return []
  const sources = (result as { sources?: unknown }).sources
  if (!Array.isArray(sources)) return []
  const found: Citation[] = []
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue
    const record = source as Record<string, unknown>
    const cfi = typeof record.cfi === 'string' ? record.cfi.trim() : ''
    const path = typeof record.path === 'string' ? record.path.trim() : ''
    const bookId = typeof record.bookId === 'string' ? record.bookId : undefined
    const chapterId =
      typeof record.chapterId === 'string' && record.chapterId.trim() ? record.chapterId : undefined
    const chapterIndex = typeof record.chapterIndex === 'number' ? record.chapterIndex : undefined
    const detail = typeof record.text === 'string' ? record.text : undefined
    if (path) {
      found.push({
        key: `wiki:${bookId ?? ''}:${path}`,
        label: translate('知识库'),
        detail: path,
        bookId,
        chapterId,
        wikiPath: path,
        cfi: cfi || undefined,
      })
      continue
    }
    if (cfi) {
      found.push({
        key: cfi,
        cfi,
        bookId,
        chapterId,
        chapterIndex,
        label: chapterLabel(chapterIndex),
        detail,
      })
      continue
    }
    // 全库检索的章节命中只有 chapterId，没有 CFI；打开书时按章定位。
    if (chapterId && bookId) {
      found.push({
        key: `chapter:${bookId}:${chapterId}`,
        bookId,
        chapterId,
        chapterIndex,
        label: chapterLabel(chapterIndex),
        detail,
      })
    }
  }
  return found
}

export const mergeCitations = (current: Citation[], incoming: Citation[]): Citation[] => {
  if (incoming.length === 0) return current
  const seen = new Set(current.map((item) => item.key))
  const merged = [...current]
  for (const item of incoming) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    merged.push(item)
  }
  return merged.slice(0, 12)
}

export const upsertTool = (tools: ToolRun[], next: ToolRun): ToolRun[] => {
  const index = tools.findIndex((tool) => tool.id === next.id)
  if (index === -1) return [...tools, next]
  const copy = [...tools]
  copy[index] = { ...copy[index], ...next }
  return copy
}

export const auditSummary = (row: ToolAuditRow): string => {
  try {
    const args = JSON.parse(row.argsJson) as Record<string, unknown>
    if (row.toolId === 'add_to_review') {
      return typeof args.entityId === 'string'
        ? translate('概念 {id}', { id: args.entityId })
        : translate('加入复习')
    }
    if (row.toolId === 'create_concept_card') {
      const definition = typeof args.definition === 'string' ? args.definition : ''
      return definition.length > 48
        ? `${definition.slice(0, 48)}…`
        : definition || translate('概念卡')
    }
    if (row.toolId === 'update_wiki') {
      return typeof args.path === 'string' ? args.path : translate('知识页')
    }
    if (row.toolId === 'save_note') {
      const note = typeof args.note === 'string' ? args.note : ''
      return note.length > 48 ? `${note.slice(0, 48)}…` : note || translate('笔记')
    }
    if (row.toolId === 'start_compile') {
      return translate('知识编译')
    }
    return row.argsJson.slice(0, 48)
  } catch {
    return row.argsJson.slice(0, 48)
  }
}

export const auditTime = (ms: number): string => {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export const gateHint = (gate: AiGateResult, supportsLocalModels: boolean): string => {
  switch (gate.code) {
    case 'offline':
      return translate('恢复网络后再试；离线时不排队、不重放。')
    case 'not_configured':
    case 'missing_key':
      return supportsLocalModels
        ? translate('在「设置 → AI 服务」填写服务商与 API Key 后再试；本地模型可勾选「无需 Key」。')
        : translate('在「设置 → AI 与模型」填写在线服务商与 API Key 后再试。')
    case 'daily_limit':
      return translate('今日调用次数已达上限，可在「设置 → AI 服务」调高或设为不限。')
    case 'not_desktop':
      return translate('该能力依赖本机钥匙串与网络，仅在桌面应用中可用。')
    default:
      return translate('调整配置后再试。')
  }
}

/** 助手回答按 Markdown 渲染；流式期间内容逐段增长，按内容 memo 避免重复解析旧消息。 */
export const AssistantMarkdown = ({ content }: { content: string }) => {
  const html = useMemo(() => renderAssistantMarkdown(content), [content])
  return <div className="assistant-markdown" dangerouslySetInnerHTML={{ __html: html }} />
}
