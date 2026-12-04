import { createTxtAnchorLocator } from './anchors.ts'
import { extractTxtChapters, normalizeChapterText } from './chapters.ts'
import type {
  OpenedBook,
  OpenOptions,
  ProximityQuery,
  RelocateDetail,
  TextAnnotationItem,
  TextAnnotationTarget,
  TextSearchHit,
  TextSelectionDetail,
  TocItem,
} from './index'
import type { BookProfile } from './profile.ts'
import { makeSearchExcerpt } from './search/excerpt.ts'
import { createLocator } from './search/locate.ts'
import { compileSearch } from './search/query.ts'
import { resolveSelection } from './text-selection.ts'
import { decodeText, detectTxtEncoding, type TxtEncoding } from './txt/encoding.ts'

export {
  decodeText,
  detectTxtEncoding,
  TXT_ENCODING_LABELS,
  type TxtEncoding,
} from './txt/encoding.ts'

/**
 * TXT 格式 provider。
 *
 * 设计要点：
 * - 纯文本没有分页信息，所以用一个普通 div 作为滚动容器（OpenedBook.view），
 *   内部 open shadow root 隔离排版样式，避免与应用全局 CSS 互相污染。
 * - 位置串统一为 `txt::<章节索引>::<万分比 fraction>`；分页/跳转/进度恢复都基于同一个
 *   滚动几何（scrollTop / scrollHeight），因此进度可以自洽地往返。
 * - 性能取舍：一次性渲染全部章节，每章一个 <section>，章节正文默认按段落生成 <p>
 *   节点；若段落总数超过 PARAGRAPH_BUDGET，则退化为「每章一个文本节点 + pre-wrap」，
 *   避免 20MB 级别的文本生成几十万个 DOM 节点。分窗口（只渲染当前章 ±N）会让滚动
 *   高度与 fraction 计算失真，需要占位估算，一期以正确性优先，故不采用。
 */

/** 与 OpenedBook.view 的交叉类型保持一致，便于在内部直接挂方法。 */
export type TextView = HTMLDivElement & {
  lastLocation?: RelocateDetail
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  goTo(target: string | number): Promise<void>
  close(): void
  textSearch(options: {
    query: string
    matchCase?: boolean
    matchWholeWords?: boolean
    regex?: boolean
    proximity?: ProximityQuery
  }): Promise<{ label: string; index: number; items: TextSearchHit[] }[]>
  selectTextSearchHit(hit: TextSearchHit): Promise<void>
  clearTextSearch(): void
  refreshTextSearch(): void
  renderTextAnnotations?(items: TextAnnotationItem[]): void
  refreshTextAnnotations?(): void
  scrollToTextAnnotation?(target: TextAnnotationTarget): Promise<void>
}

export interface Chapter {
  label: string
  href: string
  body: string
}

/** 原版文档的章节：正文直接是清洗后的 HTML，不再补合成标题。 */
export interface RichChapter extends Chapter {
  html?: string
  hideHeading?: boolean
}

export interface ReflowExtras {
  /** 作者样式，追加在阅读器基础样式之后 */
  css?: string
  rich?: boolean
  docx?: boolean
  /** Markdown 生成的 HTML：段落仍套用阅读器排版设置 */
  markdown?: boolean
  /** 原版 HTML：容器让位给作者样式，不施加阅读器默认字体与页宽 */
  authorStyles?: boolean
  profile?: BookProfile
  /** 挂载后、建立文本索引前执行（Word 渲染需要等 DOM 就绪） */
  prepare?: (sections: HTMLElement[], shadow: ShadowRoot) => Promise<void>
}

interface ParsedTarget {
  /** 章节索引，无法解析时为 null */
  index: number | null
  /** 全文 0..1 的位置，无法解析时为 null */
  fraction: number | null
}

const LOCATION_PREFIX = 'txt'
/** 翻页高度占可视区域的比例 */
const PAGE_RATIO = 0.88
/** 停止滚动后多久补发一次 relocate */
const SCROLL_SETTLE_MS = 350
/** 平滑滚动的动效时长（用于让 next/prev/goTo 在动效结束后 resolve） */
const SCROLL_ANIMATION_MS = 380
/** 生成段落节点的预算，超过后整本退化为纯文本节点 */
const PARAGRAPH_BUDGET = 30_000
/** 单次书内搜索最多返回的命中数 */
const MAX_TEXT_SEARCH_HITS = 500
/** 命中跳转时距离视口顶部的偏移 */
const SEARCH_HIT_OFFSET = 80
/** 选区稳定后的读取延迟，selectionchange / mouseup 共用 */
const SELECTION_DEBOUNCE_MS = 120
/** quote 前后保留的上下文字符数 */
const CONTEXT_CHARS = 32
const QUOTE_LIMIT = 500
/** 指针按下坐标超过这个时长就不再当作本次选区的起点 */
const POINTER_STALE_MS = 10_000
const FLASH_MS = 1200

const CJK_NUMERALS = '一二三四五六七八九十百千万零〇两\\d'
const HEADING_CN = new RegExp(`^\\s*第[${CJK_NUMERALS}]+[章节卷回篇部]\\s*[^\\n]{0,40}$`)
const HEADING_EN = /^\s*(?:Chapter|CHAPTER)\s+\d+[^\n]{0,60}$/
const HEADING_NUMBERED = /^\s*[0-9]{1,3}[.、]\s*[^\n]{1,40}$/

