import { useState } from 'react'
import {
  conversionLabels,
  conversionTargets,
  convertAndSaveBook,
  type BookConversionFormat,
} from '../lib/book-conversion'
import { revealExportFile } from '../lib/export'
import { useI18n } from '../lib/i18n'
import type { OcrTarget } from '../lib/ocr-conversion'
import type { Book } from '../lib/types'
import { ConfirmDialog } from './ConfirmDialog'
import { OcrReviewDialog } from './OcrReviewDialog'
import './export-dialog.css'

export function BookConversionDialog({
  book,
  initialOcr = false,
  onClose,
}: {
  book: Book
  initialOcr?: boolean
  onClose(): void
}) {
  const { t } = useI18n()
  const targets = conversionTargets(book.format)
  const [target, setTarget] = useState<BookConversionFormat>(targets[0])
  const [mode, setMode] = useState(initialOcr ? 'ocr' : 'text')
  const [review, setReview] = useState<OcrTarget | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Awaited<ReturnType<typeof convertAndSaveBook>>>(null)
  const detail = (cause: unknown) =>
    (cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '') ||
    t('转换书籍失败')

  async function convert() {
    if (busy) return
    if (book.format === 'pdf' && mode === 'ocr' && target !== 'pdf') {
      setReview(target)
      return
    }
    setBusy(true)
    setError(null)
    try {
      setResult(await convertAndSaveBook(book, target))
    } catch (cause) {
      setError(detail(cause))
    } finally {
      setBusy(false)
    }
  }

  if (review) {
    return (
      <OcrReviewDialog
        book={book}
        initialTarget={review}
        onBack={() => setReview(null)}
        onClose={onClose}
      />
    )
  }

  if (result) {
    return (
      <ConfirmDialog
        open
        title={t('转换已保存')}
        description={
          <>
            <p className="export-dialog-path" dir="auto">
              {result.path}
            </p>
            {result.pagesWithoutText > 0 && (
              <p className="dialog-hint">
                {t('有 {count} 页缺少文字层，已跳过。', { count: result.pagesWithoutText })}
              </p>
            )}
          </>
        }
        confirmLabel={t('打开所在文件夹')}
        cancelLabel={t('完成')}
        error={error}
        onCancel={onClose}
        onConfirm={() =>
          void revealExportFile(result.path).catch((cause) => setError(detail(cause)))
        }
      />
    )
  }

  return (
    <ConfirmDialog
      open
      title={t('转换并另存…')}
      description={<p dir="auto">{book.title}</p>}
      confirmLabel={t(book.format === 'pdf' && mode === 'ocr' ? '识别并预览' : '选择保存位置')}
      busy={busy}
      busyLabel={t('转换中…')}
      error={error}
      onConfirm={() => void convert()}
      onCancel={onClose}
    >
      <label className="edit-field">
        <span>{t('目标格式')}</span>
        <select
          value={target}
          onChange={(event) => {
            setTarget(event.currentTarget.value as BookConversionFormat)
            setError(null)
          }}
          disabled={busy}
        >
          {targets.map((format) => (
            <option key={format} value={format}>
              {conversionLabels[format]}
            </option>
          ))}
        </select>
      </label>
      {book.format === 'pdf' ? (
        <>
          <label className="edit-field">
            <span>{t('转换方式')}</span>
            <select
              value={mode}
              disabled={busy}
              onChange={(event) => {
                setMode(event.currentTarget.value)
                setError(null)
              }}
            >
              <option value="text">{t('使用原文字层')}</option>
              <option value="ocr">{t('识别图文并校对（OCR）')}</option>
            </select>
          </label>
          <p className="dialog-hint">
            {t(
              mode === 'ocr'
                ? '扫描页识别使用本机 Docling 和 RapidOCR，需要预先下载模型。'
                : '从 PDF 文字层重建正文，适合单栏文档。扫描页和插图会跳过。',
            )}
          </p>
        </>
      ) : target === 'pdf' ? (
        <p className="dialog-hint">{t('导出 PDF 需要安装 Calibre。')}</p>
      ) : target === 'md' ? (
        <p className="dialog-hint">{t('导出 Markdown 需要安装 Pandoc，附件会保存到同级目录。')}</p>
      ) : null}
    </ConfirmDialog>
  )
}
