/**
 * 章节切分：章节/段落边界优先，目标 300–500 字，重叠 10%–15%。
 * 纯函数且不带时间戳；同一输入必须得到同一组切分，供索引与编译共用。
 */

export const SPLIT_VERSION = 1
export const CHUNK_TARGET_MIN = 300
export const CHUNK_TARGET_MAX = 500
export const CHUNK_OVERLAP_RATIO = 0.12

export interface ChunkOptions {
  targetMin?: number
  targetMax?: number
  overlapRatio?: number
}

export interface TextChunk {
  chapterId?: string
  /** 章节内切分序号，从 0 开始。 */
  ordinal: number
  text: string
  /** 相对章节正文的字符偏移，左闭右开。 */
  charStart: number
  charEnd: number
}

interface Span {
  start: number
  end: number
}

const SENTENCE_END = '。！？；!?;…'
const normalize = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '')

const isBlank = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\n'

const trimSpan = (text: string, span: Span): Span => {
  let { start, end } = span
  while (start < end && isBlank(text[start])) start += 1
  while (end > start && isBlank(text[end - 1])) end -= 1
  return { start, end }
}

const paragraphSpans = (text: string): Span[] => {
  const spans: Span[] = []
  let start = 0
  let cursor = 0
  while (cursor <= text.length) {
    const atEnd = cursor === text.length
    const isBreak =
      text[cursor] === '\n' && (cursor + 1 === text.length || isBlank(text[cursor + 1]))
    if (atEnd || isBreak) {
      const span = trimSpan(text, { start, end: cursor })
      if (span.end > span.start) spans.push(span)
      start = cursor + 1
      while (start < text.length && text[start] === '\n') start += 1
      cursor = start
      continue
    }
    cursor += 1
  }
  return spans
}

const splitParagraph = (text: string, span: Span, max: number): Span[] => {
  if (span.end - span.start <= max) return [span]
  const spans: Span[] = []
  let cursor = span.start
  while (span.end - cursor > max) {
    const windowEnd = cursor + max
    let cut = -1
    for (let i = windowEnd; i > cursor; i -= 1) {
      const ch = text[i - 1]
      if (SENTENCE_END.includes(ch) || ch === '\n') {
        cut = i
        break
      }
    }
    if (cut <= cursor) cut = windowEnd
    const piece = trimSpan(text, { start: cursor, end: cut })
    if (piece.end > piece.start) spans.push(piece)
    cursor = cut
    while (cursor < span.end && isBlank(text[cursor])) cursor += 1
  }
  const tail = trimSpan(text, { start: cursor, end: span.end })
  if (tail.end > tail.start) spans.push(tail)
  return spans
}

const primarySpans = (text: string, min: number, max: number): Span[] => {
  const segments: Span[] = []
  for (const paragraph of paragraphSpans(text)) {
    segments.push(...splitParagraph(text, paragraph, max))
  }
  const spans: Span[] = []
  let current: Span | null = null
  for (const segment of segments) {
    if (!current) {
      current = { start: segment.start, end: segment.end }
      continue
    }
    const mergedLength = segment.end - current.start
    const currentLength = current.end - current.start
    if (currentLength >= min && mergedLength > max) {
      spans.push(current)
      current = { start: segment.start, end: segment.end }
    } else {
      current.end = segment.end
    }
  }
  if (current) spans.push(current)
  return spans
}

/** 按章节正文切分；偏移相对传入文本，调用方需保证与入库 chapter_text 一致。 */
export function splitChapter(
  raw: string,
  chapterId?: string,
  options: ChunkOptions = {},
): TextChunk[] {
  const text = normalize(raw)
  if (text.trim() === '') return []
  const min = Math.max(1, options.targetMin ?? CHUNK_TARGET_MIN)
  const max = Math.max(min, options.targetMax ?? CHUNK_TARGET_MAX)
  const ratio = Math.min(0.5, Math.max(0, options.overlapRatio ?? CHUNK_OVERLAP_RATIO))
  const spans = primarySpans(text, min, max)

  return spans.map((span, ordinal) => {
    let start = span.start
    if (ordinal > 0) {
      const overlap = Math.floor((span.end - span.start) * ratio)
      const floor = spans[ordinal - 1].start + 1
      start = Math.max(floor, span.start - overlap)
      while (start < span.end && isBlank(text[start])) start += 1
    }
    return {
      chapterId,
      ordinal,
      text: text.slice(start, span.end),
      charStart: start,
      charEnd: span.end,
    }
  })
}

/** FNV-1a 64 位；仅用于内容指纹与幂等判断，不作安全哈希。 */
export function chunkHash(text: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < text.length; i += 1) {
    hash ^= BigInt(text.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}
