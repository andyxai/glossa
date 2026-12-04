import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type FocusEvent,
  type JSX,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import {
  createFeatureHintController,
  describeFeatureHint,
  featureHintPosition,
  featureHintVisible,
  FEATURE_HINTS_KEY,
  HINT_GAP,
  HINT_MAX_WIDTH,
  parseFeatureHints,
  readFeatureHints,
} from '../lib/feature-hints'
import { useI18n } from '../lib/i18n'
import { InfoIcon } from './icons'
import './feature-hint.css'

type Controller = ReturnType<typeof createFeatureHintController>
const FeatureHintsContext = createContext<{
  controller: Controller
  keyboardSeen: boolean
} | null>(null)
const emptySubscribe = () => () => undefined
const disabled = () => false

export function FeatureHintsProvider({ children }: { children: ReactNode }) {
  const [controller] = useState(() => createFeatureHintController(readFeatureHints()))
  const [keyboardSeen, setKeyboardSeen] = useState(false)

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      controller.setInput('keyboard')
      if (event.key === 'Escape') controller.escape(event)
      setKeyboardSeen(true)
    }
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.pointerType === 'pen' || event.pointerType === 'touch') {
        controller.setInput(event.pointerType)
      } else {
        controller.setInput('mouse')
      }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== FEATURE_HINTS_KEY && event.key !== null) return
      try {
        if (event.storageArea && event.storageArea !== window.localStorage) return
      } catch {
        return
      }
      controller.setEnabled(parseFeatureHints(event.newValue))
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', controller.reset)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', controller.reset)
      window.removeEventListener('storage', onStorage)
    }
  }, [controller])

  useLayoutEffect(() => controller.reset, [controller])

  return (
    <FeatureHintsContext.Provider value={{ controller, keyboardSeen }}>
      {children}
      <ActiveFeatureHint controller={controller} />
    </FeatureHintsContext.Provider>
  )
}

export function useFeatureHints() {
  const context = useContext(FeatureHintsContext)
  const controller = context?.controller
  const enabled = useSyncExternalStore(
    controller?.subscribe ?? emptySubscribe,
    controller?.getEnabled ?? disabled,
    controller?.getEnabled ?? disabled,
  )
  return { enabled, keyboardSeen: context?.keyboardSeen, saveEnabled: controller?.saveEnabled }
}

type ElementRect = ReturnType<Element['getBoundingClientRect']>

function anchorIsVisible(anchor: Element, rect: ElementRect, viewport: ElementRect) {
  if (!anchor.isConnected || !featureHintVisible(rect, viewport)) return false
  const { visibility } = getComputedStyle(anchor)
  if (visibility === 'hidden' || visibility === 'collapse') return false
  let { left, top, right, bottom } = viewport
  for (let parent = anchor.parentElement; parent; parent = parent.parentElement) {
    if (parent === document.body || parent === document.documentElement) break
    const { overflowX, overflowY } = getComputedStyle(parent)
    const clipsX = /^(auto|scroll|hidden|clip|overlay)$/.test(overflowX)
    const clipsY = /^(auto|scroll|hidden|clip|overlay)$/.test(overflowY)
    if (!clipsX && !clipsY) continue
    const bounds = parent.getBoundingClientRect()
    if (clipsX) {
      left = Math.max(left, bounds.left)
      right = Math.min(right, bounds.right)
    }
    if (clipsY) {
      top = Math.max(top, bounds.top)
      bottom = Math.min(bottom, bounds.bottom)
    }
    if (right <= left || bottom <= top || !featureHintVisible(rect, { left, top, right, bottom })) {
      return false
    }
  }
  return true
}

function ActiveFeatureHint({ controller }: { controller: Controller }) {
  const active = useSyncExternalStore(
    controller.subscribe,
    controller.getVisible,
    controller.getVisible,
  )
  const tooltip = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = tooltip.current
    if (!active || !element) return
    const { anchor } = active
    const viewport = window.visualViewport
    let frame: number | undefined
    const position = () => {
      frame = undefined
      const bounds = new DOMRect(
        viewport?.offsetLeft ?? 0,
        viewport?.offsetTop ?? 0,
        viewport?.width ?? document.documentElement.clientWidth,
        viewport?.height ?? document.documentElement.clientHeight,
      )
      const rect = anchor.getBoundingClientRect()
      if (!anchorIsVisible(anchor, rect, bounds)) {
        controller.dismiss()
        return
      }
      element.style.maxWidth = `${Math.max(0, Math.min(HINT_MAX_WIDTH, bounds.width - 2 * HINT_GAP))}px`
      element.style.maxHeight = `${Math.max(0, bounds.height - 2 * HINT_GAP)}px`
      const { left, top } = featureHintPosition(rect, element.getBoundingClientRect(), bounds)
      element.style.left = `${left}px`
      element.style.top = `${top}px`
    }
    const schedulePosition = () => {
      frame ??= requestAnimationFrame(position)
    }
    position()
    window.addEventListener('resize', schedulePosition)
    window.addEventListener('scroll', schedulePosition, true)
    viewport?.addEventListener('resize', schedulePosition)
    viewport?.addEventListener('scroll', schedulePosition)
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(schedulePosition) : null
    observer?.observe(anchor)
    observer?.observe(element)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedulePosition)
      window.removeEventListener('scroll', schedulePosition, true)
      viewport?.removeEventListener('resize', schedulePosition)
      viewport?.removeEventListener('scroll', schedulePosition)
      observer?.disconnect()
    }
  }, [active, controller])

  if (!active) return null
  return createPortal(
    <div
      key={active.id}
      id={active.id}
      ref={tooltip}
      className="feature-hint-tooltip"
      role="tooltip"
      onPointerEnter={(event) => controller.enterTooltip(event.pointerType)}
      onPointerLeave={(event) => controller.leaveTooltip(event.pointerType)}
    >
      {active.message}
    </div>,
    document.body,
  )
}

