/**
 * 混合检索的纯计算部分：RRF 融合与防剧透上界。
 * 取数（FTS5 / 向量）在 Rust；这里只保证排序、过滤与状态判定可单测。
 */

export interface ScoredHit {
  id: string
  score: number
  bookId?: string
  chapterId?: string
  chapterIndex?: number
  charStart?: number
  cfi?: string
  /** 命中片段原文，供助手引用；缺失时只展示来源。 */
  text?: string
}

export interface RankedList {
  source: 'fts' | 'vector' | string
  hits: ScoredHit[]
}

export interface FusedHit extends ScoredHit {
  sources: string[]
}

export interface FuseOptions {
  /** RRF 常数；默认 60。 */
  k?: number
  limit?: number
}

export function rrfFuse(lists: RankedList[], options: FuseOptions = {}): FusedHit[] {
  const k = Math.max(1, Math.floor(options.k ?? 60))
  const merged = new Map<string, FusedHit>()
  // 同一来源同一 id 只能贡献一次排名；rank 只对唯一命中递增，重复项不挤占后续名次。
  const seen = new Set<string>()
  const rankBySource = new Map<string, number>()
  for (const list of lists) {
    for (const hit of list.hits) {
      const key = `${list.source}\u0000${hit.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const rank = rankBySource.get(list.source) ?? 0
      rankBySource.set(list.source, rank + 1)
      const score = 1 / (k + rank + 1)
      const existing = merged.get(hit.id)
      if (existing) {
        existing.score += score
        if (!existing.sources.includes(list.source)) {
          existing.sources.push(list.source)
        }
        existing.chapterId ??= hit.chapterId
        existing.chapterIndex ??= hit.chapterIndex
        existing.charStart ??= hit.charStart
        existing.cfi ??= hit.cfi
        existing.text ??= hit.text
      } else {
        merged.set(hit.id, { ...hit, score, sources: [list.source] })
      }
    }
  }
  const ranked = Array.from(merged.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  const limit = options.limit
  return typeof limit === 'number' && limit >= 0 ? ranked.slice(0, limit) : ranked
}

export interface ReadingBound {
  chapterIndex: number
  /** 章内字符上界；缺省表示整章可见。 */
  charStart?: number
}

/** 无位置信息的命中无法证明未超出阅读位置，按防剧透默认丢弃。 */
export function withinBound(hit: ScoredHit, bound: ReadingBound): boolean {
  if (typeof hit.chapterIndex !== 'number') return false
  if (hit.chapterIndex < bound.chapterIndex) return true
  if (hit.chapterIndex > bound.chapterIndex) return false
  if (typeof bound.charStart !== 'number') return true
  return typeof hit.charStart === 'number' && hit.charStart < bound.charStart
}

export function filterByUpperBound<T extends ScoredHit>(
  hits: T[],
  bound: ReadingBound | undefined,
): T[] {
  return bound ? hits.filter((hit) => withinBound(hit, bound)) : hits
}

export type RetrievalState = 'ready' | 'not_indexed' | 'stale_index' | 'degraded'

export interface IndexHealth {
  chunkCount: number
  indexedChunks: number
  splitVersion: number
  expectedSplitVersion: number
  modelReady: boolean
  vectorReady: boolean
}

export interface RetrievalStatus {
  state: RetrievalState
  vectorEnabled: boolean
  reason?: string
}

export function retrievalStatus(health: IndexHealth): RetrievalStatus {
  if (health.chunkCount <= 0) {
    return {
      state: 'not_indexed',
      vectorEnabled: false,
      reason: '本书尚未建立检索索引',
    }
  }
  if (health.splitVersion !== health.expectedSplitVersion) {
    return {
      state: 'stale_index',
      vectorEnabled: false,
      reason: '切分版本已变化，需要重建索引',
    }
  }
  if (!health.modelReady) {
    return {
      state: 'degraded',
      vectorEnabled: false,
      reason: '本地模型未就绪，仅使用关键词检索',
    }
  }
  if (!health.vectorReady || health.indexedChunks < health.chunkCount) {
    return {
      state: 'degraded',
      vectorEnabled: false,
      reason: '向量索引未完成，仅使用关键词检索',
    }
  }
  return { state: 'ready', vectorEnabled: true }
}
