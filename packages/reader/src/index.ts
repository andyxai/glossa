import { registerBuiltin, registry, type PluginManifest } from '@glossa/core'
import { View } from '../vendor/foliate-js/view.js'
import type { ChapterAnchorLocator } from './anchors.ts'
import { createEpubAnchorLocator } from './anchors.ts'
import type { ExtractedChapter } from './chapters'
import { extractEpubChapters } from './chapters'
import { openDocx, openHtmlOriginal, openMarkdownOriginal } from './documents'
import { openPdf } from './pdf'
import type { BookProfile, TextAvailability } from './profile.ts'
import { createSearchMatcher } from './search/matcher.ts'
import type { ProximityQuery } from './search/types.ts'
import { openTxt, type TxtOpenOptions } from './txt'

export { normalizeNodeText, pdfPageOfAnchor } from './anchors.ts'
export type { ChapterAnchorLocator } from './anchors.ts'

export {
  isOverlayTurn,
  normalizePageTurn,
  PAGE_TURN_DEFAULT,
  PAGE_TURN_MODES,
  TURN_TIMING,
  turnGeometry,
} from './page-turn.ts'
export type { PageTurnMode, TurnGeometry } from './page-turn.ts'

export {
  classifyTextSamples,
  nonWhitespaceLength,
  samplePageIndexes,
  TEXT_SAMPLE_MIN_CHARS,
} from './profile.ts'
export type {
  BookProfile,
  ChapterModel,
  Layout,
  SelectionModel,
  TextAvailability,
} from './profile.ts'

export {
  detectTxtEncoding,
  previewTxt,
  splitTxtChapters,
  TXT_ENCODING_LABELS,
  TXT_SPLIT_LABELS,
} from './txt'
export type {
  TxtEncoding,
  TxtOpenOptions,
  TxtPreview,
  TxtPreviewOptions,
  TxtSplitRule,
} from './txt'

export {
  extractEpubChapters,
  extractPdfChapters,
  extractTxtChapters,
  normalizeChapterText,
} from './chapters'
export type { ExtractedChapter } from './chapters'

export { jumpToEpubCfi, relocationQuery } from './navigation.ts'
export { findTextMatches } from './search/query.ts'
export { SearchQueryError } from './search/types.ts'
export type { ProximityQuery } from './search/types.ts'
export { locateQuote, resolveBlockSelection, resolveSelection } from './text-selection.ts'
export type {
  BlockSelection,
  QuoteOccurrence,
  ResolvedSelection,
  ResolveSelectionInput,
  SelectionPoint,
} from './text-selection.ts'

export interface TocItem {
  label: string
  href: string
  subitems?: TocItem[]
}

export interface RelocateDetail {
  cfi?: string
  fraction?: number
  tocItem?: { label?: string }
  pageItem?: { label?: string }
  section?: { current: number; total: number }
  range?: Range
}

export interface SearchExcerpt {
  pre: string
  match: string
  post: string
}

export interface SearchHit {
  cfi?: string
  id?: string
  excerpt: SearchExcerpt
}

export interface SearchGroup {
  label: string
  index?: number
  items: SearchHit[]
}

export type SearchYield =
  { progress: number } | { label: string; subitems: SearchHit[] } | SearchHit | 'done'

export interface SearchOptions {
  query: string
  index?: number
  matchCase?: boolean
  matchWholeWords?: boolean
  regex?: boolean
  proximity?: ProximityQuery
}

export interface TextSearchHit extends SearchHit {
  id: string
  chapterIndex: number
}

export type TextAnchorKind = 'pdf-region' | 'txt-range'

export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

/** PDF / TXT 选区事件 detail：与 EPUB 的 SelectionInfo 同形，额外带可持久化锚点。 */
export interface TextSelectionDetail {
  cfi: string
  quote: string
  trigger?: 'selection' | 'dblclick' | 'region'
  quotePrefix: string
  quoteSuffix: string
  section: number
  fraction: number
  chapter: string | null
  anchor: string
  anchorKind: TextAnchorKind
  rect: SelectionRect
}

export interface TextAnnotationItem {
  id: string
  kind: 'highlight' | 'excerpt'
  style: 'highlight' | 'underline' | 'squiggly'
  /** 半透明填充色，用于 highlight */
  color: string
  /** 实色，用于下划线 / 波浪线 */
  lineColor: string
  anchor: string
  anchorKind: TextAnchorKind
}

