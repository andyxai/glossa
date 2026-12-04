import { useEffect, useRef, useState } from 'react'
import type { OpenedBook, RelocateDetail, TocItem } from '@glossa/reader'
import { formatUiPercent } from '../../desktop/src/lib/language.ts'
import { t, type ChromeMessage } from './i18n.ts'
import {
  getBookFile,
  updateBook,
  type Bookmark,
  type LibraryBook,
  type ReadingPosition,
} from './library.ts'

interface ContentsProps {
  items: TocItem[]
  goTo: (target: string) => void
}

function Contents({ items, goTo }: ContentsProps) {
  return (
    <ul className="contents">
      {items.map((item, index) => (
        <li key={index}>
          {item.href ? (
            <button type="button" onClick={() => goTo(item.href)}>
              <bdi>{item.label || item.href}</bdi>
            </button>
          ) : (
            <bdi>{item.label}</bdi>
          )}
          {!!item.subitems?.length && <Contents items={item.subitems} goTo={goTo} />}
        </li>
      ))}
    </ul>
  )
}

const positionLabel = (position: ReadingPosition): string =>
  position.chapter ??
  (typeof position.fraction === 'number' ? formatUiPercent(position.fraction) : t('书签'))

type ReaderView = OpenedBook['view'] & { book?: { destroy?(): void | Promise<void> } }

