import { invoke } from '@tauri-apps/api/core'
import type { openPdfPageImages } from '@glossa/reader/pdf-conversion'
import { chooseBookConversionPath } from './book-conversion'
import { orderedOcrBlocks, isOcrCrop, type OcrKind, type OcrPage } from './ocr-review'
import { translate } from './i18n/catalog.ts'
import type { Book } from './types'

export type OcrTarget = 'epub' | 'md'
export type PdfPageImages = Awaited<ReturnType<typeof openPdfPageImages>>

export const ocrKindLabels: Record<OcrKind, string> = {
  heading: '标题',
  paragraph: '段落',
  caption: '图注',
  picture: '插图',
  table: '表格',
  formula: '公式',
}

type ReviewedBlock =
  { kind: 'text'; text: string; level: number } | { kind: 'image'; jpeg: string; alt: string }

export const recognizeBookPages = (id: string): Promise<unknown> =>
  invoke('recognize_book_pages', { id })

async function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(blob)
  })
}

export async function saveReviewedBook(
  book: Book,
  pages: OcrPage[],
  target: OcrTarget,
  source: PdfPageImages,
): Promise<string | null> {
  const path = await chooseBookConversionPath(book, target)
  if (!path) return null
  const blocks: ReviewedBlock[] = []
  for (const page of pages) {
    for (const block of orderedOcrBlocks(page)) {
      if (isOcrCrop(block.kind) && block.region) {
        blocks.push({
          kind: 'image',
          jpeg: await base64(await source.render(page.number, block.region)),
          alt: block.text.trim() || translate(ocrKindLabels[block.kind]),
        })
      } else if (block.text.trim()) {
        blocks.push({
          kind: 'text',
          text: block.text,
          level: block.kind === 'heading' ? block.level : 0,
        })
      }
    }
  }
  return invoke('save_recognized_book', { id: book.id, path, target, blocks })
}
