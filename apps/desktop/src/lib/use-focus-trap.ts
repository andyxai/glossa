import { useEffect, useRef, type RefObject } from 'react'

export const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])'

type FocusTrapOptions = {
  active?: boolean
  onEscape?: () => void
  initialFocus?: RefObject<HTMLElement | null>
}

const focusablesIn = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      element.getAttribute('aria-hidden') !== 'true' &&
      element.getClientRects().length > 0,
  )

/**
 * 让真模态弹窗的 Tab 焦点在容器内首尾回绕。
 * 焦点在容器外（例如 Portal 出去的确认框）时整体让位，避免嵌套弹窗互相抢焦点。
 */
export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  options: FocusTrapOptions = {},
): void {
  const { active = true, onEscape, initialFocus } = options
  const escapeRef = useRef(onEscape)

  useEffect(() => {
    escapeRef.current = onEscape
  }, [onEscape])

  useEffect(() => {
    if (!active) return
    const container = containerRef.current
    if (!container) return

    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const generatedTabIndex = !container.hasAttribute('tabindex')
    if (generatedTabIndex) container.tabIndex = -1

    const timer = window.setTimeout(() => {
      const preferred = initialFocus?.current
      if (preferred && container.contains(preferred)) {
        preferred.focus({ preventScroll: true })
        return
      }
      const first = focusablesIn(container)[0]
      ;(first ?? container).focus({ preventScroll: true })
    }, 0)

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      if (!container.contains(document.activeElement)) return

      if (event.key === 'Escape') {
        if (!escapeRef.current) return
        event.preventDefault()
        escapeRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const items = focusablesIn(container)
      if (items.length === 0) {
        event.preventDefault()
        container.focus({ preventScroll: true })
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const current = document.activeElement
      if (!items.includes(current as HTMLElement)) {
        // 焦点落在容器本身或不可聚焦的后代上时，先把焦点收进首尾。
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey && current === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && current === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown, true)
      if (generatedTabIndex) container.removeAttribute('tabindex')
      if (previous && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [active, containerRef, initialFocus])
}
