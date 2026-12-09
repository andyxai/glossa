import { useEffect, useState } from 'react'
import {
  conversionLabels,
  conversionTargets,
  convertAndSaveBook,
  type BookConversionFormat,
} from '../lib/book-conversion'
import { revealExportFile } from '../lib/export'
import { useI18n } from '../lib/i18n'
import { primaryDeviceLocale } from '../lib/language'
import {
  loadOcrDraft,
  ocrSetupStatus,
  prepareOcr,
  type OcrModelSource,
  type OcrReadiness,
  type OcrTarget,
} from '../lib/ocr-conversion'
import { listOcrProviders, type OcrEngine, type OcrProvider } from '../lib/ocr-providers'
import type { Book } from '../lib/types'
import { ConfirmDialog } from './ConfirmDialog'
import { OcrReviewDialog } from './OcrReviewDialog'
import { FormSelect } from './ui/FormSelect'
import './export-dialog.css'

function defaultModelSource(): OcrModelSource {
  try {
    const tag = primaryDeviceLocale()
    if (tag && new Intl.Locale(tag.replaceAll('_', '-')).maximize().region === 'CN') {
      return 'modelscope'
    }
  } catch {
    // An unrecognized OS locale uses the international hub.
  }
  return 'huggingface'
}

export function BookConversionDialog({
  book,
  initialOcr = false,
  onClose,
}: {
  book: Book
  initialOcr?: boolean
  onClose(): void
}) {
  const { t, formattingLocale } = useI18n()
  const [mode, setMode] = useState(initialOcr ? 'ocr' : 'text')
  const [target, setTarget] = useState<BookConversionFormat>(conversionTargets(book.format)[0])
  const targets: BookConversionFormat[] =
    book.format === 'pdf' && mode === 'ocr' ? ['epub', 'md', 'pdf'] : conversionTargets(book.format)
  const [engine, setEngine] = useState<OcrEngine>('docling')
  const [review, setReview] = useState<{ target: OcrTarget; provider: OcrProvider } | null>(null)
  const providers = listOcrProviders()
  const provider = providers.find(({ id }) => id === engine) ?? providers[0]
  const scanning = book.format === 'pdf' && mode === 'ocr'
  const activeEngine = scanning ? provider?.id : undefined
  const [modelSource, setModelSource] = useState(defaultModelSource)
  const [setup, setSetup] = useState<{
    engine: OcrEngine
    status: OcrReadiness
    hasDraft: boolean
  } | null>(null)
  const [setupAttempt, setSetupAttempt] = useState(0)
  const [setupFailed, setSetupFailed] = useState(false)
  const currentSetup = setup?.engine === activeEngine ? setup : null
  const ready = Boolean(currentSetup?.status.runtimeReady && currentSetup.status.modelsReady)
  const needsSetup = scanning && currentSetup && !ready && !currentSetup.hasDraft
  const setupAction = currentSetup?.status.modelsReady ? '安装 OCR 运行库' : '下载 OCR 模型'
  const [installing, setInstalling] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Awaited<ReturnType<typeof convertAndSaveBook>>>(null)
  const detail = (cause: unknown) =>
    (cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '') ||
    t('转换书籍失败')

  useEffect(() => {
    if (!activeEngine) return
    let active = true
    setSetupFailed(false)
    void Promise.all([
      ocrSetupStatus(activeEngine),
      loadOcrDraft(book.id, activeEngine).catch(() => null),
    ])
      .then(([status, draft]) => {
        if (active)
          setSetup({ engine: activeEngine, status, hasDraft: Boolean(draft?.pages.length) })
      })
      .catch(() => {
        if (active) setSetupFailed(true)
      })
    return () => {
      active = false
    }
  }, [activeEngine, book.id, setupAttempt])

  async function installModel(engine: OcrEngine) {
    setInstalling(true)
    setError(null)
    try {
      await prepareOcr(engine, modelSource)
      const status = await ocrSetupStatus(engine)
      setSetup({ engine, status, hasDraft: currentSetup?.hasDraft ?? false })
      if (!status.runtimeReady || !status.modelsReady) setError(t('OCR 环境尚未就绪，请重试。'))
    } catch (cause) {
      setError(detail(cause))
    } finally {
      setInstalling(false)
    }
  }

  async function convert() {
    if (busy || installing) return
    if (scanning) {
      if (!provider) return
      if (needsSetup) await installModel(provider.id)
      else if (currentSetup) setReview({ target, provider })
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
        initialTarget={review.target}
        provider={review.provider}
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
      confirmLabel={t(needsSetup ? setupAction : scanning ? '识别并预览' : '选择保存位置')}
      confirmDisabled={scanning && (!provider || !currentSetup)}
      busy={busy || installing}
      busyLabel={t(installing ? '正在准备 OCR 环境…' : '转换中…')}
      error={error}
      onConfirm={() => void convert()}
      onCancel={onClose}
    >
      <label className="edit-field">
        <span>{t('目标格式')}</span>
        <FormSelect
          value={target}
          onChange={(event) => {
            setTarget(event.currentTarget.value as BookConversionFormat)
            setError(null)
          }}
          disabled={busy || installing}
        >
          {targets.map((format) => (
            <option key={format} value={format}>
              {format === 'pdf' && mode === 'ocr' ? t('重排 PDF') : conversionLabels[format]}
            </option>
          ))}
        </FormSelect>
      </label>
      {book.format === 'pdf' ? (
        <>
          <label className="edit-field">
            <span>{t('转换方式')}</span>
            <FormSelect
              value={mode}
              disabled={busy || installing}
              onChange={(event) => {
                const next = event.currentTarget.value
                if (next === 'text' && target === 'pdf') setTarget('epub')
                setMode(next)
                setError(null)
              }}
            >
              <option value="text">{t('使用原文字层')}</option>
              <option value="ocr">{t('识别图文并校对（OCR）')}</option>
            </FormSelect>
          </label>
          {scanning && provider && (
            <label className="edit-field">
              <span>{t('识别引擎')}</span>
              <FormSelect
                value={provider.id}
                disabled={busy || installing}
                onChange={(event) => {
                  setEngine(event.currentTarget.value as OcrEngine)
                  setError(null)
                }}
              >
                {providers.map(({ id, name }) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
              </FormSelect>
            </label>
          )}
          <p className="dialog-hint">
            {t(
              scanning
                ? (provider?.description ?? '请在功能目录启用一个扫描识别插件。')
                : '从 PDF 文字层重建正文，适合单栏文档。扫描页和插图会跳过。',
            )}
          </p>
          {scanning &&
            provider &&
            (setupFailed ? (
              <button
                type="button"
                className="dialog-button"
                onClick={() => setSetupAttempt((n) => n + 1)}
              >
                {t('重试')}
              </button>
            ) : !currentSetup ? (
              <p className="dialog-hint" role="status">
                {t('正在检查 OCR 环境…')}
              </p>
            ) : ready ? (
              <p className="dialog-hint" role="status">
                {t('OCR 模型已就绪')}
              </p>
            ) : (
              <>
                {!currentSetup.status.modelsReady && (
                  <label className="edit-field">
                    <span>{t('模型下载来源')}</span>
                    <FormSelect
                      value={modelSource}
                      disabled={installing}
                      onChange={(event) => {
                        setModelSource(event.currentTarget.value as OcrModelSource)
                        setError(null)
                      }}
                    >
                      <option value="modelscope">{t('魔搭社区（ModelScope）')}</option>
                      <option value="huggingface">Hugging Face</option>
                    </FormSelect>
                  </label>
                )}
                {needsSetup && (
                  <p className="dialog-hint">
                    {t('首次准备会下载所需模型，并安装缺少的运行库。识别在本机进行。')}
                    {currentSetup.status.modelBytes &&
                      !currentSetup.status.modelsReady &&
                      ` · ${new Intl.NumberFormat(formattingLocale, {
                        style: 'unit',
                        unit: 'megabyte',
                        maximumFractionDigits: 0,
                      }).format(currentSetup.status.modelBytes / 1_000_000)}`}
                  </p>
                )}
                {currentSetup.hasDraft && (
                  <button
                    type="button"
                    className="dialog-button"
                    disabled={installing}
                    onClick={() => void installModel(provider.id)}
                  >
                    {t(setupAction)}
                  </button>
                )}
              </>
            ))}
        </>
      ) : target === 'pdf' ? (
        <p className="dialog-hint">{t('导出 PDF 需要安装 Calibre。')}</p>
      ) : target === 'md' ? (
        <p className="dialog-hint">{t('导出 Markdown 需要安装 Pandoc，附件会保存到同级目录。')}</p>
      ) : null}
    </ConfirmDialog>
  )
}