const TEXT_STYLE = `
:host {
  --txt-bg: var(--surface, #fbf9f4);
  --txt-ink: var(--ink, #2b2620);
  --txt-muted: var(--ink-muted, #6f665a);
  --txt-line: var(--line, rgba(43, 38, 32, 0.12));
  --txt-serif: var(--serif, "Songti SC", "Source Han Serif SC", "Noto Serif SC", Georgia, serif);
  display: block;
  background: var(--txt-bg);
  color: var(--txt-ink);
  color-scheme: light dark;
  -webkit-overflow-scrolling: touch;
}

@media (prefers-color-scheme: dark) {
  :host {
    --txt-bg: var(--surface, #1f1c18);
    --txt-ink: var(--ink, #ece5d8);
    --txt-muted: var(--ink-muted, #a79d8d);
    --txt-line: var(--line, rgba(236, 229, 216, 0.12));
  }
}

.inner {
  box-sizing: content-box;
  position: relative;
  max-width: 40em;
  margin: 0 auto;
  padding: 52px var(--txt-margin, 26px) 140px;
  font-family: var(--txt-font, var(--txt-serif));
  font-size: var(--txt-font-size, 17px);
  line-height: var(--txt-line-height, 1.9);
  letter-spacing: var(--txt-letter-spacing, 0.012em);
  word-break: normal;
  overflow-wrap: break-word;
  -webkit-font-smoothing: antialiased;
}

@media (min-width: 900px) {
  .inner {
    font-size: var(--txt-font-size, 18px);
    padding: 64px var(--txt-margin, 32px) 160px;
  }
}

.chapter + .chapter {
  margin-top: 3.4em;
  padding-top: 3em;
  border-top: 1px solid var(--txt-line);
}

h2 {
  margin: 0 0 1.5em;
  font-size: 1.35em;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.03em;
  color: var(--txt-ink);
}

.body:not(.rich) p,
.body.rich.markdown p {
  margin: 0 0 0.85em;
  text-indent: var(--txt-indent, 2em);
  text-align: var(--txt-align, justify);
  text-justify: inter-ideograph;
}

.body:not(.rich) p:last-child,
.body.rich.markdown p:last-child {
  margin-bottom: 0;
}

.body.plain {
  white-space: pre-wrap;
  text-align: var(--txt-align, justify);
  text-justify: inter-ideograph;
}

.body.empty {
  color: var(--txt-muted);
}

/* 书内搜索高亮层：不改写正文 DOM，只按 Range 的几何位置叠加矩形 */
.txt-search-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 1;
}

.txt-search-hit {
  position: absolute;
  border-radius: 2px;
  background: rgba(255, 196, 0, 0.35);
  pointer-events: none;
}

/* 标注层：与搜索层相同的几何叠加，但命中盒子可点击以编辑标注 */
.txt-annotation-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 2;
}

.txt-annotation-hit {
  position: absolute;
  border-radius: 2px;
  pointer-events: auto;
  cursor: pointer;
}

.txt-annotation-hit.txt-annotation-highlight {
  background-color: transparent;
}

.txt-annotation-hit.txt-annotation-underline {
  box-sizing: border-box;
  background: transparent;
  border-bottom: 2px solid transparent;
}

.txt-annotation-hit.txt-annotation-squiggly {
  background-repeat: repeat-x;
  background-position: left bottom;
  background-size: 8px 4px;
}

.txt-annotation-hit.is-flash {
  outline: 2px solid rgba(255, 186, 66, 0.95);
  outline-offset: 1px;
}
`

/** 原版文档正文：只做必要的溢出兜底，排版交给作者样式。 */
const RICH_STYLE = `
.body.rich {
  text-indent: 0;
  text-align: initial;
}

.body.rich img,
.body.rich svg,
.body.rich video {
  max-width: 100%;
  height: auto;
}

.body.rich table {
  max-width: 100%;
  border-collapse: collapse;
}

.body.rich pre {
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.inner.docx-host {
  max-width: 100%;
  padding: 18px 10px 96px;
  font-family: initial;
  font-size: initial;
  line-height: normal;
  letter-spacing: normal;
}

.inner.author-host {
  max-width: none;
  font-family: initial;
  font-size: initial;
  line-height: normal;
  letter-spacing: normal;
}

.inner.author-host .chapter + .chapter {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}

.inner.docx-host .body {
  text-indent: 0;
  text-align: initial;
}

.inner.docx-host .docx-wrapper {
  padding: 0;
  background: transparent;
}

.docx-styles {
  display: none;
}
`

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

const clampIndex = (value: number, length: number): number => {
  if (!Number.isFinite(value)) return 0
  return Math.min(Math.max(0, Math.trunc(value)), Math.max(0, length - 1))
}

/* ------------------------------ 标注辅助 ------------------------------ */

interface ChapterTextNode {
  node: Text
  start: number
  end: number
}

interface ChapterText {
  /** 全书中的章节起始 / 结束字符偏移 */
  start: number
  end: number
  text: string
  nodes: ChapterTextNode[]
}

interface TextIndex {
  chapters: ChapterText[]
  total: number
  nodes: Map<Text, { chapter: number; start: number; end: number }>
}

interface TxtRangeAnchor {
  kind: 'txt-range'
  chapter: number
  start: number
  end: number
}

/** 章节 DOM 生成后一次性建立「文本节点 ↔ 字符偏移」索引，选区与绘制都复用它 */
const buildTextIndex = (sections: HTMLElement[]): TextIndex => {
  const nodes = new Map<Text, { chapter: number; start: number; end: number }>()
  const chapters: ChapterText[] = []
  let cursor = 0

  for (const [chapterIndex, section] of sections.entries()) {
    const body = section.querySelector<HTMLElement>('.body')
    const entries: ChapterTextNode[] = []
    const parts: string[] = []
    let length = 0
    if (body) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      for (let current = walker.nextNode(); current; current = walker.nextNode()) {
        const text = current.nodeValue ?? ''
        if (!text) continue
        entries.push({ node: current as Text, start: length, end: length + text.length })
        nodes.set(current as Text, {
          chapter: chapterIndex,
          start: length,
          end: length + text.length,
        })
        parts.push(text)
        length += text.length
      }
    }
    chapters.push({
      start: cursor,
      end: cursor + length,
      text: parts.join(''),
      nodes: entries,
    })
    cursor += length
  }

  return { chapters, total: cursor, nodes }
}

/** 章节内字符偏移 → (文本节点, 节点内偏移)，偏移落在节点边界时归属前一个节点 */
const pointAtOffset = (
  chapter: ChapterText,
  offset: number,
): { node: Text; offset: number } | null => {
  if (chapter.nodes.length === 0) return null
  const target = Math.min(Math.max(0, offset), chapter.text.length)
  let low = 0
  let high = chapter.nodes.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (chapter.nodes[mid].end < target) low = mid + 1
    else high = mid
  }
  const entry = chapter.nodes[low]
  const local = Math.min(Math.max(target, entry.start), entry.end) - entry.start
  return { node: entry.node, offset: local }
}

