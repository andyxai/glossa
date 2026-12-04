import {
  filterByUpperBound,
  rrfFuse,
  type FusedHit,
  type FuseOptions,
  type RankedList,
  type ReadingBound,
  type ScoredHit,
} from './retrieval.ts'
import {
  RERANK_DOC_MAX_CHARS,
  RERANK_MAX_CANDIDATES,
  orderByScores,
  type KnowledgeRerankerProvider,
} from './rerank.ts'

export interface KnowledgeRetrievalRequest {
  query: string
  bookId?: string
  limit?: number
  bound?: ReadingBound
  /** 调用方已算好的查询向量；缺省时由 embedder 槽位现算。 */
  queryVector?: number[]
  /** 只启用指定来源；缺省 fanout 到全部已启用 retriever。 */
  sources?: string[]
  /** 宿主已解析的范围书单；候选与请求书都必须落在集合内。 */
  scopeBookIds?: readonly string[]
  /** 总截止时间（epoch ms）；来源与重排都不得越过。 */
  deadlineAt?: number
  signal?: AbortSignal
}

/** 候选生成契约：插件只负责找候选，不负责裁决证据。 */
export interface KnowledgeRetrieverProvider {
  readonly id: string
  readonly label?: string
  readonly source: string
  retrieve(request: KnowledgeRetrievalRequest): Promise<RankedList>
}

export interface KnowledgeEmbedderProvider {
  readonly id: string
  readonly modelId: string
  readonly dim?: number
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>
}

/** 宿主回读后的规范来源；插件传入的定位与正文只能作为提示。 */
export interface VerifiedCandidateSource {
  id: string
  bookId: string
  text: string
  chapterId?: string
  chapterIndex?: number
  charStart?: number
  charEnd?: number
  cfi?: string
}

/** 来源核验端口；只返回宿主记录里真实存在的候选。 */
export interface KnowledgeSourceVerifier {
  readonly id: string
  verify(ids: readonly string[], signal?: AbortSignal): Promise<readonly VerifiedCandidateSource[]>
}

export interface KnowledgeRetrievalError {
  source: string
  message: string
}

export type KnowledgeRetrievalStatus = 'complete' | 'partial' | 'empty' | 'unavailable'

export interface KnowledgeRetrievalResult {
  hits: FusedHit[]
  lists: RankedList[]
  errors: KnowledgeRetrievalError[]
  mode: 'hybrid' | 'keyword' | 'empty'
  status: KnowledgeRetrievalStatus
  /** 结构化的候选丢弃计数；不能进入证据链的候选不静默消失。 */
  dropped: { outOfScope: number; unverified: number }
}

export interface KnowledgeRetrievalServiceOptions {
  retrievers(): KnowledgeRetrieverProvider[]
  fuse?: FuseOptions
  /** 可选重排器；缺失时只用 RRF 顺序。 */
  reranker?: KnowledgeRerankerProvider
  /** 送重排的候选倍数，缺省 3 倍最终条数。 */
  rerankCandidates?: number
  /** 宿主直接生成、无需回读的来源；其余来源必须经 verifier 核验。 */
  trustedSources?: readonly string[]
  /** 缺失时未受信来源的候选按未核验丢弃，不放行。 */
  verifier?: KnowledgeSourceVerifier
  /** 单个来源与重排的等待上限；缺省 15 秒。 */
  sourceTimeoutMs?: number
}

export interface KnowledgeRetrievalService {
  retrieve(request: KnowledgeRetrievalRequest): Promise<KnowledgeRetrievalResult>
}

const DEFAULT_LIMIT = 20
const DEFAULT_RERANK_CANDIDATES = 3
const DEFAULT_SOURCE_TIMEOUT_MS = 15_000

const cancelledError = (): Error => Object.assign(new Error('已取消'), { name: 'AbortError' })

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const scopeError = (code: 'SCOPE_EMPTY' | 'SCOPE_DENIED', message: string): Error =>
  Object.assign(new Error(`${code}: ${message}`), { name: 'ScopeError', code })