export interface TextAnnotationTarget {
  anchor: string
  anchorKind: TextAnchorKind
  section?: number
  fraction?: number
}

export interface ReaderRenderer extends HTMLElement {
  /** 当前节实际生效的排版轴，由 paginator 在加载后判定。 */
  readonly vertical?: boolean
  readonly rtl?: boolean
  readonly scrolled?: boolean
  /** paginator 公开的跟手吸附接口（跟手滚动复用 HTMLElement.scrollBy），供宿主层手势驱动。 */
  snap?(vx?: number, vy?: number): void
  setStyles?(styles: string): void
  getContents?(): { doc: Document; index?: number }[]
  render?(): void
  scrollToAnchor?(range: Range, select?: boolean): Promise<void>
  /** 重载当前节：切换竖排 / RTL 后重建视图以重新读取写作方向。 */
  reload?(): Promise<void>
}

export type ReadingFlow = 'paginated' | 'scrolled'

export interface OpenedBook {
  view: HTMLElement & {
    lastLocation?: RelocateDetail
    renderer?: ReaderRenderer
    next(distance?: number): Promise<void>
    prev(distance?: number): Promise<void>
    goTo(target: string | number): Promise<void>
    select?(target: string | number): Promise<void>
    close(): void
    getCFI?(index: number, range: Range): string
    resolveNavigation?(target: string): { index: number; anchor: unknown } | undefined
    addAnnotation?(annotation: {
      value: string
    }): Promise<{ index: number; label: string } | undefined>
    deleteAnnotation?(annotation: { value: string }): Promise<unknown>
    search?(options: SearchOptions): AsyncGenerator<SearchYield, void, unknown>
    clearSearch?(): void
    setSpread?(spread: 'none' | 'auto'): Promise<void>
    setFlow?(flow: ReadingFlow): Promise<void>
    textSearch?(options: Omit<SearchOptions, 'index'>): Promise<
      {
        label: string
        index: number
        items: TextSearchHit[]
      }[]
    >
    selectTextSearchHit?(hit: TextSearchHit): Promise<void>
    clearTextSearch?(): void
    refreshTextSearch?(): void
    renderTextAnnotations?(items: TextAnnotationItem[]): void
    refreshTextAnnotations?(): void
    scrollToTextAnnotation?(target: TextAnnotationTarget): Promise<void>
    setRegionSelecting?(enabled: boolean): void
  }
  book: any
  toc: TocItem[]
  /** 本书具备的内容能力事实；宿主据此派生按钮开合。 */
  profile: BookProfile
  /** PDF 等需要读内容才能确定的能力；返回细化后的文字可用性。 */
  probeText?: () => Promise<TextAvailability>
  /** 章节正文抽取；调用方按需触发并上报宿主，不阻塞首屏。 */
  extractChapters?: () => Promise<ExtractedChapter[]>
  /** 章节内字符偏移对应的可跳转锚点；未就绪时返回 null。 */
  anchorAt?: ChapterAnchorLocator
}

export interface OpenOptions {
  lastLocation?: string
  onStage?: (stage: string) => void
  // WebKit 对未挂载到文档里的 iframe 不会触发 load，排版前必须先把 view 挂进容器
  mount?: (view: HTMLElement) => void
  pdfSpread?: 'none' | 'auto'
  flow?: ReadingFlow
  /** EPUB 版式参数；必须在 init 前写入，恢复位置才会按最终排版计算。 */
  epub?: {
    margin?: number
    columns?: 1 | 2
    styles?: string
  }
  /** TXT 编码与分章覆盖；缺省时自动检测 */
  txt?: TxtOpenOptions
  /** 原版 Markdown/HTML 的清洗后内容；Word 只需标题 */
  document?: {
    html?: string
    css?: string
    title?: string
  }
}

export interface FormatProvider {
  id: string
  extensions: readonly string[]
  open(file: File, options?: OpenOptions): Promise<OpenedBook>
}

const normalizeToc = (items: any[]): TocItem[] =>
  items.map((item) => ({
    label: String(item.label ?? ''),
    href: String(item.href ?? ''),
    subitems: Array.isArray(item.subitems) ? normalizeToc(item.subitems) : undefined,
  }))

