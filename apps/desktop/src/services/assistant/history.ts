import type { CitationAssessment } from '@glossa/assistant'
import { isDesktop, assistantSessionEnsure, assistantMessagesList } from '../../lib/api'
import { type AssistantHistoryMessage } from './contracts.ts'

/** 四个入口约定同一个 bookId 会话 id；library 入口使用独立会话。 */
export const assistantSessionId = (bookId: string | null): string =>
  bookId ? `assistant:${bookId}` : 'assistant:library'

export async function ensureAssistantSession(
  bookId: string | null,
  title?: string,
): Promise<string> {
  const id = assistantSessionId(bookId)
  if (isDesktop()) {
    await assistantSessionEnsure(id, bookId ? 'book' : 'library', bookId, title ?? null)
  }
  return id
}

export async function loadAssistantHistory(
  sessionId: string,
  limit = 500,
): Promise<AssistantHistoryMessage[]> {
  const messages = await assistantMessagesList(sessionId, limit)
  const history: AssistantHistoryMessage[] = []
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue
    try {
      const parsed = JSON.parse(message.contentJson) as {
        role?: unknown
        content?: unknown
      }
      if (
        (parsed.role === 'user' || parsed.role === 'assistant') &&
        typeof parsed.content === 'string'
      ) {
        const { sources, sourceLabel, citationAssessment } = metadataFromUi(message.uiJson)
        history.push({
          id: message.id,
          role: parsed.role,
          content: parsed.content,
          ...(sources.length > 0 ? { sources } : {}),
          ...(sourceLabel ? { sourceLabel } : {}),
          ...(citationAssessment ? { citationAssessment } : {}),
        })
      }
    } catch {
      continue
    }
  }
  return history
}

export const MAX_HISTORY_SOURCES = 12

export const normalizeSources = (
  raw: unknown,
  cap = MAX_HISTORY_SOURCES,
): NonNullable<AssistantHistoryMessage['sources']> => {
  if (!Array.isArray(raw)) return []
  const sources: NonNullable<AssistantHistoryMessage['sources']> = []
  for (const source of raw) {
    if (!source || typeof source !== 'object') continue
    const record = source as Record<string, unknown>
    const cfi = typeof record.cfi === 'string' && record.cfi.trim() ? record.cfi : undefined
    const path = typeof record.path === 'string' && record.path.trim() ? record.path : undefined
    const chapterId =
      typeof record.chapterId === 'string' && record.chapterId.trim() ? record.chapterId : undefined
    if (!cfi && !path && !chapterId) continue
    sources.push({
      ...(cfi ? { cfi } : {}),
      ...(path ? { path } : {}),
      ...(typeof record.bookId === 'string' ? { bookId: record.bookId } : {}),
      ...(chapterId ? { chapterId } : {}),
      ...(typeof record.chapterIndex === 'number' ? { chapterIndex: record.chapterIndex } : {}),
      ...(typeof record.text === 'string' ? { text: record.text } : {}),
    })
    if (sources.length >= cap) break
  }
  return sources
}

const metadataFromUi = (
  uiJson: string | null,
): {
  sources: NonNullable<AssistantHistoryMessage['sources']>
  sourceLabel?: string
  citationAssessment?: CitationAssessment
} => {
  if (!uiJson) return { sources: [] }
  try {
    const parsed = JSON.parse(uiJson) as {
      sources?: unknown
      sourceLabel?: unknown
      citationAssessment?: Partial<CitationAssessment>
    }
    const { sourceStatus, support } = parsed.citationAssessment ?? {}
    const citationAssessment =
      (sourceStatus === 'resolved' || sourceStatus === 'partial' || sourceStatus === 'missing') &&
      (support === 'checked-consistent' || support === 'unsupported' || support === 'uncertain')
        ? { sourceStatus, support }
        : undefined
    return {
      citationAssessment,
      sources: normalizeSources(parsed.sources),
      sourceLabel:
        typeof parsed.sourceLabel === 'string' ? parsed.sourceLabel.slice(0, 128) : undefined,
    }
  } catch {
    return { sources: [] }
  }
}

/**
 * 发起一次助手问答：先过统一闸门，再按事件流返回。
 * 离线、未配置、缺 Key、预算不足都在发起请求前直接返回原因，不排队不重放。
 */
/** 会话内固定一个 thread：进程重启后还能从检查点读回未决审批。 */
export const assistantThreadId = (sessionId: string): string => `thread:${sessionId}`
