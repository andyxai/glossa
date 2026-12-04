import type { OpenedBook } from '@glossa/reader'
import { Overlayer, resolveBlockSelection } from '@glossa/reader'
import type { Annotation, AnnotationAnchorKind, AnnotationColor, AnnotationStyle } from './types'
import { blockContext, enclosingBlock } from './translation-dom'

export interface SelectionInfo {
  cfi: string
  quote: string
  quotePrefix: string
  quoteSuffix: string
  /** 文本选区或 PDF 框选；框选只提供标注动作。 */
  selectionKind?: 'text' | 'region'
  section: number
  fraction: number
  chapter: string | null
  anchor: string | null
  anchorKind: AnnotationAnchorKind | null
  /** 选区所在段落的完整文本；翻译按整段进行，避免只译半句。 */
  blockText?: string
  /** 段落在文档块级元素中的序号，用于重新加载后的定位。 */
  blockOrdinal?: number
  rect: {
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
  }
}

export const ANNOTATION_COLORS: { value: AnnotationColor; label: string; css: string }[] = [
  { value: 'yellow', label: '黄色', css: 'rgba(242, 205, 92, 0.42)' },
  { value: 'green', label: '绿色', css: 'rgba(103, 178, 126, 0.38)' },
  { value: 'blue', label: '蓝色', css: 'rgba(88, 149, 214, 0.38)' },
  { value: 'pink', label: '粉色', css: 'rgba(226, 127, 157, 0.38)' },
  { value: 'purple', label: '紫色', css: 'rgba(157, 124, 208, 0.38)' },
]

export const ANNOTATION_STYLES: { value: AnnotationStyle; label: string }[] = [
  { value: 'highlight', label: '划线' },
  { value: 'underline', label: '下划线' },
  { value: 'squiggly', label: '波浪线' },
]

const COLOR_CSS: Record<AnnotationColor, string> = {
  yellow: 'rgba(242, 205, 92, 0.42)',
  green: 'rgba(103, 178, 126, 0.38)',
  blue: 'rgba(88, 149, 214, 0.38)',
  pink: 'rgba(226, 127, 157, 0.38)',
  purple: 'rgba(157, 124, 208, 0.38)',
}

// underline / squiggly 需要实色，避免半透明线条在正文上发虚
const SOLID_COLOR_CSS: Record<AnnotationColor, string> = {
  yellow: 'rgb(214, 164, 44)',
  green: 'rgb(66, 145, 91)',
  blue: 'rgb(52, 116, 184)',
  pink: 'rgb(196, 82, 116)',
  purple: 'rgb(124, 85, 183)',
}

/** 页级笔记复用 excerpt + 整页 pdf-region 锚点，quote 固定为“第 N 页”。 */
export const isPageNote = (
  annotation: Pick<Annotation, 'kind' | 'anchorKind' | 'quote'>,
): boolean =>
  annotation.kind === 'excerpt' &&
  annotation.anchorKind === 'pdf-region' &&
  /^第 \d+ 页$/.test(annotation.quote.trim())

export const annotationColorCss = (color: AnnotationColor): string =>
  COLOR_CSS[color] ?? COLOR_CSS.yellow

export const annotationLineColorCss = (color: AnnotationColor): string =>
  SOLID_COLOR_CSS[color] ?? SOLID_COLOR_CSS.yellow

const CONTEXT_CHARS = 32
const QUOTE_LIMIT = 500

const surroundingText = (
  doc: Document,
  range: Range,
  quote: string,
): { prefix: string; suffix: string } => {
  try {
    const body = doc.body
    if (!body) return { prefix: '', suffix: '' }

    const bodyText = body.innerText || body.textContent || ''
    const index = bodyText.indexOf(quote)
    if (index >= 0) {
      return {
        prefix: bodyText.slice(Math.max(0, index - CONTEXT_CHARS), index),
        suffix: bodyText.slice(index + quote.length, index + quote.length + CONTEXT_CHARS),
      }
    }

    const before = doc.createRange()
    before.selectNodeContents(body)
    before.setEnd(range.startContainer, range.startOffset)
    const after = doc.createRange()
    after.setStart(range.endContainer, range.endOffset)
    after.setEnd(body, body.childNodes.length)
    return {
      prefix: before.toString().slice(-CONTEXT_CHARS),
      suffix: after.toString().slice(0, CONTEXT_CHARS),
    }
  } catch {
    return { prefix: '', suffix: '' }
  }
}

