import { type Chapter } from '../../lib/types'
import { type ReadingBound } from '@glossa/knowledge'
import { type ChatMessage, trimHistory, untrustedContext } from '@glossa/assistant'
import { chunkContext } from '../../lib/api'
import { type AssistantAskInput } from './contracts.ts'

export const chapterIndexAtFraction = (
  chapters: Chapter[],
  fraction: number,
): number | undefined => {
  const total = chapters.reduce((sum, chapter) => sum + Math.max(0, chapter.charCount), 0)
  if (total <= 0) return undefined
  const offset = Math.min(Math.max(fraction, 0), 1) * total
  let found: number | undefined
  for (const chapter of chapters) {
    if (chapter.charCount <= 0) continue
    if (offset >= chapter.charStart && offset < chapter.charStart + chapter.charCount) {
      return chapter.idx
    }
    if (offset >= chapter.charStart) found = chapter.idx
  }
  return found
}

export const beyondBound = (
  chapterIndex: number | null | undefined,
  charStart: number | null | undefined,
  bound: ReadingBound | undefined,
): boolean => {
  if (!bound || chapterIndex === null || chapterIndex === undefined) return false
  if (chapterIndex > bound.chapterIndex) return true
  if (chapterIndex < bound.chapterIndex) return false
  if (typeof bound.charStart !== 'number') return false
  return typeof charStart !== 'number' || charStart >= bound.charStart
}

/** 目录、扉页这类前置页会把后面所有章节标题摊开，有阅读位置时不能当检索材料。 */
const OUTLINE_LABELS = new Set(['目录', 'contents', 'table of contents', '扉页', '版权'])

export const outlineChapters = (
  chapters: readonly Chapter[],
  bound: ReadingBound | undefined,
): Set<number> =>
  bound
    ? new Set(
        chapters
          .filter((chapter) => OUTLINE_LABELS.has(chapter.label.trim().toLowerCase()))
          .map((chapter) => chapter.idx),
      )
    : new Set<number>()

export async function buildAssistantBaseMessages(input: AssistantAskInput): Promise<ChatMessage[]> {
  // 稳定前缀在前（摘要与历史），变量上下文在后：阅读进度和页上下文每章/
  // 每页都会变，放在历史前面会让服务商前缀缓存整段失效。
  const messages: ChatMessage[] = []
  if (input.history?.length) {
    // 摘要以 system 消息存在，trimHistory 只管对话，不能把摘要裁掉。
    const summaries = input.history.filter((message) => message.role === 'system')
    messages.push(...summaries, ...trimHistory(input.history))
  }
  if (input.bound) {
    messages.push({
      role: 'system',
      content: `读者当前阅读到第 ${input.bound.chapterIndex + 1} 章；不得引用更靠后的原文。`,
    })
  }
  if (input.cfi) {
    const context = await chunkContext(input.bookId, input.cfi, 600, 900)
    if (context && !beyondBound(context.chapterIndex, context.charStart, input.bound)) {
      messages.push({
        role: 'system',
        content: untrustedContext([{ text: context.text, source: 'book' }]),
      })
    }
  }
  return messages
}
