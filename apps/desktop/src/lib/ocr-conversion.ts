import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import type { openPdfPageImages } from '@glossa/reader/pdf-conversion'
import {
  bookConversionStem,
  chooseBookConversionPath,
  type BookConversionFormat,
} from './book-conversion'
import { prepareReviewedBlocks, readOcrPages, type OcrKind, type OcrPage } from './ocr-review'
import type { OcrEngine } from './ocr-providers'
import { translate } from './i18n/catalog.ts'
import type { Book } from './types'

export type OcrTarget = BookConversionFormat | 'all'
export type PdfPageImages = Awaited<ReturnType<typeof openPdfPageImages>>
export type DiagramStatus = {
  advice: 'recommended' | 'caution' | 'unavailable'
  recommendedHardware: boolean
  appleSilicon: boolean
  memoryGib: number | null
  videoMemoryGib: number | null
}
export type ReviewedExport = { paths: string[]; diagrams?: { converted: number; kept: number } }
type Draft = { pages: OcrPage[] }

const pageBatchSize = 12

export const ocrKindLabels: Record<OcrKind, string> = {
  heading: '标题',
  paragraph: '段落',
  caption: '图注',
  picture: '插图',
  table: '表格',
  formula: '公式',
}

const recognizeRange = (
  id: string,
  firstPage: number,
  lastPage: number,
  engine: OcrEngine,
  refresh = false,
): Promise<unknown> => invoke('recognize_book_pages', { id, firstPage, lastPage, engine, refresh })

export async function recognizeBookPages(
  id: string,
  total: number,
  engine: OcrEngine,
  onProgress: (done: number) => void,
  isClosed: () => boolean,
): Promise<OcrPage[]> {
  const pages: OcrPage[] = []
  for (let first = 1; first <= total && !isClosed(); first += pageBatchSize) {
    const last = Math.min(first + pageBatchSize - 1, total)
    try {
      const layout = await recognizeRange(id, first, last, engine)
      pages.push(...readOcrPages(layout, total).slice(first - 1, last))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (!message.startsWith('识别结果缺页')) throw cause
      for (let page = first; page <= last && !isClosed(); page += 1) {
        try {
          const layout = await recognizeRange(id, page, page, engine)
          pages.push(readOcrPages(layout, total)[page - 1])
        } catch (pageError) {
          const recognitionError =
            pageError instanceof Error ? pageError.message : String(pageError)
          if (!recognitionError.startsWith('识别结果缺页')) throw pageError
          pages.push({ number: page, blocks: [], recognitionError })
        }
      }
    }
    onProgress(last)
  }
  return pages
}

export async function recognizeOnePage(
  id: string,
  page: number,
  total: number,
  engine: OcrEngine,
): Promise<OcrPage> {
  const layout = await recognizeRange(id, page, page, engine, true)
  return readOcrPages(layout, total)[page - 1]
}

export const cancelBookRecognition = (id: string): Promise<void> =>
  invoke('cancel_book_recognition', { id })

export type OcrModelSource = 'modelscope' | 'huggingface'

export interface OcrReadiness {
  runtimeReady: boolean
  modelsReady: boolean
  modelBytes: number | null
}

export const ocrSetupStatus = (engine: OcrEngine): Promise<OcrReadiness> =>
  invoke('ocr_setup_status', { engine })

export const prepareOcr = (engine: OcrEngine, source: OcrModelSource): Promise<void> =>
  invoke('prepare_ocr', { engine, source })
export const diagramVectorizationStatus = (): Promise<DiagramStatus> =>
  invoke('diagram_vectorization_status')

export const loadOcrDraft = (id: string, engine: OcrEngine): Promise<Draft | null> =>
  invoke('load_ocr_review', { id, engine })

export const saveOcrDraft = (id: string, pages: OcrPage[], engine: OcrEngine): Promise<void> =>
  invoke('save_ocr_review', { id, engine, review: { pages } })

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
  vectorize = false,
): Promise<ReviewedExport | null> {
  const path =
    target === 'all'
      ? await open({ directory: true, multiple: false, title: translate('选择输出目录') })
      : await chooseBookConversionPath(book, target)
  if (typeof path !== 'string') return null
  const diagramEpub = target === 'epub' && vectorize
  const blocks = await prepareReviewedBlocks(
    pages,
    async (page, region) => base64(await source.render(page, region)),
    (kind) => translate(ocrKindLabels[kind]),
    diagramEpub,
  )
  if (target === 'all') {
    const paths = await invoke<string[]>('save_recognized_formats', {
      id: book.id,
      directory: path,
      stem: bookConversionStem(book),
      targets: ['epub', 'pdf', 'md'],
      blocks,
    })
    return { paths }
  }
  if (diagramEpub) {
    const result = await invoke<{ path: string; converted: number; kept: number }>(
      'save_vectorized_epub',
      { id: book.id, path, blocks },
    )
    return { paths: [result.path], diagrams: { converted: result.converted, kept: result.kept } }
  }
  const saved = await invoke<string>('save_recognized_book', { id: book.id, path, target, blocks })
  return { paths: [saved] }
}
