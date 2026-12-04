import { CapabilityBroker } from '@glossa/core'
import type { CapabilityBrokerOptions } from '@glossa/core'
import type { PluginManifest, ToolError, ToolResult } from '@glossa/plugin-api'
import type { ManifestDataset } from '@glossa/plugin-api'
import { FRAME_AI_TIMEOUT_MS } from '@glossa/plugin-api/protocol'
import {
  chunksByIds,
  getWikiPage,
  listAnnotations,
  listBooks,
  listEntities,
  listWikiPages,
  readWikiFile,
  searchChunksFts,
} from './api.ts'
import { listConceptNotes, type ConceptNote } from './knowledge-api.ts'
import {
  deleteLearningRecord,
  getLearningRecord,
  listLearningRecords,
  upsertLearningRecord,
  type LearningRecord,
} from './learning-records.ts'
import {
  frameAiService,
  type FrameAiGenerateContext,
  type FrameAiGenerateRequest,
  type FrameAiGenerateResult,
  type FrameAiMessage,
} from './plugin-ai-service.ts'
import {
  getArtifactProposal,
  proposeArtifact,
  requestArtifactCommit,
  type ArtifactOwner,
  type ArtifactProposal,
  type ArtifactProposalInput,
} from './artifacts.ts'
import {
  listMastery,
  listReviewQueue,
  type MasteryListRow,
  type MasteryState,
  type ReviewItemRow,
} from './learning-api.ts'
import type { Annotation, Book, ChunkHit, ChunkRecord, EntitySummary, WikiPage } from './types.ts'

/** 帧插件可用的只读数据能力依赖；测试可整体替换为假实现。 */
export interface FrameCapabilityDeps {
  listBooks(): Promise<Book[]>
  listAnnotations(bookId: string): Promise<Annotation[]>
  listWikiPages(bookId: string): Promise<WikiPage[]>
  getWikiPage(bookId: string, path: string): Promise<WikiPage | null>
  listEntities(bookId: string): Promise<EntitySummary[]>
  listConceptNotes(bookId: string): Promise<ConceptNote[]>
  chunksByIds(chunkIds: string[]): Promise<ChunkRecord[]>
  searchChunksFts(bookId: string, query: string, limit: number): Promise<ChunkHit[]>
  listMastery(options: {
    bookId?: string | null
    states?: MasteryState[]
    limit?: number
    offset?: number
  }): Promise<MasteryListRow[]>
  listReviewQueue(
    bookId: string | null,
    options?: { includeFuture?: boolean; limit?: number },
  ): Promise<ReviewItemRow[]>
  /** 宿主选模型、校验限额并计入预算；插件不接触 URL、密钥与计费身份。 */
  generateAi(
    request: FrameAiGenerateRequest,
    context: FrameAiGenerateContext,
  ): Promise<FrameAiGenerateResult>
  /** 托管数据集读写：插件只能用自己声明过的 dataset，scope/owner 由宿主决定。 */
  listRecords(input: {
    pluginId: string
    datasetId: string
    scope: LearningRecord['scope']
    ownerId: string | null
    limit: number
  }): Promise<LearningRecord[]>
  getRecord(pluginId: string, datasetId: string, id: string): Promise<LearningRecord | null>
  upsertRecord(record: Omit<LearningRecord, 'createdAt' | 'updatedAt'>): Promise<LearningRecord>
  deleteRecord(pluginId: string, datasetId: string, id: string): Promise<boolean>
  /** 产物草稿：身份与版本由宿主从实例绑定补齐，插件只能提交内容。 */
  proposeArtifact(input: ArtifactProposalInput): Promise<ArtifactProposal>
  getArtifactProposal(pluginId: string, id: string): Promise<ArtifactProposal | null>
  requestArtifactCommit(
    pluginId: string,
    id: string,
    expectedRevision: string,
  ): Promise<ArtifactProposal>
}

/** `get_wiki_page` 只返回元数据，正文由 `read_wiki_file` 补齐。 */
const loadWikiPage = async (bookId: string, path: string): Promise<WikiPage | null> => {
  const page = await getWikiPage(bookId, path)
  if (!page) return null
  const content = await readWikiFile(bookId, path)
  return { ...page, content: content ?? '' } as WikiPage
}

