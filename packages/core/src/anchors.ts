export type AnchorKind = 'cfi' | 'txt-range' | 'pdf-region'

export interface AnchorInput {
  kind: AnchorKind
  /** 格式内位置：EPUB 为 CFI，TXT/PDF 为 provider 生成的锚点串。 */
  location: string
  quote: string
  prefix?: string | null
  suffix?: string | null
  chapterId?: string | null
  page?: number | null
}

export interface Anchor {
  kind: AnchorKind
  location: string
  quote: string
  prefix: string
  suffix: string
  chapterId: string | null
  page: number | null
}

export type AnchorStatus = 'ok' | 'relocated' | 'missing'

export interface AnchorMatch {
  status: AnchorStatus
  /** 命中处相对传入文本的字符偏移；missing 时为 -1。 */
  offset: number
}

const QUOTE_LIMIT = 500
const CONTEXT_LIMIT = 64
/** 去除空白后再比较，避免换行/缩进差异让同一条标注失配。 */
const squash = (text: string): string => text.replace(/\s+/g, '')

const sliceContext = (text: string | null | undefined, fromEnd: boolean): string => {
  if (!text) return ''
  const chars = Array.from(text)
  return (fromEnd ? chars.slice(-CONTEXT_LIMIT) : chars.slice(0, CONTEXT_LIMIT)).join('')
}

export const createAnchor = (input: AnchorInput): Anchor | null => {
  const location = input.location.trim()
  const quote = input.quote.trim().slice(0, QUOTE_LIMIT)
  if (!location || !quote) return null
  return {
    kind: input.kind,
    location,
    quote,
    prefix: sliceContext(input.prefix, true),
    suffix: sliceContext(input.suffix, false),
    chapterId: input.chapterId ?? null,
    page: input.page ?? null,
  }
}

/** 存储的前后文可能比检索摘录长或短，按「较短者是较长者的后缀/前缀」匹配。 */
export const contextMatches = (stored: string, excerpt: string, side: 'pre' | 'post'): boolean => {
  const a = squash(stored)
  const b = squash(excerpt)
  if (!a || !b) return true
  return side === 'pre' ? a.endsWith(b) || b.endsWith(a) : a.startsWith(b) || b.startsWith(a)
}

export interface Excerpt {
  match: string
  pre: string
  post: string
}

export const matchesExcerpt = (anchor: Anchor, excerpt: Excerpt): boolean => {
  const quote = squash(anchor.quote)
  if (!quote || squash(excerpt.match) !== quote) return false
  return (
    contextMatches(anchor.prefix, excerpt.pre, 'pre') &&
    contextMatches(anchor.suffix, excerpt.post, 'post')
  )
}

const scoreOccurrence = (text: string, index: number, anchor: Anchor): number => {
  const before = text.slice(Math.max(0, index - anchor.prefix.length), index)
  const after = text.slice(
    index + anchor.quote.length,
    index + anchor.quote.length + anchor.suffix.length,
  )
  let score = 0
  if (anchor.prefix && squash(before).endsWith(squash(anchor.prefix))) score += 1
  if (anchor.suffix && squash(after).startsWith(squash(anchor.suffix))) score += 1
  return score
}

const findOccurrences = (text: string, quote: string): number[] => {
  const indexes: number[] = []
  let cursor = text.indexOf(quote)
  while (cursor >= 0) {
    indexes.push(cursor)
    cursor = text.indexOf(quote, cursor + Math.max(1, quote.length))
  }
  return indexes
}

/**
 * 在原书正文里重找引用位置。
 * 先精确匹配（多处命中时用前后文打分），再退化为去空白匹配；都失败则 missing。
 */
export const rematch = (anchor: Anchor, text: string): AnchorMatch => {
  const quote = anchor.quote
  if (!text || !quote) return { status: 'missing', offset: -1 }

  const exact = findOccurrences(text, quote)
  if (exact.length > 0) {
    const best = exact
      .map((index) => ({ index, score: scoreOccurrence(text, index, anchor) }))
      .sort((left, right) => right.score - left.score || left.index - right.index)[0]
    return { status: 'ok', offset: best.index }
  }

  // 空白差异：分别压掉空白再找，偏移近似到压缩文本中的位置
  const compressed = squash(text)
  const target = squash(quote)
  const index = compressed.indexOf(target)
  if (index >= 0) return { status: 'relocated', offset: index }
  return { status: 'missing', offset: -1 }
}

/** 交给格式层验证位置是否仍可解析；无法解析时回到 rematch 由调用方决定。 */
export const resolveAnchor = async (
  anchor: Anchor,
  resolveLocation: (location: string) => Promise<boolean> | boolean,
): Promise<{ status: AnchorStatus; location: string | null }> => {
  try {
    const resolved = await resolveLocation(anchor.location)
    if (resolved) return { status: 'ok', location: anchor.location }
  } catch {
    // 交给调用方走原文重锚
  }
  return { status: 'missing', location: null }
}
