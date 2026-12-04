import { useEffect, useState } from 'react'
import { listLicenses, type LicenseEntry } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'
import './licenses.css'

interface Props {
  onClose(): void
}

export const LicensesDialog = ({ onClose }: Props) => {
  const { t } = useI18n()
  const [entries, setEntries] = useState<LicenseEntry[]>([])
  const [selected, setSelected] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    listLicenses()
      .then((next) => {
        if (cancelled) return
        setEntries(next)
        setLoading(false)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setError(cause instanceof Error ? cause.message : String(cause))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const current = entries[selected]

  return (
    <DialogShell open onClose={onClose} title={t('开源许可')} width="min(920px, 100%)">
      {loading ? (
        <p className="licenses-state">{t('正在读取许可文本…')}</p>
      ) : error ? (
        <p className="licenses-state" role="alert">
          {t('读取许可文本失败：{error}', { error })}
        </p>
      ) : entries.length === 0 ? (
        <p className="licenses-state">{t('没有找到随包许可文本。')}</p>
      ) : (
        <div className="licenses-body">
          <nav className="licenses-list" aria-label={t('许可条目')}>
            {entries.map((entry, index) => (
              <button
                key={entry.title}
                type="button"
                className="licenses-item"
                aria-pressed={index === selected}
                onClick={() => setSelected(index)}
              >
                {entry.title}
              </button>
            ))}
          </nav>
          <pre className="licenses-text" aria-live="polite">
            {current?.body ?? ''}
          </pre>
        </div>
      )}
    </DialogShell>
  )
}