const DEFAULT_DEPS: FrameCapabilityDeps = {
  listBooks,
  listAnnotations,
  listWikiPages,
  getWikiPage: loadWikiPage,
  listEntities,
  listConceptNotes,
  chunksByIds,
  searchChunksFts,
  listMastery,
  listReviewQueue,
  generateAi: async (request, context) => {
    const service = frameAiService()
    if (!service) throw new Error('AI 服务尚未就绪')
    return service(request, context)
  },
  listRecords: async (input) =>
    listLearningRecords({
      pluginId: input.pluginId,
      datasetId: input.datasetId,
      scope: input.scope,
      ownerId: input.ownerId,
      limit: input.limit,
    }),
  getRecord: (pluginId, datasetId, id) => getLearningRecord(pluginId, datasetId, id),
  upsertRecord: (record) => upsertLearningRecord(record),
  deleteRecord: (pluginId, datasetId, id) => deleteLearningRecord(pluginId, datasetId, id),
  proposeArtifact: (input) => proposeArtifact(input),
  getArtifactProposal: (pluginId, id) => getArtifactProposal(pluginId, id),
  requestArtifactCommit: (pluginId, id, expectedRevision) =>
    requestArtifactCommit(pluginId, id, expectedRevision),
}

const RATE = { limit: 60, windowMs: 60_000 }
const TIMEOUT_MS = 10_000
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const TEXT_LIMIT = 2_000
const WIKI_TEXT_LIMIT = 8_000
const SOURCE_MAX_IDS = 16
const SOURCE_TEXT_LIMIT = 4_000
const SEARCH_DEFAULT_LIMIT = 10
const SEARCH_MAX_LIMIT = 20
const AI_MESSAGE_MAX_CHARS = 8_000
const AI_INPUT_TOTAL_CHARS = 24_000
const AI_OUTPUT_MAX_CHARS = 20_000
const AI_MAX_MESSAGES = 32
const AI_MAX_OUTPUT_TOKENS = 4_000
const AI_DEFAULT_OUTPUT_TOKENS = 1_024
/** 生成可能远长于普通数据调用；broker 与帧请求计时都按这个上限。 */
export { FRAME_AI_TIMEOUT_MS }
const AI_RATE = { limit: 10, windowMs: 60_000 }
/** 与 Rust `MAX_PAYLOAD_BYTES` 对齐，超限在宿主侧就拒绝。 */
const RECORD_PAYLOAD_MAX_BYTES = 256 * 1024
const RECORD_ID_MAX = 200
const RECORD_ID_PATTERN = '^\\S{1,200}$'
const MASTERY_STATES: MasteryState[] = ['untested', 'weak', 'learning', 'solid', 'mastered']

const PAGE_PROPERTIES = {
  limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
  offset: { type: 'integer', minimum: 0 },
}

const listSchema = {
  type: ['object', 'null'],
  properties: PAGE_PROPERTIES,
  additionalProperties: false,
}

const masterySchema = {
  type: ['object', 'null'],
  properties: {
    ...PAGE_PROPERTIES,
    states: {
      type: 'array',
      items: { type: 'string', enum: [...MASTERY_STATES] },
      minItems: 1,
      maxItems: MASTERY_STATES.length,
    },
  },
  additionalProperties: false,
}

const reviewSchema = {
  type: ['object', 'null'],
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
    includeFuture: { type: 'boolean' },
  },
  additionalProperties: false,
}

const wikiGetSchema = {
  type: 'object',
  required: ['path'],
  properties: {
    path: { type: 'string', minLength: 1, maxLength: 512 },
  },
  additionalProperties: false,
}

const sourcesReadSchema = {
  type: 'object',
  required: ['chunkIds'],
  properties: {
    chunkIds: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 128 },
      minItems: 1,
      maxItems: SOURCE_MAX_IDS,
    },
    offset: { type: 'integer', minimum: 0 },
    limit: { type: 'integer', minimum: 1, maximum: SOURCE_MAX_IDS },
  },
  additionalProperties: false,
}

const retrievalSearchSchema = {
  type: 'object',
  required: ['query'],
  properties: {
    query: { type: 'string', minLength: 1, maxLength: 200 },
    limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX_LIMIT },
  },
  additionalProperties: false,
}

const aiGenerateSchema = {
  type: 'object',
  required: ['messages'],
  properties: {
    messages: {
      type: 'array',
      minItems: 1,
      maxItems: AI_MAX_MESSAGES,
      items: {
        type: 'object',
        required: ['role', 'content'],
        properties: {
          role: { type: 'string', enum: ['system', 'user', 'assistant'] },
          content: { type: 'string', minLength: 1, maxLength: AI_MESSAGE_MAX_CHARS },
        },
        additionalProperties: false,
      },
    },
    maxOutputTokens: { type: 'integer', minimum: 1, maximum: AI_MAX_OUTPUT_TOKENS },
    json: { type: 'boolean' },
  },
  additionalProperties: false,
}

