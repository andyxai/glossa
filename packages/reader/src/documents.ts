import type { OpenedBook, OpenOptions } from './index'
import type { BookProfile } from './profile.ts'
import { openReflow, type RichChapter } from './txt'

export interface RenderedDocumentContent {
  html: string
  css?: string
  title?: string
}

const DROP_NODES =
  'script,style,iframe,frame,object,embed,link,meta,base,form,input,button,textarea,select'

const DOCUMENT_PROFILE: BookProfile = {
  layout: 'reflow',
  text: 'full',
  chapters: 'structured',
  selection: 'text',
  toc: true,
  blockText: false,
}

const serialize = (nodes: Node[]): string => {
  const host = document.createElement('div')
  for (const node of nodes) host.append(node.cloneNode(true))
  return host.innerHTML
}

const hasVisibleContent = (html: string): boolean => {
  if (!html.trim()) return false
  const host = document.createElement('div')
  host.innerHTML = html
  return Boolean(host.textContent?.trim()) || Boolean(host.querySelector('img,svg,table,video'))
}

/** 按最外层 h1（没有 h1 时退到 h2）切章，标题保留在正文里，不再补合成标题。 */
export const splitRichHtml = (html: string, fallbackTitle: string): RichChapter[] => {
  const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><body>${html}</body>`, 'text/html')
  const source = parsed.body
  source.querySelectorAll(DROP_NODES).forEach((node) => node.remove())

  const level = source.querySelector('h1') ? 'h1' : source.querySelector('h2') ? 'h2' : null
  const children = Array.from(source.childNodes)
  if (!level) {
    const markup = serialize(children)
    return [
      {
        label: fallbackTitle,
        href: '#chapter-0',
        body: '',
        html: markup,
        hideHeading: true,
      },
    ]
  }

  const chapters: RichChapter[] = []
  let label = fallbackTitle
  let buffer: Node[] = []

  const flush = (): void => {
    const markup = serialize(buffer)
    buffer = []
    if (!hasVisibleContent(markup)) return
    chapters.push({
      label,
      href: `#chapter-${chapters.length}`,
      body: '',
      html: markup,
      hideHeading: true,
    })
  }

  for (const node of children) {
    const isHeading =
      node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName.toLowerCase() === level
    if (isHeading) {
      flush()
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
      label = text.slice(0, 120) || `第 ${chapters.length + 1} 节`
      buffer = [node]
      continue
    }
    buffer.push(node)
  }
  flush()

  if (chapters.length === 0) {
    return [
      {
        label: fallbackTitle,
        href: '#chapter-0',
        body: '',
        html: serialize(children),
        hideHeading: true,
      },
    ]
  }
  return chapters
}

const requireContent = (options: OpenOptions): RenderedDocumentContent => {
  const html = options.document?.html
  if (html === undefined) {
    throw new Error('文档内容尚未加载，请重新打开这本书')
  }
  if (!hasVisibleContent(html)) {
    throw new Error('文档里没有可读正文')
  }
  return { html, css: options.document?.css, title: options.document?.title }
}

export const openRichDocument = async (
  _file: File,
  options: OpenOptions = {},
  flavor: { authorStyles?: boolean; markdown?: boolean } = {},
): Promise<OpenedBook> => {
  const content = requireContent(options)
  const title = content.title?.trim() || '文档'
  options.onStage?.('正在排版文档…')
  const chapters = splitRichHtml(content.html, title)
  return openReflow(chapters, options, {
    css: content.css,
    rich: true,
    authorStyles: flavor.authorStyles,
    markdown: flavor.markdown,
    profile: { ...DOCUMENT_PROFILE, toc: chapters.length > 1 },
  })
}

export const openMarkdownOriginal = (file: File, options: OpenOptions = {}): Promise<OpenedBook> =>
  openRichDocument(file, options, { markdown: true })

/** HTML 自带作者样式：字体与版式开关由能力模型让位。 */
export const openHtmlOriginal = async (
  file: File,
  options: OpenOptions = {},
): Promise<OpenedBook> => {
  const opened = await openRichDocument(file, options, { authorStyles: true })
  return { ...opened, profile: { ...opened.profile, authorStyles: true } }
}

export const openDocx = async (file: File, options: OpenOptions = {}): Promise<OpenedBook> => {
  const title = options.document?.title?.trim() || file.name.replace(/\.[^.]+$/, '') || 'Word 文档'
  options.onStage?.('正在解析 Word 文档…')
  const buffer = await file.arrayBuffer()
  const chapters: RichChapter[] = [
    { label: title, href: '#chapter-0', body: '', html: '', hideHeading: true },
  ]

  return openReflow(chapters, options, {
    rich: true,
    docx: true,
    profile: { ...DOCUMENT_PROFILE, authorStyles: true },
    prepare: async (sections, shadow) => {
      const body = sections[0]?.querySelector<HTMLElement>('.body')
      if (!body) throw new Error('Word 文档没有可读正文')
      const styleHost = document.createElement('div')
      styleHost.className = 'docx-styles'
      shadow.append(styleHost)
      try {
        const { renderAsync } = await import('docx-preview')
        await renderAsync(buffer, body, styleHost, {
          className: 'docx',
          inWrapper: true,
          breakPages: true,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        })
      } catch (cause) {
        throw new Error(
          `Word 文档解析失败：${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
      if (!body.textContent?.trim() && !body.querySelector('img,svg,table')) {
        throw new Error('Word 文档没有可读正文')
      }
    },
  })
}
