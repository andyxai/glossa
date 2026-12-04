import {
  type ReadingBound,
  type FusedHit,
  type RetrievalStatus,
  type KnowledgeRetrievalStatus,
  type IndexHealth,
  SPLIT_VERSION,
  retrievalStatus,
  createKnowledgeRetrievalService,
  type KnowledgeRetrieverProvider,
  splitChapter,
} from '@glossa/knowledge'
import { chunkIndexStatus, chunksByIds, isDesktop, listChapters, replaceChunks } from '../lib/api'
import { registry } from '@glossa/core'
import { rerankScores } from '../lib/rerank'
import { getProjectScope, createProjectScope } from '../lib/project-api'
import { recordRuntimeTrace } from '../lib/runtime-trace'
import { type NewChunk } from '../lib/types'
import { indexEmbeddingBook } from '../lib/embedding'

export interface HybridSearchInput {
  bookId: string
  query: string
  /** 缺省表示本地模型未就绪，只走关键词检索。 */
  queryVector?: number[]
  limit?: number
  /** 阅读位置上界，用于防剧透。 */
  bound?: ReadingBound
  /** 多索引候选来源过滤；缺省用全部已注册 retriever。 */
  sources?: string[]
  /** 项目运行的范围快照；优先于 projectId，读取可继续但过期快照不得发布。 */
  scopeSnapshotId?: string
  /** 未显式建快照时按项目现建一份，成员与 revision 由宿主解析。 */
  projectId?: string
}

export interface HybridSearchResult {
  hits: FusedHit[]
  /** 索引健康状态。 */
  status: RetrievalStatus
  /** 本次检索的完整性：complete/partial/empty/unavailable。 */
  resultStatus: KnowledgeRetrievalStatus
  dropped: { outOfScope: number; unverified: number }
}

export async function hybridSearchBook(input: HybridSearchInput): Promise<HybridSearchResult> {
  const limit = input.limit ?? 20
  const status = await chunkIndexStatus(input.bookId)
  const health: IndexHealth = {
    chunkCount: status?.chunkCount ?? 0,
    indexedChunks: status?.indexedCount ?? 0,
    splitVersion: status?.splitVersion ?? 0,
    expectedSplitVersion: SPLIT_VERSION,
    modelReady: Boolean(input.queryVector?.length),
    vectorReady: (status?.indexedCount ?? 0) > 0,
  }
  const state = retrievalStatus(health)
  const service = createKnowledgeRetrievalService({
    retrievers: () =>
      registry
        .resolveAll<KnowledgeRetrieverProvider>('knowledge.retriever')
        .map((entry) => entry.value),
    // 内置来源由宿主生成；插件来源必须按 chunk id 回读，正文与定位以宿主为准。
    trustedSources: ['fts', 'vector'],
    verifier: {
      id: 'host.chunks',
      verify: async (ids, signal) => {
        if (signal?.aborted) {
          throw Object.assign(new Error('已取消'), { name: 'AbortError' })
        }
        const records = await chunksByIds([...ids])
        if (signal?.aborted) {
          throw Object.assign(new Error('已取消'), { name: 'AbortError' })
        }
        return records.map((record) => ({
          id: record.chunkId,
          bookId: record.bookId,
          text: record.text,
          chapterId: record.chapterId ?? undefined,
          chapterIndex: record.chapterIndex ?? undefined,
          charStart: record.charStart,
          charEnd: record.charEnd,
          cfi: record.cfi ?? undefined,
        }))
      },
    },
    // 本地重排是可选精排；模型未安装时返回空分数，服务按原序放行。
    reranker: {
      id: 'rerank.local',
      score: async (query, documents) => (await rerankScores(query, documents)) ?? [],
    },
  })
  const startedAt = Date.now()
  let scopeBookIds: string[] | undefined
  const scopeSnapshot = input.scopeSnapshotId
    ? await getProjectScope(input.scopeSnapshotId)
    : input.projectId
      ? await createProjectScope(input.projectId, undefined, input.bound?.chapterIndex)
      : null
  if (input.scopeSnapshotId && !scopeSnapshot) {
    throw new Error('SCOPE_NOT_FOUND: 范围快照不存在')
  }
  if (scopeSnapshot) {
    scopeBookIds = scopeSnapshot.books.map((book) => book.bookId)
  }
  const result = await service.retrieve({
    bookId: input.bookId,
    query: input.query,
    queryVector: input.queryVector,
    limit,
    bound: input.bound,
    sources: input.sources,
    scopeBookIds,
  })
  void recordRuntimeTrace({
    id: `retrieval:${input.bookId}:${startedAt}:${crypto.randomUUID()}`,
    kind: 'retrieval',
    runId: input.bookId,
    slot: 'knowledge.retriever',
    status: 'ok',
    durationMs: Date.now() - startedAt,
    model: result.mode,
  }).catch(() => undefined)
  return {
    hits: result.hits,
    status: state,
    resultStatus: result.status,
    dropped: result.dropped,
  }
}

/** 尚未接入本地向量模型；切块先只服务关键词检索与编译锚点。 */
export const CHUNK_MODEL_VERSION = 'none'

export interface ChapterChunkSource {
  idx: number
  text: string
  hiddenFlow: boolean
}

/**
 * 章节切块与章节抽取同批刷新。
 * 偏移相对入库章节正文，锚点由 provider 给出，供检索与编译溯源共用。
 */
export async function indexBookChunks(
  bookId: string,
  chapters: ChapterChunkSource[],
  anchorAt?: (chapterIndex: number, charOffset: number) => string | null,
): Promise<number> {
  if (!isDesktop() || chapters.length === 0) return 0
  const stored = await listChapters(bookId)
  const chapterIds = new Map(stored.map((chapter) => [chapter.idx, chapter.id]))
  const chunks: NewChunk[] = []
  for (const chapter of chapters) {
    if (chapter.hiddenFlow) continue
    const chapterId = chapterIds.get(chapter.idx)
    if (!chapterId) continue
    for (const chunk of splitChapter(chapter.text, chapterId)) {
      chunks.push({
        chapterId,
        ordinal: chunk.ordinal,
        cfi: anchorAt?.(chapter.idx, chunk.charStart) ?? null,
        text: chunk.text,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
      })
    }
  }
  if (chunks.length === 0) return 0
  const inserted = await replaceChunks(bookId, SPLIT_VERSION, CHUNK_MODEL_VERSION, chunks)
  // 语义索引是可选增强：后台补齐，失败或未启用都不影响切分与关键词检索。
  void indexEmbeddingBook(bookId).catch(() => {})
  return inserted
}

export type { ReadingBound }
