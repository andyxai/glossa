import { FeatureHint } from './FeatureHint'
import { useCallback, type ReactNode } from 'react'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'

interface Props {
  open: boolean
  title: string
  description: ReactNode
  children?: ReactNode
  confirmLabel?: string
  confirmHint?: string
  confirmDisabled?: boolean
  cancelLabel?: string
  busy?: boolean
  busyLabel?: string
  error?: string | null
  tone?: 'danger' | 'default'
  panelClassName?: string
  onCancel(): void
  onConfirm(): void
}

export const ConfirmDialog = ({
  open,
  title,
  description,
  children,
  confirmLabel,
  confirmHint,
  confirmDisabled = false,
  cancelLabel,
  busy = false,
  busyLabel,
  error = null,
  tone = 'default',
  panelClassName,
  onCancel,
  onConfirm,
}: Props) => {
  const { t } = useI18n()
  const confirmText = confirmLabel ?? t('确定')
  const cancelText = cancelLabel ?? t('取消')
  const busyText = busyLabel ?? t('处理中…')

  // 处理中禁止一切关闭路径（Esc/遮罩/头部关闭），与迁移前行为一致。
  const requestClose = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  return (
    <DialogShell open={open} onClose={requestClose} title={title} panelClassName={panelClassName}>
      <div className="dialog-body">{description}</div>
      {children}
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
          {cancelText}
        </button>
        <FeatureHint
          as="button"
          message={confirmHint}
          type="button"
          className={`dialog-button ${tone === 'danger' ? 'danger' : 'primary'}`}
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
        >
          {busy ? busyText : confirmText}
        </FeatureHint>
      </div>
    </DialogShell>
  )
}
