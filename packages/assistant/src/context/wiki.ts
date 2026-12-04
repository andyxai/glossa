/**
 * wiki 优先召回的纯逻辑。
 *
 * 编译好的 wiki 页比原文更紧凑，命中时直接用它回答，不再拉原文片段。
 * 这里只做「选哪些页、截哪一段」；读写文件与阅读边界由宿主提供。
 */
import { matchScore, queryTokens } from '../match.ts'
import type { CitationSeed } from './citations.ts'

export interface WikiRecallPage {
  path: string
  title?: string
  content: string
  sourceCfis?: readonly string[]
  stale?: boolean
  /** 已知所属章节时用于防剧透；未知表示跨章节页。 */
  chapterIndex?: number
  bookId?: string
}

export interface WikiRecallOptions {
  /** 最多返回几页，默认 3。 */
  limit?: number
  /** 每页最多带入多少字符，默认 1200。 */
  maxChars?: number
  /** 防剧透上界；页面章节未知时不裁剪。 */
  maxChapterIndex?: number
}

const DEFAULT_LIMIT = 3
const DEFAULT_MAX_CHARS = 1200
const MIN_BODY_SCORE = 2

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Math.floor(value)))

/** wiki 文件带 front matter；正文从第二个 `---` 之后开始。 */
export function stripWikiFrontMatter(text: string): string {
  if (!text.startsWith('---\n')) return text
  const end = text.indexOf('\n---\n', 4)
  return end === -1 ? text : text.slice(end + 5)
}

const tokensOf = (query: string): string[] => queryTokens(query)

const beyondBound = (page: WikiRecallPage, maxChapterIndex: number | undefined): boolean =>
  typeof maxChapterIndex === 'number' &&
  typeof page.chapterIndex === 'number' &&
  page.chapterIndex > maxChapterIndex

/** 先按标题初筛，避免为整本书的页读文件。 */
export function rankWikiCandidates(
  pages: readonly WikiRecallPage[],
  query: string,
  limit = 6,
): WikiRecallPage[] {
  const tokens = tokensOf(query)
  if (tokens.length === 0) return []
  return pages
    .filter((page) => !page.stale && page.path !== 'index.md')
    .map((page) => ({ page, score: matchScore(page.title ?? '', tokens) }))
    .filter((item) => item.score > 0)
    .sort(
      (left, right) => right.score - left.score || left.page.path.localeCompare(right.page.path),
    )
    .slice(0, clamp(limit, 1, 12))
    .map((item) => item.page)
}

export function wikiExcerpt(content: string, query: string, maxChars: number): string {
  const body = stripWikiFrontMatter(content).trim()
  const limit = clamp(maxChars, 200, 6000)
  if (body.length <= limit) return body
  const lower = body.toLowerCase()
  let index = -1
  for (const token of tokensOf(query)) {
    const found = lower.indexOf(token)
    if (found !== -1 && (index === -1 || found < index)) index = found
  }
  const start = Math.max(0, (index === -1 ? 0 : index) - Math.floor(limit / 3))
  const end = start + limit
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`
}

/**
 * 标题与正文都参与打分，标题命中权重更高；正文至少命中两个词元才算相关，
 * 防止只因为页里出现一个常见字就整页塞进上下文。
 */
export function selectWikiPassages(
  pages: readonly WikiRecallPage[],
  query: string,
  options: WikiRecallOptions = {},
): CitationSeed[] {
  const tokens = tokensOf(query)
  if (tokens.length === 0) return []
  const limit = clamp(options.limit ?? DEFAULT_LIMIT, 1, 6)
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS
  const selected: Array<{ page: WikiRecallPage; score: number }> = []
  for (const page of pages) {
    if (page.stale || page.path === 'index.md') continue
    if (beyondBound(page, options.maxChapterIndex)) continue
    const titleScore = matchScore(page.title ?? '', tokens) * 3
    const bodyScore = Math.min(
      matchScore(stripWikiFrontMatter(page.content).slice(0, 4000), tokens),
      6,
    )
    if (titleScore === 0 && bodyScore < MIN_BODY_SCORE) continue
    selected.push({ page, score: titleScore + bodyScore })
  }
  selected.sort(
    (left, right) => right.score - left.score || left.page.path.localeCompare(right.page.path),
  )
  return selected.slice(0, limit).map(({ page }) => ({
    id: `wiki:${page.path}`,
    path: page.path,
    title: page.title,
    text: wikiExcerpt(page.content, query, maxChars),
    ...(page.sourceCfis?.[0] ? { cfi: page.sourceCfis[0] } : {}),
    ...(page.bookId ? { bookId: page.bookId } : {}),
    ...(typeof page.chapterIndex === 'number' ? { chapterIndex: page.chapterIndex } : {}),
  }))
}
