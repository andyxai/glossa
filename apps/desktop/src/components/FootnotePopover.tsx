import { useEffect, useRef } from 'react'
import { useI18n } from '../lib/i18n'
import { useFocusTrap } from '../lib/use-focus-trap'
import { CloseIcon } from './icons'
import './footnote-popover.css'

interface Props {
  view: HTMLElement
  onClose(): void
}

/**
 * 脚注弹层的交互外壳。脚注正文由 Reader 常驻的 .footnote-host 承载，
 * 这里只负责遮罩、关闭按钮与 Esc，避免搬动 foliate-view 导致 iframe 重载。
 */
export const FootnotePopover = ({ view, onClose }: Props) => {
  const { t } = useI18n()
  const closeRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  useFocusTrap(panelRef, { initialFocus: closeRef })

  useEffect(() => {
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()

    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      const foliate = view as HTMLElement & { close?: () => void }
      try {
        foliate.close?.()
      } catch {
        // 已关闭的脚注视图忽略
      }
      view.remove()
      restoreRef.current?.focus()
    }
  }, [view, onClose])

  return (
    <div className="footnote-layer">
      <button className="footnote-backdrop" aria-label={t('关闭脚注')} onClick={onClose} />
      <aside
        ref={panelRef}
        className="footnote-shell"
        role="dialog"
        aria-modal="true"
        aria-label={t('脚注')}
      >
        <span className="footnote-label">{t('脚注')}</span>
        <button
          ref={closeRef}
          className="footnote-close"
          onClick={onClose}
          aria-label={t('关闭脚注')}
          title={t('关闭脚注（Esc）')}
        >
          <CloseIcon />
        </button>
      </aside>
    </div>
  )
}
