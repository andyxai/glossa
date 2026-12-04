/** 一段 quote 在原文中的位置；end 独占，可直接用于 text.slice(start, end) */
export interface QuoteOccurrence {
  start: number
  end: number
}

/** 视口坐标系里的一个点（与 DOMRect 同一坐标系） */
export interface SelectionPoint {
  x: number
  y: number
}

/** 候选出现位置的矩形；只取四个边，兼容 DOMRect 的常用字段 */
export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** resolveSelection 的结果带上文本块下标，便于调用方回到章节 / 页 */
export interface ResolvedSelection extends QuoteOccurrence {
  textIndex: number
}

export interface ResolveSelectionInput {
  /** 按文档顺序排列的文本块（TXT 章节、PDF 页文字层）；不在块之间做跨边界匹配 */
  texts: readonly string[]
  quote: string
  /**
   * 指针落点；多个命中时按点到候选矩形的距离择近。
   * 传数组时按各点到候选矩形的距离之和排序（TXT 拖选同时传按下点与松开点）。
   */
  point?: SelectionPoint | readonly SelectionPoint[]
  /**
   * 已测量好的候选矩形，按 `texts` 中命中的先后顺序一一对应。
   * 与 `measure` 同时提供时以 `rects` 为准。
   */
  rects?: readonly SelectionRect[]
  /**
   * 候选矩形的懒测量：调用方用自己手里的 DOM（TXT 的 Range、PDF 的文字层）
   * 还原每个命中位置的几何，供坐标择近使用。
   */
  measure?: (match: ResolvedSelection) => SelectionRect | null | undefined
  /** 单块文本内参与匹配的最大 quote 长度 */
  limit?: number
}

const WHITESPACE_RUN = /\s+/g
const IS_WHITESPACE = /\s/

const distanceToRect = (point: SelectionPoint, rect: SelectionRect): number => {
  const dx = Math.max(rect.left - point.x, 0, point.x - rect.right)
  const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom)
  return Math.hypot(dx, dy)
}

const normalizePoints = (
  point: SelectionPoint | readonly SelectionPoint[] | undefined,
): readonly SelectionPoint[] => {
  if (!point) return []
  return Array.isArray(point) ? point : [point as SelectionPoint]
}

/**
 * 在章节正文中定位选区文本。
 *
 * 先做大小写敏感的精确匹配；精确匹配不到时才把空白折叠成单个空格再试，
 * 以便吸收渲染时段落/换行造成的空白差异。刻意不做大小写不敏感匹配，避免误选。
 * 折叠匹配返回的偏移会映射回原文区间（空白段覆盖整段原文），保证切片可用。
 *
 * 保留该导出兼容现有调用与测试；需要跨文本块择近时用 resolveSelection。
 */
export const locateQuote = (text: string, quote: string, limit = 500): QuoteOccurrence[] => {
  const needle = quote.trim().slice(0, Math.max(0, limit))
  if (!needle || !text) return []

  const exact: QuoteOccurrence[] = []
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    exact.push({ start: at, end: at + needle.length })
  }
  if (exact.length > 0) return exact

  // 归一化下标 → 原文区间；一个空白段折叠成一个空格，但仍覆盖整段原文
  const chars: string[] = []
  const spans: QuoteOccurrence[] = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (IS_WHITESPACE.test(char)) {
      const runStart = index
      while (index < text.length && IS_WHITESPACE.test(text[index])) index += 1
      chars.push(' ')
      spans.push({ start: runStart, end: index })
    } else {
      chars.push(char)
      spans.push({ start: index, end: index + 1 })
      index += 1
    }
  }

  const haystack = chars.join('')
  const pattern = needle.replace(WHITESPACE_RUN, ' ')
  const matches: QuoteOccurrence[] = []
  for (let at = haystack.indexOf(pattern); at >= 0; at = haystack.indexOf(pattern, at + 1)) {
    matches.push({ start: spans[at].start, end: spans[at + pattern.length - 1].end })
  }
  return matches
}

/**
 * 统一的「选区 / 坐标 → 文档偏移」解析入口，TXT、PDF 与 EPUB 共用。
 *
 * - 只做大小写敏感的精确匹配；无结果时由 locateQuote 折叠连续空白再匹配，并把偏移映射回原文；
 * - 每个文本块独立匹配，quote 跨两个文本块（章节 / 页）时返回 null，调用方据此放弃；
 * - 多处命中且有 point 时，按点到候选矩形（rects 或 measure 的结果）的距离择近，
 *   没有几何信息时回退到第一处命中；
 * - 找不到返回 null。
 *
 * EPUB 的文本块是块级段落，接线在 resolveBlockSelection。
 */
export const resolveSelection = (input: ResolveSelectionInput): ResolvedSelection | null => {
  const { texts, quote, rects, measure, limit = 500 } = input
  if (!Array.isArray(texts) || texts.length === 0) return null

  const matches: ResolvedSelection[] = []
  for (let textIndex = 0; textIndex < texts.length; textIndex += 1) {
    const text = texts[textIndex]
    if (typeof text !== 'string' || !text) continue
    for (const occurrence of locateQuote(text, quote, limit)) {
      matches.push({ textIndex, ...occurrence })
    }
  }
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]

  const points = normalizePoints(input.point)
  if (points.length === 0) return matches[0]

  let best = matches[0]
  let bestScore = Number.POSITIVE_INFINITY
  for (let ordinal = 0; ordinal < matches.length; ordinal += 1) {
    const match = matches[ordinal]
    const rect = rects?.[ordinal] ?? measure?.(match)
    if (!rect) continue
    let score = 0
    for (const point of points) score += distanceToRect(point, rect)
    if (score < bestScore) {
      best = match
      bestScore = score
    }
  }
  return Number.isFinite(bestScore) ? best : matches[0]
}

/** EPUB 选区结果：块内偏移加回块文本，供调用方直接切前缀 / 后缀。 */
export interface BlockSelection extends QuoteOccurrence {
  text: string
}

/**
 * EPUB 选区适配：正文按块级段落切分，选区必须落在同一块内。
 *
 * 起止点跨块（`sameBlock` 为 false）或块内找不到引文时返回 null，
 * 调用方退回原生的前缀 / 后缀读取；块内重复出现时沿用 resolveSelection 的首处命中。
 */
export const resolveBlockSelection = (input: {
  blockText: string
  quote: string
  sameBlock: boolean
  limit?: number
}): BlockSelection | null => {
  if (!input.sameBlock || !input.blockText) return null
  const resolved = resolveSelection({
    texts: [input.blockText],
    quote: input.quote,
    limit: input.limit,
  })
  return resolved ? { text: input.blockText, start: resolved.start, end: resolved.end } : null
}
