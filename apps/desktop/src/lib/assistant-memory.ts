/**
 * 桌面端记忆端口：把 IPC 包装成 `createMemoryHost` 需要的形状。
 *
 * 记忆逻辑本身在 `@glossa/assistant`（不碰 Tauri）；
 * 这里只做参数转接，保持「二期包只在组合根引入」的边界。
 */
import {
  assistantEpisodeGet,
  assistantEpisodeUpsert,
  assistantMemoriesArchive,
  assistantMemoriesList,
  assistantMemoriesListDeleted,
  assistantMemoriesTouch,
  assistantMemoryUpsert,
  assistantMessagesList,
} from './api'

type MemoryScope = 'book' | 'library'

export interface AssistantMemoryPorts {
  listMessages(
    sessionId: string,
    limit: number,
  ): Promise<Array<{ id: string; role: string; contentJson: string; createdAt: number }>>
  getEpisode(sessionId: string): Promise<{
    coveredUntil: string
    summary: string
    coveredCount: number
    sourceHash: string
  } | null>
  upsertEpisode(input: {
    sessionId: string
    coveredUntil: string
    coveredCount: number
    sourceHash: string
    summary: string
    updatedAt: number
  }): Promise<unknown>
  listMemories(
    scope: MemoryScope,
    bookId: string | null,
    limit: number,
  ): Promise<
    Array<{
      id: string
      scope: MemoryScope
      bookId: string | null
      kind: 'fact' | 'preference'
      content: string
      status: string
      createdAt: number
      lastUsedAt: number | null
      useCount: number
    }>
  >
  upsertMemory(input: {
    id: string
    scope: MemoryScope
    bookId: string | null
    kind: 'fact' | 'preference'
    content: string
    sourceSessionId: string
    sourceMessageId: string
    confidence: number
    createdAt: number
  }): Promise<unknown>
  touchMemories(ids: string[], now: number): Promise<unknown>
  archiveMemories(before: number, maxUse: number): Promise<unknown>
  listDeletedMemories(
    scope: MemoryScope,
    bookId: string | null,
    limit: number,
  ): Promise<Array<{ content: string; kind: 'fact' | 'preference' }>>
}

export const assistantMemoryPorts: AssistantMemoryPorts = {
  listMessages: (sessionId, limit) => assistantMessagesList(sessionId, limit),
  getEpisode: (sessionId) => assistantEpisodeGet(sessionId),
  upsertEpisode: (input) => assistantEpisodeUpsert(input),
  listMemories: (scope, bookId, limit) => assistantMemoriesList(scope, bookId, limit),
  upsertMemory: (input) => assistantMemoryUpsert(input),
  touchMemories: (ids, now) => assistantMemoriesTouch(ids, now),
  archiveMemories: (before, maxUse) => assistantMemoriesArchive(before, maxUse),
  listDeletedMemories: (scope, bookId, limit) => assistantMemoriesListDeleted(scope, bookId, limit),
}
