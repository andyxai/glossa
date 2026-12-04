import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../lib/i18n'
import { BoltIcon, BookmarkIcon, BookIcon, ClockIcon, ExportIcon, KnowledgeIcon } from './icons'
import { MoreIcon, PencilIcon, TrashIcon } from './library-icons'
import type { Book, BookShelfFlag } from '../lib/types'
import { conversionTargets } from '../lib/book-conversion'

export interface BookActions {
  onOpen(book: Book): void
  onKnowledge?(book: Book): void
  onCompile?(book: Book): void
  onEdit?(book: Book): void
  onConvert?(book: Book): void
  onDelete(book: Book): void
  onShelfFlag(book: Book, flag: BookShelfFlag): void
}

const MENU_WIDTH = 176

export const CardMenu = ({
  book,
  onOpen,
  onKnowledge,
  onCompile,
  onEdit,
  onConvert,
  onDelete,
  onShelfFlag,
}: { book: Book } & BookActions) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const convert = conversionTargets(book.format).length > 0 ? onConvert : undefined

  const openMenu = () => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const margin = 8
    const height =
      (4 + Number(!!onKnowledge) + Number(!!onCompile) + Number(!!onEdit) + Number(!!convert)) *
        44 +
      14
    const rtl = getComputedStyle(trigger).direction === 'rtl'
    const left = Math.min(
      Math.max(margin, rtl ? rect.left : rect.right - MENU_WIDTH),
      Math.max(margin, window.innerWidth - MENU_WIDTH - margin),
    )
    const below = rect.bottom + 6
    const top =
      below + height > window.innerHeight - margin ? Math.max(margin, rect.top - height - 6) : below
    setPosition({ top, left })
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector<HTMLButtonElement>('button[role^="menuitem"]')?.focus()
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
    window.addEventListener('scroll', onViewportChange, true)
    window.addEventListener('resize', onViewportChange)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onViewportChange, true)
      window.removeEventListener('resize', onViewportChange)
    }
  }, [open])

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]') ?? [],
    )
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(current + step + items.length) % items.length]?.focus()
  }

  const choose = (action: (book: Book) => void) => {
    setOpen(false)
    action(book)
  }

  return (
    <span className="card-menu-anchor">
      <button
        ref={triggerRef}
        type="button"
        className="card-menu-trigger"
        aria-label={t('《{title}》的操作菜单', { title: book.title })}
        aria-haspopup="menu"
        aria-expanded={open}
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
        <span className="card-menu-face">
          <MoreIcon width={16} height={16} />
        </span>
      </button>

      {open &&
        position &&
        createPortal(
          <div
            ref={menuRef}
            className="card-menu"
            role="menu"
            aria-label={t('《{title}》的操作', { title: book.title })}
            style={{ top: position.top, left: position.left }}
            onKeyDown={handleMenuKeyDown}
          >
            <button
              type="button"
              role="menuitem"
              className="card-menu-item"
              onClick={() => choose(onOpen)}
            >
              <BookIcon width={16} height={16} />
              {t('打开')}
            </button>
            {onKnowledge && (
              <button
                type="button"
                role="menuitem"
                className="card-menu-item"
                onClick={() => choose(onKnowledge)}
              >
                <KnowledgeIcon width={16} height={16} />
                {t('知识库')}
              </button>
            )}
            {onCompile && (
              <button
                type="button"
                role="menuitem"
                className="card-menu-item"
                onClick={() => choose(onCompile)}
              >
                <BoltIcon width={16} height={16} />
                {t('编译知识库')}
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                role="menuitem"
                className="card-menu-item"
                onClick={() => choose(onEdit)}
              >
                <PencilIcon width={16} height={16} />
                {t('编辑信息')}
              </button>
            )}
            {convert && (
              <button
                type="button"
                role="menuitem"
                className="card-menu-item"
                onClick={() => choose(convert)}
              >
                <ExportIcon width={16} height={16} />
                {t('转换并另存…')}
              </button>
            )}
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={book.favorite === true}
              className="card-menu-item"
              onClick={() => choose((item) => onShelfFlag(item, 'favorite'))}
            >
              <BookmarkIcon width={16} height={16} />
              {t('收藏')}
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={book.readLater === true}
              className="card-menu-item"
              onClick={() => choose((item) => onShelfFlag(item, 'readLater'))}
            >
              <ClockIcon width={16} height={16} />
              {t('待读')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="card-menu-item is-danger"
              onClick={() => choose(onDelete)}
            >
              <TrashIcon width={16} height={16} />
              {t('移到回收站')}
            </button>
          </div>,
          document.body,
        )}
    </span>
  )
}
