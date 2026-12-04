import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAndroidBack } from '../../hooks/use-android-back'
import { useI18n } from '../../lib/i18n'
import { dialogPanelWidth, FOCUSABLE_SELECTOR, wrapFocusIndex } from './dialog.ts'
import { PanelHeader } from './PanelHeader'
import './ui.css'

export interface DialogShellProps {
  open: boolean
  onClose(): void
  /** 内置标题：渲染统一 PanelHeader（含关闭按钮），children 包在带内边距的 body 里。 */
  title?: ReactNode
  /** 外部标题 id：children 自带头部（如自绘 PanelHeader）时，用它做 aria-labelledby。 */
  labelledBy?: string
  children: ReactNode
  /** 数字按 px 解释并夹在视口内；字符串原样透传；缺省 440px。 */
  width?: number | string
  panelClassName?: string
}

/**
 * 统一弹窗壳：portal 到 body、统一遮罩、Esc 关闭、Tab 焦点圈定、关闭后焦点归还触发元素。
 * 行为对齐 ConfirmDialog（遮罩按钮/Tab 循环）与 HeaderMenu（Esc 归还焦点、捕获阶段拦截）。
 * 多层 DialogShell 叠加时只有最上层响应 Esc/Tab。
 */
export const DialogShell = ({
  open,
  onClose,
  title,
  labelledBy,
  children,
  width,
  panelClassName,
}: DialogShellProps) => {
  const { t } = useI18n()
  const titleId = useId()
  const layerRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const isTopLayer = () => {
    const layers = document.querySelectorAll('.ui-dialog-layer')
    return layers[layers.length - 1] === layerRef.current
  }

  useAndroidBack('dialog', () => {
    if (!open || !isTopLayer()) return false
    onCloseRef.current()
    return true
  })

  useEffect(() => {
    if (!open) return
    const restoreTarget =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    const timer = window.setTimeout(() => {
      const panel = panelRef.current
      if (!panel) return
      const preferred = panel.querySelector<HTMLElement>('[data-autofocus]')
      ;(preferred ?? panel).focus()
    }, 0)

    // 正文 iframe 会把 Esc 直接转发给 window。
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !isTopLayer()) return
      event.preventDefault()
      event.stopImmediatePropagation()
      onCloseRef.current()
    }

    const onTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !isTopLayer()) return
      const panel = panelRef.current
      if (!panel) return
      const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (element) => element.getClientRects().length > 0,
      )
      const target = wrapFocusIndex(
        focusables.length,
        focusables.indexOf(document.activeElement as HTMLElement),
        event.shiftKey,
      )
      if (target === null) return
      event.preventDefault()
      focusables[target].focus()
    }

    window.addEventListener('keydown', onEscape, true)
    document.addEventListener('keydown', onTab, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onEscape, true)
      document.removeEventListener('keydown', onTab, true)
      if (restoreTarget?.isConnected) restoreTarget.focus()
    }
  }, [open])

  if (!open) return null

  const headingId = labelledBy ?? (title != null ? titleId : undefined)

  return createPortal(
    <div ref={layerRef} className="ui-dialog-layer">
      <button
        type="button"
        className="ui-dialog-backdrop"
        aria-label={t('关闭对话框')}
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        className={panelClassName ? `ui-dialog-panel ${panelClassName}` : 'ui-dialog-panel'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        style={{ width: dialogPanelWidth(width) }}
      >
        {title != null ? (
          <>
            <PanelHeader title={<span id={titleId}>{title}</span>} onClose={onClose} />
            <div className="ui-dialog-body">{children}</div>
          </>
        ) : (
          children
        )}
      </div>
    </div>,
    document.body,
  )
}
