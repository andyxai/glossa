import type {
  OpenedBook,
  OpenOptions,
  ProximityQuery,
  SearchOptions,
  TextAnnotationItem,
  TextAnnotationTarget,
  TextSearchHit,
  TextSelectionDetail,
  TocItem,
} from './index'
import { makeBook } from '../vendor/foliate-js/view.js'
import { extractPdfChapters } from './chapters'
import { createPdfAnchorLocator, pdfPageOfAnchor } from './anchors.ts'
import { compileSearch } from './search/query.ts'
import { createLocator } from './search/locate.ts'
import { makeSearchExcerpt } from './search/excerpt.ts'
import { resolveSelection, type SelectionPoint } from './text-selection.ts'
import {
  classifyTextSamples,
  nonWhitespaceLength,
  samplePageIndexes,
  type TextAvailability,
} from './profile.ts'

const TEXT_PROBE_TIMEOUT_MS = 1200

declare global {
  // vendor/foliate-js/pdf.js 在模块求值时用它定位 cMaps、字体和 CSS。
  var __GLOSSA_PDFJS_BASE__: string | undefined
}

// 必须在下方首次动态导入 pdf.js 之前就绪；打包后 import.meta.url 落不到 public 目录
if (!globalThis.__GLOSSA_PDFJS_BASE__) {
  globalThis.__GLOSSA_PDFJS_BASE__ = new URL('pdfjs/', document.baseURI).href
}

const normalizeToc = (items: any[]): TocItem[] =>
  items.map((item) => ({
    label: String(item.label ?? ''),
    href: String(item.href ?? ''),
    subitems: Array.isArray(item.subitems) ? normalizeToc(item.subitems) : undefined,
  }))

/** 选区落定后再读取，避免 mouseup 时浏览器尚未提交新选区 */
const SELECTION_DELAY_MS = 30
/** quote 前后保留的上下文字符数 */
const CONTEXT_CHARS = 32
const QUOTE_LIMIT = 500
/** 单条锚点最多保存的矩形数，防止跨页大选区撑爆存储 */
const MAX_REGION_RECTS = 200
const FLASH_MS = 1200
const ANNOTATION_LAYER_CLASS = 'glossa-annotation-layer'
const ANNOTATION_FLASH_CLASS = 'glossa-annotation-flash'
const REGION_DRAFT_CLASS = 'glossa-region-draft'
/** 框选小于页面 1.5% 时视为误触 */
const MIN_REGION_RATIO = 0.015
const SEARCH_LAYER_CLASS = 'glossa-search-layer'
const SEARCH_HIT_CLASS = 'glossa-search-hit'
/** 单次书内搜索最多返回的命中数 */
const MAX_PDF_SEARCH_HITS = 500
/** 整本 PDF 提取不到多少字符时判定为无文字层（扫描件） */
const SCAN_TEXT_THRESHOLD = 10

type RegionRect = [number, number, number, number]

