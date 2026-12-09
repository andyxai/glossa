import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { getBookFile } from './api'
import { translate } from './i18n/catalog.ts'
import type { Book } from './types'

const formats = ['epub', 'md', 'pdf'] as const
export type BookConversionFormat = (typeof formats)[number]

export const conversionLabels: Record<BookConversionFormat, string> = {
  epub: 'EPUB',
  md: 'Markdown',
  pdf: 'PDF',
}

export function conversionTargets(source: string): BookConversionFormat[] {
  if (!['epub', 'md', 'pdf', 'html', 'docx'].includes(source)) return []
  return formats.filter((target) => target !== source)
}

export function bookConversionStem(book: Book): string {
  const title = book.title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ').trim()
  return (
    Array.from(title)
      .slice(0, 70)
      .join('')
      .replace(/[. ]+$/, '') || 'book'
  )
}

export function chooseBookConversionPath(
  book: Book,
  target: BookConversionFormat,
): Promise<string | null> {
  return save({
    title: translate('转换并另存…'),
    defaultPath: `${bookConversionStem(book)}.${target}`,
    filters: [{ name: conversionLabels[target], extensions: [target] }],
  })
}

export async function convertAndSaveBook(
  book: Book,
  target: BookConversionFormat,
): Promise<{ path: string; pagesWithoutText: number } | null> {
  const path = await chooseBookConversionPath(book, target)
  if (!path) return null

  let pdfMarkdown: string | null = null
  let pagesWithoutText = 0
  if (book.format === 'pdf') {
    const { extractPdfForConversion } = await import('@glossa/reader/pdf-conversion')
    const result = await extractPdfForConversion(await getBookFile(book.id, false))
    if (!result.markdown.trim()) {
      throw new Error(translate('这份 PDF 没有可转换的文字层，需要 OCR。'))
    }
    pdfMarkdown = result.markdown
    pagesWithoutText = result.pagesWithoutText
  }
  const savedPath = await invoke<string>('convert_book_to_file', {
    id: book.id,
    target,
    path,
    pdfMarkdown,
  })
  return { path: savedPath, pagesWithoutText }
}
