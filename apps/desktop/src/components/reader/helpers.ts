import { translate } from '../../lib/i18n'
import { type SelectionInfo } from '../../lib/annotations'
import { hashText } from '../../services/translation'
import { type RelocateDetail } from '@glossa/reader'
import { type ReaderLocation } from '../BookmarksPanel'

/** 底部提示不操作即自动消失；章末检查记录保持 pending，复习页仍能看到。 */
export const CHAPTER_CHECK_AUTO_HIDE_MS = 20_000

export const messageOf = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : translate('发生了未知错误')

export const paragraphKey = (info: SelectionInfo, blockText: string): string =>
  `${info.section}:${info.blockOrdinal ?? hashText(blockText)}`

export const blockSource = (info: SelectionInfo): string =>
  info.blockText?.trim() || info.quote.trim()

/** 抽取口径变化时才需要重抽；与 chapters.extract_version 对齐。 */
export const CHAPTER_EXTRACT_VERSION = 1

export const FORMAT_MIME: Record<string, string> = {
  epub: 'application/epub+zip',
  txt: 'text/plain',
  pdf: 'application/pdf',
  md: 'text/markdown',
  markdown: 'text/markdown',
  html: 'text/html',
  htm: 'text/html',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  mobi: 'application/x-mobipocket-ebook',
  azw: 'application/x-mobipocket-ebook',
  azw3: 'application/x-mobipocket-ebook',
  fb2: 'application/x-fictionbook+xml',
  fbz: 'application/zip',
  cbz: 'application/vnd.comicbook+zip',
}

/** foliate 渲染的可重排电子书；标注、划词、翻译与滚动模式都按这套路径走。 */
const FOLIATE_TEXT_FORMATS = new Set(['epub', 'mobi', 'azw', 'azw3', 'fb2', 'fbz'])

export const isFoliateTextFormat = (format: string): boolean => FOLIATE_TEXT_FORMATS.has(format)

export const toLocation = (detail: RelocateDetail): ReaderLocation => ({
  cfi: detail.cfi ?? '',
  fraction: detail.fraction ?? 0,
  chapter: detail.tocItem?.label?.trim() || undefined,
})

export const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}
