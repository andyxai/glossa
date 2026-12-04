import { useState } from 'react'
import type { ExternalImportReport } from '../lib/types'
import { CloseIcon, ImportIcon } from './icons'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'
import './external-import.css'

interface Props {
  report: ExternalImportReport
  onResolve(id: string, action: 'dismiss' | 'import'): Promise<void>
  onClose(): void
}

type CountKey = 'imported' | 'rematched' | 'unresolved' | 'conflicts' | 'skipped' | 'missingBooks'

const COUNTS: { key: CountKey; label: string; hint: string }[] = [
  { key: 'imported', label: '导入', hint: '写入书库的新标注' },
  { key: 'rematched', label: '重匹配', hint: '按原文定位到章节' },
  { key: 'unresolved', label: '未定位', hint: '原文不在章节中' },
  { key: 'conflicts', label: '冲突', hint: '默认保留本地' },
  { key: 'skipped', label: '重复跳过', hint: '已导入过' },
  { key: 'missingBooks', label: '缺少书籍', hint: '本地没有这本书' },
]

export const ExternalImportDialog = ({ report, onResolve, onClose }: Props) => {
  const { t } = useI18n()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const resolve = async (id: string, action: 'dismiss' | 'import') => {
    if (busyId) return
    setBusyId(id)
    setError(null)
    try {
      await onResolve(id, action)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('处理冲突失败'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <DialogShell open onClose={onClose} labelledBy="external-import-title" width="min(680px, 100%)">
      <header className="external-import-head">
        <div>
          <h2 id="external-import-title">{t('导入完成')}</h2>
          <p>{t('来自 Readwise、foliate 或微信读书的标注已按原文重新定位。')}</p>
        </div>
        <button
          type="button"
          className="external-import-close"
          aria-label={t('关闭导入报告')}
          data-autofocus
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>

      <div className="external-import-counts" role="list">
        {COUNTS.map((count) => (
          <div key={count.key} className="external-import-count" role="listitem">
            <span className="external-import-value">{report[count.key]}</span>
            <span className="external-import-label">{t(count.label)}</span>
            <span className="external-import-hint">{t(count.hint)}</span>
          </div>
        ))}
      </div>

      {error && (
        <p className="external-import-error" role="alert">
          {error}
        </p>
      )}

      {report.conflictsDetail.length > 0 ? (
        <div className="external-import-conflicts">
          <div className="external-import-conflicts-head">
            <h3>{t('位置冲突')}</h3>
            <p>
              {t(
                '默认保留本地标注；也可以改用导入版本。关闭后再次导入同一文件可重新查看未处理的冲突。',
              )}
            </p>
          </div>
          <ul>
            {report.conflictsDetail.map((conflict) => (
              <li key={conflict.id} className="external-import-conflict">
                <div className="external-import-conflict-meta">
                  <span>{conflict.bookTitle}</span>
                  {conflict.chapter && <span>· {conflict.chapter}</span>}
                </div>
                <p className="external-import-quote">{conflict.quote}</p>
                <p className="external-import-local">
                  {t('本地已有：{quote}', { quote: conflict.localQuote })}
                </p>
                <div className="external-import-actions">
                  <button
                    type="button"
                    className="external-import-btn"
                    disabled={busyId === conflict.id}
                    onClick={() => void resolve(conflict.id, 'dismiss')}
                  >
                    {t('保留本地')}
                  </button>
                  <button
                    type="button"
                    className="external-import-btn primary"
                    disabled={busyId === conflict.id}
                    onClick={() => void resolve(conflict.id, 'import')}
                  >
                    <ImportIcon width={14} height={14} />
                    {t('用导入版本')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="external-import-empty">{t('没有位置冲突。')}</p>
      )}

      {report.unresolvedDetail.length > 0 && (
        <div className="external-import-conflicts external-import-unresolved">
          <div className="external-import-conflicts-head">
            <h3>{t('未定位条目')}</h3>
            <p>{t('原始数据已保留；补全书库或章节后可重新导入。')}</p>
          </div>
          <ul>
            {report.unresolvedDetail.slice(0, 20).map((item) => (
              <li key={item.id} className="external-import-conflict">
                <div className="external-import-conflict-meta">
                  <span>{item.bookTitle}</span>
                  {item.chapter && <span>· {item.chapter}</span>}
                  <span className="external-import-reason">
                    {item.reason === 'missing_book' ? t('缺少书籍') : t('原文不在章节中')}
                  </span>
                </div>
                <p className="external-import-quote">{item.quote}</p>
              </li>
            ))}
          </ul>
          {report.unresolvedDetail.length > 20 && (
            <p className="external-import-more">
              {t('另有 {count} 条未列出。', { count: report.unresolvedDetail.length - 20 })}
            </p>
          )}
        </div>
      )}

      <footer className="external-import-foot">
        <p>
          {t('冲突条目在本次处理前不会写入标注表；未定位条目保留原始数据，可在补全章节后重导。')}
        </p>
        <button type="button" className="external-import-btn primary" onClick={onClose}>
          {t('完成')}
        </button>
      </footer>
    </DialogShell>
  )
}
