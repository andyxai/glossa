import { queryTokens } from '@glossa/assistant'
import type { LibrarySearchHit } from './types'

/** 召回片段形状；与助手运行时使用的 CitationSeed 同构，避免本模块依赖其内部路径。 */
export interface LibraryCitationSeed {
  id: string
  text: string
  cfi?: string
  path?: string
  bookId?: string
  chapterId?: string
  chapterIndex?: number
  title?: string
}

/** 问句骨架词：整句命不中时拆词兜底，但这些词本身不该拿去检索。 */
const LIBRARY_QUERY_STOPWORDS = new Set([
  '什么',
  '怎么',
  '如何',
  '哪些',
  '哪个',
  '是否',
  '可以',
  '需要',
  '关于',
  '对于',
  '以及',
  '或者',
  '还是',
  '本书',
  '书里',
  '书中',
  '作者',
  '章节',
  '内容',
  '原文',
  '依据',
  '说明',
  '后面',
])

export const libraryQueryTerms = (query: string): string[] =>
  queryTokens(query).filter((token) => token.length >= 2 && !LIBRARY_QUERY_STOPWORDS.has(token))

export type LibrarySearchPort = (needle: string, limit: number) => Promise<LibrarySearchHit[]>

/**
 * 全库召回：先用整句查，命中不足再按关键词补。
 *
 * `search_library` 是短语匹配，自然语言问句整句几乎必然 0 命中；
 * 补查只取少量关键词，避免逐字二元组把检索放大成几十次 IPC。
 */
export async function recallLibraryPassages(
  query: string,
  limit: number,
  search: LibrarySearchPort,
): Promise<LibraryCitationSeed[]> {
  const cap = Math.max(1, Math.min(limit, 8))
  const collected = new Map<string, LibrarySearchHit>()
  const add = (hit: LibrarySearchHit) => {
    if (hit.kind === 'book') return
    const identity = hit.path ?? hit.chapterId ?? hit.cfi ?? hit.title
    const key = `${hit.kind}:${hit.bookId}:${identity}`
    const existing = collected.get(key)
    if (!existing || existing.score < hit.score) collected.set(key, hit)
  }

  const run = async (needle: string): Promise<LibrarySearchHit[]> => {
    try {
      return await search(needle, cap)
    } catch (error) {
      // 召回失败不拖垮回答：提示词会按「没有检索到依据」处理。
      console.warn('全库检索失败', error)
      return []
    }
  }

  for (const hit of await run(query.trim().slice(0, 120))) add(hit)
  if (collected.size < cap) {
    const terms = libraryQueryTerms(query)
      .filter((term) => term.length <= 40)
      .slice(0, 6)
    const batches = await Promise.all(terms.map((term) => run(term)))
    for (const batch of batches) for (const hit of batch) add(hit)
  }

  // 编译产物优先：跨书对比先给概念页，再补标注/笔记与原文片段。
  const priority = (hit: LibrarySearchHit): number =>
    hit.kind === 'wiki' ? 2 : hit.kind === 'chapter' ? 0 : 1

  return [...collected.values()]
    .sort((left, right) => priority(right) - priority(left) || right.score - left.score)
    .slice(0, cap)
    .map((hit) => {
      const label = `《${hit.bookTitle}》${hit.title}`.trim()
      const base = {
        text: hit.snippet || hit.title,
        bookId: hit.bookId,
        title: label,
        ...(hit.cfi ? { cfi: hit.cfi } : {}),
        ...(hit.chapterId ? { chapterId: hit.chapterId } : {}),
      }
      if (hit.kind === 'wiki' && hit.path) {
        return { ...base, id: `wiki:${hit.bookId}:${hit.path}`, path: hit.path }
      }
      if (hit.kind === 'chapter' && hit.chapterId) {
        return { ...base, id: `chapter:${hit.bookId}:${hit.chapterId}` }
      }
      return {
        ...base,
        id: `source:${hit.bookId}:${hit.cfi ?? hit.path ?? hit.title}`,
        ...(hit.path ? { path: hit.path } : {}),
      }
    })
}