const recordId = {
  type: 'string',
  minLength: 1,
  maxLength: RECORD_ID_MAX,
  pattern: RECORD_ID_PATTERN,
}

const recordsListSchema = {
  type: 'object',
  required: ['datasetId'],
  properties: {
    datasetId: recordId,
    limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT },
    offset: { type: 'integer', minimum: 0, maximum: 1_000 },
  },
  additionalProperties: false,
}

const recordRefSchema = {
  type: 'object',
  required: ['datasetId', 'id'],
  properties: {
    datasetId: recordId,
    id: recordId,
  },
  additionalProperties: false,
}

const recordsUpsertSchema = {
  type: 'object',
  required: ['datasetId', 'payload'],
  properties: {
    datasetId: recordId,
    id: recordId,
    payload: true,
  },
  additionalProperties: false,
}

const ARTIFACT_KIND_PATTERN = '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$'
const ARTIFACT_FALLBACK_MAX_CHARS = 64_000
const ARTIFACT_EVIDENCE_MAX = 32

const artifactKind = {
  type: 'string',
  minLength: 1,
  maxLength: 64,
  pattern: ARTIFACT_KIND_PATTERN,
}

const artifactProposeSchema = {
  type: 'object',
  required: ['kind', 'title', 'content', 'contentSchema', 'fallback'],
  properties: {
    kind: artifactKind,
    title: { type: 'string', minLength: 1, maxLength: 200 },
    content: true,
    contentSchema: {
      type: 'object',
      required: ['id', 'version'],
      properties: {
        id: { type: 'string', minLength: 1, maxLength: 200, pattern: '^\\S+$' },
        version: { type: 'integer', minimum: 1, maximum: 1_000 },
      },
      additionalProperties: false,
    },
    owner: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['book', 'library'] },
        id: { type: 'string', minLength: 1, maxLength: 200, pattern: '^\\S+$' },
      },
      additionalProperties: false,
    },
    fallbackMediaType: { type: 'string', enum: ['text/markdown', 'text/plain'] },
    fallback: {
      type: 'string',
      minLength: 1,
      maxLength: ARTIFACT_FALLBACK_MAX_CHARS,
    },
    evidenceRefs: {
      type: 'array',
      maxItems: ARTIFACT_EVIDENCE_MAX,
      items: { type: 'string', minLength: 1, maxLength: 200 },
    },
    skillRef: { type: 'string', minLength: 1, maxLength: 200 },
    runId: { type: 'string', minLength: 1, maxLength: 200 },
  },
  additionalProperties: false,
}

const artifactRefSchema = {
  type: 'object',
  required: ['proposalId'],
  properties: {
    proposalId: recordId,
  },
  additionalProperties: false,
}

const artifactCommitSchema = {
  type: 'object',
  required: ['proposalId', 'expectedRevision'],
  properties: {
    proposalId: recordId,
    expectedRevision: { type: 'string', minLength: 1, maxLength: 40, pattern: '^\\S+$' },
  },
  additionalProperties: false,
}

type ToolFailure = Extract<ToolResult, { ok: false }>

const failure = (code: ToolError['code'], message: string): ToolFailure => ({
  ok: false,
  error: { code, message, retryable: false },
})

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const readInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) ? value : undefined

const requireTarget = (target: string | undefined, cap: string): string | ToolFailure => {
  if (typeof target === 'string' && target.trim().length > 0) return target
  return failure('INVALID_INPUT', `${cap} 需要 target 指定书籍`)
}

const clip = (text: string | null, limit: number): { text: string | null; truncated: boolean } =>
  typeof text === 'string' && text.length > limit
    ? { text: text.slice(0, limit), truncated: true }
    : { text: text ?? null, truncated: false }

const pageOf = <T>(rows: T[], payload: Record<string, unknown>): T[] => {
  const offset = readInt(payload.offset) ?? 0
  const limit = readInt(payload.limit) ?? DEFAULT_LIMIT
  return rows.slice(offset, offset + limit)
}

const annotationView = (annotation: Annotation) => {
  const quote = clip(annotation.quote, TEXT_LIMIT)
  const note = clip(annotation.note, TEXT_LIMIT)
  return {
    id: annotation.id,
    bookId: annotation.bookId,
    cfi: annotation.cfi,
    section: annotation.section,
    fraction: annotation.fraction,
    chapter: annotation.chapter,
    quote: quote.text ?? '',
    note: note.text,
    kind: annotation.kind,
    style: annotation.style,
    color: annotation.color,
    createdAt: annotation.createdAt,
    updatedAt: annotation.updatedAt,
  }
}

