/**
 * 记忆宿主：把纯逻辑接到具体存储与模型上。
 *
 * 这一层不碰 Tauri/SQLite：消息、摘要、记忆、使用记录都由端口注入，
 * 桌面端在组合根把 IPC 包成端口，测试可以直接给内存实现。
 * 设计见 docs/assistant-skill-memory-v2.md §4。
 */
import type { ChatMessage, Gateway } from '../events.ts'
import { buildCompactionPrompt } from './compaction.ts'
import {
  EPISODE_SUMMARY_CHARS,
  SIMILARITY_THRESHOLD,
  STALE_DAYS,
  buildConsolidationPrompt,
  buildMemoryBlock,
  dedupeMemories,
  episodeIsFresh,
  hashSource,
  mergeFacts,
  parseConsolidatedFacts,
  selectMemoriesForInjection,
  shouldConsolidate,
  type ConsolidationMessage,
} from './memory.ts'

export type MemoryScope = 'book' | 'library'

export interface MemoryHostMessage {
  id: string
  role: string
  contentJson: string
  createdAt: number
}

export interface MemoryHostEpisode {
  /** 已覆盖的最后一条消息 id；用于判断新增条数，比 coveredCount 抗截断。 */
  coveredUntil: string
  summary: string
  coveredCount: number
  sourceHash: string
}

export interface MemoryHostMemory {
  id: string
  scope: MemoryScope
  bookId: string | null
  kind: 'fact' | 'preference'
  content: string
  status: string
  createdAt: number
  lastUsedAt: number | null
  useCount: number
}

export interface MemoryEpisodeUpsert {
  sessionId: string
  coveredUntil: string
  coveredCount: number
  sourceHash: string
  summary: string
  updatedAt: number
}

export interface MemoryUpsert {
  id: string
  scope: MemoryScope
  bookId: string | null
  kind: 'fact' | 'preference'
  content: string
  sourceSessionId: string
  sourceMessageId: string
  confidence: number
  createdAt: number
}

export interface MemoryHostPorts {
  listMessages(sessionId: string, limit: number): Promise<MemoryHostMessage[]>
  getEpisode(sessionId: string): Promise<MemoryHostEpisode | null>
  upsertEpisode(input: MemoryEpisodeUpsert): Promise<unknown>
  listMemories(
    scope: MemoryScope,
    bookId: string | null,
    limit: number,
  ): Promise<MemoryHostMemory[]>
  upsertMemory(input: MemoryUpsert): Promise<unknown>
  /** 注入即刷新使用记录；实现方可以吞错。 */
  touchMemories(ids: string[], now: number): Promise<unknown>
  archiveMemories(before: number, maxUse: number): Promise<unknown>
  /** 已删除的记忆正文；用于阻止巩固把同一内容重新写回。 */
  listDeletedMemories(
    scope: MemoryScope,
    bookId: string | null,
    limit: number,
  ): Promise<Array<{ content: string; kind: 'fact' | 'preference' }>>
}

export interface MemoryHostOptions {
  ports: MemoryHostPorts
  /** 单次读取的会话消息上限；缺省 2000。 */
  messageLimit?: number
  /** 单次列出的记忆上限；缺省 50。 */
  memoryLimit?: number
  /** 空闲淘汰的扫描间隔；缺省 1 小时。 */
  archiveIntervalMs?: number
  now?: () => number
}

export interface MemoryLoadInput {
  sessionId: string
  scope: MemoryScope
  bookId?: string
}

export interface MemoryLoadResult {
  block: string
  memoryIds: string[]
}

export interface SaveEpisodeInput {
  sessionId: string
  summary: string
  /** 摘要覆盖到的最后一条消息 id（必须是存储 id）。 */
  coveredUntil: string
}

export interface MemorySuppressedInput {
  scope: MemoryScope
  bookId?: string
}

export interface ConsolidateInput {
  sessionId: string
  scope: MemoryScope
  bookId?: string
  gateway: Gateway
  /** 每次模型调用前问一次预算；拒绝就跳过对应步骤。 */
  checkBudget: () => boolean
  language?: string
  /** 结束回调：是否实际写入（事实或摘要）。进程内调度用它回收补算任务。 */
  onSettled?: (written: boolean) => void
}

const parseContent = (contentJson: string): string => {
  try {
    const value = JSON.parse(contentJson) as { content?: unknown }
    return typeof value?.content === 'string' ? value.content : ''
  } catch {
    return ''
  }
}

