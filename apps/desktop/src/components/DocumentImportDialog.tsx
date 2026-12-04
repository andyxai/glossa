import { useCallback, useState } from 'react'
import type { DocumentReadingMode } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'

interface Props {
  fileNames: string[]
  busy: boolean
  onCancel(): void
  onConfirm(mode: DocumentReadingMode): void
}

const MODES: {
  value: DocumentReadingMode
  label: string
  description: string
}[] = [
  {
    value: 'native',
    label: '原样阅读（推荐）',
    description:
      '按文件原本的排版打开。Markdown 和 HTML 会保留作者的样式，Word 会尽量还原页面版式。',
  },
  {
    value: 'epub',
    label: '转成 EPUB',
    description:
      '重新分章并套用阅读器的字体与版式，可以使用全部排版设置。转换后原文件仍保留在书库。',
  },
]

export const DocumentImportDialog = ({ fileNames, busy, onCancel, onConfirm }: Props) => {
  const { t } = useI18n()
  const [mode, setMode] = useState<DocumentReadingMode>('native')

  const requestClose = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  return (
    <DialogShell open onClose={requestClose} title={t('导入文档')} width={520}>
      <p className="dialog-body">
        {t('共 {count} 个文档，选择打开方式。导入后也可以在阅读器里再转成 EPUB。', {
          count: fileNames.length,
        })}
      </p>
      <ul className="doc-import-files">
        {fileNames.map((name, index) => (
          <li key={`${name}-${index}`}>{name}</li>
        ))}
      </ul>

      <div className="doc-import-modes" role="radiogroup" aria-label={t('打开方式')}>
        {MODES.map((item) => (
          <label
            key={item.value}
            className={`doc-import-mode${mode === item.value ? ' selected' : ''}`}
          >
            <input
              type="radio"
              name="document-reading-mode"
              value={item.value}
              checked={mode === item.value}
              disabled={busy}
              onChange={() => setMode(item.value)}
            />
            <span className="doc-import-mode-text">
              <strong>{t(item.label)}</strong>
              <span>{t(item.description)}</span>
            </span>
          </label>
        ))}
      </div>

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
          disabled={busy}
          onClick={() => onConfirm(mode)}
        >
          {busy ? t('导入中…') : mode === 'native' ? t('原样导入') : t('转换并导入')}
        </button>
      </div>
    </DialogShell>
  )
}
