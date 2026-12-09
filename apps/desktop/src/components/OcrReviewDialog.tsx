import { useEffect, useRef, useState } from 'react'
import { getBookFile } from '../lib/api'
import { conversionLabels } from '../lib/book-conversion'
import { revealExportFile } from '../lib/export'
import { useI18n } from '../lib/i18n'
import {
  ocrKindLabels,
  cancelBookRecognition,
  diagramVectorizationStatus,
  loadOcrDraft,
  recognizeBookPages,
  recognizeOnePage,
  saveOcrDraft,
  saveReviewedBook,
  type OcrTarget,
  type DiagramStatus,
  type PdfPageImages,
  type ReviewedExport,
} from '../lib/ocr-conversion'
import {
  isOcrCrop,
  moveOcrItem,
  orderVerticalPage,
  resolveCrop,
  type OcrBlock,
  type OcrKind,
  type OcrPage,
} from '../lib/ocr-review'
import type { Book } from '../lib/types'
import type { OcrProvider } from '../lib/ocr-providers'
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
  provider,
  onBack,
  onClose,
}: {
  book: Book
  initialTarget: OcrTarget
  provider: OcrProvider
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
  const [saved, setSaved] = useState<ReviewedExport | null>(null)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [vectorize, setVectorize] = useState(false)
  const [diagramStatus, setDiagramStatus] = useState<DiagramStatus | null>(null)
  const [diagramCheck, setDiagramCheck] = useState(0)
  const reviewRef = useRef<Review | null>(null)
  const writeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const draftRevision = useRef(0)
  const pendingDraft = useRef<OcrPage[] | null>(null)
  const draftWrite = useRef<Promise<void>>(Promise.resolve())

  const errorDetail = (cause: unknown) =>
    cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''

  useEffect(() => {
    let closed = false
    let recognizing = false
    let source: PdfPageImages | undefined
    const load = async () => {
      setLoading(true)
      setFailure(null)
      try {
        const { openPdfPageImages } = await import('@glossa/reader/pdf-conversion')
        const [data, draft] = await Promise.all([
          getBookFile(book.id, false),
          loadOcrDraft(book.id, provider.id),
        ])
        if (closed) return
        source = await openPdfPageImages(data)
        if (closed) {
          void source.close()
          return
        }
        const total = source.pageCount
        const matchingDraft =
          draft?.pages.length === total &&
          new Set(draft.pages.map((page) => page.number)).size === total &&
          draft.pages.every(
            (page) => Number.isInteger(page.number) && page.number >= 1 && page.number <= total,
          )
        setProgress({ done: 0, total })
        recognizing = !matchingDraft
        const pages = matchingDraft
          ? draft.pages
          : await recognizeBookPages(
              book.id,
              total,
              provider.id,
              (done) => {
                if (!closed) setProgress({ done, total })
              },
              () => closed,
            )
        recognizing = false
        if (closed) return
        const next = { source, pages }
        reviewRef.current = next
        setReview(next)
      } catch (cause) {
        if (closed) return
        void source?.close()
        setFailure(errorDetail(cause) || t('无法识别这本书'))
      } finally {
        recognizing = false
        if (!closed) setLoading(false)
      }
    }
    const start = window.setTimeout(() => void load(), 0)
    return () => {
      closed = true
      window.clearTimeout(start)
      if (recognizing) void cancelBookRecognition(book.id).catch(() => undefined)
      void source?.close()
    }
  }, [attempt, book.id, provider.id, t])

  const source = review?.source
  const pages = review?.pages ?? []
  const pageIndex = pages.findIndex((candidate) => candidate.number === pageNumber)
  const page = pages[pageIndex]
  const missing = pages.filter((item) => item.recognitionError).length
  const block = page?.blocks.find((candidate) => candidate.id === blockId) ?? page?.blocks[0]
  const blockIndex = page?.blocks.findIndex((candidate) => candidate.id === block?.id) ?? -1
  const outline = pages.flatMap((item) =>
    item.blocks
      .filter((entry) => entry.kind === 'heading' && !entry.excluded && entry.text.trim())
      .map((entry) => ({ page: item.number, entry })),
  )
  const contentAvailable = pages.some(({ blocks }) =>
    blocks.some(
      (item) => !item.excluded && (item.text.trim() || (isOcrCrop(item.kind) && item.region)),
    ),
  )
  const diagramOption =
    target === 'epub' &&
    pages.some(({ blocks }) =>
      blocks.some(({ kind, region, excluded }) => kind === 'picture' && region && !excluded),
    )
  const canVectorize =
    diagramOption && diagramStatus !== null && diagramStatus.advice !== 'unavailable'

  useEffect(() => {
    if (!diagramOption) return
    let active = true
    setDiagramStatus(null)
    void diagramVectorizationStatus().then(
      (status) => {
        if (active) setDiagramStatus(status)
      },
      () => {
        if (active)
          setDiagramStatus({
            advice: 'unavailable',
            recommendedHardware: false,
            appleSilicon: false,
            memoryGib: null,
            videoMemoryGib: null,
          })
      },
    )
    return () => {
      active = false
    }
  }, [diagramOption, diagramCheck])

  const diagramHint = !diagramStatus
    ? t('正在检查本机内存和矢量化运行环境…')
    : diagramStatus.advice === 'recommended'
      ? t('本机配置适合矢量化，可以勾选。')
      : diagramStatus.advice === 'caution'
        ? t('本机可运行矢量化，但可能较慢。建议先试少量插图。')
        : diagramStatus.recommendedHardware
          ? t('本机配置适合矢量化，运行库和权重就绪后即可勾选。')
          : t('本机矢量化运行库或权重尚未就绪，建议保留原图。')
  const diagramHardware =
    diagramStatus?.appleSilicon && diagramStatus.memoryGib !== null
      ? t('Apple Silicon · {count} GiB 统一内存', { count: diagramStatus.memoryGib })
      : diagramStatus?.videoMemoryGib != null
        ? t('NVIDIA · {count} GiB 显存', { count: diagramStatus.videoMemoryGib })
        : diagramStatus?.memoryGib != null
          ? t('{count} GiB 系统内存', { count: diagramStatus.memoryGib })
          : ''

  function flushDraft(): Promise<void> {
    clearTimeout(writeTimer.current)
    const pages = pendingDraft.current
    if (!pages) return draftWrite.current
    pendingDraft.current = null
    const revision = draftRevision.current
    draftWrite.current = draftWrite.current
      .catch(() => undefined)
      .then(() => saveOcrDraft(book.id, pages, provider.id))
      .catch((cause: unknown) => {
        if (revision === draftRevision.current) pendingDraft.current = pages
        throw cause
      })
    return draftWrite.current
  }

  function changeReview(change: (current: OcrPage[]) => OcrPage[]) {
    const current = reviewRef.current
    if (!current) return
    const next = { ...current, pages: change(current.pages) }
    reviewRef.current = next
    setReview(next)
    pendingDraft.current = next.pages
    draftRevision.current += 1
    clearTimeout(writeTimer.current)
    writeTimer.current = setTimeout(() => {
      void flushDraft().catch((cause: unknown) =>
        setError(errorDetail(cause) || t('保存校对稿失败')),
      )
    }, 250)
  }

  function changePage(change: (current: OcrPage) => OcrPage) {
    changeReview((pages) =>
      pages.map((current) => (current.number === pageNumber ? change(current) : current)),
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
    changeReview((pages) => moveOcrItem(pages, pageIndex, offset))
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
      await flushDraft()
      setSaved(await saveReviewedBook(book, pages, target, source, vectorize && canVectorize))
    } catch (cause) {
      setError(errorDetail(cause) || t('转换书籍失败'))
    } finally {
      setBusy(false)
    }
  }

  async function leave() {
    if (busy) return
    try {
      await flushDraft()
      onBack()
    } catch (cause) {
      setError(errorDetail(cause) || t('保存校对稿失败'))
    }
  }

  async function retryPage() {
    if (!page || !source || busy) return
    setBusy(true)
    setConfirmRetry(false)
    setError(null)
    try {
      const retried = await recognizeOnePage(book.id, page.number, source.pageCount, provider.id)
      changePage(() => retried)
      setBlockId('')
      await flushDraft()
    } catch (cause) {
      setError(errorDetail(cause) || t('无法识别这本书'))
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
          <div className="export-dialog-path" dir="auto">
            {saved.paths.map((path) => (
              <p key={path}>{path}</p>
            ))}
            {saved.diagrams && (
              <p className="dialog-hint">
                {t('已矢量化 {converted} 张插图，{kept} 张使用原图。', saved.diagrams)}
              </p>
            )}
          </div>
        }
        confirmLabel={t('打开所在文件夹')}
        cancelLabel={t('完成')}
        error={error}
        onConfirm={() =>
          void revealExportFile(saved.paths[0]).catch((cause) => setError(errorDetail(cause)))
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
            <p role="status">
              {progress.total
                ? t('正在本机识别 · {done} / {total} 页', progress)
                : t('正在本机识别文字和版面…')}
            </p>
          ) : (
            <p>{t(provider.description)}</p>
          )
        }
        confirmLabel={t('重试')}
        confirmDisabled={loading}
        cancelLabel={t(loading ? '暂停识别' : '返回')}
        error={failure}
        onConfirm={() => {
          setLoading(true)
          setAttempt((value) => value + 1)
        }}
        onCancel={onBack}
      />
    )
  }

  if (confirmRetry) {
    return (
      <ConfirmDialog
        open
        title={t('重新识别本页')}
        description={t('识别成功后会替换本页校对内容。')}
        confirmLabel={t('重新识别')}
        onConfirm={() => void retryPage()}
        onCancel={() => setConfirmRetry(false)}
      />
    )
  }

  if (!source || !page) return null

  return (
    <DialogShell
      open
      width={1080}
      title={t('校对识别结果')}
      onClose={() => void leave()}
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
                  {item.recognitionError ? ` · ${t('识别失败')}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{t('目标格式')}</span>
            <select
              value={target}
              disabled={busy}
              onChange={(event) => setTarget(event.target.value as OcrTarget)}
            >
              <option value="epub">{conversionLabels.epub}</option>
              <option value="md">{conversionLabels.md}</option>
              <option value="pdf">{t('重排 PDF')}</option>
              <option value="all">{t('同时导出 EPUB、PDF 和 Markdown')}</option>
            </select>
          </label>
        </div>
        <div className="ocr-review-buttons">
          <button
            type="button"
            className="dialog-button"
            onClick={() => setConfirmRetry(true)}
            disabled={busy}
          >
            {t('重新识别本页')}
          </button>
          <button
            type="button"
            className="dialog-button"
            onClick={() => changePage(orderVerticalPage)}
            disabled={busy}
          >
            {t('按竖排栏序重排本页')}
          </button>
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
      {diagramOption && (
        <div className="ocr-diagram-option">
          <label>
            <input
              type="checkbox"
              aria-describedby="ocr-diagram-hint"
              checked={vectorize && canVectorize}
              disabled={busy || !canVectorize}
              onChange={(event) => setVectorize(event.currentTarget.checked)}
            />
            <span>{t('将 EPUB 插图转为矢量图')}</span>
          </label>
          <p id="ocr-diagram-hint" role="status" className="dialog-hint">
            {diagramHardware && `${diagramHardware} · `}
            {diagramHint}
          </p>
          {diagramStatus?.advice === 'unavailable' && (
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => setDiagramCheck((value) => value + 1)}
            >
              {t('重新检查矢量化环境')}
            </button>
          )}
        </div>
      )}
      {missing > 0 && (
        <p role="status" className="dialog-hint">
          {t('有 {count} 页识别失败，可选择该页重试。', { count: missing })}
        </p>
      )}
      {outline.length > 0 && (
        <details className="ocr-review-outline">
          <summary>{t('全书目录')}</summary>
          <ol className="ocr-blocks">
            {outline.map(({ page: number, entry }) => (
              <li key={entry.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setPageNumber(number)
                    setBlockId(entry.id)
                  }}
                >
                  <span>{t('原始第 {count} 页', { count: number })}</span>
                  <span dir="auto">{entry.text}</span>
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}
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
          {page.recognitionError && <p className="dialog-error">{page.recognitionError}</p>}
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
              {block.kind === 'paragraph' && (
                <label>
                  <input
                    type="checkbox"
                    disabled={busy || block.excluded}
                    checked={Boolean(block.joinPrevious)}
                    onChange={(event) =>
                      changeBlock(block.id, { joinPrevious: event.target.checked })
                    }
                  />
                  {t('与上一段合并')}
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
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => void leave()}
        >
          {t('返回')}
        </button>
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy || !contentAvailable}
          onClick={() => void save()}
        >
          {busy
            ? t(vectorize && canVectorize ? '正在重绘插图并保存…' : '正在保存识别结果…')
            : target === 'all'
              ? t('选择输出目录')
              : t('另存为 {format}', {
                  format: target === 'pdf' ? t('重排 PDF') : conversionLabels[target],
                })}
        </button>
      </div>
    </DialogShell>
  )
}