const parseTxtRangeAnchor = (value: string): TxtRangeAnchor | null => {
  try {
    const parsed = JSON.parse(value) as {
      kind?: unknown
      chapter?: unknown
      start?: unknown
      end?: unknown
    }
    if (parsed?.kind !== 'txt-range') return null
    const chapter = Math.trunc(Number(parsed.chapter))
    const start = Math.trunc(Number(parsed.start))
    const end = Math.trunc(Number(parsed.end))
    if (![chapter, start, end].every((item) => Number.isFinite(item))) return null
    if (chapter < 0 || start < 0 || end <= start) return null
    return { kind: 'txt-range', chapter, start, end }
  } catch {
    return null
  }
}

const squigglyBackground = (color: string): string => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4" viewBox="0 0 8 4">' +
    `<path d="M0 3 Q2 0.5 4 3 T8 3" fill="none" stroke="${color}" stroke-width="1.1" stroke-linecap="round"/>` +
    '</svg>'
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

/* ------------------------------ 编码选择 ------------------------------ */

export type TxtSplitRule = 'auto' | 'single' | 'formfeed'

export interface TxtOpenOptions {
  encoding?: TxtEncoding
  splitRule?: TxtSplitRule
  chapterLabels?: TxtChapterLabels
}

export interface TxtPreview {
  /** 自动检测出的编码 */
  detected: Exclude<TxtEncoding, 'auto'>
  /** 本次预览实际使用的编码 */
  encoding: Exclude<TxtEncoding, 'auto'>
  sample: string
  chapters: string[]
  truncated: boolean
}

export interface TxtPreviewOptions {
  encoding?: TxtEncoding
  splitRule?: TxtSplitRule
  limit?: number
  chapterLabels?: TxtChapterLabels
}

interface TxtChapterLabels {
  body: string
  preface: string
  section(number: number): string
}

const DEFAULT_TXT_CHAPTER_LABELS: TxtChapterLabels = {
  body: '正文',
  preface: '前言',
  section: (number) => `第 ${number} 节`,
}

export const TXT_SPLIT_LABELS: Record<TxtSplitRule, string> = {
  auto: '自动识别标题',
  single: '不拆分',
  formfeed: '按分页符拆分',
}

const LARGE_TXT_BYTES = 8 * 1024 * 1024
const PREVIEW_BYTES = 64 * 1024

const decodeInWorker = (file: File, encoding: string): Promise<string> =>
  new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./txt/decode-worker.ts', import.meta.url), { type: 'module' })
    } catch {
      reject(new Error('无法启动解码线程'))
      return
    }
    worker.onmessage = (event: MessageEvent<{ ok: boolean; text?: string; message?: string }>) => {
      worker.terminate()
      const data = event.data
      if (data?.ok && typeof data.text === 'string') resolve(data.text)
      else reject(new Error(data?.message || '文本解码失败'))
    }
    worker.onerror = (event) => {
      worker.terminate()
      reject(new Error(event.message || '文本解码失败'))
    }
    worker.postMessage({ file, encoding })
  })

const resolveEncoding = async (
  file: File,
  requested: TxtEncoding,
): Promise<Exclude<TxtEncoding, 'auto'>> => {
  if (requested !== 'auto') return requested
  const head = await file.slice(0, PREVIEW_BYTES).arrayBuffer()
  return detectTxtEncoding(head)
}

const decodeFile = async (file: File, encoding: string): Promise<string> => {
  if (file.size > LARGE_TXT_BYTES && typeof Worker !== 'undefined') {
    try {
      return await decodeInWorker(file, encoding)
    } catch {
      // Worker 不可用时回退主线程，至少保证能打开
    }
  }
  return decodeText(await file.arrayBuffer(), encoding as Exclude<TxtEncoding, 'auto'>)
}

/** 导入前的编码 / 分章预览；只读前 64KB，足够判断编码与目录形态 */
export const previewTxt = (buffer: ArrayBuffer, options: TxtPreviewOptions = {}): TxtPreview => {
  const detected = detectTxtEncoding(buffer)
  const encoding = options.encoding && options.encoding !== 'auto' ? options.encoding : detected
  const limit = options.limit ?? 1200
  const text = decodeText(buffer, encoding).replace(/\r\n?/g, '\n')
  const sample = text.slice(0, limit).replace(/\uFFFD+$/, '')
  return {
    detected,
    encoding,
    sample,
    chapters: splitChapters(text, options.splitRule ?? 'auto', options.chapterLabels)
      .slice(0, 40)
      .map((chapter) => chapter.label),
    truncated: text.length > limit,
  }
}

/* ------------------------------ 分章 ------------------------------ */

const isHeadingLine = (line: string, index: number, lines: string[]): boolean => {
  if (HEADING_CN.test(line) || HEADING_EN.test(line)) return true
  if (!HEADING_NUMBERED.test(line)) return false
  // 编号行容易和正文列表混淆：只在该行上下都是空行时才当作章节标题
  const before = index === 0 ? '' : lines[index - 1]
  const after = index === lines.length - 1 ? '' : lines[index + 1]
  return before.trim() === '' && after.trim() === ''
}

const trimBlankLines = (value: string): string =>
  value.replace(/^(?:[ \t\u3000]*\n)+/, '').replace(/(?:\n[ \t\u3000]*)+$/, '')

const splitChapters = (
  text: string,
  rule: TxtSplitRule = 'auto',
  labels = DEFAULT_TXT_CHAPTER_LABELS,
): Chapter[] => {
  if (rule === 'single') {
    return [{ label: labels.body, href: '#chapter-0', body: text.trim() }]
  }
  if (rule === 'formfeed') {
    const parts = text
      .split(/\f+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    if (parts.length >= 2) {
      return parts.map((body, index) => ({
        label: labels.section(index + 1),
        href: `#chapter-${index}`,
        body,
      }))
    }
    return [{ label: labels.body, href: '#chapter-0', body: text.trim() }]
  }

  const lines = text.split('\n')
  const drafts: Array<{ title: string; lines: string[] }> = []
  const preface: string[] = []
  let current: { title: string; lines: string[] } | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (isHeadingLine(line, index, lines)) {
      current = { title: line.trim(), lines: [] }
      drafts.push(current)
      continue
    }
    if (current) current.lines.push(line)
    else preface.push(line)
  }

  // 识别不足两章就当作单章「正文」，保留原文
  if (drafts.length < 2) {
    return [{ label: labels.body, href: '#chapter-0', body: text.trim() }]
  }

  const chapters: Chapter[] = []
  const intro = trimBlankLines(preface.join('\n'))
  if (intro.trim().length > 0) {
    chapters.push({ label: labels.preface, href: `#chapter-${chapters.length}`, body: intro })
  }
  for (const [draftIndex, draft] of drafts.entries()) {
    chapters.push({
      label: draft.title || `第 ${draftIndex + 1} 部分`,
      href: `#chapter-${chapters.length}`,
      body: trimBlankLines(draft.lines.join('\n')),
    })
  }
  return chapters
}

