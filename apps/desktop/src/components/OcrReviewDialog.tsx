import { useEffect, useState } from 'react'
import { getBookFile } from '../lib/api'
import { conversionLabels } from '../lib/book-conversion'
import { revealExportFile } from '../lib/export'
import { useI18n } from '../lib/i18n'
import {
  ocrKindLabels,
  recognizeBookPages,
  saveReviewedBook,
  type OcrTarget,
  type PdfPageImages,
} from '../lib/ocr-conversion'
import {
  isOcrCrop,
  moveOcrItem,
  readOcrPages,
  resolveCrop,
  type OcrBlock,
  type OcrKind,
  type OcrPage,
} from '../lib/ocr-review'
import type { Book } from '../lib/types'
import { ConfirmDialog } from './ConfirmDialog'
import { OcrSourcePage } from './OcrSourcePage'
import { DialogShell } from './ui'
import './export-dialog.css'
import './ocr-review.css'

const initialCrop = [0.15, 0.2, 0.85, 0.57] as const
type Review = { source: PdfPageImages; pages: OcrPage[] }

export function OcrReviewDialog({
  book,
  initialTarget,
  onBack,
  onClose,
}: {
  book: Book
  initialTarget: OcrTarget
  onBack(): void
  onClose(): void
}) {
  const { t } = useI18n()
  const [target, setTarget] = useState(initialTarget)
  const [attempt, setAttempt] = useState(0)
  const [review, setReview] = useState<Review | null>(null)
  const [pageNumber, setPageNumber] = useState(1)
  const [blockId, setBlockId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const errorDetail = (cause: unknown) =>
    cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''

  useEffect(() => {
    let closed = false
    let source: PdfPageImages | undefined
    const start = window.setTimeout(() => {
      setLoading(true)
      setFailure(null)
      const openSource = async () => {
        const { openPdfPageImages } = await import('@glossa/reader/pdf-conversion')
        const data = await getBookFile(book.id, false)
        if (closed) throw new Error('Cancelled')
        source = await openPdfPageImages(data)
        if (closed) void source.close()
        return source
      }
      void Promise.all([recognizeBookPages(book.id), openSource()])
        .then(([layout, opened]) => {
          if (closed) return
          setReview({ source: opened, pages: readOcrPages(layout, opened.pageCount) })
        })
        .catch((cause: unknown) => {
          if (closed) return
          closed = true
          void source?.close()
          setFailure(errorDetail(cause) || t('无法识别这本书'))
          setLoading(false)
        })
        .finally(() => {
          if (!closed) setLoading(false)
        })
    }, 0)
    return () => {
      closed = true
      window.clearTimeout(start)
      void source?.close()
    }
  }, [attempt, book.id, t])

  const source = review?.source
  const pages = review?.pages ?? []
  const pageIndex = pages.findIndex((candidate) => candidate.number === pageNumber)
  const page = pages[pageIndex]
  const block = page?.blocks.find((candidate) => candidate.id === blockId) ?? page?.blocks[0]
  const blockIndex = page?.blocks.findIndex((candidate) => candidate.id === block?.id) ?? -1
  const contentAvailable = pages.some(({ blocks }) =>
    blocks.some(
      (item) => !item.excluded && (item.text.trim() || (isOcrCrop(item.kind) && item.region)),
    ),
  )

  function changePage(change: (current: OcrPage) => OcrPage) {
    setReview(
      (previous) =>
        previous && {
          ...previous,
          pages: previous.pages.map((current) =>
            current.number === pageNumber ? change(current) : current,
          ),
        },
    )
  }

  function changeBlock(id: string, fields: Partial<OcrBlock>) {
    changePage((current) => ({
      ...current,
      blocks: current.blocks.map((item) => (item.id === id ? { ...item, ...fields } : item)),
    }))
  }

  function choosePage(number: number) {
    setPageNumber(number)
    setBlockId('')
  }

  function movePage(offset: -1 | 1) {
    setReview(
      (previous) =>
        previous && {
          ...previous,
          pages: moveOcrItem(previous.pages, pageIndex, offset),
        },
    )
  }

  function addBlock(kind: 'paragraph' | 'picture') {
    const id = 'manual-' + window.crypto.randomUUID()
    changePage((current) => ({
      ...current,
      blocks: [
        ...current.blocks,
        { id, kind, text: '', level: 0, region: kind === 'picture' ? initialCrop : null },
      ],
    }))
    setBlockId(id)
  }

  async function save() {
    if (!source || !contentAvailable || busy) return
    setBusy(true)
    setError(null)
    try {
      setSaved(await saveReviewedBook(book, pages, target, source))
    } catch (cause) {
      setError(errorDetail(cause) || t('转换书籍失败'))
    } finally {
      setBusy(false)
    }
  }

  if (saved) {
    return (
      <ConfirmDialog
        open
        title={t('转换已保存')}
        description={
          <p className="export-dialog-path" dir="auto">
            {saved}
          </p>
        }
        confirmLabel={t('打开所在文件夹')}
        cancelLabel={t('完成')}
        error={error}
        onConfirm={() =>
          void revealExportFile(saved).catch((cause) => setError(errorDetail(cause)))
        }
        onCancel={onClose}
      >
        <button
          type="button"
          className="dialog-button"
          onClick={() => {
            setSaved(null)
            setError(null)
          }}
        >
          {t('继续校对')}
        </button>
      </ConfirmDialog>
    )
  }

  if (loading || failure) {
    return (
      <ConfirmDialog
        open
        title={t('校对识别结果')}
        description={
          loading ? (
            <p role="status">{t('正在本机识别文字和版面…')}</p>
          ) : (
            <p>{t('扫描页识别使用本机 Docling 和 RapidOCR，需要预先下载模型。')}</p>
          )
        }
        confirmLabel={t('重试')}
        confirmDisabled={loading}
        cancelLabel={t('返回')}
        error={failure}
        onConfirm={() => {
          setLoading(true)
          setAttempt((value) => value + 1)
        }}
        onCancel={onBack}
      />
    )
  }

  if (!source || !page) return null

  return (
    <DialogShell
      open
      width={1080}
      title={t('校对识别结果')}
      onClose={() => {
        if (!busy) onBack()
      }}
      panelClassName="ocr-review-panel"
    >
      <div className="ocr-review-toolbar">
        <div className="ocr-review-selectors">
          <label>
            <span>{t('页序')}</span>
            <select
              data-autofocus
              value={page.number}
              onChange={(event) => choosePage(Number(event.target.value))}
              disabled={busy}
            >
              {pages.map((item, index) => (
                <option value={item.number} key={item.number}>
                  {t('第 {order} 页 · 原始第 {original} 页', {
                    order: index + 1,
                    original: item.number,
                  })}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t('目标格式')}</span>
            <select
              value={target}
              disabled={busy}
              onChange={(event) => setTarget(event.target.value === 'md' ? 'md' : 'epub')}
            >
              <option value="epub">{conversionLabels.epub}</option>
              <option value="md">{conversionLabels.md}</option>
            </select>
          </label>
        </div>
        <div className="ocr-review-buttons">
          <button
            type="button"
            className="dialog-button"
            onClick={() => movePage(-1)}
            disabled={busy || pageIndex <= 0}
          >
            {t('上移此页')}
          </button>
          <button
            type="button"
            className="dialog-button"
            onClick={() => movePage(1)}
            disabled={busy || pageIndex >= pages.length - 1}
          >
            {t('下移此页')}
          </button>
        </div>
      </div>
      <div className="ocr-review-workspace">
        <OcrSourcePage
          key={page.number}
          source={source}
          page={page}
          selected={block}
          disabled={busy}
          onSelect={setBlockId}
          onCrop={(id, region) => changeBlock(id, { region })}
        />
        <section aria-label={t('识别内容')} className="ocr-review-inspector">
          <div className="ocr-review-buttons">
            <button
              type="button"
              className="dialog-button"
              onClick={() => addBlock('paragraph')}
              disabled={busy}
            >
              {t('添加文字')}
            </button>
            <button
              type="button"
              className="dialog-button"
              onClick={() => addBlock('picture')}
              disabled={busy}
            >
              {t('添加裁切')}
            </button>
          </div>
          {page.blocks.length ? (
            <ol className="ocr-blocks">
              {page.blocks.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className={item.excluded ? 'is-excluded' : undefined}
                    aria-pressed={item.id === block?.id}
                    disabled={busy}
                    onClick={() => setBlockId(item.id)}
                  >
                    <span>{t(ocrKindLabels[item.kind])}</span>
                    <span dir="auto">{item.text || (item.excluded ? t('已排除') : '')}</span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="dialog-hint">{t('这一页没有识别内容，可以从原页添加文字或裁切。')}</p>
          )}
          {block && (
            <div className="ocr-block-editor">
              <div className="ocr-review-buttons">
                <button
                  type="button"
                  className="dialog-button"
                  onClick={() =>
                    changePage((current) => ({
                      ...current,
                      blocks: moveOcrItem(current.blocks, blockIndex, -1),
                    }))
                  }
                  disabled={busy || blockIndex <= 0}
                >
                  {t('上移内容')}
                </button>
                <button
                  type="button"
                  className="dialog-button"
                  onClick={() =>
                    changePage((current) => ({
                      ...current,
                      blocks: moveOcrItem(current.blocks, blockIndex, 1),
                    }))
                  }
                  disabled={busy || blockIndex >= page.blocks.length - 1}
                >
                  {t('下移内容')}
                </button>
                <button
                  type="button"
                  className="dialog-button"
                  onClick={() => changeBlock(block.id, { excluded: !block.excluded })}
                  disabled={busy}
                >
                  {t(block.excluded ? '恢复内容' : '排除内容')}
                </button>
              </div>
              <label>
                <span>{t('内容类型')}</span>
                <select
                  value={block.kind}
                  disabled={busy || block.excluded}
                  onChange={(event) => {
                    const kind = event.target.value as OcrKind
                    changeBlock(block.id, {
                      kind,
                      level: kind === 'heading' ? block.level || 1 : 0,
                      region: isOcrCrop(kind) ? (block.region ?? initialCrop) : block.region,
                    })
                  }}
                >
                  {Object.entries(ocrKindLabels).map(([kind, label]) => (
                    <option key={kind} value={kind}>
                      {t(label)}
                    </option>
                  ))}
                </select>
              </label>
              {block.kind === 'heading' && (
                <label>
                  <span>{t('标题层级')}</span>
                  <select
                    value={block.level}
                    disabled={busy || block.excluded}
                    onChange={(event) =>
                      changeBlock(block.id, { level: Number(event.target.value) })
                    }
                  >
                    {[1, 2, 3, 4, 5, 6].map((level) => (
                      <option value={level} key={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {block.kind === 'caption' && (
                <label>
                  <span>{t('关联图表')}</span>
                  <select
                    value={block.captionOf ?? ''}
                    disabled={busy || block.excluded}
                    onChange={(event) =>
                      changeBlock(block.id, { captionOf: event.target.value || undefined })
                    }
                  >
                    <option value="">{t('独立图注')}</option>
                    {page.blocks.map(
                      (item, index) =>
                        isOcrCrop(item.kind) &&
                        !item.excluded && (
                          <option key={item.id} value={item.id}>
                            {t(ocrKindLabels[item.kind])} · {index + 1}
                          </option>
                        ),
                    )}
                  </select>
                </label>
              )}
              <label>
                <span>{t(isOcrCrop(block.kind) ? '图片替代文字' : '识别文字')}</span>
                <textarea
                  dir="auto"
                  value={block.text}
                  rows={3}
                  disabled={busy || block.excluded}
                  onChange={(event) => changeBlock(block.id, { text: event.target.value })}
                />
              </label>
              {isOcrCrop(block.kind) &&
                block.region &&
                (() => {
                  const [left, top, right, bottom] = block.region
                  const values = [left, top, right - left, bottom - top] as const
                  return (
                    <fieldset className="ocr-crop-fields" disabled={busy || block.excluded}>
                      <legend>{t('裁切区域（%）')}</legend>
                      {(['左侧', '顶部', '宽度', '高度'] as const).map((name, index) => (
                        <label key={name}>
                          <span>{t(name)}</span>
                          <input
                            key={block.id + ':' + values[index]}
                            type="number"
                            min={0}
                            max={100}
                            step={0.1}
                            defaultValue={Number((values[index] * 100).toFixed(1))}
                            onBlur={(event) => {
                              const number = event.target.valueAsNumber
                              if (!Number.isFinite(number)) {
                                event.target.value = String(
                                  Number((values[index] * 100).toFixed(1)),
                                )
                                return
                              }
                              const next: [number, number, number, number] = [...values]
                              next[index] = number / 100
                              changeBlock(block.id, { region: resolveCrop(...next) })
                            }}
                          />
                        </label>
                      ))}
                    </fieldset>
                  )
                })()}
            </div>
          )}
        </section>
      </div>
      {error && (
        <p role="alert" className="dialog-error">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="dialog-button" disabled={busy} onClick={onBack}>
          {t('返回')}
        </button>
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy || !contentAvailable}
          onClick={() => void save()}
        >
          {busy
            ? t('正在保存识别结果…')
            : t('另存为 {format}', { format: conversionLabels[target] })}
        </button>
      </div>
    </DialogShell>
  )
}