interface HintHandlers<E extends Element> {
  ref?: Ref<E>
  'aria-describedby'?: string
  onPointerEnter?: (event: PointerEvent<E>) => void
  onPointerLeave?: (event: PointerEvent<E>) => void
  onFocus?: (event: FocusEvent<E>) => void
  onBlur?: (event: FocusEvent<E>) => void
  onClick?: (event: MouseEvent<E>) => void
}

export function useFeatureHint<E extends Element>(
  message: string | undefined,
  handlers: HintHandlers<E> = {},
  trigger?: 'mouse' | 'focus',
) {
  const id = useId()
  const controller = useContext(FeatureHintsContext)?.controller
  const visible = useSyncExternalStore(
    controller?.subscribe ?? emptySubscribe,
    () => controller?.getVisible()?.id === id,
    disabled,
  )
  const existingRef = handlers.ref
  const attach = useCallback(
    (node: E | null) => {
      if (!node) controller?.detach(id)
      if (typeof existingRef === 'function') {
        const cleanup = existingRef(node)
        if (cleanup) {
          return () => {
            controller?.detach(id)
            cleanup()
          }
        }
      } else if (existingRef) {
        existingRef.current = node
      }
    },
    [controller, existingRef, id],
  )
  return {
    ref: attach,
    'aria-describedby': describeFeatureHint(handlers['aria-describedby'], id, visible),
    onPointerEnter(event: PointerEvent<E>) {
      if (message && trigger !== 'focus') {
        controller?.enter({ id, anchor: event.currentTarget, message }, event.pointerType)
      }
      handlers.onPointerEnter?.(event)
    },
    onPointerLeave(event: PointerEvent<E>) {
      if (event.pointerType === 'mouse') controller?.leave(id)
      handlers.onPointerLeave?.(event)
    },
    onFocus(event: FocusEvent<E>) {
      if (message && trigger !== 'mouse' && event.target === event.currentTarget) {
        controller?.focus({ id, anchor: event.currentTarget, message })
      }
      handlers.onFocus?.(event)
    },
    onBlur(event: FocusEvent<E>) {
      if (event.target === event.currentTarget) controller?.blur(id)
      handlers.onBlur?.(event)
    },
    onClick(event: MouseEvent<E>) {
      controller?.click(id)
      handlers.onClick?.(event)
    },
  }
}

type Intrinsic = keyof JSX.IntrinsicElements
type NativeElement<T extends Intrinsic> = T extends keyof HTMLElementTagNameMap
  ? HTMLElementTagNameMap[T]
  : T extends keyof SVGElementTagNameMap
    ? SVGElementTagNameMap[T]
    : Element

export function FeatureHint<T extends Intrinsic>({
  as,
  message,
  trigger,
  ...props
}: ComponentPropsWithRef<T> & {
  as: T
  message: string | undefined
  trigger?: 'mouse' | 'focus'
}) {
  const binding = useFeatureHint<NativeElement<T>>(
    message,
    props as HintHandlers<NativeElement<T>>,
    trigger,
  )
  return createElement(as, { ...props, ...binding })
}

export function FeatureHintInfo({ feature, message }: { feature: string; message: string }) {
  const { t } = useI18n()
  const { enabled, keyboardSeen } = useFeatureHints()
  if (!enabled) return null
  return (
    <FeatureHint
      as="button"
      message={message}
      type="button"
      className="feature-hint-info"
      aria-label={t('关于{feature}', { feature })}
      data-keyboard={keyboardSeen || undefined}
    >
      <InfoIcon width={14} height={14} aria-hidden="true" />
    </FeatureHint>
  )
}

export function FeatureHintLine({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  const { enabled } = useFeatureHints()
  if (!enabled) return null
  return <p className={['feature-hint-line', className].filter(Boolean).join(' ')}>{children}</p>
}