export const splitTxtChapters = (text: string, rule: TxtSplitRule = 'auto'): Chapter[] =>
  splitChapters(text.replace(/\r\n?/g, '\n'), rule)

/* ------------------------------ 位置串 ------------------------------ */

const parseTarget = (target: string | number): ParsedTarget => {
  if (typeof target === 'number') {
    return Number.isFinite(target)
      ? { index: Math.trunc(target), fraction: null }
      : { index: null, fraction: null }
  }

  const value = target.trim()
  const custom = /^txt::(\d+)::(\d+)$/.exec(value)
  if (custom) {
    return { index: Number(custom[1]), fraction: clamp01(Number(custom[2]) / 10000) }
  }
  const anchor = /^#?chapter-(\d+)$/.exec(value)
  if (anchor) return { index: Number(anchor[1]), fraction: null }
  if (/^\d+$/.test(value)) return { index: Number(value), fraction: null }
  return { index: null, fraction: null }
}

/* ------------------------------ 渲染 ------------------------------ */

const createChapterSection = (
  chapter: RichChapter,
  index: number,
  useParagraphs: boolean,
  markdown = false,
): HTMLElement => {
  const section = document.createElement('section')
  section.className = 'chapter'
  section.id = `chapter-${index}`

  if (!chapter.hideHeading) {
    const heading = document.createElement('h2')
    heading.textContent = chapter.label
    section.append(heading)
  }

  const body = document.createElement('div')
  if (chapter.html !== undefined) {
    body.className = markdown ? 'body rich markdown' : 'body rich'
    body.innerHTML = chapter.html
  } else if (useParagraphs) {
    body.className = 'body'
    let filled = false
    for (const raw of chapter.body.split(/\n+/)) {
      const line = raw.replace(/^[ \t\u3000]+/, '').trimEnd()
      if (!line) continue
      const paragraph = document.createElement('p')
      paragraph.textContent = line
      body.append(paragraph)
      filled = true
    }
    if (!filled) {
      body.className = 'body empty'
      body.textContent = '（本章暂无内容）'
    }
  } else {
    body.className = 'body plain'
    body.textContent = chapter.body
  }
  section.append(body)
  return section
}

/* ------------------------------ provider ------------------------------ */

export const openTxt = async (file: File, options: OpenOptions = {}): Promise<OpenedBook> => {
  const { onStage } = options
  const encoding = options.txt?.encoding ?? 'auto'
  const splitRule = options.txt?.splitRule ?? 'auto'

  onStage?.('正在解析文本…')

  const resolved = await resolveEncoding(file, encoding)
  const text = (await decodeFile(file, resolved)).replace(/\r\n?/g, '\n')
  if (text.trim().length === 0) throw new Error('这个文本文件没有可阅读的内容')

  const chapters = splitChapters(text, splitRule, options.txt?.chapterLabels)
  return openReflow(chapters, options)
}