export const readEpubSelection = (input: {
  doc: Document
  index: number
  view: OpenedBook['view']
  fraction: number
  chapter: string | null
}): SelectionInfo | null => {
  const { doc, index, view, fraction, chapter } = input
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null

  const range = selection.getRangeAt(0)
  const rawText = range.toString()
  const quote = rawText.trim().slice(0, QUOTE_LIMIT)
  if (!quote) return null

  let cfi: string | undefined
  try {
    cfi = view.getCFI?.(index, range)
  } catch {
    cfi = undefined
  }
  if (!cfi) return null

  const bounds = range.getBoundingClientRect()
  const firstRect = range.getClientRects()[0] ?? bounds
  const frame = doc.defaultView?.frameElement
  const frameRect = frame?.getBoundingClientRect()

  const left = Math.min(firstRect.left, bounds.left) + (frameRect?.left ?? 0)
  const top = Math.min(firstRect.top, bounds.top) + (frameRect?.top ?? 0)
  const right = Math.max(firstRect.right, bounds.right) + (frameRect?.left ?? 0)
  const bottom = Math.max(firstRect.bottom, bounds.bottom) + (frameRect?.top ?? 0)

  const startBlock = enclosingBlock(range.startContainer)
  const endBlock = enclosingBlock(range.endContainer)
  const block = blockContext(doc, startBlock)
  // 选区落在同一块内时走统一解析入口，前缀 / 后缀按块内偏移切；
  // 跨块或块内定位不到引文时退回原生 Range，行为与接线前一致。
  const resolved = resolveBlockSelection({
    blockText: block?.text ?? '',
    quote,
    sameBlock: startBlock !== null && startBlock === endBlock,
    limit: QUOTE_LIMIT,
  })
  const context = resolved
    ? {
        prefix: resolved.text.slice(Math.max(0, resolved.start - CONTEXT_CHARS), resolved.start),
        suffix: resolved.text.slice(resolved.end, resolved.end + CONTEXT_CHARS),
      }
    : surroundingText(doc, range, quote)

  return {
    cfi,
    quote,
    quotePrefix: context.prefix,
    quoteSuffix: context.suffix,
    section: index,
    fraction,
    chapter,
    anchor: null,
    anchorKind: null,
    blockText: block?.text,
    blockOrdinal: block?.ordinal,
    rect: {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    },
  }
}

interface MarkOptions {
  writingMode?: string
}

export const drawAnnotationMark = (
  annotation: Annotation,
  draw: (
    fn: (rects: DOMRectList, options?: { color?: string; writingMode?: string }) => SVGElement,
    options?: { color?: string; writingMode?: string },
  ) => void,
  mark: MarkOptions = {},
): void => {
  const translucent = annotationColorCss(annotation.color)
  const solid = SOLID_COLOR_CSS[annotation.color] ?? SOLID_COLOR_CSS.yellow
  const isHighlight = annotation.style === 'highlight'
  const color = isHighlight ? translucent : solid

  const drawMark = (
    rects: DOMRectList,
    options?: { color?: string; writingMode?: string },
  ): SVGElement => {
    const settings = { ...options, color }
    let element: SVGElement
    if (annotation.style === 'underline') {
      element = Overlayer.underline(rects, settings)
    } else if (annotation.style === 'squiggly') {
      element = Overlayer.squiggly(rects, settings)
    } else {
      element = Overlayer.highlight(rects, settings)
    }
    element.style.opacity = '1'
    return element
  }

  draw(drawMark, { color, writingMode: mark.writingMode })
}
