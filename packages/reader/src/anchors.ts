/**
 * 章节内字符偏移 → 可跳转锚点。
 * 切块与编译溯源共用同一套锚点；不同格式分别给出 EPUB CFI、TXT 位置串、PDF 页码。
 */

export interface ChapterAnchorLocator {
  (chapterIndex: number, charOffset: number): string | null
}

export interface NormalizedNodeText {
  text: string
  /** 归一化后第 i 个字符在原始字符串中的下标。 */
  rawIndexes: number[]
}

const normalizeChar = (ch: string): string => (ch === '\u00a0' ? ' ' : ch)

/** 与 chapters.ts 的 normalizeChapterText 保持同一归一化口径（不含 trim）。 */
export const normalizeNodeText = (data: string): NormalizedNodeText => {
  const chars: string[] = []
  const rawIndexes: number[] = []
  for (let index = 0; index < data.length; index += 1) {
    const ch = data[index]
    if (ch === '\u0000') continue
    if (ch === '\r') {
      if (data[index + 1] === '\n') index += 1
      chars.push('\n')
      rawIndexes.push(index)
      continue
    }
    chars.push(normalizeChar(ch))
    rawIndexes.push(index)
  }
  return { text: chars.join(''), rawIndexes }
}

interface NodeEntry {
  node: Text
  rawIndex: number
}

interface DocOffsetIndex {
  leading: number
  entries: NodeEntry[]
}

/** 文档正文全部文本节点按 textContent 顺序展开；与章节抽取同源，偏移才能对齐。 */
const buildDocIndex = (doc: Document): DocOffsetIndex => {
  const root = doc.body ?? doc.documentElement
  const walker = doc.createTreeWalker(root, 4)
  const entries: NodeEntry[] = []
  const chars: string[] = []
  let node = walker.nextNode() as Text | null
  while (node) {
    const normalized = normalizeNodeText(node.data)
    for (let i = 0; i < normalized.text.length; i += 1) {
      chars.push(normalized.text[i])
      entries.push({ node, rawIndex: normalized.rawIndexes[i] })
    }
    node = walker.nextNode() as Text | null
  }
  const text = chars.join('')
  return { leading: text.length - text.trimStart().length, entries }
}

const sectionCfi = (book: any, index: number): string | null => {
  const cfi = book?.sections?.[index]?.cfi
  return typeof cfi === 'string' && cfi ? cfi : null
}

/** EPUB：优先落到切块首字符的 CFI，失败时退到该节起始 CFI。 */
export const createEpubAnchorLocator = (
  view: { getCFI?: (index: number, range: Range) => string; book?: any },
  documents: Map<number, Document>,
): ChapterAnchorLocator => {
  const cache = new Map<number, DocOffsetIndex | null>()
  return (chapterIndex, charOffset) => {
    let index = cache.get(chapterIndex)
    if (index === undefined) {
      const doc = documents.get(chapterIndex)
      index = doc ? buildDocIndex(doc) : null
      cache.set(chapterIndex, index)
    }
    if (!index || typeof view.getCFI !== 'function') return sectionCfi(view.book, chapterIndex)
    const entry = index.entries[index.leading + Math.max(0, Math.trunc(charOffset))]
    if (!entry) return sectionCfi(view.book, chapterIndex)
    try {
      const range = entry.node.ownerDocument.createRange()
      range.setStart(entry.node, Math.min(entry.rawIndex, entry.node.data.length))
      range.collapse(true)
      return view.getCFI(chapterIndex, range) || sectionCfi(view.book, chapterIndex)
    } catch {
      return sectionCfi(view.book, chapterIndex)
    }
  }
}

/** TXT：沿用 `txt::<章节索引>::<万分比>`，Reader 的 goTo 已支持该位置串。 */
export const createTxtAnchorLocator =
  (chapterLengths: number[]): ChapterAnchorLocator =>
  (chapterIndex, charOffset) => {
    const length = chapterLengths[chapterIndex] ?? 0
    const fraction = length > 0 ? Math.min(1, Math.max(0, charOffset / length)) : 0
    return `txt::${chapterIndex}::${Math.round(fraction * 10000)}`
  }

/** PDF：按页定位；`pdf::<页索引>` 由 PDF provider 的 goTo 包装解析。 */
export const createPdfAnchorLocator = (): ChapterAnchorLocator => (chapterIndex) =>
  `pdf::${chapterIndex}`

export const pdfPageOfAnchor = (anchor: string): number | null => {
  const match = /^pdf::(\d+)$/.exec(anchor.trim())
  return match ? Number(match[1]) : null
}