const noteView = (note: ConceptNote) => {
  const definition = clip(note.definition, TEXT_LIMIT)
  const example = clip(note.example, TEXT_LIMIT)
  return {
    entityId: note.entityId,
    bookId: note.bookId,
    definition: definition.text,
    example: example.text,
    updatedAt: note.updatedAt,
    truncated: definition.truncated || example.truncated,
  }
}

const wikiPageView = (page: WikiPage) => ({
  id: page.id,
  path: page.path,
  title: page.title,
  stale: page.stale,
  updatedAt: page.updatedAt,
})

const masteryView = (row: MasteryListRow) => ({
  entityId: row.entityId,
  name: row.name,
  entityType: row.entityType,
  bookId: row.bookId,
  value: row.value,
  confidence: row.confidence,
  state: row.state,
  evidenceCount: row.evidenceCount,
  lastEvidenceAt: row.lastEvidenceAt,
  lowConfidence: row.lowConfidence,
})

const reviewView = (row: ReviewItemRow) => ({
  id: row.id,
  entityId: row.entityId,
  name: row.name,
  bookId: row.bookId,
  state: row.state,
  dueAt: row.dueAt,
  intervalDays: row.intervalDays,
  reps: row.reps,
  lapses: row.lapses,
  paused: row.paused,
  mastery: row.mastery,
  masteryState: row.masteryState,
  confidence: row.confidence,
})

const recordView = (record: LearningRecord) => ({
  id: record.id,
  datasetId: record.datasetId,
  scope: record.scope,
  ownerId: record.ownerId ?? null,
  schemaVersion: record.schemaVersion,
  payload: record.payload,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
})

const declaredDataset = (
  datasets: Map<string, ManifestDataset>,
  payload: Record<string, unknown>,
): ManifestDataset | null => {
  const id = typeof payload.datasetId === 'string' ? payload.datasetId : ''
  return datasets.get(id) ?? null
}

/** scope/owner 由数据集声明与调用 target 决定，插件不能自选。 */
const recordScopeOf = (
  declaration: ManifestDataset,
  target: string | undefined,
  cap: string,
): { scope: LearningRecord['scope']; ownerId: string | null } | ToolFailure => {
  if (declaration.scope === 'book') {
    const bookId = requireTarget(target, cap)
    if (typeof bookId !== 'string') return bookId
    return { scope: 'book', ownerId: bookId }
  }
  return { scope: declaration.scope, ownerId: null }
}

const artifactView = (proposal: ArtifactProposal) => ({
  proposalId: proposal.id,
  kind: proposal.kind,
  title: proposal.title,
  owner: { kind: proposal.ownerKind, id: proposal.ownerId ?? null },
  contentSchema: {
    id: proposal.contentSchemaId,
    version: proposal.contentSchemaVersion,
  },
  fallbackMediaType: proposal.fallbackMediaType,
  fallback: proposal.fallback,
  evidenceRefs: proposal.evidenceRefs,
  status: proposal.status,
  revision: proposal.revision,
  inputHash: proposal.inputHash,
  artifactId: proposal.artifactId ?? null,
  createdAt: proposal.createdAt,
  updatedAt: proposal.updatedAt,
})

/** book 归属只能落在当前调用目标上；library 归属不带 id。 */
const artifactOwnerOf = (raw: unknown, target: string | undefined): ArtifactOwner | ToolFailure => {
  const item = asRecord(raw)
  const kind = item.kind === 'book' || item.kind === 'library' ? item.kind : null
  if (!kind) return failure('INVALID_INPUT', '产物归属只支持 book/library')
  if (kind === 'library') {
    return typeof item.id === 'string' && item.id.trim().length > 0
      ? failure('INVALID_INPUT', 'library 归属不能带 id')
      : { kind: 'library', id: null }
  }
  const fallbackTarget = typeof target === 'string' && target.trim().length > 0 ? target.trim() : ''
  const id =
    typeof item.id === 'string' && item.id.trim().length > 0 ? item.id.trim() : fallbackTarget
  if (!id) return failure('INVALID_INPUT', 'book 归属需要 id 或 target')
  if (fallbackTarget && id !== fallbackTarget) {
    return failure('PERMISSION_DENIED', '产物只能归属当前书籍')
  }
  return { kind: 'book', id }
}

const readText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null

