import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { MoreIcon } from './library-icons'

export interface HeaderMenuItem {
  label: string
  icon: ReactNode
  onSelect(): void
  disabled?: boolean
}

interface Props {
  label: string
  items: HeaderMenuItem[]
}

const MENU_WIDTH = 208
const ITEM_HEIGHT = 40

export const HeaderMenu = ({ label, items }: Props) => {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(
    null,
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuHeight = items.length * ITEM_HEIGHT + 12

  const openMenu = () => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const margin = 8
    const rtl = getComputedStyle(trigger).direction === 'rtl'
    const left = Math.min(
      Math.max(margin, rtl ? rect.left : rect.right - MENU_WIDTH),
      Math.max(margin, window.innerWidth - MENU_WIDTH - margin),
    )
    const below = rect.bottom + 6
    const availableBelow = window.innerHeight - below - margin
    const availableAbove = rect.top - 6 - margin
    const placeAbove = menuHeight > availableBelow && availableAbove > availableBelow
    const top = placeAbove ? Math.max(margin, rect.top - menuHeight - 6) : below
    setPosition({ top, left, maxHeight: placeAbove ? availableAbove : availableBelow })
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      close()
    }
    const onViewportChange = () => close()
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) close()
    }
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [open])

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
        [],
    )
    if (buttons.length === 0) return
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(current + step + buttons.length) % buttons.length]?.focus()
  }

  return (
    <span className="header-menu-anchor">
      <button
        ref={triggerRef}
        type="button"
        className="icon-button header-menu-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        onClick={() => {
          if (open) setOpen(false)
          else openMenu()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown') return
          event.preventDefault()
          openMenu()
        }}
      >
        <MoreIcon />
      </button>

      {open &&
        position &&
        createPortal(
          <div
            ref={menuRef}
            className="header-menu"
            role="menu"
            aria-label={label}
            style={position}
            onKeyDown={handleMenuKeyDown}
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className="header-menu-item"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.onSelect()
                }}
              >
                {item.icon}
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </span>
  )
}