/**
 * 有界等待：超时或父信号取消都会中止子信号并立即结束，
 * 晚到的结果由既有 then 回调吸收，不产生未处理拒绝。
 */
function runWithLimit<T>(
  run: (signal: AbortSignal) => Promise<T>,
  parent: AbortSignal | undefined,
  timeoutMs: number,
): Promise<T> {
  if (parent?.aborted) return Promise.reject(cancelledError())
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController()
    let settled = false
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      parent?.removeEventListener('abort', onAbort)
      action()
    }
    const onAbort = (): void => {
      controller.abort(parent?.reason)
      finish(() => reject(cancelledError()))
    }
    const timer = setTimeout(
      () => {
        controller.abort(new Error('timeout'))
        finish(() => reject(Object.assign(new Error('检索来源超时'), { name: 'TimeoutError' })))
      },
      Math.max(1, timeoutMs),
    )
    parent?.addEventListener('abort', onAbort, { once: true })
    run(controller.signal).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    )
  })
}

/**
 * 未受信来源必须回读：宿主返回的记录替换候选自报的正文与定位；
 * 回读缺失或核验器失败都不放行，只计入 `dropped.unverified`。
 */
async function verifyList(
  list: RankedList,
  verifier: KnowledgeSourceVerifier,
  signal: AbortSignal | undefined,
  drop: (count: number) => void,
  errors: KnowledgeRetrievalError[],
): Promise<RankedList> {
  if (list.hits.length === 0) return list
  const ids = [...new Set(list.hits.map((hit) => hit.id))]
  let records: readonly VerifiedCandidateSource[]
  try {
    records = await verifier.verify(ids, signal)
  } catch (error) {
    if (signal?.aborted) throw cancelledError()
    errors.push({ source: verifier.id, message: messageOf(error) })
    drop(list.hits.length)
    return { source: list.source, hits: [] }
  }
  const byId = new Map(records.map((record) => [record.id, record]))
  const hits: ScoredHit[] = []
  for (const hit of list.hits) {
    const record = byId.get(hit.id)
    if (!record) {
      drop(1)
      continue
    }
    hits.push({
      ...hit,
      bookId: record.bookId,
      chapterId: record.chapterId,
      chapterIndex: record.chapterIndex,
      charStart: record.charStart,
      cfi: record.cfi,
      text: record.text,
    })
  }
  return { source: list.source, hits }
}

/**
 * 统一检索服务：fanout 候选生成，内核做来源回读、RRF 融合、可选重排、
 * 防剧透与限额。单个来源失败/超时只降级该来源，重排失败退回 RRF；
 * 父运行取消直接抛出，不伪装成空结果。
 */
