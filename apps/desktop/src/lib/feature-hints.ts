export const FEATURE_HINTS_KEY = 'ui.featureHints'

export function parseFeatureHints(value: string | null): boolean {
  try {
    return value === null || JSON.parse(value) !== false
  } catch {
    return true
  }
}

export function readFeatureHints(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return parseFeatureHints((storage ?? window.localStorage).getItem(FEATURE_HINTS_KEY))
  } catch {
    return true
  }
}

export function saveFeatureHints(enabled: boolean, storage?: Pick<Storage, 'setItem'>): boolean {
  try {
    const destination = storage ?? window.localStorage
    destination.setItem(FEATURE_HINTS_KEY, JSON.stringify(enabled))
    return true
  } catch {
    return false
  }
}

export function describeFeatureHint(description: string | undefined, id: string, visible: boolean) {
  if (!visible) return description
  const tokens = description?.trim().split(/\s+/) ?? []
  return tokens.includes(id) ? description : [...tokens.filter(Boolean), id].join(' ')
}

type Rect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>
type Size = Pick<DOMRectReadOnly, 'width' | 'height'>

export const HINT_GAP = 8
export const HINT_MAX_WIDTH = 280

export function featureHintPosition(anchor: Rect, hint: Size, viewport: Rect) {
  const minX = viewport.left + HINT_GAP
  const minY = viewport.top + HINT_GAP
  const maxX = Math.max(minX, viewport.right - HINT_GAP - hint.width)
  const maxY = Math.max(minY, viewport.bottom - HINT_GAP - hint.height)
  const above = anchor.top - HINT_GAP - minY
  const below = viewport.bottom - 2 * HINT_GAP - anchor.bottom
  const onTop = above >= hint.height || (below < hint.height && above >= below)
  const x = (anchor.left + anchor.right - hint.width) / 2
  const y = onTop ? anchor.top - HINT_GAP - hint.height : anchor.bottom + HINT_GAP
  return {
    left: Math.max(minX, Math.min(maxX, x)),
    top: Math.max(minY, Math.min(maxY, y)),
  }
}

export function featureHintVisible(anchor: Rect, boundary: Rect) {
  return (
    anchor.right > anchor.left &&
    anchor.bottom > anchor.top &&
    anchor.right > boundary.left &&
    anchor.left < boundary.right &&
    anchor.bottom > boundary.top &&
    anchor.top < boundary.bottom
  )
}

export interface FeatureHintTarget {
  id: string
  anchor: Element
  message: string
}

type Input = 'keyboard' | 'mouse' | 'touch' | 'pen'
type Timer = ReturnType<typeof setTimeout>

export function createFeatureHintController(initialEnabled: boolean) {
  let enabled = initialEnabled
  let visible: FeatureHintTarget | null = null
  let source: 'hover' | 'focus' | null = null
  let hovered: FeatureHintTarget | null = null
  let focused: FeatureHintTarget | null = null
  let blockedHover: string | undefined
  let blockedFocus: string | undefined
  let showTimer: Timer | undefined
  let hideTimer: Timer | undefined
  let input: Input | null = null
  const listeners = new Set<() => void>()

  const notify = () => listeners.forEach((listener) => listener())
  const cancelShow = () => {
    clearTimeout(showTimer)
    showTimer = undefined
  }
  const cancelHide = () => {
    clearTimeout(hideTimer)
    hideTimer = undefined
  }
  const show = (target: FeatureHintTarget, nextSource: 'hover' | 'focus') => {
    cancelShow()
    cancelHide()
    source = nextSource
    visible = target
    notify()
  }
  const hide = () => {
    cancelShow()
    cancelHide()
    source = null
    if (!visible) return
    visible = null
    notify()
  }
  const dismiss = () => {
    blockedHover = hovered?.id
    blockedFocus = focused?.id
    hide()
  }
  const scheduleHide = () => {
    cancelHide()
    hideTimer = setTimeout(() => {
      hideTimer = undefined
      // A different target can finish its hover delay after this tooltip closes.
      if (visible) {
        visible = null
        source = null
        notify()
      }
    }, 100)
  }
  const reset = () => {
    input = null
    hovered = null
    focused = null
    blockedHover = undefined
    blockedFocus = undefined
    hide()
  }
  const setEnabled = (next: boolean) => {
    if (enabled === next) return
    enabled = next
    if (!next) reset()
    notify()
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getVisible: () => visible,
    getEnabled: () => enabled,
    setEnabled,
    saveEnabled(next: boolean, persist = saveFeatureHints) {
      if (!persist(next)) return false
      setEnabled(next)
      return true
    },
    setInput(next: Input) {
      input = next
      if (next === 'touch' || next === 'pen') dismiss()
    },
    enter(target: FeatureHintTarget, pointerType: string) {
      if (!enabled || pointerType !== 'mouse' || hovered?.id === target.id) return
      hovered = target
      if (blockedHover === target.id) return
      if (visible?.id === target.id) {
        cancelHide()
        return
      }
      cancelShow()
      showTimer = setTimeout(() => {
        if (hovered === target) show(target, 'hover')
      }, 500)
    },
    leave(id: string) {
      if (hovered?.id === id) {
        hovered = null
        cancelShow()
      }
      if (blockedHover === id) blockedHover = undefined
      if (visible?.id === id && source === 'hover') scheduleHide()
    },
    enterTooltip(pointerType: string) {
      if (pointerType === 'mouse') cancelHide()
    },
    leaveTooltip(pointerType: string) {
      if (pointerType === 'mouse' && source === 'hover' && hovered?.id !== visible?.id) {
        scheduleHide()
      }
    },
    focus(target: FeatureHintTarget) {
      if (!enabled || input !== 'keyboard' || blockedFocus === target.id) return
      focused = target
      show(target, 'focus')
    },
    blur(id: string) {
      if (focused?.id === id) focused = null
      if (blockedFocus === id) blockedFocus = undefined
      if (visible?.id === id) dismiss()
    },
    click(id: string) {
      if (visible?.id === id || hovered?.id === id || focused?.id === id) dismiss()
    },
    detach(id: string) {
      if (hovered?.id === id) {
        hovered = null
        cancelShow()
      }
      if (focused?.id === id) focused = null
      if (blockedHover === id) blockedHover = undefined
      if (blockedFocus === id) blockedFocus = undefined
      if (visible?.id === id) hide()
    },
    escape(event: Pick<KeyboardEvent, 'preventDefault' | 'stopImmediatePropagation'>) {
      const wasVisible = visible !== null
      dismiss()
      if (wasVisible) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    dismiss,
    reset,
  }
}