/** 纯文本、原版 Markdown/HTML 与 Word 共用同一套滚动、选区、搜索与标注引擎。 */
export const openReflow = async (
  chapters: RichChapter[],
  options: OpenOptions = {},
  extras: ReflowExtras = {},
): Promise<OpenedBook> => {
  const { lastLocation, mount } = options
  const toc: TocItem[] = chapters.map(({ label, href }) => ({ label, href }))

  const view = document.createElement('div') as TextView
  view.style.cssText =
    'display:block;width:100%;height:100%;overflow:auto;overflow-x:hidden;' +
    'overscroll-behavior:contain;position:relative;'
  view.setAttribute('role', 'document')

  const shadow = view.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = TEXT_STYLE
  const richStyle = document.createElement('style')
  richStyle.textContent = RICH_STYLE + (extras.css ?? '')
  const inner = document.createElement('div')
  inner.className = extras.docx
    ? 'inner docx-host'
    : extras.authorStyles
      ? 'inner author-host'
      : 'inner'

  let paragraphCount = 0
  for (const chapter of chapters) {
    if (chapter.html === undefined && chapter.body) {
      paragraphCount += chapter.body.split(/\n+/).length
    }
  }
  const useParagraphs = paragraphCount <= PARAGRAPH_BUDGET

  const fragment = document.createDocumentFragment()
  for (const [index, chapter] of chapters.entries()) {
    fragment.append(createChapterSection(chapter, index, useParagraphs, extras.markdown === true))
  }
  inner.append(fragment)
  shadow.append(style, richStyle, inner)

  const sections = Array.from(inner.querySelectorAll<HTMLElement>('section.chapter'))
  let textIndex = buildTextIndex(sections)
  let chapterTexts = textIndex.chapters

  // 必须先挂载再做任何滚动定位：未挂载的元素没有布局尺寸
  mount?.(view)

  let closed = false

  if (extras.prepare) {
    try {
      await extras.prepare(sections, shadow)
    } catch (cause) {
      closed = true
      view.remove()
      throw cause
    }
    textIndex = buildTextIndex(sections)
    chapterTexts = textIndex.chapters
  }
  let rafId = 0
  let settleTimer = 0

  const prefersReducedMotion = (): boolean =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const scrollBehavior = (): ScrollBehavior => (prefersReducedMotion() ? 'auto' : 'smooth')

  // 章节顶部相对滚动容器的偏移。scrollHeight 变化（窗口尺寸变化、字体加载）时才重建。
  let offsets: number[] | null = null
  let offsetsForHeight = -1
  const chapterOffsets = (): number[] => {
    const height = view.scrollHeight
    if (offsets && offsetsForHeight === height) return offsets
    const origin = view.getBoundingClientRect().top - view.scrollTop
    offsets = sections.map((section) => section.getBoundingClientRect().top - origin)
    offsetsForHeight = height
    return offsets
  }

  const chapterTop = (index: number): number => {
    const list = chapterOffsets()
    if (list.length === 0) return 0
    return list[clampIndex(index, list.length)]
  }

  const chapterIndexAt = (y: number): number => {
    if (!view.isConnected) return 0
    const list = chapterOffsets()
    if (list.length === 0) return 0
    let low = 0
    let high = list.length - 1
    let result = 0
    while (low <= high) {
      const mid = (low + high) >> 1
      if (list[mid] <= y + 1) {
        result = mid
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return result
  }

  // 以可滚动范围归一化：顶部为 0、底部为 1，和进度条语义一致
  const maxScroll = (): number => Math.max(1, view.scrollHeight - view.clientHeight)

  const currentFraction = (): number => {
    if (view.scrollHeight <= 0) return 0
    return clamp01(view.scrollTop / maxScroll())
  }

  const yForFraction = (fraction: number): number => Math.max(0, clamp01(fraction) * maxScroll())

  const makeDetail = (): RelocateDetail => {
    const fraction = currentFraction()
    // 章节判定看视口上部而不是正中：短的前言/章节不会在刚打开时被判到下一章
    const index = chapterIndexAt(view.scrollTop + Math.min(view.clientHeight * 0.3, 180))
    const chapter = chapters[index]
    return {
      cfi: `${LOCATION_PREFIX}::${index}::${Math.round(fraction * 10000)}`,
      fraction,
      tocItem: { label: chapter?.label ?? '' },
      section: { current: index, total: chapters.length },
    }
  }

  const emitRelocate = (): void => {
    if (closed) return
    const detail = makeDetail()
    view.lastLocation = detail
    view.dispatchEvent(new CustomEvent<RelocateDetail>('relocate', { detail }))
  }

  const onScroll = (): void => {
    if (closed) return
    // rAF 节流：滚动过程中每帧最多派发一次
    if (rafId === 0) {
      rafId = window.requestAnimationFrame(() => {
        rafId = 0
        emitRelocate()
      })
    }
    // 停止滚动后再补发一次，保证最终位置被记录
    if (settleTimer !== 0) window.clearTimeout(settleTimer)
    settleTimer = window.setTimeout(() => {
      settleTimer = 0
      emitRelocate()
    }, SCROLL_SETTLE_MS)
  }

  const waitForScroll = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (prefersReducedMotion()) {
        window.requestAnimationFrame(() => resolve())
        return
      }
      window.setTimeout(() => resolve(), SCROLL_ANIMATION_MS)
    })

  const scrollToY = (top: number, smooth: boolean): Promise<void> => {
    if (closed) return Promise.resolve()
    view.scrollTo({ top, behavior: smooth ? scrollBehavior() : 'auto' })
    return waitForScroll()
  }

  const scrollByPage = (direction: 1 | -1, distance?: number): Promise<void> => {
    if (closed) return Promise.resolve()
    const amount =
      distance !== undefined && distance > 1
        ? distance
        : Math.max(140, view.clientHeight * PAGE_RATIO)
    view.scrollBy({ top: direction * amount, behavior: scrollBehavior() })
    return waitForScroll()
  }

  const restoreLocation = (location: string | undefined): void => {
    if (!location) return
    try {
      const parsed = parseTarget(location)
      if (parsed.fraction !== null) {
        view.scrollTo({ top: yForFraction(parsed.fraction), behavior: 'auto' })
        return
      }
      if (parsed.index !== null) {
        view.scrollTo({ top: chapterTop(parsed.index), behavior: 'auto' })
      }
    } catch {
      // 解析失败时静默从顶部开始
      view.scrollTo({ top: 0, behavior: 'auto' })
    }
  }

  /* ------------------------------ 书内搜索 ------------------------------ */

  let searchLayer: HTMLDivElement | null = null
  const searchRanges = new Map<string, Range>()
  let lastQuery: { query: string; matchCase: boolean; matchWholeWords: boolean } | null = null
  let resizeBound = false

  const removeSearchLayer = (): void => {
    searchLayer?.remove()
    searchLayer = null
  }

  const ensureSearchLayer = (): HTMLDivElement => {
    if (searchLayer?.isConnected) return searchLayer
    const layer = document.createElement('div')
    layer.className = 'txt-search-layer'
    inner.append(layer)
    searchLayer = layer
    return layer
  }

  const renderSearchHighlights = (): void => {
    if (closed || searchRanges.size === 0) {
      removeSearchLayer()
      return
    }
    const layer = ensureSearchLayer()
    layer.textContent = ''
    const innerRect = inner.getBoundingClientRect()
    for (const [id, range] of searchRanges) {
      let rects: DOMRectList
      try {
        rects = range.getClientRects()
      } catch {
        continue
      }
      for (const rect of Array.from(rects)) {
        if (rect.width <= 0 || rect.height <= 0) continue
        const box = document.createElement('div')
        box.className = 'txt-search-hit'
        box.dataset.searchId = id
        box.style.left = `${rect.left - innerRect.left}px`
        box.style.top = `${rect.top - innerRect.top}px`
        box.style.width = `${rect.width}px`
        box.style.height = `${rect.height}px`
        layer.append(box)
      }
    }
  }

  const refreshTextSearch = (): void => {
    if (closed || !lastQuery || searchRanges.size === 0) return
    window.requestAnimationFrame(() => {
      if (closed || searchRanges.size === 0) return
      renderSearchHighlights()
    })
  }

  const onSearchResize = (): void => {
    refreshTextSearch()
  }

  const attachSearchResize = (): void => {
    if (resizeBound) return
    window.addEventListener('resize', onSearchResize)
    resizeBound = true
  }

  const clearTextSearch = (): void => {
    searchRanges.clear()
    removeSearchLayer()
    if (resizeBound) {
      window.removeEventListener('resize', onSearchResize)
      resizeBound = false
    }
  }

  const textSearch = async (options: {
    query: string
    matchCase?: boolean
    matchWholeWords?: boolean
    regex?: boolean
    proximity?: ProximityQuery
  }): Promise<{ label: string; index: number; items: TextSearchHit[] }[]> => {
    clearTextSearch()

    const matchCase = options.matchCase === true
    const matchWholeWords = options.matchWholeWords === true
    const compiled = compileSearch({
      query: options.query,
      matchCase,
      matchWholeWords,
      regex: options.regex,
      proximity: options.proximity,
    })
    if (compiled.empty) {
      lastQuery = null
      return []
    }
    lastQuery = { query: options.query, matchCase, matchWholeWords }

    const results: { label: string; index: number; items: TextSearchHit[] }[] = []
    let total = 0

    for (const [chapterIndex, section] of sections.entries()) {
      if (total >= MAX_TEXT_SEARCH_HITS) break

      // 正则 / 邻近词可能跨多个段落节点，按整章拼成一条文本再定位
      const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT)
      const nodes: Text[] = []
      let node = walker.nextNode() as Text | null
      while (node) {
        if (node.nodeValue) nodes.push(node)
        node = walker.nextNode() as Text | null
      }
      if (nodes.length === 0) continue

      const text = nodes.map((item) => item.nodeValue ?? '').join('')
      const { offsets, locate } = createLocator(nodes.map((item) => item.nodeValue ?? ''))
      const items: TextSearchHit[] = []

      for (const { start, end } of compiled.find(text)) {
        if (total >= MAX_TEXT_SEARCH_HITS) break
        const startIndex = locate(start)
        const endIndex = locate(end)
        const range = document.createRange()
        try {
          range.setStart(nodes[startIndex], start - offsets[startIndex])
          range.setEnd(nodes[endIndex], end - offsets[endIndex])
        } catch {
          continue
        }
        const id = `txt-search:${chapterIndex}:${total}`
        searchRanges.set(id, range)
        items.push({
          id,
          chapterIndex,
          excerpt: makeSearchExcerpt(text, start, end),
        })
        total += 1
      }

      if (items.length > 0) {
        results.push({
          label: chapters[chapterIndex]?.label ?? `第 ${chapterIndex + 1} 节`,
          index: chapterIndex,
          items,
        })
      }
    }

    if (searchRanges.size > 0) {
      renderSearchHighlights()
      attachSearchResize()
    }
    return results
  }

  const selectTextSearchHit = async (hit: TextSearchHit): Promise<void> => {
    if (closed) return
    const range = searchRanges.get(hit.id)
    if (!range) throw new Error('未找到该搜索结果')
    renderSearchHighlights()
    const rect = range.getBoundingClientRect()
    const viewRect = view.getBoundingClientRect()
    const desiredTop = view.scrollTop + (rect.top - viewRect.top) - SEARCH_HIT_OFFSET
    await scrollToY(Math.max(0, desiredTop), true)
  }

  view.textSearch = textSearch
  view.clearTextSearch = clearTextSearch
  view.selectTextSearchHit = selectTextSearchHit
  view.refreshTextSearch = refreshTextSearch

  /* ------------------------------ 标注 ------------------------------ */

  let annotationItems: TextAnnotationItem[] = []
  let annotationLayer: HTMLDivElement | null = null
  let annotationResizeBound = false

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

  const removeAnnotationLayer = (): void => {
    annotationLayer?.remove()
    annotationLayer = null
  }

  const ensureAnnotationLayer = (): HTMLDivElement => {
    if (annotationLayer?.isConnected) return annotationLayer
    const layer = document.createElement('div')
    layer.className = 'txt-annotation-layer'
    layer.addEventListener('click', onAnnotationClick)
    inner.append(layer)
    annotationLayer = layer
    return layer
  }

  const chapterBody = (index: number): HTMLElement | null =>
    sections[index]?.querySelector<HTMLElement>('.body') ?? null

  const chapterIndexOf = (node: Node): number => {
    const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
    const section = element?.closest('section.chapter')
    return section ? sections.indexOf(section as HTMLElement) : -1
  }

  const localOffset = (node: Node, offset: number, fallback: number): number => {
    if (node.nodeType === Node.TEXT_NODE) {
      const entry = textIndex.nodes.get(node as Text)
      if (entry) {
        return entry.start + Math.min(Math.max(offset, 0), entry.end - entry.start)
      }
    }
    return fallback
  }

  const rangeForAnchor = (anchor: TxtRangeAnchor): Range | null => {
    const chapter = chapterTexts[anchor.chapter]
    if (!chapter) return null
    const start = pointAtOffset(chapter, anchor.start)
    const end = pointAtOffset(chapter, anchor.end)
    if (!start || !end) return null
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  }

  const renderAnnotations = (): void => {
    removeAnnotationLayer()
    if (closed) return
    const visible = annotationItems.filter(
      (item) => item.kind === 'highlight' && item.anchorKind === 'txt-range',
    )
    if (visible.length === 0) return

    const layer = ensureAnnotationLayer()
    const innerRect = inner.getBoundingClientRect()
    for (const item of visible) {
      const anchor = parseTxtRangeAnchor(item.anchor)
      if (!anchor) continue
      const range = rangeForAnchor(anchor)
      if (!range) continue
      let rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      )
      if (rects.length === 0) {
        const bounds = range.getBoundingClientRect()
        rects = bounds.width > 0 && bounds.height > 0 ? [bounds] : []
      }
      for (const rect of rects) {
        const box = document.createElement('div')
        box.className = `txt-annotation-hit txt-annotation-${item.style}`
        box.dataset.annotationId = item.id
        box.style.left = `${rect.left - innerRect.left}px`
        box.style.top = `${rect.top - innerRect.top}px`
        box.style.width = `${rect.width}px`
        box.style.height = `${rect.height}px`
        if (item.style === 'highlight') box.style.background = item.color
        else if (item.style === 'underline') box.style.borderBottomColor = item.lineColor
        else box.style.backgroundImage = squigglyBackground(item.lineColor)
        layer.append(box)
      }
    }
  }

  const refreshTextAnnotations = (): void => {
    if (closed) return
    window.requestAnimationFrame(() => {
      if (closed) return
      renderAnnotations()
    })
  }

  const onAnnotationResize = (): void => {
    refreshTextAnnotations()
  }

  const syncAnnotationResize = (): void => {
    const needed = annotationItems.length > 0
    if (needed === annotationResizeBound) return
    if (needed) window.addEventListener('resize', onAnnotationResize)
    else window.removeEventListener('resize', onAnnotationResize)
    annotationResizeBound = needed
  }

  const flashBoxes = (boxes: HTMLElement[]): void => {
    if (boxes.length === 0) return
    for (const box of boxes) box.classList.add('is-flash')
    window.setTimeout(() => {
      for (const box of boxes) box.classList.remove('is-flash')
    }, FLASH_MS)
  }

  view.renderTextAnnotations = (items: TextAnnotationItem[]): void => {
    annotationItems = Array.isArray(items) ? items : []
    syncAnnotationResize()
    renderAnnotations()
  }

  view.refreshTextAnnotations = refreshTextAnnotations

  view.scrollToTextAnnotation = async (target: TextAnnotationTarget): Promise<void> => {
    if (closed) throw new Error('无法定位该标注')
    const anchor = parseTxtRangeAnchor(target?.anchor ?? '')
    if (!anchor) throw new Error('无法定位该标注')
    const range = rangeForAnchor(anchor)
    if (!range) throw new Error('无法定位该标注')

    const rect = range.getBoundingClientRect()
    const viewRect = view.getBoundingClientRect()
    const desiredTop = view.scrollTop + (rect.top - viewRect.top) - SEARCH_HIT_OFFSET
    await scrollToY(Math.max(0, desiredTop), true)
    if (closed) return

    const item = annotationItems.find((entry) => entry.anchor === target.anchor)
    if (!item) return
    const boxes = Array.from(inner.querySelectorAll<HTMLElement>('[data-annotation-id]')).filter(
      (box) => box.dataset.annotationId === item.id,
    )
    flashBoxes(boxes)
  }

  const clearTextAnnotations = (): void => {
    annotationItems = []
    removeAnnotationLayer()
    if (annotationResizeBound) {
      window.removeEventListener('resize', onAnnotationResize)
      annotationResizeBound = false
    }
  }

  /* ------------------------------ 选区采集 ------------------------------ */

  let selectionTimer = 0
  let pointerStart: { x: number; y: number; at: number } | null = null

  // 拖选的起点拿不到影子树里的节点，只能记下指针按下位置，等 mouseup 时按几何距离还原
  const onPointerDown = (event: Event): void => {
    const pointer = event as PointerEvent
    pointerStart = { x: pointer.clientX, y: pointer.clientY, at: Date.now() }
  }

  // 正文在 open shadow root 内：dblclick 不跨影子边界冒泡，WebKit 的 document.getSelection()
  // 也拿不到影子树里的选区，所以选区与事件都必须从 shadow root 这一层取。
  const readActiveSelection = (): Selection | null => {
    const shadowSelection = (shadow as { getSelection?: () => Selection | null }).getSelection
    if (typeof shadowSelection === 'function') {
      const selection = shadowSelection.call(shadow)
      if (selection) return selection
    }
    return document.getSelection()
  }

  const detailAt = (
    chapterIndex: number,
    start: number,
    end: number,
    range: Range,
  ): TextSelectionDetail | null => {
    const chapter = chapterTexts[chapterIndex]
    if (!chapter || !(start < end)) return null

    const globalFraction =
      textIndex.total > 0 ? clamp01((chapter.start + start) / textIndex.total) : 0

    // range.getClientRects 已是视口坐标，与工具条的 fixed 定位一致
    let left = Number.POSITIVE_INFINITY
    let top = Number.POSITIVE_INFINITY
    let right = Number.NEGATIVE_INFINITY
    let bottom = Number.NEGATIVE_INFINITY
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width <= 0 || rect.height <= 0) continue
      left = Math.min(left, rect.left)
      top = Math.min(top, rect.top)
      right = Math.max(right, rect.right)
      bottom = Math.max(bottom, rect.bottom)
    }
    if (!Number.isFinite(left) || !Number.isFinite(top)) {
      const bounds = range.getBoundingClientRect()
      left = bounds.left
      top = bounds.top
      right = bounds.right
      bottom = bounds.bottom
    }

    return {
      cfi: `${LOCATION_PREFIX}::${chapterIndex}::${Math.round(globalFraction * 10000)}`,
      quote: chapter.text.slice(start, end),
      quotePrefix: chapter.text.slice(Math.max(0, start - CONTEXT_CHARS), start),
      quoteSuffix: chapter.text.slice(end, end + CONTEXT_CHARS),
      section: chapterIndex,
      fraction: globalFraction,
      chapter: chapters[chapterIndex]?.label ?? null,
      anchor: JSON.stringify({ kind: 'txt-range', chapter: chapterIndex, start, end }),
      anchorKind: 'txt-range',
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

  const readSelection = (): TextSelectionDetail | null => {
    const selection = readActiveSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
    const range = selection.getRangeAt(0)
    if (!inner.contains(range.startContainer) || !inner.contains(range.endContainer)) return null

    const chapterIndex = chapterIndexOf(range.startContainer)
    if (chapterIndex < 0 || chapterIndexOf(range.endContainer) !== chapterIndex) return null
    const body = chapterBody(chapterIndex)
    const chapter = chapterTexts[chapterIndex]
    if (!body || !chapter) return null
    // 跨章节 / 起止点不在正文内时无法映射成一维偏移，直接放弃
    if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return null

    const start = localOffset(range.startContainer, range.startOffset, 0)
    const end = localOffset(range.endContainer, range.endOffset, chapter.text.length)
    return detailAt(chapterIndex, start, end, range)
  }

  // WKWebView 没有 ShadowRoot.getSelection，document.getSelection() 返回的影子选区会被
  // 重定向成宿主 DIV（连事件 target 也是宿主），拿不到正文节点。双击时选区文本仍可取，
  // 先按点击纵坐标锁定章节，再按文本匹配 + 点击坐标挑最近的一次出现来还原偏移。
  const chapterAtPoint = (y: number): number => {
    let bestIndex = -1
    let bestDistance = Number.POSITIVE_INFINITY
    for (const [index, section] of sections.entries()) {
      const rect = section.getBoundingClientRect()
      if (y >= rect.top && y <= rect.bottom) return index
      const distance = y < rect.top ? rect.top - y : y - rect.bottom
      if (distance < bestDistance) {
        bestDistance = distance
        bestIndex = index
      }
    }
    return bestIndex
  }

  const pointOf = (event: MouseEvent): { x: number; y: number } => ({
    x: event.clientX,
    y: event.clientY,
  })

  // 影子选区只拿得到文字：按起点锁定章节，再走统一解析入口，用起止两端的几何距离
  // 在同章多次出现里挑最近的一次。起止点落在不同章节时无法映射成章节内的一维区间，直接放弃。
  // 键盘 Shift 扩选在 WebKit 下同样拿不到影子 Range，也没有指针坐标可回退，仍不支持。
  const recoverSelection = (
    startPoint: { x: number; y: number },
    endPoint: { x: number; y: number },
  ): TextSelectionDetail | null => {
    const quote = document.getSelection()?.toString().trim().slice(0, QUOTE_LIMIT) ?? ''
    if (!quote) return null

    const chapterIndex = chapterAtPoint(startPoint.y)
    const chapter = chapterTexts[chapterIndex]
    if (!chapter || chapterAtPoint(endPoint.y) !== chapterIndex) return null

    // 命中位置的 Range / 矩形只有渲染器知道，通过 measure 回传给统一入口打分；
    // 缓存同一区间，避免择近后再次构造 Range。
    const measured = new Map<string, TextSelectionDetail>()
    const detailFor = (start: number, end: number): TextSelectionDetail | null => {
      const key = `${start}:${end}`
      const cached = measured.get(key)
      if (cached) return cached
      const range = rangeForAnchor({ kind: 'txt-range', chapter: chapterIndex, start, end })
      const detail = range ? detailAt(chapterIndex, start, end, range) : null
      if (detail) measured.set(key, detail)
      return detail
    }

    const resolved = resolveSelection({
      texts: [chapter.text],
      quote,
      limit: QUOTE_LIMIT,
      point: [startPoint, endPoint],
      measure: (match) => detailFor(match.start, match.end)?.rect ?? null,
    })
    if (!resolved) return null
    return detailFor(resolved.start, resolved.end)
  }

  const recoverDoubleClick = (event: MouseEvent): TextSelectionDetail | null =>
    recoverSelection(pointOf(event), pointOf(event))

  let doubleClickAt = 0
  const onSelectionChange = (
    trigger: 'selection' | 'dblclick' = 'selection',
    event?: MouseEvent,
  ): void => {
    if (closed) return
    // 双击后浏览器还会补发 selectionchange/mouseup；交给双击路径处理，避免工具条闪一下。
    if (trigger === 'dblclick') doubleClickAt = Date.now()
    else if (Date.now() - doubleClickAt < 400) return
    if (selectionTimer !== 0) window.clearTimeout(selectionTimer)
    selectionTimer = window.setTimeout(() => {
      selectionTimer = 0
      if (closed || !view.isConnected) return
      let detail: TextSelectionDetail | null
      if (trigger === 'dblclick') {
        detail = readSelection() ?? (event ? recoverDoubleClick(event) : null)
      } else {
        detail = readSelection()
        if (!detail && event) {
          const start =
            pointerStart && Date.now() - pointerStart.at <= POINTER_STALE_MS
              ? pointerStart
              : pointOf(event)
          detail = recoverSelection(start, pointOf(event))
        }
      }
      // 坐标只对本次指针操作有效，键盘选择等后续事件不能复用
      pointerStart = null
      // 空选区不派发：点击工具条时选区会被清掉，派发会立刻关闭工具条
      if (!detail) return
      view.dispatchEvent(
        new CustomEvent<TextSelectionDetail>('glossa-text-selection', {
          detail: { ...detail, trigger },
        }),
      )
    }, SELECTION_DEBOUNCE_MS)
  }

  const onSelectionEvent = (): void => onSelectionChange('selection')
  const onSelectionMouseUp = (event: Event): void =>
    onSelectionChange('selection', event as MouseEvent)
  const onDoubleClick = (event: Event): void => onSelectionChange('dblclick', event as MouseEvent)

  shadow.addEventListener('pointerdown', onPointerDown)
  shadow.addEventListener('selectionchange', onSelectionEvent)
  shadow.addEventListener('mouseup', onSelectionMouseUp)
  shadow.addEventListener('dblclick', onDoubleClick)

  view.addEventListener('scroll', onScroll, { passive: true })

  view.next = (distance?: number): Promise<void> => scrollByPage(1, distance)
  view.prev = (distance?: number): Promise<void> => scrollByPage(-1, distance)

  view.goTo = async (target: string | number): Promise<void> => {
    if (closed) return
    const parsed = parseTarget(target)
    if (parsed.index === null && parsed.fraction === null) {
      throw new Error('无法识别的位置信息')
    }
    if (parsed.fraction !== null) {
      await scrollToY(yForFraction(parsed.fraction), true)
      return
    }
    if (parsed.index !== null) {
      await scrollToY(Math.max(0, chapterTop(parsed.index)), true)
    }
  }

  view.close = (): void => {
    if (closed) return
    closed = true
    clearTextSearch()
    clearTextAnnotations()
    shadow.removeEventListener('pointerdown', onPointerDown)
    shadow.removeEventListener('selectionchange', onSelectionEvent)
    shadow.removeEventListener('mouseup', onSelectionMouseUp)
    shadow.removeEventListener('dblclick', onDoubleClick)
    pointerStart = null
    if (selectionTimer !== 0) window.clearTimeout(selectionTimer)
    selectionTimer = 0
    view.removeEventListener('scroll', onScroll)
    if (rafId !== 0) window.cancelAnimationFrame(rafId)
    rafId = 0
    if (settleTimer !== 0) window.clearTimeout(settleTimer)
    settleTimer = 0
  }

  // 同步给出一个初值，调用方 await 之后即可读取（随后 rAF 中会用真实滚动位置覆盖）
  const preview = parseTarget(lastLocation ?? '')
  if (preview.index !== null || preview.fraction !== null) {
    const index = clampIndex(preview.index ?? 0, chapters.length)
    view.lastLocation = {
      cfi: `${LOCATION_PREFIX}::${index}::${Math.round((preview.fraction ?? 0) * 10000)}`,
      fraction: preview.fraction ?? undefined,
      tocItem: { label: chapters[index]?.label ?? '' },
    }
  }

  // 排版完成后再恢复位置并派发首次 relocate
  window.requestAnimationFrame(() => {
    if (closed) return
    restoreLocation(lastLocation)
    emitRelocate()
  })

  return {
    view,
    book: null,
    toc,
    extractChapters: async () =>
      extras.rich
        ? chapters.map((chapter, index) => ({
            idx: index,
            label: chapter.label,
            href: chapter.href,
            text: normalizeChapterText(
              sections[index]?.querySelector<HTMLElement>('.body')?.textContent ?? '',
            ),
            hiddenFlow: false,
          }))
        : extractTxtChapters(chapters),
    anchorAt: createTxtAnchorLocator(
      extras.rich
        ? chapterTexts.map((chapter) => chapter.text.length)
        : chapters.map((chapter) => normalizeChapterText(chapter.body).length),
    ),
    profile: extras.profile ?? {
      layout: 'reflow',
      text: 'full',
      chapters: 'structured',
      selection: 'text',
      toc: toc.length > 0,
      blockText: false,
    },
  }
}