export function createKnowledgeRetrievalService(
  options: KnowledgeRetrievalServiceOptions,
): KnowledgeRetrievalService {
  return {
    async retrieve(request) {
      const query = request.query.trim()
      const limit = request.limit ?? DEFAULT_LIMIT
      if (!query || limit <= 0) {
        return {
          hits: [],
          lists: [],
          errors: [],
          mode: 'empty',
          status: 'empty',
          dropped: { outOfScope: 0, unverified: 0 },
        }
      }
      // 范围由宿主解析；请求书越界属于整次拒绝，不静默换书。
      const scope = request.scopeBookIds ? new Set(request.scopeBookIds) : undefined
      if (scope) {
        if (scope.size === 0) {
          throw scopeError('SCOPE_EMPTY', '本次范围没有可检索的书籍')
        }
        if (request.bookId !== undefined && !scope.has(request.bookId)) {
          throw scopeError('SCOPE_DENIED', `书 ${request.bookId} 不在本次范围内`)
        }
      }
      const selected = options
        .retrievers()
        .filter(
          (provider) => request.sources === undefined || request.sources.includes(provider.source),
        )
      const errors: KnowledgeRetrievalError[] = []
      const sourceTimeoutMs = Math.max(1, options.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS)
      const remaining =
        typeof request.deadlineAt === 'number' ? request.deadlineAt - Date.now() : sourceTimeoutMs
      const expired = remaining <= 0
      const waitMs = Math.max(1, Math.min(sourceTimeoutMs, remaining))
      const lists = await Promise.all(
        selected.map(async (provider) => {
          if (expired) {
            errors.push({ source: provider.source, message: '检索来源超时' })
            return { source: provider.source, hits: [] }
          }
          try {
            const list = await runWithLimit(
              (signal) => provider.retrieve({ ...request, query, limit, signal }),
              request.signal,
              waitMs,
            )
            return { source: list.source || provider.source, hits: list.hits }
          } catch (error) {
            if (request.signal?.aborted) throw cancelledError()
            errors.push({
              source: provider.source,
              message: messageOf(error),
            })
            return { source: provider.source, hits: [] }
          }
        }),
      )
      if (request.signal?.aborted) throw cancelledError()

      let unverified = 0
      const trusted = new Set(options.trustedSources ?? [])
      let verifiedLists: RankedList[] = lists
      const untrusted = lists.filter((list) => !trusted.has(list.source) && list.hits.length > 0)
      if (untrusted.length > 0) {
        if (!options.verifier) {
          unverified = untrusted.reduce((sum, list) => sum + list.hits.length, 0)
          const droppedSources = new Set(untrusted.map((list) => list.source))
          verifiedLists = lists.map((list) =>
            droppedSources.has(list.source) ? { source: list.source, hits: [] } : list,
          )
        } else {
          const verifier = options.verifier
          verifiedLists = await Promise.all(
            lists.map((list) =>
              trusted.has(list.source)
                ? list
                : verifyList(
                    list,
                    verifier,
                    request.signal,
                    (count) => {
                      unverified += count
                    },
                    errors,
                  ),
            ),
          )
          if (request.signal?.aborted) throw cancelledError()
        }
      }

      let outOfScope = 0
      const scopedLists = verifiedLists.map((list) => {
        if (request.bookId === undefined && !scope) return list
        const hits = list.hits.filter((hit) => {
          if (request.bookId !== undefined && hit.bookId !== request.bookId) {
            outOfScope += 1
            return false
          }
          if (scope && (hit.bookId === undefined || !scope.has(hit.bookId))) {
            outOfScope += 1
            return false
          }
          return true
        })
        return { source: list.source, hits }
      })

      const candidateLimit = options.reranker
        ? Math.min(
            RERANK_MAX_CANDIDATES,
            limit * Math.max(1, options.rerankCandidates ?? DEFAULT_RERANK_CANDIDATES),
          )
        : limit
      // 先过滤再截断：越界的高分候选不能挤掉本来可见的候选。
      const candidates = filterByUpperBound(
        rrfFuse(scopedLists, options.fuse),
        request.bound,
      ).slice(0, candidateLimit)
      const hasVector = scopedLists.some((list) => list.source === 'vector' && list.hits.length > 0)
      let hits = candidates.slice(0, limit)
      if (options.reranker && candidates.length > 1 && candidates.some((hit) => hit.text?.trim())) {
        try {
          const documents = candidates.map((hit) => (hit.text ?? '').slice(0, RERANK_DOC_MAX_CHARS))
          const rerankWait =
            typeof request.deadlineAt === 'number'
              ? Math.max(1, Math.min(sourceTimeoutMs, request.deadlineAt - Date.now()))
              : sourceTimeoutMs
          const scores = await runWithLimit(
            (signal) => options.reranker!.score(query, documents, signal),
            request.signal,
            rerankWait,
          )
          hits = orderByScores(candidates, scores).slice(0, limit)
        } catch (error) {
          if (request.signal?.aborted) throw cancelledError()
          // 重排只是精排，失败退回 RRF 顺序，不拖垮检索。
          errors.push({ source: options.reranker.id, message: messageOf(error) })
        }
      }
      const mode = hits.length === 0 ? 'empty' : hasVector ? 'hybrid' : 'keyword'
      const status: KnowledgeRetrievalStatus =
        hits.length > 0
          ? errors.length > 0
            ? 'partial'
            : 'complete'
          : errors.length > 0
            ? 'unavailable'
            : 'empty'
      return {
        hits,
        lists,
        errors,
        mode,
        status,
        dropped: { outOfScope, unverified },
      }
    },
  }
}