const TEXT_BOOK_PROFILE: BookProfile = {
  layout: 'reflow',
  text: 'full',
  chapters: 'structured',
  selection: 'text',
  toc: true,
  blockText: true,
}

const COMIC_BOOK_PROFILE: BookProfile = {
  layout: 'fixed',
  text: 'none',
  chapters: 'page',
  selection: 'none',
  toc: true,
  blockText: false,
}

const openFoliateBook = async (
  file: File,
  profile: BookProfile,
  { lastLocation, onStage, mount, flow, epub }: OpenOptions = {},
): Promise<OpenedBook> => {
  onStage?.('正在解析书籍…')
  const view = document.createElement('foliate-view') as any
  await view.open(file)

  // 搜索命中改由 Glossa matcher 判定（正则 / 邻近词）；上游仍负责遍历与高亮
  if (view.search) {
    const nativeSearch = view.search.bind(view)
    view.search = (options: SearchOptions) =>
      nativeSearch({ matcherFactory: createSearchMatcher, ...options })
  }

  if (profile.layout === 'reflow') {
    view.renderer?.setAttribute('flow', flow === 'scrolled' ? 'scrolled' : 'paginated')
    // 松手吸附与 next/prev 走 300ms 缓动，避免触屏跟手后硬跳
    view.renderer?.setAttribute('animated', '')
    if (epub) {
      const renderer = view.renderer as ReaderRenderer | undefined
      if (renderer) {
        if (typeof epub.margin === 'number') {
          renderer.setAttribute('margin', `${epub.margin}px`)
        }
        if (epub.columns) {
          renderer.setAttribute('max-column-count', String(epub.columns))
        }
        if (epub.styles) renderer.setStyles?.(epub.styles)
      }
    }
  }

  onStage?.('正在排版章节…')
  mount?.(view)
  if (lastLocation) {
    try {
      await view.init({ lastLocation })
    } catch {
      await view.init({})
    }
  } else {
    await view.init({})
  }

  const setFlow = async (next: ReadingFlow): Promise<void> => {
    if (profile.layout !== 'reflow') return
    const renderer = view.renderer as HTMLElement | undefined
    if (!renderer?.setAttribute) return
    const target = next === 'scrolled' ? 'scrolled' : 'paginated'
    if (renderer.getAttribute('flow') === target) return
    const saved = view.lastLocation?.cfi as string | undefined
    renderer.setAttribute('flow', target)
    // 重排需要一帧以上；随后用 CFI 校正位置，避免切换模式后跳章
    await new Promise((resolve) => setTimeout(resolve, 220))
    if (!saved) return
    try {
      await view.goTo(saved)
    } catch {
      // 旧 CFI 失效时保留 paginator 自己的锚点
    }
  }
  view.setFlow = setFlow

  const documents = new Map<number, Document>()

  return {
    view,
    book: view.book,
    toc: normalizeToc(view.book?.toc ?? []),
    profile: {
      ...profile,
      toc: profile.toc && (view.book?.toc?.length ?? 0) > 0,
    },
    extractChapters:
      profile.text === 'none'
        ? undefined
        : () =>
            extractEpubChapters(view.book, {
              onDocument: (index, doc) => documents.set(index, doc),
            }),
    anchorAt: profile.text === 'none' ? undefined : createEpubAnchorLocator(view, documents),
  }
}

const epubProvider: FormatProvider = {
  id: 'format.epub',
  extensions: ['epub'],
  open: (file, options) => openFoliateBook(file, TEXT_BOOK_PROFILE, options),
}