interface PdfRegionAnchor {
  kind: 'pdf-region'
  page: number
  rects: RegionRect[]
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/** 保留 5 位小数：0..1 的归一化坐标足够表达页面内的位置 */
const round5 = (value: number): number => Math.round(value * 100000) / 100000

const parsePdfRegionAnchor = (value: string): PdfRegionAnchor | null => {
  try {
    const parsed = JSON.parse(value) as { kind?: unknown; page?: unknown; rects?: unknown }
    if (parsed?.kind !== 'pdf-region' || !Array.isArray(parsed.rects)) return null
    const page = Math.trunc(Number(parsed.page))
    if (!Number.isFinite(page) || page < 0) return null
    const rects: RegionRect[] = []
    for (const entry of parsed.rects) {
      if (!Array.isArray(entry) || entry.length < 4) continue
      const [x, y, width, height] = entry.map((item) => clamp01(Number(item)))
      if (![x, y, width, height].every((item) => Number.isFinite(item))) continue
      if (width <= 0 || height <= 0) continue
      rects.push([x, y, width, height])
    }
    if (rects.length === 0) return null
    return { kind: 'pdf-region', page, rects }
  } catch {
    return null
  }
}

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

const squigglyBackground = (color: string): string => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4" viewBox="0 0 8 4">' +
    `<path d="M0 3 Q2 0.5 4 3 T8 3" fill="none" stroke="${color}" stroke-width="1.1" stroke-linecap="round"/>` +
    '</svg>'
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/** 颜色全部来自 item，provider 不预设调色板，深色主题下由调用方给足对比度 */
const applyAnnotationStyle = (box: HTMLElement, item: TextAnnotationItem): void => {
  box.style.pointerEvents = 'auto'
  box.style.cursor = 'pointer'
  box.style.borderRadius = '1px'
  box.style.boxSizing = 'border-box'
  if (item.style === 'underline') {
    box.style.borderBottom = `2px solid ${item.lineColor}`
    return
  }
  if (item.style === 'squiggly') {
    box.style.backgroundImage = squigglyBackground(item.lineColor)
    box.style.backgroundRepeat = 'repeat-x'
    box.style.backgroundSize = '8px 4px'
    box.style.backgroundPosition = 'left bottom'
    return
  }
  box.style.background = item.color
}

// foliate-view 的 lastLocation 由 fixed-layout 的 relocate 事件驱动：
// section.current 是 0 基的 section（PDF 页码 - 1）索引。
const currentPage = (view: any): number | null => {
  const index = view?.lastLocation?.section?.current
  return typeof index === 'number' && Number.isFinite(index) ? index : null
}

export const openPdf = async (
  file: File,
  { lastLocation, onStage, mount, pdfSpread }: OpenOptions = {},
): Promise<OpenedBook> => {
  onStage?.('正在解析 PDF…')
  // 显式 makeBook：只有拿到 book 才能在打开前指定单双页版式，
  // 切换版式时也能复用它，避免重新解析整份 PDF。
  const book: any = await makeBook(file)
  book.rendition = book.rendition ?? {}
  book.rendition.spread = pdfSpread === 'auto' ? 'auto' : 'none'
  // 首页居中，避免 spread='auto' 时首页与第 2 页错误配对；
  // 之后从第 2 页起自然排成「左页 / 右页」。
  if (book.rendition.spread === 'auto' && book.sections?.[0]) {
    book.sections[0].pageSpread = 'center'
  }

  onStage?.('正在渲染页面…')
  const view: any = document.createElement('foliate-view')

  /* ------------------------------ 标注 ------------------------------ */

  const pageIndexes = new WeakMap<Document, number>()
  const registeredDocs = new Set<Document>()
  const docListeners = new WeakMap<
    Document,
    {
      mouseup: (event: MouseEvent) => void
      dblclick: (event: MouseEvent) => void
      keydown: (event: KeyboardEvent) => void
      pointerdown: (event: PointerEvent) => void
    }
  >()
  let annotationItems: TextAnnotationItem[] = []
  let regionSelecting = false
  const regionDrafts = new WeakMap<Document, HTMLDivElement>()

  const pruneStaleDocs = (): void => {
    for (const doc of registeredDocs) {
      if (!doc.defaultView?.frameElement?.isConnected) registeredDocs.delete(doc)
    }
  }

  const docForPage = (page: number): Document | null => {
    pruneStaleDocs()
    for (const doc of registeredDocs) {
      if (pageIndexes.get(doc) === page) return doc
    }
    return null
  }

  const onAnnotationClick = (event: MouseEvent): void => {
    const target = event.target as Element | null
    const hit = target?.closest?.<HTMLElement>('[data-annotation-id]')
    const id = hit?.dataset.annotationId
    if (!id) return
    event.stopPropagation()
    view.dispatchEvent(
      new CustomEvent<{ id: string }>('glossa-annotation-click', { detail: { id } }),
    )
  }

  const createAnnotationLayer = (doc: Document): HTMLDivElement => {
    const layer = doc.createElement('div')
    layer.className = ANNOTATION_LAYER_CLASS
    // 百分比坐标：缩放或切版式后盒子自动跟随页面尺寸
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:3;'
    const style = doc.createElement('style')
    style.textContent = `.${ANNOTATION_FLASH_CLASS}{outline:2px solid rgba(255,186,66,.95);outline-offset:1px;border-radius:2px;}`
    layer.append(style)
    layer.addEventListener('click', onAnnotationClick)
    const mount = doc.body ?? doc.documentElement
    mount?.append(layer)
    return layer
  }

  const removeAnnotationLayers = (doc: Document): void => {
    for (const layer of Array.from(doc.querySelectorAll(`.${ANNOTATION_LAYER_CLASS}`))) {
      layer.remove()
    }
  }

  const drawAnnotations = (doc: Document, index: number): void => {
    removeAnnotationLayers(doc)
    const visible = annotationItems.filter((item) => {
      if (item.kind !== 'highlight' || item.anchorKind !== 'pdf-region') return false
      return parsePdfRegionAnchor(item.anchor)?.page === index
    })
    if (visible.length === 0) return

    const layer = createAnnotationLayer(doc)
    for (const item of visible) {
      const anchor = parsePdfRegionAnchor(item.anchor)
      if (!anchor) continue
      // 摘录不画线，只有 highlight 需要可视层
      for (const [x, y, width, height] of anchor.rects) {
        const box = doc.createElement('div')
        box.dataset.annotationId = item.id
        box.style.position = 'absolute'
        box.style.left = `${x * 100}%`
        box.style.top = `${y * 100}%`
        box.style.width = `${width * 100}%`
        box.style.height = `${height * 100}%`
        applyAnnotationStyle(box, item)
        layer.append(box)
      }
    }
  }

  const flashBoxes = (boxes: HTMLElement[]): void => {
    if (boxes.length === 0) return
    for (const box of boxes) box.classList.add(ANNOTATION_FLASH_CLASS)
    window.setTimeout(() => {
      for (const box of boxes) box.classList.remove(ANNOTATION_FLASH_CLASS)
    }, FLASH_MS)
  }

  interface RegionGeometry {
    rects: RegionRect[]
    first: DOMRect
    last: DOMRect
  }

  /** 把 Range 的 client rects 归一化成 0–1 的页面坐标；空测量返回 null */
  const regionGeometry = (doc: Document, range: Range): RegionGeometry | null => {
    const rects: RegionRect[] = []
    let first: DOMRect | null = null
    let last: DOMRect | null = null
    const docRect = doc.documentElement.getBoundingClientRect()
    if (docRect.width <= 0 || docRect.height <= 0) return null
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue
      rects.push([
        round5(clamp01((rect.left - docRect.left) / docRect.width)),
        round5(clamp01((rect.top - docRect.top) / docRect.height)),
        round5(clamp01(rect.width / docRect.width)),
        round5(clamp01(rect.height / docRect.height)),
      ])
      first ??= rect
      last = rect
      if (rects.length >= MAX_REGION_RECTS) break
    }
    if (!first || !last || rects.length === 0) return null
    return { rects, first, last }
  }

