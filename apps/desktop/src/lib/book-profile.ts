import type { BookProfile, TextAvailability } from '@glossa/reader'

export type { BookProfile }

export type BookOrigin =
  | 'epub'
  | 'pdf'
  | 'txt'
  | 'image-book'
  | 'markdown'
  | 'markdown-folder'
  | 'html'
  | 'docx'
  | 'mobi'
  | 'fb2'
  | 'cbz'

export interface BookCapabilities {
  typography: boolean
  columns: boolean
  flow: boolean
  customCss: boolean
  zoom: boolean
  spread: boolean
  pageJump: boolean
  search: boolean
  textSelection: boolean
  regionSelection: boolean
  pageNote: boolean
  lookup: boolean
  translate: boolean
  ask: boolean
  quiz: boolean
  explain: boolean
  chapterCheck: boolean
  knowledge: boolean
  assistantBookScope: boolean
  stablePage: 'computed' | 'page'
  skipChapterExtraction: boolean
}

/** 章节正文少于这个量时不开放整书问答与知识库。 */
export const MIN_KNOWLEDGE_CHARS = 2000

const VALID_ORIGINS: readonly BookOrigin[] = [
  'epub',
  'pdf',
  'txt',
  'image-book',
  'markdown',
  'markdown-folder',
  'html',
  'docx',
  'mobi',
  'fb2',
  'cbz',
]

const ORIGIN_LABELS: Record<BookOrigin, string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  txt: 'TXT',
  'image-book': '图片书',
  markdown: 'Markdown',
  'markdown-folder': 'Markdown 目录',
  html: 'HTML',
  docx: 'Word',
  mobi: 'MOBI',
  fb2: 'FB2',
  cbz: '漫画',
}

const ORIGIN_PROFILES: Record<BookOrigin, BookProfile> = {
  epub: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
  },
  'markdown-folder': {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
  },
  markdown: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
  },
  html: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
    authorStyles: true,
  },
  docx: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
    authorStyles: true,
  },
  txt: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: false,
  },
  pdf: {
    layout: 'fixed',
    text: 'full',
    chapters: 'page',
    selection: 'both',
    toc: true,
    blockText: false,
  },
  'image-book': {
    layout: 'fixed',
    text: 'none',
    chapters: 'page',
    selection: 'region',
    toc: false,
    blockText: false,
  },
  mobi: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
  },
  fb2: {
    layout: 'reflow',
    text: 'full',
    chapters: 'structured',
    selection: 'text',
    toc: true,
    blockText: true,
  },
  cbz: {
    layout: 'fixed',
    text: 'none',
    chapters: 'page',
    selection: 'none',
    toc: true,
    blockText: false,
  },
}

export const isBookOrigin = (value: unknown): value is BookOrigin =>
  typeof value === 'string' && (VALID_ORIGINS as readonly string[]).includes(value)

/** 没有 sidecar 的存量书按 format 回退。 */
export const originFor = (format: string, origin?: string | null): BookOrigin => {
  if (isBookOrigin(origin)) return origin
  if (format === 'pdf' || format === 'txt') return format
  if (format === 'md' || format === 'markdown') return 'markdown'
  if (format === 'html' || format === 'htm') return 'html'
  if (format === 'docx') return 'docx'
  if (format === 'mobi' || format === 'azw' || format === 'azw3') return 'mobi'
  if (format === 'fb2' || format === 'fbz') return 'fb2'
  if (format === 'cbz') return 'cbz'
  return 'epub'
}

export const originLabel = (origin: BookOrigin): string => ORIGIN_LABELS[origin]

export const profileFor = (origin: BookOrigin): BookProfile => ORIGIN_PROFILES[origin]

/**
 * provider 报的是渲染器事实；origin 能推翻它的只有图片书这一种
 * （PDF 画像说「可选文字」，但整本都是照片）。
 */
export const mergeProfile = (profile: BookProfile, origin: BookOrigin): BookProfile => {
  if (origin !== 'image-book') return profile
  return {
    ...profile,
    text: 'none',
    chapters: 'page',
    selection: 'region',
    toc: false,
    blockText: false,
  }
}

export const applyTextProbe = (
  profile: BookProfile,
  origin: BookOrigin,
  availability: TextAvailability,
): BookProfile => (origin === 'image-book' ? profile : { ...profile, text: availability })

export const deriveCapabilities = (
  profile: BookProfile,
  origin: BookOrigin,
  options: { textChars?: number; format?: string } = {},
): BookCapabilities => {
  const reflow = profile.layout === 'reflow'
  const fixed = profile.layout === 'fixed'
  // CBZ 是固定版式但没有 PDF/图片书的页码、缩放与框选工具条，只保留翻页。
  const pageControls = fixed && origin !== 'cbz'
  const hasText = profile.text !== 'none'
  const hasFullText = profile.text === 'full'
  const canSelectText = profile.selection === 'text' || profile.selection === 'both'
  const canSelectRegion = profile.selection === 'region' || profile.selection === 'both'
  const textActions = canSelectText && hasText
  // 原版 HTML/Word 自带排版，应用字体与版式开关让位；EPUB 容器才有分栏与自定义样式。
  const authorStyles = profile.authorStyles === true
  // EPUB 容器式排版：分栏、滚动模式与自定义 CSS 只对 foliate 电子书开放。
  // format 优先，因为 Markdown/HTML/Word 转成 EPUB 后 origin 仍记原格式。
  const foliateFormats = ['epub', 'mobi', 'azw', 'azw3', 'fb2', 'fbz']
  const foliateText = options.format
    ? foliateFormats.includes(options.format)
    : origin === 'epub' || origin === 'mobi' || origin === 'fb2'
  const textChars = options.textChars
  const enoughText = textChars === undefined || textChars >= MIN_KNOWLEDGE_CHARS

  return {
    typography: reflow && !authorStyles,
    columns: reflow && foliateText,
    flow: reflow && foliateText,
    customCss: reflow && foliateText,
    zoom: pageControls,
    spread: pageControls,
    pageJump: pageControls,
    search: hasText,
    textSelection: canSelectText,
    regionSelection: canSelectRegion,
    pageNote: canSelectRegion,
    lookup: textActions,
    translate: textActions,
    ask: textActions,
    quiz: textActions,
    explain: textActions,
    chapterCheck: profile.chapters === 'structured' && hasFullText,
    knowledge: hasText && enoughText,
    assistantBookScope: hasText && enoughText,
    stablePage: fixed ? 'page' : 'computed',
    skipChapterExtraction: !hasText,
  }
}
