import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

type PageLine = {
  text: string
  x: number
  y: number
  end: number
  size: number
}

type TextPage = { lines: PageLine[]; height: number }

export type PdfConversionText = { markdown: string; pagesWithoutText: number }

const cjk =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u
const endsSentence = /[.!?。！？…][”’"')）】」』]*$/u

function joinLine(left: string, right: string): string {
  if (left.endsWith('\u00ad')) return left.slice(0, -1) + right
  if (left.endsWith('-') || (cjk.test(left.slice(-1)) && cjk.test(right[0] ?? ''))) {
    return left + right
  }
  return left + ' ' + right
}

function markdownText(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f\u00ad]/g, '')
    .replace(/[\\&<>`*_~[\]#]/g, '\\$&')
    .replace(/^[-+](?=\s)|^-(?=(?:\s*-){2,}\s*$)/, '\\$&')
    .replace(/^(\d+)([.)])(?=\s)/, '$1\\$2')
}

async function readPage(page: PDFPageProxy): Promise<TextPage> {
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const lines: PageLine[] = []
  let previous: PageLine | undefined
  for (const item of content.items) {
    if (!('str' in item)) continue
    const text = item.str.replace(/\u00a0/g, ' ')
    if (text.trim()) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
      const size = Math.max(item.height, Math.hypot(item.transform[2], item.transform[3]), 1)
      if (previous && Math.abs(previous.y - y) <= Math.max(previous.size, size) * 0.35) {
        const hasGap = x - previous.end > size * 0.18
        previous.text +=
          hasGap && !/\s$/.test(previous.text) && !/^\s/.test(text) ? ' ' + text : text
        previous.end = Math.max(previous.end, x + item.width)
        previous.size = Math.max(previous.size, size)
      } else {
        previous = { text, x, y, end: x + item.width, size }
        lines.push(previous)
      }
    } else if (text && previous && !/\s$/.test(previous.text)) {
      previous.text += ' '
    }
    if (item.hasEOL) previous = undefined
  }
  lines.sort((a, b) => a.y - b.y || a.x - b.x)
  return { lines, height: viewport.height }
}

const margin = (line: PageLine, height: number) =>
  line.y < height * 0.075 ? 'top' : line.y > height * 0.92 ? 'bottom' : null

function marginKey(line: PageLine, page: TextPage): string | null {
  const edge = margin(line, page.height)
  return edge ? edge + ':' + line.text.trim().replace(/\d+/g, '#') : null
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0
}

function paragraphsOf(lines: PageLine[]): string[] {
  const leading = median(
    lines
      .slice(1)
      .map((line, index) => line.y - lines[index].y)
      .filter((gap) => gap > 0),
  )
  const width = median(lines.map((line) => line.end - line.x))
  const minX = lines.reduce((left, line) => Math.min(left, line.x), Infinity)
  const paragraphs: string[] = []
  let current = ''
  for (const [index, line] of lines.entries()) {
    const text = line.text.trim()
    const previous = lines[index - 1]
    if (previous) {
      const size = Math.max(previous.size, line.size)
      const gap = line.y - previous.y
      const indent = line.x - minX > size * 0.8 && line.x - previous.x > size * 0.8
      const shortEnd = previous.end - previous.x < width * 0.75 && endsSentence.test(current)
      const sizeChanged = Math.abs(line.size - previous.size) > size * 0.22
      if (gap > Math.max(leading * 1.45, size * 1.45) || indent || shortEnd || sizeChanged) {
        paragraphs.push(current)
        current = ''
      }
    }
    current = current ? joinLine(current, text) : text
  }
  if (current) paragraphs.push(current)
  return paragraphs
}

export function pdfPagesToMarkdown(
  pages: readonly TextPage[],
  headings: ReadonlyMap<number, string>,
): PdfConversionText {
  const marginCounts = new Map<string, number>()
  for (const page of pages) {
    const keys = new Set(page.lines.map((line) => marginKey(line, page)))
    for (const key of keys) {
      if (key) marginCounts.set(key, (marginCounts.get(key) ?? 0) + 1)
    }
  }

  const blocks: string[] = []
  let pagesWithoutText = 0
  let pendingHeading: string | undefined
  for (const [index, page] of pages.entries()) {
    pendingHeading = headings.get(index) ?? pendingHeading
    const withoutMargins = page.lines.filter((line) => {
      const key = marginKey(line, page)
      return !key || (marginCounts.get(key) ?? 0) < Math.max(3, Math.ceil(pages.length / 2))
    })
    if (!page.lines.length) {
      pagesWithoutText++
      continue
    }
    const body = withoutMargins.length ? withoutMargins : page.lines
    if (pendingHeading) {
      blocks.push('# ' + markdownText(pendingHeading))
      pendingHeading = undefined
    }
    blocks.push(...paragraphsOf(body).map(markdownText))
  }
  return { markdown: blocks.length ? blocks.join('\n\n') + '\n' : '', pagesWithoutText }
}

async function outlineHeadings(pdf: PDFDocumentProxy): Promise<Map<number, string>> {
  const headings = new Map<number, string>()
  const outline = await pdf.getOutline().catch(() => null)
  const queue = [...(outline ?? [])]
  for (const item of queue) {
    const label = item.title.trim()
    if (label && item.dest) {
      const page = await (async () => {
        const target =
          typeof item.dest === 'string' ? await pdf.getDestination(item.dest) : item.dest
        const reference = target?.[0]
        if (Number.isInteger(reference)) return reference as number
        return reference ? pdf.getPageIndex(reference) : -1
      })().catch(() => -1)
      if (page >= 0 && page < pdf.numPages && !headings.has(page)) headings.set(page, label)
    }
    queue.push(...item.items)
  }
  return headings
}

async function openConversionPdf(data: ArrayBuffer) {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const assets = new URL('pdfjs/', document.baseURI)
  const task = pdfjs.getDocument({
    data,
    cMapUrl: new URL('cmaps/', assets).href,
    standardFontDataUrl: new URL('standard_fonts/', assets).href,
    isEvalSupported: false,
  })
  try {
    return { pdf: await task.promise, close: () => task.destroy().catch(() => undefined) }
  } catch (error) {
    await task.destroy().catch(() => undefined)
    throw error
  }
}

export async function extractPdfForConversion(data: ArrayBuffer): Promise<PdfConversionText> {
  const { pdf, close } = await openConversionPdf(data)
  try {
    const headings = await outlineHeadings(pdf)
    const pages: TextPage[] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      pages.push(await readPage(page))
      page.cleanup()
    }
    return pdfPagesToMarkdown(pages, headings)
  } finally {
    await close()
  }
}

export type PdfPageRegion = readonly [left: number, top: number, right: number, bottom: number]

export async function openPdfPageImages(data: ArrayBuffer) {
  const { pdf, close } = await openConversionPdf(data)
  return {
    pageCount: pdf.numPages,
    close,
    async render(number: number, region?: PdfPageRegion, signal?: AbortSignal): Promise<Blob> {
      signal?.throwIfAborted()
      const page = await pdf.getPage(number)
      const canvas = document.createElement('canvas')
      try {
        signal?.throwIfAborted()
        const [left, top, right, bottom] = region ?? [0, 0, 1, 1]
        const origin = page.getViewport({ scale: 1 })
        const width = (right - left) * origin.width
        const height = (bottom - top) * origin.height
        const scale = Math.min(4, (region ? 1800 : 1150) / Math.max(width, height))
        const viewport = page.getViewport({ scale })
        canvas.width = Math.max(1, Math.ceil(width * scale))
        canvas.height = Math.max(1, Math.ceil(height * scale))
        const canvasContext = canvas.getContext('2d')
        if (!canvasContext) throw new Error('PDF canvas is unavailable')
        const render = page.render({
          canvas,
          canvasContext,
          viewport,
          background: '#fff',
          transform: [1, 0, 0, 1, -left * viewport.width, -top * viewport.height],
        })
        const cancel = () => render.cancel()
        signal?.addEventListener('abort', cancel, { once: true })
        try {
          await render.promise
        } finally {
          signal?.removeEventListener('abort', cancel)
        }
        signal?.throwIfAborted()
        return await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('PDF image could not be encoded'))),
            region ? 'image/jpeg' : 'image/png',
            0.94,
          ),
        )
      } finally {
        page.cleanup()
        canvas.width = 0
        canvas.height = 0
      }
    },
  }
}