const randomId = (): string => {
  const uuid = globalThis.crypto?.randomUUID?.()
  return uuid
    ? `mem:${uuid}`
    : `mem:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

const cloneSignalGuard = (ms: number): { signal: AbortSignal; done: () => void } => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return { signal: controller.signal, done: () => clearTimeout(timer) }
}

export interface MemoryHost {
  load(input: MemoryLoadInput): Promise<MemoryLoadResult>
  schedule(input: ConsolidateInput): void
  /** 等待一次巩固完成；未满足门槛或已有同会话任务在跑时返回 false。 */
  consolidateNow(input: ConsolidateInput): Promise<boolean>
  /** 请求期摘要落库：下一轮优先复用它，避免同一段历史反复压缩。 */
  saveEpisode(input: SaveEpisodeInput): Promise<void>
  /** 用户已删除的记忆正文；请求期摘要与巩固都不再写回。 */
  suppressed(input: MemorySuppressedInput): Promise<string[]>
}

export function createMemoryHost(options: MemoryHostOptions): MemoryHost {
  const { ports } = options
  const messageLimit = options.messageLimit ?? 2000
  const memoryLimit = options.memoryLimit ?? 50
  const archiveIntervalMs = options.archiveIntervalMs ?? 60 * 60 * 1000
  const now = options.now ?? Date.now
  const running = new Set<string>()
  let lastArchiveScan = 0

  const archiveIfDue = (at: number): void => {
    if (at - lastArchiveScan < archiveIntervalMs) return
    lastArchiveScan = at
    void ports.archiveMemories(at - STALE_DAYS * 86_400_000, 1).catch(() => undefined)
  }

  const load = async (input: MemoryLoadInput): Promise<MemoryLoadResult> => {
    const at = now()
    try {
      const bookId = input.scope === 'book' ? (input.bookId ?? null) : null
      // 偏好统一写在 library；本书会话同时读 book 与 library，换一本书也能用。
      const [episode, primary, shared] = await Promise.all([
        ports.getEpisode(input.sessionId),
        ports.listMemories(input.scope, bookId, memoryLimit),
        input.scope === 'book'
          ? ports.listMemories('library', null, memoryLimit)
          : Promise.resolve([]),
      ])
      const selected = selectMemoriesForInjection(dedupeMemories([...primary, ...shared]), {
        now: at,
      })
      archiveIfDue(at)
      if (selected.length > 0) {
        void ports
          .touchMemories(
            selected.map((memory) => memory.id),
            at,
          )
          .catch(() => undefined)
      }
      return {
        block: buildMemoryBlock({ episode, memories: selected }),
        memoryIds: selected.map((memory) => memory.id),
      }
    } catch {
      return { block: '', memoryIds: [] }
    }
  }

  const collectText = async (
    gateway: Gateway,
    messages: ChatMessage[],
    signal: AbortSignal,
  ): Promise<string> => {
    let text = ''
    for await (const chunk of gateway.stream({
      messages,
      tools: [],
      signal,
      task: 'qa',
      thinking: false,
    })) {
      if (chunk.type === 'text') text += chunk.text
    }
    return text
  }

  const consolidate = async (input: ConsolidateInput): Promise<boolean> => {
    const at = now()
    const rows = await ports.listMessages(input.sessionId, messageLimit)
    if (rows.length === 0) return false
    const lastMessageAt = rows[rows.length - 1]?.createdAt ?? 0
    const episode = await ports.getEpisode(input.sessionId)
    // 以 coveredUntil 定位新增区间：消息列表有上限时，条数相减会失真。
    const coveredIndex = episode?.coveredUntil
      ? rows.findIndex((row) => row.id === episode.coveredUntil)
      : -1
    const newRows = coveredIndex >= 0 ? rows.slice(coveredIndex + 1) : rows
    if (!shouldConsolidate({ now: at, lastMessageAt, newMessageCount: newRows.length }))
      return false

    const messages: ConsolidationMessage[] = rows
      .map((row) => ({
        id: row.id,
        role: row.role,
        content: parseContent(row.contentJson).trim(),
      }))
      .filter(
        (message) =>
          (message.role === 'user' || message.role === 'assistant') && message.content.length > 0,
      )
    if (messages.length === 0) return false
    const sourceHash = await hashSource(messages)
    if (episodeIsFresh(episode, sourceHash)) return false
    let wroteMemory = false

    const guard = cloneSignalGuard(60_000)
    const bookId = input.scope === 'book' ? (input.bookId ?? null) : null
    try {
      // 偏好统一在 library；本书会话同时读两个 scope，避免同一条偏好被重复抽取。
      const libraryRows = await ports.listMemories('library', null, memoryLimit)
      const scopeRows =
        input.scope === 'book' ? await ports.listMemories('book', bookId, memoryLimit) : libraryRows
      const existing =
        input.scope === 'book' ? dedupeMemories([...scopeRows, ...libraryRows]) : libraryRows
      const [bookDeleted, libraryDeleted] = await Promise.all([
        input.scope === 'book'
          ? ports.listDeletedMemories('book', bookId, memoryLimit)
          : Promise.resolve([]),
        ports.listDeletedMemories('library', null, memoryLimit),
      ])
      const suppressedFacts = (input.scope === 'book' ? bookDeleted : libraryDeleted).filter(
        (memory) => memory.kind === 'fact',
      )
      const suppressedPreferences = libraryDeleted.filter((memory) => memory.kind === 'preference')
      const suppressedAll = Array.from(
        new Set(
          [...suppressedFacts, ...suppressedPreferences]
            .map((memory) => memory.content.trim())
            .filter(Boolean),
        ),
      )
      let facts: Array<{ content: string }> = []
      if (input.checkBudget()) {
        const prompt = buildConsolidationPrompt({ messages, existingFacts: existing })
        const raw = await collectText(
          input.gateway,
          [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
          guard.signal,
        )
        // 只接受用户消息 id：模型引用助手/工具消息时整条丢弃，
        // 否则「记住 X」这类文本可以借助手之口进入长期记忆。
        const parsed = parseConsolidatedFacts(raw, {
          validIds: new Set(
            messages.filter((message) => message.role === 'user').map((message) => message.id),
          ),
        })
        facts = parsed
        if (parsed.length > 0) {
          // 偏好与事实分别合并：偏好跨书，事实只对当前书成立。
          const preferenceRows = libraryRows.filter(
            (memory) => memory.status === 'active' && memory.kind === 'preference',
          )
          const factRows = scopeRows.filter(
            (memory) => memory.status === 'active' && memory.kind === 'fact',
          )
          const mergedPreferences = mergeFacts(
            preferenceRows,
            parsed.filter((fact) => fact.kind === 'preference'),
            SIMILARITY_THRESHOLD,
            suppressedPreferences,
          )
          const mergedFacts = mergeFacts(
            factRows,
            parsed.filter((fact) => fact.kind === 'fact'),
            SIMILARITY_THRESHOLD,
            suppressedFacts,
          )
          const byId = new Map(existing.map((memory) => [memory.id, memory]))
          for (const update of [...mergedPreferences.updates, ...mergedFacts.updates]) {
            const current = byId.get(update.id)
            if (!current) continue
            await ports.upsertMemory({
              id: current.id,
              scope: current.scope,
              bookId: current.bookId,
              kind: current.kind,
              content: update.content,
              sourceSessionId: input.sessionId,
              sourceMessageId: update.sourceMessageId,
              confidence: update.confidence,
              createdAt: current.createdAt,
            })
            wroteMemory = true
          }
          for (const insert of mergedPreferences.inserts) {
            await ports.upsertMemory({
              id: randomId(),
              scope: 'library',
              bookId: null,
              kind: 'preference',
              content: insert.content,
              sourceSessionId: input.sessionId,
              sourceMessageId: insert.sourceMessageId,
              confidence: insert.confidence,
              createdAt: at,
            })
            wroteMemory = true
          }
          for (const insert of mergedFacts.inserts) {
            await ports.upsertMemory({
              id: randomId(),
              scope: input.scope,
              bookId,
              kind: 'fact',
              content: insert.content,
              sourceSessionId: input.sessionId,
              sourceMessageId: insert.sourceMessageId,
              confidence: insert.confidence,
              createdAt: at,
            })
            wroteMemory = true
          }
        }
      }

      let summary = ''
      if (input.checkBudget()) {
        // 只喂上次覆盖点之后的新消息，旧内容用已有摘要带过来；
        // 否则每次巩固都会把整段会话重新灌一遍，成本随会话长度线性上涨。
        const transcript = newRows
          .map((row) => ({
            id: row.id,
            role: row.role,
            content: parseContent(row.contentJson).trim(),
          }))
          .filter(
            (message) =>
              (message.role === 'user' || message.role === 'assistant') &&
              message.content.length > 0,
          )
          .map((message) => ({
            role: message.role === 'user' ? ('user' as const) : ('assistant' as const),
            content: message.content,
          }))
        if (transcript.length === 0) return wroteMemory
        try {
          const raw = await collectText(
            input.gateway,
            [
              {
                role: 'user',
                content: buildCompactionPrompt(transcript, {
                  ...(input.language ? { language: input.language } : {}),
                  summaryChars: EPISODE_SUMMARY_CHARS,
                  ...(episode?.summary ? { priorSummary: episode.summary } : {}),
                  ...(suppressedAll.length ? { suppressed: suppressedAll } : {}),
                }),
              },
            ],
            guard.signal,
          )
          summary = raw.replace(/\s+/g, ' ').trim().slice(0, EPISODE_SUMMARY_CHARS)
        } catch {
          // 摘要失败用抽取到的事实兜底，不让旧摘要过期。
        }
      }
      if (!summary && facts.length > 0) {
        const joined = facts.map((fact) => fact.content).join('；')
        summary = `用户最近关注：${joined}`.slice(0, EPISODE_SUMMARY_CHARS)
      }
      const last = rows[rows.length - 1]
      if (!summary || !last) return wroteMemory
      await ports.upsertEpisode({
        sessionId: input.sessionId,
        coveredUntil: last.id,
        coveredCount: rows.length,
        sourceHash,
        summary,
        updatedAt: at,
      })
      return true
    } finally {
      guard.done()
    }
  }

  const suppressed = async (input: MemorySuppressedInput): Promise<string[]> => {
    try {
      const bookId = input.scope === 'book' ? (input.bookId ?? null) : null
      const [bookDeleted, libraryDeleted] = await Promise.all([
        input.scope === 'book'
          ? ports.listDeletedMemories('book', bookId, memoryLimit)
          : Promise.resolve([]),
        ports.listDeletedMemories('library', null, memoryLimit),
      ])
      const factSource = input.scope === 'book' ? bookDeleted : libraryDeleted
      return Array.from(
        new Set(
          [...factSource, ...libraryDeleted].map((memory) => memory.content.trim()).filter(Boolean),
        ),
      )
    } catch {
      return []
    }
  }

  const saveEpisode = async (input: SaveEpisodeInput): Promise<void> => {
    const summary = input.summary.replace(/\s+/g, ' ').trim()
    if (!summary || !input.coveredUntil) return
    // 后台巩固正在写同一会话时让位，避免两个摘要互相覆盖。
    if (running.has(input.sessionId)) return
    try {
      const rows = await ports.listMessages(input.sessionId, messageLimit)
      const boundary = rows.findIndex((row) => row.id === input.coveredUntil)
      if (boundary < 0) return
      const covered = rows.slice(0, boundary + 1)
      const messages = covered
        .map((row) => ({
          id: row.id,
          role: row.role,
          content: parseContent(row.contentJson).trim(),
        }))
        .filter(
          (message) =>
            (message.role === 'user' || message.role === 'assistant') && message.content.length > 0,
        )
      if (messages.length === 0) return
      const existing = await ports.getEpisode(input.sessionId)
      if (existing && existing.coveredCount >= covered.length) return
      const sourceHash = await hashSource(messages)
      await ports.upsertEpisode({
        sessionId: input.sessionId,
        coveredUntil: input.coveredUntil,
        coveredCount: covered.length,
        sourceHash,
        summary,
        updatedAt: now(),
      })
    } catch {
      // 落库失败不影响本轮回答；下一轮会重新走模型摘要。
    }
  }

  const schedule = (input: ConsolidateInput): void => {
    if (running.has(input.sessionId)) return
    running.add(input.sessionId)
    void consolidate(input)
      .then((written) => input.onSettled?.(written))
      .catch(() => input.onSettled?.(false))
      .finally(() => running.delete(input.sessionId))
  }

  const consolidateNow = async (input: ConsolidateInput): Promise<boolean> => {
    if (running.has(input.sessionId)) return false
    running.add(input.sessionId)
    try {
      return await consolidate(input)
    } finally {
      running.delete(input.sessionId)
    }
  }

  return { load, schedule, consolidateNow, saveEpisode, suppressed }
}