/** 与检索服务一致的四态：有命中但有丢弃算部分，全丢弃算不可用。 */
const readStatus = (
  kept: number,
  dropped: number,
): 'complete' | 'partial' | 'empty' | 'unavailable' =>
  kept > 0 ? (dropped > 0 ? 'partial' : 'complete') : dropped > 0 ? 'unavailable' : 'empty'

const chunkView = (record: ChunkRecord, limit: number) => {
  const text = clip(record.text, limit)
  return {
    chunkId: record.chunkId,
    bookId: record.bookId,
    chapterId: record.chapterId,
    chapterIndex: record.chapterIndex,
    charStart: record.charStart,
    charEnd: record.charEnd,
    cfi: record.cfi,
    text: text.text ?? '',
    truncated: text.truncated,
  }
}

export interface FrameCapabilityOptions {
  verifyContext?: CapabilityBrokerOptions['verifyContext']
}

/** 帧插件只读能力代理：库/标注/笔记/wiki/实体/掌握度/复习队列。 */
export const createFrameCapabilities = (
  manifest: PluginManifest,
  deps: Partial<FrameCapabilityDeps> = {},
  options: FrameCapabilityOptions = {},
): CapabilityBroker => {
  const granted = new Set(manifest.permissions?.required ?? [])
  const datasets = new Map<string, ManifestDataset>()
  for (const item of manifest.datasets ?? []) {
    if (item && typeof item.id === 'string' && !datasets.has(item.id)) {
      datasets.set(item.id, item)
    }
  }
  const data: FrameCapabilityDeps = { ...DEFAULT_DEPS, ...deps }
  const broker = new CapabilityBroker({
    isEnabled: () => true,
    checkPermission: (_pluginId, permission) => granted.has(permission),
    ...(options.verifyContext ? { verifyContext: options.verifyContext } : {}),
  })

  broker.register({
    cap: 'library.list',
    permission: 'data:read:library',
    resourceId: 'library',
    execute: async () => {
      const books = await data.listBooks()
      return {
        ok: true,
        data: books.map((book) => ({
          id: book.id,
          title: book.title,
          author: book.author,
          format: book.format,
        })),
      }
    },
  })

  broker.register({
    cap: 'context.get',
    permission: 'data:read:library',
    resourceId: 'library',
    execute: async (_input, context) => ({
      ok: true,
      data: {
        pluginId: context.pluginId,
        scopeKind: 'library',
        permissions: [...granted].sort(),
        capabilities: broker
          .list()
          .filter((definition) => granted.has(definition.permission))
          .map((definition) => definition.cap),
      },
    }),
  })

  broker.register({
    cap: 'context.sources',
    permission: 'data:read:library',
    resourceId: 'library',
    inputSchema: listSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input) => {
      const books = await data.listBooks()
      return {
        ok: true,
        data: pageOf(books, asRecord(input)).map((book) => ({
          id: book.id,
          title: book.title,
          author: book.author,
          format: book.format,
        })),
      }
    },
  })

  broker.register({
    cap: 'annotations.list',
    permission: 'data:read:annotations',
    resourceId: 'annotations',
    execute: async (_input, context) => {
      const bookId = requireTarget(context.target, 'annotations.list')
      if (typeof bookId !== 'string') return bookId
      const annotations = await data.listAnnotations(bookId)
      return { ok: true, data: annotations.map(annotationView) }
    },
  })

  broker.register({
    cap: 'notes.list',
    permission: 'data:read:notes',
    resourceId: 'notes',
    inputSchema: listSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'notes.list')
      if (typeof bookId !== 'string') return bookId
      const notes = await data.listConceptNotes(bookId)
      return { ok: true, data: pageOf(notes, asRecord(input)).map(noteView) }
    },
  })

  broker.register({
    cap: 'wiki.list',
    permission: 'data:read:wiki',
    resourceId: 'wiki',
    inputSchema: listSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'wiki.list')
      if (typeof bookId !== 'string') return bookId
      const pages = await data.listWikiPages(bookId)
      return { ok: true, data: pageOf(pages, asRecord(input)).map(wikiPageView) }
    },
  })

  broker.register({
    cap: 'wiki.get',
    permission: 'data:read:wiki',
    resourceId: 'wiki',
    inputSchema: wikiGetSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'wiki.get')
      if (typeof bookId !== 'string') return bookId
      const payload = asRecord(input)
      const path = typeof payload.path === 'string' ? payload.path.trim() : ''
      if (!path) return failure('INVALID_INPUT', 'wiki.get 需要 payload.path')
      const page = await data.getWikiPage(bookId, path)
      if (!page) return { ok: true, data: null }
      const content = clip(
        (page as WikiPage & { content?: string | null }).content ?? null,
        WIKI_TEXT_LIMIT,
      )
      return {
        ok: true,
        data: {
          path: page.path,
          title: page.title,
          stale: page.stale,
          updatedAt: page.updatedAt,
          content: content.text ?? '',
          truncated: content.truncated,
        },
      }
    },
  })

  broker.register({
    cap: 'entities.list',
    permission: 'data:read:entities',
    resourceId: 'entities',
    inputSchema: listSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'entities.list')
      if (typeof bookId !== 'string') return bookId
      const entities = await data.listEntities(bookId)
      return {
        ok: true,
        data: pageOf(entities, asRecord(input)).map((entity) => ({
          id: entity.id,
          name: entity.canonicalName,
          type: entity.type,
        })),
      }
    },
  })

  broker.register({
    cap: 'mastery.list',
    permission: 'data:read:mastery',
    resourceId: 'mastery',
    inputSchema: masterySchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const states = Array.isArray(payload.states) ? (payload.states as MasteryState[]) : undefined
      const rows = await data.listMastery({
        bookId: context.target ?? null,
        states,
        limit: readInt(payload.limit) ?? DEFAULT_LIMIT,
        offset: readInt(payload.offset) ?? 0,
      })
      return { ok: true, data: rows.map(masteryView) }
    },
  })

  broker.register({
    cap: 'review.list',
    permission: 'data:read:review',
    resourceId: 'review',
    inputSchema: reviewSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const rows = await data.listReviewQueue(context.target ?? null, {
        includeFuture: payload.includeFuture === true,
        limit: readInt(payload.limit) ?? DEFAULT_LIMIT,
      })
      return { ok: true, data: rows.map(reviewView) }
    },
  })

  broker.register({
    cap: 'sources.read',
    permission: 'data:read:content',
    resourceId: 'content',
    inputSchema: sourcesReadSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'sources.read')
      if (typeof bookId !== 'string') return bookId
      const payload = asRecord(input)
      const ids = [
        ...new Set(
          (Array.isArray(payload.chunkIds) ? payload.chunkIds : [])
            .filter((value): value is string => typeof value === 'string')
            .map((value) => value.trim())
            .filter(Boolean),
        ),
      ]
      if (ids.length === 0) return failure('INVALID_INPUT', 'sources.read 需要 payload.chunkIds')
      const requested = pageOf(ids, payload)
      const records = await data.chunksByIds(requested)
      const byId = new Map(records.map((record) => [record.chunkId, record]))
      let unverified = 0
      let outOfScope = 0
      const chunks: Array<ReturnType<typeof chunkView>> = []
      for (const id of requested) {
        const record = byId.get(id)
        if (!record) {
          unverified += 1
          continue
        }
        // 插件给的 bookId 不能采信；只放行宿主回读且与 target 同书的片段。
        if (record.bookId !== bookId) {
          outOfScope += 1
          continue
        }
        chunks.push(chunkView(record, SOURCE_TEXT_LIMIT))
      }
      const dropped = unverified + outOfScope
      return {
        ok: true,
        data: {
          status: readStatus(chunks.length, dropped),
          chunks,
          dropped: { unverified, outOfScope },
        },
      }
    },
  })

  broker.register({
    cap: 'retrieval.search',
    permission: 'data:read:content',
    resourceId: 'content',
    inputSchema: retrievalSearchSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const bookId = requireTarget(context.target, 'retrieval.search')
      if (typeof bookId !== 'string') return bookId
      const payload = asRecord(input)
      const query = typeof payload.query === 'string' ? payload.query.trim() : ''
      if (!query) return failure('INVALID_INPUT', 'retrieval.search 需要 payload.query')
      const limit = readInt(payload.limit) ?? SEARCH_DEFAULT_LIMIT
      let hits: ChunkHit[]
      let records: ChunkRecord[]
      try {
        hits = await data.searchChunksFts(bookId, query, limit)
        const ids = [...new Set(hits.map((hit) => hit.chunkId))]
        records = await data.chunksByIds(ids)
      } catch {
        // 索引或回读失败按降级返回，插件能区分“没搜到”和“检索不可用”。
        return {
          ok: true,
          data: {
            status: 'unavailable' as const,
            mode: 'keyword' as const,
            hits: [],
            dropped: { outOfScope: 0, unverified: 0 },
            errors: [{ source: 'fts', message: '检索不可用' }],
          },
        }
      }
      const byId = new Map(records.map((record) => [record.chunkId, record]))
      const seen = new Set<string>()
      let unverified = 0
      let outOfScope = 0
      const verified: Array<Record<string, unknown>> = []
      for (const hit of hits) {
        if (verified.length >= limit) break
        if (seen.has(hit.chunkId)) continue
        seen.add(hit.chunkId)
        const record = byId.get(hit.chunkId)
        if (!record) {
          unverified += 1
          continue
        }
        if (record.bookId !== bookId) {
          outOfScope += 1
          continue
        }
        const text = clip(record.text, TEXT_LIMIT)
        verified.push({
          ...chunkView(record, TEXT_LIMIT),
          score: hit.score,
          snippet: hit.snippet,
          text: text.text ?? '',
          truncated: text.truncated,
        })
      }
      return {
        ok: true,
        data: {
          status: readStatus(verified.length, unverified + outOfScope),
          mode: 'keyword' as const,
          hits: verified,
          dropped: { unverified, outOfScope },
          errors: [] as Array<{ source: string; message: string }>,
        },
      }
    },
  })

  broker.register({
    cap: 'ai.generate',
    permission: 'ai:complete',
    resourceId: 'ai',
    inputSchema: aiGenerateSchema,
    rate: AI_RATE,
    timeoutMs: FRAME_AI_TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const messages: FrameAiMessage[] = (
        Array.isArray(payload.messages) ? payload.messages : []
      ).map((raw) => {
        const item = asRecord(raw)
        return {
          role: item.role as FrameAiMessage['role'],
          content: typeof item.content === 'string' ? item.content : '',
        }
      })
      const total = messages.reduce((sum, message) => sum + message.content.length, 0)
      if (total > AI_INPUT_TOTAL_CHARS) {
        return failure('INVALID_INPUT', `输入超过 ${AI_INPUT_TOTAL_CHARS} 字符上限`)
      }
      const result = await data.generateAi(
        {
          messages,
          maxOutputTokens: readInt(payload.maxOutputTokens) ?? AI_DEFAULT_OUTPUT_TOKENS,
          json: payload.json === true,
        },
        { pluginId: context.pluginId, signal: context.signal },
      )
      const text = clip(result.text, AI_OUTPUT_MAX_CHARS)
      return {
        ok: true,
        data: {
          text: text.text ?? '',
          model: result.model,
          truncated: text.truncated,
        },
      }
    },
  })

  broker.register({
    cap: 'records.list',
    permission: 'data:read:learning',
    resourceId: 'learning',
    inputSchema: recordsListSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const declaration = declaredDataset(datasets, payload)
      if (!declaration) return failure('NOT_FOUND', '数据集未在清单中声明')
      const scope = recordScopeOf(declaration, context.target, 'records.list')
      if ('ok' in scope) return scope
      const limit = readInt(payload.limit) ?? DEFAULT_LIMIT
      const offset = readInt(payload.offset) ?? 0
      const rows = await data.listRecords({
        pluginId: context.pluginId,
        datasetId: declaration.id,
        scope: scope.scope,
        ownerId: scope.ownerId,
        limit: Math.min(1_000, offset + limit),
      })
      return {
        ok: true,
        data: rows.slice(offset, offset + limit).map(recordView),
      }
    },
  })

  broker.register({
    cap: 'records.get',
    permission: 'data:read:learning',
    resourceId: 'learning',
    inputSchema: recordRefSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const declaration = declaredDataset(datasets, payload)
      if (!declaration) return failure('NOT_FOUND', '数据集未在清单中声明')
      const scope = recordScopeOf(declaration, context.target, 'records.get')
      if ('ok' in scope) return scope
      const id = typeof payload.id === 'string' ? payload.id : ''
      const row = await data.getRecord(context.pluginId, declaration.id, id)
      // 别的书的记录按不存在处理，不区分「无权」与「没有」。
      if (!row || (scope.ownerId !== null && row.ownerId !== scope.ownerId)) {
        return { ok: true, data: null }
      }
      return { ok: true, data: recordView(row) }
    },
  })

  broker.register({
    cap: 'records.upsert',
    permission: 'data:write:learning',
    resourceId: 'learning',
    inputSchema: recordsUpsertSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const declaration = declaredDataset(datasets, payload)
      if (!declaration) return failure('NOT_FOUND', '数据集未在清单中声明')
      const scope = recordScopeOf(declaration, context.target, 'records.upsert')
      if ('ok' in scope) return scope
      let size = 0
      try {
        size = JSON.stringify(payload.payload)?.length ?? 0
      } catch {
        return failure('INVALID_INPUT', 'payload 无法序列化')
      }
      if (size > RECORD_PAYLOAD_MAX_BYTES) {
        return failure('INVALID_INPUT', 'payload 超过 256KB 上限')
      }
      const id =
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : `rec-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`
      const saved = await data.upsertRecord({
        id,
        pluginId: context.pluginId,
        datasetId: declaration.id,
        scope: scope.scope,
        ownerId: scope.ownerId,
        schemaVersion: declaration.schemaVersion,
        payload: payload.payload,
      })
      return { ok: true, data: recordView(saved) }
    },
  })

  broker.register({
    cap: 'records.delete',
    permission: 'data:delete',
    resourceId: 'learning',
    inputSchema: recordRefSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const declaration = declaredDataset(datasets, payload)
      if (!declaration) return failure('NOT_FOUND', '数据集未在清单中声明')
      const scope = recordScopeOf(declaration, context.target, 'records.delete')
      if ('ok' in scope) return scope
      const id = typeof payload.id === 'string' ? payload.id : ''
      const row = await data.getRecord(context.pluginId, declaration.id, id)
      if (!row || (scope.ownerId !== null && row.ownerId !== scope.ownerId)) {
        return { ok: true, data: { deleted: false } }
      }
      const deleted = await data.deleteRecord(context.pluginId, declaration.id, id)
      return { ok: true, data: { deleted } }
    },
  })

  broker.register({
    cap: 'artifacts.propose',
    permission: 'data:write:artifacts',
    resourceId: 'artifacts',
    inputSchema: artifactProposeSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const defaultOwner =
        typeof context.target === 'string' && context.target.trim().length > 0
          ? { kind: 'book' }
          : { kind: 'library' }
      const owner = artifactOwnerOf(payload.owner ?? defaultOwner, context.target)
      if ('ok' in owner) return owner
      let size = 0
      try {
        size = JSON.stringify(payload.content)?.length ?? 0
      } catch {
        return failure('INVALID_INPUT', '内容无法序列化')
      }
      if (size > RECORD_PAYLOAD_MAX_BYTES) {
        return failure('INVALID_INPUT', '产物内容超过 256KB 上限')
      }
      const contentSchema = asRecord(payload.contentSchema)
      const schemaId = typeof contentSchema.id === 'string' ? contentSchema.id : ''
      const schemaVersion = readInt(contentSchema.version)
      if (!schemaId || schemaVersion === undefined) {
        return failure('INVALID_INPUT', 'contentSchema 需要 id 与版本')
      }
      const saved = await data.proposeArtifact({
        pluginId: context.pluginId,
        pluginVersion: typeof manifest.version === 'string' ? manifest.version : '0.0.0',
        kind: String(payload.kind),
        title: String(payload.title).trim(),
        owner,
        content: payload.content,
        contentSchema: { id: schemaId, version: schemaVersion },
        fallbackMediaType:
          payload.fallbackMediaType === 'text/plain' ? 'text/plain' : 'text/markdown',
        fallback: String(payload.fallback),
        evidenceRefs: Array.isArray(payload.evidenceRefs)
          ? payload.evidenceRefs.map((item) => String(item))
          : [],
        skillRef: readText(payload.skillRef),
        runId: readText(payload.runId),
      })
      return { ok: true, data: artifactView(saved) }
    },
  })

  broker.register({
    cap: 'artifacts.proposal',
    permission: 'data:read:artifacts',
    resourceId: 'artifacts',
    inputSchema: artifactRefSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const id = typeof payload.proposalId === 'string' ? payload.proposalId : ''
      const proposal = await data.getArtifactProposal(context.pluginId, id)
      return { ok: true, data: proposal ? artifactView(proposal) : null }
    },
  })

  broker.register({
    cap: 'artifacts.submit',
    permission: 'data:write:artifacts',
    resourceId: 'artifacts',
    inputSchema: artifactCommitSchema,
    rate: RATE,
    timeoutMs: TIMEOUT_MS,
    execute: async (input, context) => {
      const payload = asRecord(input)
      const id = typeof payload.proposalId === 'string' ? payload.proposalId : ''
      const revision = typeof payload.expectedRevision === 'string' ? payload.expectedRevision : ''
      if (!id || !revision) {
        return failure('INVALID_INPUT', '需要 proposalId 与 expectedRevision')
      }
      try {
        const proposal = await data.requestArtifactCommit(context.pluginId, id, revision)
        return { ok: true, data: artifactView(proposal) }
      } catch (error) {
        return failure('CONFLICT', error instanceof Error ? error.message : String(error))
      }
    },
  })

  return broker
}