function openExternalLink(event: Event) {
  event.preventDefault()
  const { href } = (event as CustomEvent<{ href: string }>).detail
  if (/^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
}

export function Reader({ book, onClose }: { book: LibraryBook; onClose: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const opened = useRef<OpenedBook>(null)
  const initialBook = useRef(book)
  const [ready, setReady] = useState(false)
  const [title, setTitle] = useState(book.title)
  const [position, setPosition] = useState(book.position)
  const [toc, setToc] = useState<TocItem[]>([])
  const [bookmarks, setBookmarks] = useState(book.bookmarks)
  const [panel, setPanel] = useState<'contents' | 'bookmarks'>()
  const [error, setError] = useState<ChromeMessage>()
  const [saving, setSaving] = useState(false)
  const navigationPending = useRef(false)

  useEffect(() => {
    const host = container.current!
    const record = initialBook.current
    let active = true
    let mounted: ReaderView | undefined
    let initialized = false
    let latest: ReadingPosition | undefined
    const persist = (value: ReadingPosition) => {
      void updateBook(record.id, (saved) => {
        saved.position = value
        saved.openedAt = Date.now()
      }).catch(() => {
        if (active) setError('操作失败')
      })
    }

    const relocate = (event: Event) => {
      if (!active) return
      const detail = (event as CustomEvent<RelocateDetail>).detail
      if (!detail.cfi) return
      const next = {
        location: detail.cfi,
        fraction: typeof detail.fraction === 'number' ? detail.fraction : undefined,
        chapter: detail.tocItem?.label,
      }
      if (
        next.location === latest?.location &&
        next.fraction === latest.fraction &&
        next.chapter === latest.chapter
      )
        return
      latest = next
      setPosition(next)
      if (initialized) persist(next)
    }

    const release = () => {
      if (!mounted) return
      const view = mounted
      mounted = undefined
      view.removeEventListener('relocate', relocate)
      view.removeEventListener('external-link', openExternalLink)
      try {
        if (initialized) view.close()
      } finally {
        view.remove()
        if (view.book?.destroy) void Promise.resolve(view.book.destroy()).catch(() => {})
      }
    }

    async function open() {
      const [{ openBook }, file] = await Promise.all([
        import('@glossa/reader'),
        getBookFile(record),
      ])
      if (!active) return
      const result = await openBook(file, {
        lastLocation: record.position?.location,
        pdfSpread: 'none',
        epub: { margin: 24, columns: 1 },
        mount(view) {
          mounted = view as ReaderView
          if (!active) throw new Error('Reader was closed')
          view.addEventListener('relocate', relocate)
          view.addEventListener('external-link', openExternalLink)
          host.replaceChildren(view)
        },
      })
      if (!active) {
        release()
        return
      }
      opened.current = result
      initialized = true
      if (latest) persist(latest)
      const metadataTitle = result.book?.metadata?.title
      if (typeof metadataTitle === 'string' && metadataTitle.trim()) setTitle(metadataTitle)
      setToc(result.toc)
      setReady(true)
      await updateBook(record.id, (saved) => {
        saved.openedAt = Date.now()
        if (typeof metadataTitle === 'string' && metadataTitle.trim()) saved.title = metadataTitle
      }).catch(() => {
        if (active) setError('操作失败')
      })
    }

    void open().catch(() => {
      release()
      if (active) setError('这本书打开失败了')
    })

    return () => {
      active = false
      opened.current = null
      if (initialized) release()
      else host.replaceChildren()
    }
  }, [])

  async function navigate(target: 'prev' | 'next' | { location: string }) {
    const view = opened.current?.view
    if (!view || navigationPending.current) return
    navigationPending.current = true
    setError(undefined)
    try {
      if (typeof target === 'string') await view[target]()
      else await view.goTo(target.location)
    } catch {
      setError('操作失败')
    } finally {
      navigationPending.current = false
    }
  }

  async function saveBookmark(removeId?: string) {
    if (!position || saving) return
    const current = position
    setSaving(true)
    try {
      const saved = await updateBook(book.id, (record) => {
        if (removeId) {
          record.bookmarks = record.bookmarks.filter((item) => item.id !== removeId)
        } else if (!record.bookmarks.some((item) => item.location === current.location)) {
          record.bookmarks.push({ ...current, id: crypto.randomUUID() })
        }
      })
      if (saved) setBookmarks(saved.bookmarks)
    } catch {
      setError('操作失败')
    } finally {
      setSaving(false)
    }
  }

  const jumpTo = (location: string) => {
    void navigate({ location })
    setPanel(undefined)
  }

  return (
    <main className="reader">
      <div className="reader-toolbar">
        <button type="button" onClick={onClose}>
          {t('返回书库')}
        </button>
        <h1 dir="auto">{title}</h1>
        <div className="reader-actions">
          <button
            type="button"
            disabled={!ready || !toc.length}
            aria-expanded={panel === 'contents'}
            onClick={() => setPanel(panel === 'contents' ? undefined : 'contents')}
          >
            {t('目录')}
          </button>
          <button
            type="button"
            disabled={!ready}
            aria-expanded={panel === 'bookmarks'}
            onClick={() => setPanel(panel === 'bookmarks' ? undefined : 'bookmarks')}
          >
            {t('书签')}
          </button>
        </div>
      </div>
      <div className="reading-area">
        <div className="book-page" ref={container} />
        {!ready && !error && (
          <p className="page-status" role="status">
            {t('加载中…')}
          </p>
        )}
        {error && (
          <p className="page-status" role="alert">
            {t(error)}
          </p>
        )}
        {panel && (
          <aside className="reader-panel" aria-label={t(panel === 'contents' ? '目录' : '书签')}>
            {panel === 'contents' ? (
              <Contents items={toc} goTo={jumpTo} />
            ) : (
              <>
                <button
                  type="button"
                  className="primary"
                  disabled={
                    saving ||
                    !position ||
                    bookmarks.some((item) => item.location === position.location)
                  }
                  onClick={() => void saveBookmark()}
                >
                  {t('快速添加书签')}
                </button>
                {bookmarks.length ? (
                  <ul className="bookmark-list">
                    {bookmarks.map((item: Bookmark) => (
                      <li key={item.id}>
                        <button type="button" onClick={() => jumpTo(item.location)}>
                          <bdi>{positionLabel(item)}</bdi>
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void saveBookmark(item.id)}
                        >
                          {t('删除书签')}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t('还没有书签。读到想记住的地方，点上面的按钮存一个。')}</p>
                )}
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="reader-footer">
        <button type="button" disabled={!ready} onClick={() => void navigate('prev')}>
          {t('上一页')}
        </button>
        <output>
          {typeof position?.fraction === 'number' ? formatUiPercent(position.fraction) : ''}
        </output>
        <button type="button" disabled={!ready} onClick={() => void navigate('next')}>
          {t('下一页')}
        </button>
      </footer>
    </main>
  )
}
