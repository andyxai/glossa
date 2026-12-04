import { useCallback, useEffect, useMemo, useState } from 'react'
import { isDesktopShell } from '../lib/api'
import { currentFormattingLocale } from '../lib/language'
import {
  exportAnnotations,
  getExportStats,
  listExportTargets,
  revealExportFile,
  type ExportOutcome,
  type ExportStats,
} from '../lib/export'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'
import './export-dialog.css'

interface Props {
  bookId: string | null
  title: string
  initialTargetId?: string
  onClose(): void
}

const formatRange = (stats: ExportStats): string | null => {
  if (stats.from === null || stats.to === null) return null
  const locale = currentFormattingLocale()
  return `${new Date(stats.from).toLocaleDateString(locale)} – ${new Date(stats.to).toLocaleDateString(locale)}`
}

export const ExportDialog = ({ bookId, title, initialTargetId, onClose }: Props) => {
  const { t } = useI18n()
  const targets = useMemo(() => listExportTargets(), [])
  const [stats, setStats] = useState<ExportStats | null>(null)
  const [statsError, setStatsError] = useState<string | null>(null)
  const [targetId, setTargetId] = useState(() => initialTargetId ?? targets[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ExportOutcome | null>(null)

  const requestClose = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])

  useEffect(() => {
    let cancelled = false
    getExportStats(bookId)
      .then((value) => {
        if (!cancelled) setStats(value)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setStatsError(cause instanceof Error ? cause.message.trim() : t('统计导出内容失败'))
      })
    return () => {
      cancelled = true
    }
  }, [bookId, t])

  const handleExport = async () => {
    if (busy || !targetId) return
    setBusy(true)
    setError(null)
    try {
      const outcome = await exportAnnotations(bookId, targetId, title)
      if (outcome) setResult(outcome)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.trim() : ''
      setError(detail || t('导出标注失败'))
    } finally {
      setBusy(false)
    }
  }

  const range = stats ? formatRange(stats) : null

  return (
    <DialogShell
      open
      onClose={requestClose}
      title={bookId ? t('导出标注') : t('导出全库标注')}
      width={500}
    >
      <div className="export-dialog">
        {result ? (
          <>
            <div className="dialog-body export-dialog-result">
              <p>
                {result.skipped > 0
                  ? t('已导出 {count} 条标注，{skipped} 条缺少书名已跳过', {
                      count: result.count,
                      skipped: result.skipped,
                    })
                  : t('已导出 {count} 条标注', { count: result.count })}
              </p>
              <p className="export-dialog-path" title={result.path}>
                {result.path}
              </p>
            </div>
            <div className="dialog-actions">
              {isDesktopShell() && (
                <button
                  type="button"
                  className="dialog-button"
                  data-autofocus
                  onClick={() => void revealExportFile(result.path)}
                >
                  {t('打开所在文件夹')}
                </button>
              )}
              <button type="button" className="dialog-button primary" onClick={onClose}>
                {t('完成')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="dialog-body">
              {statsError ? (
                <p className="export-dialog-error" role="alert">
                  {statsError}
                </p>
              ) : stats ? (
                <>
                  <p>
                    {t('{books} 本书 · {annotations} 条标注 · {withNotes} 条含笔记', {
                      books: stats.books,
                      annotations: stats.annotations,
                      withNotes: stats.withNotes,
                    })}
                  </p>
                  <p>{range ? t('时间范围：{range}', { range }) : t('时间范围：暂无标注')}</p>
                  {stats.annotations === 0 && (
                    <p className="export-dialog-hint">
                      {t('当前没有可导出的标注，将生成空文件。')}
                    </p>
                  )}
                </>
              ) : (
                <p>{t('正在统计…')}</p>
              )}
              <p className="export-dialog-warning">{t('导出文件包含笔记原文，请妥善保管。')}</p>
            </div>

            <fieldset className="export-dialog-formats" disabled={busy}>
              <legend>{t('导出格式')}</legend>
              {targets.map((target) => (
                <label key={target.id} className="export-dialog-format">
                  <input
                    type="radio"
                    name="export-format"
                    value={target.id}
                    checked={targetId === target.id}
                    onChange={() => setTargetId(target.id)}
                    disabled={busy}
                  />
                  <span className="export-dialog-format-name">{t(target.label)}</span>
                  <span className="export-dialog-extension">.{target.extension}</span>
                </label>
              ))}
            </fieldset>

            {error && (
              <div className="dialog-error" role="alert">
                {error}
              </div>
            )}
            <div className="dialog-actions">
              <button
                type="button"
                className="dialog-button"
                data-autofocus
                onClick={onClose}
                disabled={busy}
              >
                {t('取消')}
              </button>
              <button
                type="button"
                className="dialog-button primary"
                onClick={() => void handleExport()}
                disabled={busy || !targetId}
              >
                {busy ? t('导出中…') : t('开始导出')}
              </button>
            </div>
          </>
        )}
      </div>
    </DialogShell>
  )
}
