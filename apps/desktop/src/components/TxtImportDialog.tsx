import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  TXT_ENCODING_LABELS,
  TXT_SPLIT_LABELS,
  previewTxt,
  type TxtEncoding,
  type TxtSplitRule,
} from '@glossa/reader'
import { readFilePrefix } from '../lib/api'
import { TXT_IMPORT_DEFAULT, type TxtImportSettings } from '../lib/settings'
import { translate, txtChapterLabels, useI18n } from '../lib/i18n'
import { DialogShell } from './ui'

interface Props {
  path: string
  fileName: string
  busy: boolean
  error: string | null
  onCancel(): void
  onConfirm(settings: TxtImportSettings): void
}

const ENCODINGS = Object.keys(TXT_ENCODING_LABELS) as TxtEncoding[]
const SPLIT_RULES = Object.keys(TXT_SPLIT_LABELS) as TxtSplitRule[]

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('无法读取这个文本文件')
}

export const TxtImportDialog = ({ path, fileName, busy, error, onCancel, onConfirm }: Props) => {
  const { t, locale, formattingLocale } = useI18n()
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [encoding, setEncoding] = useState<TxtEncoding>(TXT_IMPORT_DEFAULT.encoding)
  const [splitRule, setSplitRule] = useState<TxtSplitRule>(TXT_IMPORT_DEFAULT.splitRule)

  useEffect(() => {
    let active = true
    setBuffer(null)
    setLoadError(null)
    setEncoding(TXT_IMPORT_DEFAULT.encoding)
    setSplitRule(TXT_IMPORT_DEFAULT.splitRule)
    readFilePrefix(path, 64 * 1024)
      .then((value) => {
        if (active) setBuffer(value)
      })
      .catch((cause) => {
        if (active) setLoadError(messageOf(cause))
      })
    return () => {
      active = false
    }
  }, [path])

  const requestClose = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  const preview = useMemo(() => {
    if (!buffer) return null
    try {
      return {
        value: previewTxt(buffer, {
          encoding,
          splitRule,
          chapterLabels: txtChapterLabels(),
        }),
        error: null,
      }
    } catch (cause) {
      return { value: null, error: messageOf(cause) }
    }
  }, [buffer, encoding, splitRule, locale, formattingLocale])

  return (
    <DialogShell open onClose={requestClose} title={t('导入 TXT')} width={520}>
      <p className="dialog-body">
        {t('《{name}》—— 先确认编码与分章方式，再保存到书库。', { name: fileName })}
      </p>

      <div className="txt-import-fields">
        <label className="txt-import-field">
          <span>{t('文本编码')}</span>
          <select
            value={encoding}
            disabled={busy}
            onChange={(event) => setEncoding(event.target.value as TxtEncoding)}
          >
            {ENCODINGS.map((value) => (
              <option key={value} value={value}>
                {t(TXT_ENCODING_LABELS[value])}
                {value === 'auto' && preview?.value
                  ? t('（检测为 {name}）', {
                      name: t(TXT_ENCODING_LABELS[preview.value.detected]),
                    })
                  : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="txt-import-field">
          <span>{t('分章方式')}</span>
          <select
            value={splitRule}
            disabled={busy}
            onChange={(event) => setSplitRule(event.target.value as TxtSplitRule)}
          >
            {SPLIT_RULES.map((value) => (
              <option key={value} value={value}>
                {t(TXT_SPLIT_LABELS[value])}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!buffer && !loadError && (
        <div className="txt-import-state">
          <div className="spinner" />
          <p>{t('正在读取文件开头…')}</p>
        </div>
      )}
      {loadError && (
        <div className="dialog-error" role="alert">
          {loadError}
        </div>
      )}
      {preview?.error && (
        <div className="dialog-error" role="alert">
          {preview.error}
        </div>
      )}
      {preview?.value && (
        <>
          <div className="txt-import-chapters">
            <span className="txt-import-label">
              {t('章节预览')}
              {preview.value.chapters.length > 0
                ? t(' · {count} 个标题', { count: preview.value.chapters.length })
                : t(' · 未识别到标题')}
            </span>
            {preview.value.chapters.length > 0 && (
              <ol>
                {preview.value.chapters.slice(0, 12).map((chapter, index) => (
                  <li key={`${chapter}-${index}`}>{chapter}</li>
                ))}
              </ol>
            )}
          </div>
          <div className="txt-import-sample">
            <span className="txt-import-label">
              {t('正文预览')}
              {preview.value.truncated ? t('（只显示开头部分）') : ''}
            </span>
            <pre>{preview.value.sample || t('（空）')}</pre>
          </div>
        </>
      )}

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
          onClick={onCancel}
          disabled={busy}
        >
          {t('跳过')}
        </button>
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy || !buffer || Boolean(preview?.error)}
          onClick={() => onConfirm({ encoding, splitRule })}
        >
          {busy ? t('导入中…') : t('导入')}
        </button>
      </div>
    </DialogShell>
  )
}
