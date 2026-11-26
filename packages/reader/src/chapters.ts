export interface ExtractedChapter {
  idx: number
  label: string
  href: string
  text: string
  hiddenFlow: boolean
}

/** 章节正文统一成 LF 与普通空格；抽取结果是检索与锚点计算的共同底稿。 */
export const normalizeChapterText = (raw: string | null | undefined): string =>
  (raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/\u0000/g, '')
    .trim()

interface TocLike {
  label?: unknown
  href?: unknown
  subitems?: TocLike[]
}

const defaultLabel = (index: number): string => `第 ${index + 1} 节`

/** TOC 里一个 href 可能指向同一节多次，先到先得；解析失败退回默认标签。 */
const collectTocLabels = async (book: any): Promise<Map<number, string>> => {
  const labels = new Map<number, string>()
  const walk = async (items: TocLike[] | undefined): Promise<void> => {
    for (const item of items ?? []) {
      const href = typeof item.href === 'string' ? item.href : ''
      if (href && typeof book?.resolveHref === 'function') {
        try {
          const resolved = await book.resolveHref(href)
          const index = resolved?.index
          const label = String(item.label ?? '').trim()
          if (typeof index === 'number' && index >= 0 && label && !labels.has(index)) {
            labels.set(index, label)
          }
        } catch {
          // 解析不了的 TOC 项只影响标签，不影响正文抽取
        }
      }
      await walk(item.subitems)
    }
  }
  await walk(book?.toc)
  return labels
}

export interface ExtractChapterOptions {
  /** 交出已解析的节文档，供切块后计算锚点，避免二次解析。 */
  onDocument?: (index: number, doc: Document) => void
}

export const extractEpubChapters = async (
  book: any,
  options: ExtractChapterOptions = {},
): Promise<ExtractedChapter[]> => {
  const sections: any[] = Array.isArray(book?.sections) ? book.sections : []
  const labels = await collectTocLabels(book)
  const chapters: ExtractedChapter[] = []

  for (const [index, section] of sections.entries()) {
    let text = ''
    try {
      const doc: Document | undefined = await section?.createDocument?.()
      if (doc) options.onDocument?.(index, doc)
      text = normalizeChapterText(doc?.body?.textContent ?? doc?.documentElement?.textContent)
    } catch {
      // 单节解析失败不应中断整本抽取
    }
    chapters.push({
      idx: index,
      label: labels.get(index) ?? defaultLabel(index),
      href: String(section?.id ?? index),
      text,
      hiddenFlow: section?.linear === 'no',
    })
  }

  return chapters
}

export const extractTxtChapters = (
  chapters: { label: string; href: string; body: string }[],
): ExtractedChapter[] =>
  chapters.map((chapter, index) => ({
    idx: index,
    label: chapter.label,
    href: chapter.href,
    text: normalizeChapterText(chapter.body),
    hiddenFlow: false,
  }))

/** PDF 以页为章：空页也保留，索引必须与页码一致。 */
export const extractPdfChapters = async (
  book: any,
  readPage: (pageIndex: number) => Promise<string>,
): Promise<ExtractedChapter[]> => {
  const total: number = book?.pdf?.numPages ?? book?.sections?.length ?? 0
  const chapters: ExtractedChapter[] = []

  for (let index = 0; index < total; index += 1) {
    let text = ''
    try {
      text = normalizeChapterText(await readPage(index))
    } catch {
      // 单页文本层缺失时保留空章，页码不位移
    }
    chapters.push({
      idx: index,
      label: `第 ${index + 1} 页`,
      href: `page:${index + 1}`,
      text,
      hiddenFlow: false,
    })
  }

  return chapters
}