  interface TextLayerIndex {
    nodes: Text[]
    text: string
    offsets: number[]
    locate: (offset: number) => number
  }

  /** 当前页文字层（pdf.js 渲染出来的 .textLayer）的文本索引，用于原生选区失效时回退 */
  const indexTextLayer = (doc: Document): TextLayerIndex | null => {
    const container = doc.querySelector('.textLayer')
    if (!container) return null
    const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    let node = walker.nextNode() as Text | null
    while (node) {
      if (node.nodeValue) nodes.push(node)
      node = walker.nextNode() as Text | null
    }
    if (nodes.length === 0) return null
    const values = nodes.map((item) => item.nodeValue ?? '')
    const { offsets, locate } = createLocator(values)
    return { nodes, text: values.join(''), offsets, locate }
  }

  const rangeInTextLayer = (
    doc: Document,
    layer: TextLayerIndex,
    start: number,
    end: number,
  ): Range | null => {
    try {
      const range = doc.createRange()
      const startIndex = layer.locate(start)
      const endIndex = layer.locate(end)
      range.setStart(layer.nodes[startIndex], start - layer.offsets[startIndex])
      range.setEnd(layer.nodes[endIndex], end - layer.offsets[endIndex])
      return range
    } catch {
      return null
    }
  }

  const selectionDetail = (
    doc: Document,
    index: number,
    range: Range,
    quote: string,
    geometry: RegionGeometry,
  ): TextSelectionDetail => {
    const { rects, first, last } = geometry
    const total = view.book?.sections?.length ?? 0
    const fraction = total > 0 ? clamp01((index + rects[0][1]) / total) : 0
    const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect()
    const offsetLeft = frameRect?.left ?? 0
    const offsetTop = frameRect?.top ?? 0
    const left = first.left + offsetLeft
    const top = first.top + offsetTop
    const right = last.right + offsetLeft
    const bottom = last.bottom + offsetTop
    const { prefix, suffix } = surroundingText(doc, range, quote)
    const [x, y, width, height] = rects[0]
    const cfi =
      `pdf::${index}::${Math.round(x * 10000)}-${Math.round(y * 10000)}-` +
      `${Math.round(width * 10000)}-${Math.round(height * 10000)}`

    return {
      cfi,
      quote,
      quotePrefix: prefix,
      quoteSuffix: suffix,
      section: index,
      fraction,
      chapter: `第 ${index + 1} 页`,
      anchor: JSON.stringify({ kind: 'pdf-region', page: index, rects }),
      anchorKind: 'pdf-region',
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

  const readSelection = (
    doc: Document,
    index: number,
    point?: SelectionPoint,
  ): TextSelectionDetail | null => {
    const selection = doc.getSelection()
    const quote = selection?.toString().trim().slice(0, QUOTE_LIMIT) ?? ''
    if (!quote) return null

    const docRect = doc.documentElement.getBoundingClientRect()
    if (docRect.width <= 0 || docRect.height <= 0) return null

    let range: Range | null = null
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
      const native = selection.getRangeAt(0)
      if (regionGeometry(doc, native)) range = native
    }

    if (!range) {
      // 原生选区拿不到可用矩形（WebKit 松开后 Range 失效等）：用选区文字在当前页
      // 文字层里回退匹配；同词多次出现时按指针坐标择近。
      const layer = indexTextLayer(doc)
      if (!layer) return null
      const resolved = resolveSelection({
        texts: [layer.text],
        quote,
        limit: QUOTE_LIMIT,
        point,
        measure: (match) => {
          const candidate = rangeInTextLayer(doc, layer, match.start, match.end)
          const rect = candidate?.getBoundingClientRect()
          if (!rect || rect.width <= 0 || rect.height <= 0) return null
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
        },
      })
      if (!resolved) return null
      range = rangeInTextLayer(doc, layer, resolved.start, resolved.end)
    }
    if (!range) return null

    const geometry = regionGeometry(doc, range)
    if (!geometry) return null
    return selectionDetail(doc, index, range, quote, geometry)
  }

  const emitSelection = (
    doc: Document,
    index: number,
    trigger: 'selection' | 'dblclick' = 'selection',
    point?: SelectionPoint,
  ): void => {
    if (!view.isConnected) return
    const detail = readSelection(doc, index, point)
    // 空选区一律不派发，否则点击工具条会把工具条自己关掉
    if (!detail) return
    view.dispatchEvent(
      new CustomEvent<TextSelectionDetail>('glossa-text-selection', {
        detail: { ...detail, trigger },
      }),
    )
  }

  const regionDraftFor = (doc: Document): HTMLDivElement => {
    let draft = regionDrafts.get(doc)
    if (!draft) {
      draft = doc.createElement('div')
      draft.className = REGION_DRAFT_CLASS
      draft.style.cssText =
        'position:absolute;display:none;box-sizing:border-box;' +
        'border:1.5px dashed rgba(190,120,35,.95);background:rgba(242,205,92,.18);' +
        'pointer-events:none;z-index:5;border-radius:2px;'
      ;(doc.body ?? doc.documentElement).append(draft)
      regionDrafts.set(doc, draft)
    }
    return draft
  }

  const setRegionSelecting = (enabled: boolean): void => {
    regionSelecting = enabled
    for (const doc of registeredDocs) {
      doc.documentElement.style.cursor = enabled ? 'crosshair' : ''
      doc.documentElement.style.userSelect = enabled ? 'none' : ''
      const draft = regionDrafts.get(doc)
      if (draft && !enabled) draft.style.display = 'none'
    }
  }

  /** 无文字层页面用拖拽矩形创建标注；坐标与文本选区一样归一化到 0–1。 */
  const onRegionPointerDown = (doc: Document, page: number, event: PointerEvent): void => {
    if (!regionSelecting || event.button !== 0) return
    const docRect = doc.documentElement.getBoundingClientRect()
    if (docRect.width <= 0 || docRect.height <= 0) return
    event.preventDefault()
    event.stopPropagation()

    const draft = regionDraftFor(doc)
    const startX = clamp01((event.clientX - docRect.left) / docRect.width)
    const startY = clamp01((event.clientY - docRect.top) / docRect.height)
    let left = startX
    let top = startY
    let width = 0
    let height = 0

    const paint = (): void => {
      draft.style.left = `${left * 100}%`
      draft.style.top = `${top * 100}%`
      draft.style.width = `${width * 100}%`
      draft.style.height = `${height * 100}%`
      draft.style.display = 'block'
    }
    const update = (clientX: number, clientY: number): void => {
      const x = clamp01((clientX - docRect.left) / docRect.width)
      const y = clamp01((clientY - docRect.top) / docRect.height)
      left = Math.min(startX, x)
      top = Math.min(startY, y)
      width = Math.abs(x - startX)
      height = Math.abs(y - startY)
      paint()
    }
    paint()

    const finish = (up: PointerEvent | null): void => {
      doc.removeEventListener('pointermove', onMove)
      doc.removeEventListener('pointerup', finish)
      doc.removeEventListener('pointercancel', finish)
      if (up) update(up.clientX, up.clientY)
      draft.style.display = 'none'
      if (width < MIN_REGION_RATIO || height < MIN_REGION_RATIO) return

      const total = view.book?.sections?.length ?? 0
      const fraction = total > 0 ? clamp01((page + top) / total) : 0
      const frameRect = doc.defaultView?.frameElement?.getBoundingClientRect()
      const offsetLeft = frameRect?.left ?? 0
      const offsetTop = frameRect?.top ?? 0
      const rectLeft = docRect.left + left * docRect.width + offsetLeft
      const rectTop = docRect.top + top * docRect.height + offsetTop
      const rectWidth = width * docRect.width
      const rectHeight = height * docRect.height
      const cfi =
        `pdf::${page}::region-${Math.round(left * 10000)}-` +
        `${Math.round(top * 10000)}-${Math.round(width * 10000)}-` +
        `${Math.round(height * 10000)}`

      view.dispatchEvent(
        new CustomEvent<TextSelectionDetail>('glossa-text-selection', {
          detail: {
            cfi,
            quote: `第 ${page + 1} 页框选`,
            trigger: 'region',
            quotePrefix: '',
            quoteSuffix: '',
            section: page,
            fraction,
            chapter: `第 ${page + 1} 页`,
            anchor: JSON.stringify({
              kind: 'pdf-region',
              page,
              rects: [[round5(left), round5(top), round5(width), round5(height)]],
            }),
            anchorKind: 'pdf-region',
            rect: {
              left: rectLeft,
              top: rectTop,
              right: rectLeft + rectWidth,
              bottom: rectTop + rectHeight,
              width: rectWidth,
              height: rectHeight,
            },
          },
        }),
      )
    }
    const onMove = (move: PointerEvent): void => update(move.clientX, move.clientY)

    doc.addEventListener('pointermove', onMove)
    doc.addEventListener('pointerup', finish)
    doc.addEventListener('pointercancel', finish)
  }

  const bindDoc = (doc: Document | null | undefined, index: number | undefined): void => {
    if (!doc || typeof index !== 'number' || !Number.isFinite(index) || index < 0) return
    // 空白占位页（无正文）不登记，避免抢走同页号
    if (!doc.body || doc.body.childElementCount === 0) return
    if (!registeredDocs.has(doc)) {
      registeredDocs.add(doc)
      pageIndexes.set(doc, index)
      if (regionSelecting) {
        doc.documentElement.style.cursor = 'crosshair'
        doc.documentElement.style.userSelect = 'none'
      }
      let doubleClickAt = 0
      const emitAfterSelection = (
        trigger: 'selection' | 'dblclick',
        point?: SelectionPoint,
      ): void => {
        if (!view.isConnected || regionSelecting) return
        if (trigger === 'dblclick') doubleClickAt = Date.now()
        else if (Date.now() - doubleClickAt < 400) return
        window.setTimeout(() => {
          if (!view.isConnected || regionSelecting) return
          const page = pageIndexes.get(doc)
          if (page === undefined) return
          emitSelection(doc, page, trigger, point)
        }, SELECTION_DELAY_MS)
      }
      const onMouseUp = (event: MouseEvent): void =>
        emitAfterSelection('selection', { x: event.clientX, y: event.clientY })
      const onDoubleClick = (event: MouseEvent): void =>
        emitAfterSelection('dblclick', { x: event.clientX, y: event.clientY })
      const onPointerDown = (event: PointerEvent): void => {
        const page = pageIndexes.get(doc)
        if (page === undefined) return
        onRegionPointerDown(doc, page, event)
      }
      // 焦点在 PDF iframe 内时按键不会冒泡到宿主窗口，Esc 需要转一次。
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        if (regionSelecting) {
          setRegionSelecting(false)
          view.dispatchEvent(new CustomEvent('glossa-region-select-end'))
          return
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      }
      docListeners.set(doc, {
        mouseup: onMouseUp,
        dblclick: onDoubleClick,
        keydown: onKeyDown,
        pointerdown: onPointerDown,
      })
      doc.addEventListener('mouseup', onMouseUp)
      doc.addEventListener('dblclick', onDoubleClick)
      doc.addEventListener('keydown', onKeyDown)
      doc.addEventListener('pointerdown', onPointerDown, true)
    }
    drawAnnotations(doc, pageIndexes.get(doc) ?? index)
    drawActiveSearchHit(doc, pageIndexes.get(doc) ?? index)
  }

  const bindVisibleDocs = (): void => {
    const contents = view.renderer?.getContents?.()
    if (!Array.isArray(contents)) return
    for (const content of contents) bindDoc(content?.doc, content?.index)
  }

  view.addEventListener('load', (event: Event) => {
    const detail = (event as CustomEvent<{ doc?: Document; index?: number }>).detail
    if (!detail?.doc) return
    bindDoc(detail.doc, detail.index)
  })

  // iframe 销毁时文档会一起回收，但切版式复用同一 view，需要主动解绑旧文档的监听
  const closeView = view.close.bind(view)
  view.close = (): void => {
    for (const doc of registeredDocs) {
      const listeners = docListeners.get(doc)
      if (!listeners) continue
      doc.removeEventListener('mouseup', listeners.mouseup)
      doc.removeEventListener('dblclick', listeners.dblclick)
      doc.removeEventListener('keydown', listeners.keydown)
      doc.removeEventListener('pointerdown', listeners.pointerdown, true)
    }
    registeredDocs.clear()
    closeView()
  }

  view.setRegionSelecting = (enabled: boolean): void => {
    setRegionSelecting(Boolean(enabled))
  }

  view.renderTextAnnotations = (items: TextAnnotationItem[]): void => {
    annotationItems = Array.isArray(items) ? items : []
    pruneStaleDocs()
    for (const doc of registeredDocs) drawAnnotations(doc, pageIndexes.get(doc) ?? -1)
  }

  view.refreshTextAnnotations = (): void => {
    pruneStaleDocs()
    for (const doc of registeredDocs) drawAnnotations(doc, pageIndexes.get(doc) ?? -1)
  }

  view.scrollToTextAnnotation = async (target: TextAnnotationTarget): Promise<void> => {
    if (!view.isConnected) throw new Error('无法定位该标注')
    const anchor = parsePdfRegionAnchor(target?.anchor ?? '')
    if (!anchor) throw new Error('无法定位该标注')
    const total = view.book?.sections?.length ?? 0
    if (total > 0 && anchor.page >= total) throw new Error('无法定位该标注')

    await view.goTo(anchor.page)
    const doc = await waitForDoc(anchor.page)
    if (!doc) throw new Error('无法定位该标注')

    drawAnnotations(doc, anchor.page)
    const item = annotationItems.find((entry) => entry.anchor === target.anchor)
    if (!item) return
    const boxes = Array.from(doc.querySelectorAll<HTMLElement>('[data-annotation-id]')).filter(
      (box) => box.dataset.annotationId === item.id,
    )
    flashBoxes(boxes)
  }

  const waitForDoc = async (page: number): Promise<Document | null> => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const doc = docForPage(page)
      if (doc) return doc
      await new Promise<void>((resolve) => window.setTimeout(resolve, 50))
      if (!view.isConnected) return null
    }
    return docForPage(page)
  }

  /* ------------------------------ 书内搜索 ------------------------------ */

  interface PdfSearchPosition {
    page: number
    start: number
    end: number
  }

  const searchPositions = new Map<string, PdfSearchPosition>()
  let searchOptions: Omit<SearchOptions, 'index'> | null = null
  let activeSearchHit: PdfSearchPosition | null = null

  const clearSearchLayers = (doc: Document): void => {
    for (const layer of Array.from(doc.querySelectorAll(`.${SEARCH_LAYER_CLASS}`))) {
      layer.remove()
    }
  }

  const readPageText = async (pageIndex: number): Promise<string> => {
    const page = await book.getPage(pageIndex + 1)
    const parts: string[] = []
    // Older Android WebViews support stream readers but lack async stream iteration.
    const reader = page.streamTextContent().getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (const item of value.items) {
          const str = (item as { str?: unknown }).str
          if (typeof str === 'string') parts.push(str)
        }
      }
    } finally {
      reader.releaseLock()
    }
    // getTextContent 的 str 已带原有空格；不额外拼接，避免把词切断
    return parts.join('').replace(/\u00a0/g, ' ')
  }

  const textSearch = async (options: {
    query: string
    matchCase?: boolean
    matchWholeWords?: boolean
    regex?: boolean
    proximity?: ProximityQuery
  }): Promise<{ label: string; index: number; items: TextSearchHit[] }[]> => {
    clearTextSearch()
    const compiled = compileSearch({ ...options })
    if (compiled.empty) return []

    searchOptions = { ...options }
    const totalPages = book.pdf?.numPages ?? book.sections?.length ?? 0
    const results: { label: string; index: number; items: TextSearchHit[] }[] = []
    let total = 0
    let scannedChars = 0

    for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
      if (total >= MAX_PDF_SEARCH_HITS) break
      let text = ''
      try {
        text = await readPageText(pageIndex)
      } catch {
        continue
      }
      scannedChars += text.length
      if (!text) continue

      const items: TextSearchHit[] = []
      let ordinal = 0
      for (const { start, end } of compiled.find(text)) {
        if (total >= MAX_PDF_SEARCH_HITS) break
        const id = `pdf-search:${pageIndex}:${ordinal}`
        ordinal += 1
        searchPositions.set(id, { page: pageIndex, start, end })
        items.push({
          id,
          chapterIndex: pageIndex,
          excerpt: makeSearchExcerpt(text, start, end),
        })
        total += 1
      }
      if (items.length > 0) {
        results.push({ label: `第 ${pageIndex + 1} 页`, index: pageIndex, items })
      }
    }

    if (total === 0 && scannedChars < SCAN_TEXT_THRESHOLD) {
      throw new Error('这份 PDF 没有可搜索的文字层（可能是扫描件）')
    }
    return results
  }

  const ensureSearchLayer = (doc: Document): HTMLDivElement => {
    const existing = doc.querySelector<HTMLDivElement>(`.${SEARCH_LAYER_CLASS}`)
    if (existing) return existing
    const layer = doc.createElement('div')
    layer.className = SEARCH_LAYER_CLASS
    layer.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:2;'
    const mount = doc.body ?? doc.documentElement
    mount?.append(layer)
    return layer
  }

  /**
   * 在已渲染的文字层上重新找一次同一查询，取与记录偏移最近的一处画框。
   * 文字层的空白合并规则与 getTextContent 不完全一致，按偏移就近对齐最稳。
   */
  const drawActiveSearchHit = (doc: Document, page: number): boolean => {
    clearSearchLayers(doc)
    const hit = activeSearchHit
    if (!hit || hit.page !== page) return false
    const container = doc.querySelector('.textLayer')
    if (!container) return false

    const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    let node = walker.nextNode() as Text | null
    while (node) {
      if (node.nodeValue) nodes.push(node)
      node = walker.nextNode() as Text | null
    }
    if (nodes.length === 0) return false

    const values = nodes.map((item) => item.nodeValue ?? '')
    const text = values.join('')
    let best: { start: number; end: number } | null = null
    let bestDistance = Number.POSITIVE_INFINITY
    try {
      for (const match of compileSearch(searchOptions ?? {}).find(text)) {
        const distance = Math.abs(match.start - hit.start)
        if (distance < bestDistance) {
          bestDistance = distance
          best = match
        }
      }
    } catch {
      return false
    }
    if (!best) return false

    const { offsets, locate } = createLocator(values)
    const startIndex = locate(best.start)
    const endIndex = locate(best.end)
    const range = doc.createRange()
    try {
      range.setStart(nodes[startIndex], best.start - offsets[startIndex])
      range.setEnd(nodes[endIndex], best.end - offsets[endIndex])
    } catch {
      return false
    }

    const rootRect = doc.documentElement.getBoundingClientRect()
    if (rootRect.width <= 0 || rootRect.height <= 0) return false

    const layer = ensureSearchLayer(doc)
    let drawn = false
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue
      const box = doc.createElement('div')
      box.className = SEARCH_HIT_CLASS
      box.style.position = 'absolute'
      box.style.left = `${((rect.left - rootRect.left) / rootRect.width) * 100}%`
      box.style.top = `${((rect.top - rootRect.top) / rootRect.height) * 100}%`
      box.style.width = `${(rect.width / rootRect.width) * 100}%`
      box.style.height = `${(rect.height / rootRect.height) * 100}%`
      box.style.background = 'rgba(255, 196, 64, 0.38)'
      box.style.outline = '1px solid rgba(191, 140, 0, 0.9)'
      box.style.borderRadius = '1px'
      box.style.boxSizing = 'border-box'
      layer.append(box)
      drawn = true
    }
    return drawn
  }

  const selectTextSearchHit = async (hit: TextSearchHit): Promise<void> => {
    const position = searchPositions.get(hit.id)
    if (!position) throw new Error('未找到该搜索结果')
    activeSearchHit = position
    await view.goTo(position.page)
    const doc = await waitForDoc(position.page)
    if (!doc) throw new Error('无法定位该搜索结果')
    // 文字层在页面渲染后异步生成，最多等 1 秒
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (drawActiveSearchHit(doc, position.page)) return
      await new Promise<void>((resolve) => window.setTimeout(resolve, 50))
      if (!view.isConnected) break
    }
    throw new Error('该页文字层尚未就绪，请稍后重试')
  }

  const refreshTextSearch = (): void => {
    if (!activeSearchHit) return
    pruneStaleDocs()
    for (const doc of registeredDocs) {
      drawActiveSearchHit(doc, pageIndexes.get(doc) ?? -1)
    }
  }

  const clearTextSearch = (): void => {
    activeSearchHit = null
    searchOptions = null
    searchPositions.clear()
    for (const doc of registeredDocs) clearSearchLayers(doc)
  }

  view.textSearch = textSearch
  view.selectTextSearchHit = selectTextSearchHit
  view.refreshTextSearch = refreshTextSearch
  view.clearTextSearch = clearTextSearch

  // 编译溯源用 `pdf::<页索引>` 作为锚点，goTo 时转成页码索引
  const nativeGoTo = view.goTo.bind(view)
  view.goTo = (target: string | number): Promise<void> => {
    if (typeof target === 'string') {
      const page = pdfPageOfAnchor(target)
      if (page !== null) return nativeGoTo(page)
    }
    return nativeGoTo(target)
  }

  await view.open(book)

  mount?.(view)

  const restore = async (cfi: string | undefined, page: number | null): Promise<void> => {
    if (cfi) {
      try {
        await view.init({ lastLocation: cfi })
        bindVisibleDocs()
        return
      } catch {
        // 版式变化后 CFI 可能失效，退回按页索引定位
      }
    }
    await view.init({})
    if (page !== null) await view.goTo(page)
    bindVisibleDocs()
  }

  const setSpread = async (spread: 'none' | 'auto'): Promise<void> => {
    const next = spread === 'auto' ? 'auto' : 'none'
    if (book.rendition.spread === next) return

    const location = view.lastLocation
    const cfi = typeof location?.cfi === 'string' ? location.cfi : undefined
    const page = currentPage(view)
    // 顺手保住当前缩放，避免重建 renderer 后闪回 fit-page；
    // 工具栏仍会在成功后重新应用一次 zoom。
    const previousZoom: string | null = view.renderer?.getAttribute?.('zoom') ?? null
    const applyZoom = () => {
      if (previousZoom) view.renderer?.setAttribute?.('zoom', previousZoom)
    }

    // fixed-layout 只在 open(book) 时读取 rendition.spread，
    // 因此切换版式必须 close → 改 spread → 用同一 book 重新 open。
    // 这同时会重建 renderer，所以调用方需要在成功后重新应用 zoom。
    try {
      view.close()
      book.rendition.spread = next
      if (next === 'auto' && book.sections?.[0]) {
        book.sections[0].pageSpread = 'center'
      }
      await view.open(book)
      applyZoom()
      await restore(cfi, page)
    } catch {
      // 全部失败时回滚到单页，至少保证还能继续阅读
      try {
        view.close()
        book.rendition.spread = 'none'
        await view.open(book)
        applyZoom()
        await restore(cfi, page)
      } catch {
        // 回滚也失败：保留原始错误，由调用方提示
      }
      throw new Error('双页切换失败，已恢复单页')
    }
  }

  view.setSpread = setSpread

  await restore(lastLocation, null)

  const probeText = async (): Promise<TextAvailability> => {
    const totalPages = book.pdf?.numPages ?? book.sections?.length ?? 0
    const samples = samplePageIndexes(totalPages)
    const counts: number[] = []
    for (const index of samples) {
      try {
        counts.push(nonWhitespaceLength(await readPageText(index)))
      } catch {
        // A failed text extraction is inconclusive.
      }
    }
    if (counts.length !== samples.length) return 'partial'
    return classifyTextSamples(counts)
  }

  let probeTimer: number | undefined
  const probeTextWithTimeout = async (): Promise<TextAvailability> => {
    const timeout = new Promise<TextAvailability>((resolve) => {
      probeTimer = window.setTimeout(() => resolve('partial'), TEXT_PROBE_TIMEOUT_MS)
    })
    try {
      return await Promise.race([probeText(), timeout])
    } finally {
      if (probeTimer !== undefined) window.clearTimeout(probeTimer)
    }
  }

  return {
    view,
    book: view.book,
    toc: normalizeToc(view.book?.toc ?? []),
    extractChapters: () => extractPdfChapters(book, readPageText),
    anchorAt: createPdfAnchorLocator(),
    profile: {
      layout: 'fixed',
      text: 'full',
      chapters: 'page',
      selection: 'both',
      toc: (view.book?.toc?.length ?? 0) > 0,
      blockText: false,
    },
    probeText: probeTextWithTimeout,
  }
}