const epubManifest: PluginManifest = {
  id: 'builtin.format.epub',
  name: 'EPUB 阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/epub.js',
  provides: [{ slot: 'reader.format', id: 'format.epub', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(epubManifest, [
  { slot: 'reader.format', id: 'format.epub', contract: 1, value: epubProvider },
])

const txtProvider: FormatProvider = {
  id: 'format.txt',
  extensions: ['txt'],
  open: openTxt,
}

const txtManifest: PluginManifest = {
  id: 'builtin.format.txt',
  name: 'TXT 阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/txt.js',
  provides: [{ slot: 'reader.format', id: 'format.txt', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(txtManifest, [
  { slot: 'reader.format', id: 'format.txt', contract: 1, value: txtProvider },
])

const markdownProvider: FormatProvider = {
  id: 'format.markdown',
  extensions: ['md', 'markdown'],
  open: openMarkdownOriginal,
}

const markdownManifest: PluginManifest = {
  id: 'builtin.format.markdown',
  name: 'Markdown 原版阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/markdown.js',
  provides: [{ slot: 'reader.format', id: 'format.markdown', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(markdownManifest, [
  { slot: 'reader.format', id: 'format.markdown', contract: 1, value: markdownProvider },
])

const htmlProvider: FormatProvider = {
  id: 'format.html',
  extensions: ['html', 'htm'],
  open: openHtmlOriginal,
}

const htmlManifest: PluginManifest = {
  id: 'builtin.format.html',
  name: 'HTML 原版阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/html.js',
  provides: [{ slot: 'reader.format', id: 'format.html', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(htmlManifest, [
  { slot: 'reader.format', id: 'format.html', contract: 1, value: htmlProvider },
])

const docxProvider: FormatProvider = {
  id: 'format.docx',
  extensions: ['docx'],
  open: openDocx,
}

const docxManifest: PluginManifest = {
  id: 'builtin.format.docx',
  name: 'Word 原版阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/docx.js',
  provides: [{ slot: 'reader.format', id: 'format.docx', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(docxManifest, [
  { slot: 'reader.format', id: 'format.docx', contract: 1, value: docxProvider },
])

const pdfProvider: FormatProvider = {
  id: 'format.pdf',
  extensions: ['pdf'],
  open: openPdf,
}

const pdfManifest: PluginManifest = {
  id: 'builtin.format.pdf',
  name: 'PDF 阅读器',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/pdf.js',
  provides: [{ slot: 'reader.format', id: 'format.pdf', contract: 1 }],
  permissions: { required: ['data:read:content'] },
}

registerBuiltin(pdfManifest, [
  { slot: 'reader.format', id: 'format.pdf', contract: 1, value: pdfProvider },
])

const registerFoliateFormat = (
  manifestId: string,
  name: string,
  entry: string,
  id: string,
  extensions: string[],
  profile: BookProfile,
): void => {
  const manifest: PluginManifest = {
    id: manifestId,
    name,
    version: '1.0.0',
    apiVersion: 1,
    engines: { glossa: '>=0.1 <1' },
    license: 'AGPL-3.0-only',
    entry,
    provides: [{ slot: 'reader.format', id, contract: 1 }],
    permissions: { required: ['data:read:content'] },
  }
  registerBuiltin(manifest, [
    {
      slot: 'reader.format',
      id,
      contract: 1,
      value: {
        id,
        extensions,
        open: (file: File, options?: OpenOptions) => openFoliateBook(file, profile, options),
      } satisfies FormatProvider,
    },
  ])
}

registerFoliateFormat(
  'builtin.format.mobi',
  'MOBI / AZW3 阅读器',
  './builtin/mobi.js',
  'format.mobi',
  ['mobi', 'azw', 'azw3'],
  TEXT_BOOK_PROFILE,
)
registerFoliateFormat(
  'builtin.format.fb2',
  'FB2 阅读器',
  './builtin/fb2.js',
  'format.fb2',
  ['fb2', 'fbz'],
  TEXT_BOOK_PROFILE,
)
registerFoliateFormat(
  'builtin.format.cbz',
  '漫画阅读器',
  './builtin/cbz.js',
  'format.cbz',
  ['cbz'],
  COMIC_BOOK_PROFILE,
)

export const supportedFormats = (): string[] =>
  registry
    .listEnabled<FormatProvider>('reader.format')
    .flatMap((provider) => [...provider.value.extensions])

export const openBook = async (file: File, options: OpenOptions = {}): Promise<OpenedBook> => {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const provider = registry.resolve<FormatProvider>('reader.format', {
    input: { extension, fileName: file.name },
  })

  if (!provider) {
    throw new Error(`暂不支持 .${extension || '未知'} 格式`)
  }

  return provider.open(file, options)
}

export { FootnoteHandler } from '../vendor/foliate-js/footnotes.js'
export { Overlayer } from '../vendor/foliate-js/overlayer.js'
export { buildLookupCandidates, isLookupText, lemmatize } from './lookup/candidates'
export { View }
