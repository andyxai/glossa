import type {
  KnowledgeEmbedderProvider,
  KnowledgeRetrievalRequest,
  KnowledgeRetrieverProvider,
  RankedList,
  ScoredHit,
} from '@glossa/knowledge'
import type { ProviderAdapter } from './plugin-provider-adapters.ts'

const RETRIEVE_TIMEOUT_MS = 15_000
const EMBED_TIMEOUT_MS = 30_000
const MAX_HITS = 200
const MAX_TEXTS = 64
const MAX_DIM = 4096

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const optionalNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const optionalText = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.slice(0, max) : undefined

/** 跨帧候选只保留可溯源字段；来源与裁决仍由内核统一执行。 */
export const normalizeRankedList = (input: unknown, source: string): RankedList => {
  const record = isRecord(input) ? input : {}
  const rawHits = Array.isArray(record.hits) ? record.hits : []
  const hits: ScoredHit[] = []
  for (const raw of rawHits) {
    if (hits.length >= MAX_HITS) break
    if (!isRecord(raw)) continue
    const id = optionalText(raw.id, 200)
    const score = optionalNumber(raw.score)
    if (!id || score === undefined) continue
    hits.push({
      id,
      score,
      bookId: optionalText(raw.bookId, 200),
      chapterId: optionalText(raw.chapterId, 200),
      chapterIndex: optionalNumber(raw.chapterIndex),
      charStart: optionalNumber(raw.charStart),
      cfi: optionalText(raw.cfi, 2000),
      text: optionalText(raw.text, 4000),
    })
  }
  return { source, hits }
}

const toFrameInput = (request: KnowledgeRetrievalRequest) => ({
  query: request.query,
  bookId: request.bookId ?? null,
  limit: request.limit ?? 20,
  bound: request.bound ?? null,
  queryVector: request.queryVector ?? null,
  sources: request.sources ?? null,
})

export const retrieverAdapter: ProviderAdapter = {
  slot: 'knowledge.retriever',
  methods: ['retrieve'],
  create({ pluginName, providerId, call }) {
    const provider: KnowledgeRetrieverProvider = {
      id: providerId,
      label: pluginName,
      source: `plugin:${providerId}`,
      async retrieve(request) {
        const data = await call({
          method: 'retrieve',
          input: toFrameInput(request),
          timeoutMs: RETRIEVE_TIMEOUT_MS,
        })
        return normalizeRankedList(data, provider.source)
      },
    }
    return provider
  },
}

export const embedderAdapter: ProviderAdapter = {
  slot: 'knowledge.embedder',
  methods: ['embed'],
  create({ providerId, call }) {
    const provider: KnowledgeEmbedderProvider = {
      id: providerId,
      modelId: `plugin:${providerId}`,
      async embed(texts, signal) {
        if (texts.length === 0) return []
        if (texts.length > MAX_TEXTS) throw new Error(`单次向量化最多 ${MAX_TEXTS} 段文本`)
        const data = await call({
          method: 'embed',
          input: { texts: texts.map((text) => text.slice(0, 8000)) },
          timeoutMs: EMBED_TIMEOUT_MS,
        })
        if (signal?.aborted) throw new Error('向量化已取消')
        const record = isRecord(data) ? data : {}
        const rawVectors = Array.isArray(record.vectors) ? record.vectors : []
        const vectors: number[][] = []
        for (const raw of rawVectors) {
          if (!Array.isArray(raw)) throw new Error('向量返回值必须是数组的数组')
          if (raw.length > MAX_DIM) throw new Error(`向量维度不能超过 ${MAX_DIM}`)
          const vector = raw.map((value) => {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
              throw new Error('向量分量必须是有限数字')
            }
            return value
          })
          vectors.push(vector)
        }
        if (vectors.length !== texts.length) {
          throw new Error('向量数量必须与输入文本数量一致')
        }
        return vectors
      },
    }
    return provider
  },
}
