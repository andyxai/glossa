import { useCallback, useEffect, useRef, useState } from 'react'
import { addBookmark, deleteBookmark, listBookmarks, renameBookmark } from '../lib/api'
import type { Bookmark } from '../lib/types'
import { translate, useI18n } from '../lib/i18n'
import { formatUiPercent } from '../lib/language'
import { useFocusTrap } from '../lib/use-focus-trap'
import { ArrowRightIcon, BookmarkIcon, CloseIcon, TrashIcon } from './icons'
import { PanelHeader } from './ui'
import './bookmarks.css'

export interface ReaderLocation {
  cfi: string
  fraction: number
  chapter?: string
}

interface Props {
  bookId: string
  location: ReaderLocation | null
  onGoTo(cfi: string): Promise<void>
  onClose(): void
}

const describeError = (cause: unknown, fallback: string): string => {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  const detail = raw.trim()
  return detail ? `${fallback}：${detail}` : fallback
}

export const defaultBookmarkLabel = (location: ReaderLocation): string => {
  const chapter = location.chapter?.trim()
  return `${chapter || translate('当前位置')} · ${formatUiPercent(location.fraction)}`
}

const chapterText = (bookmark: Bookmark): string => bookmark.chapter?.trim() || translate('未分章')

export const BookmarksPanel = ({ bookId, location, onGoTo, onClose }: Props) => {
  const { t } = useI18n()
  const [items, setItems] = useState<Bookmark[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const panelRef = useRef<HTMLElement | null>(null)
  const editingIdRef = useRef<string | null>(null)
  const cancelEditRef = useRef(false)
  const addBusyRef = useRef(false)

  useFocusTrap(panelRef, { initialFocus: panelRef, onEscape: onClose })

  const refresh = useCallback(async () => {
    try {
      const next = await listBookmarks(bookId)
      setItems(next)
    } catch (cause) {
      setItems((current) => current ?? [])
      setError(describeError(cause, t('读取书签失败')))
    }
  }, [bookId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    panelRef.current?.focus()
  }, [])

  const endEdit = useCallback(() => {
    editingIdRef.current = null
    setEditingId(null)
    setDraft('')
  }, [])

  const beginEdit = (bookmark: Bookmark) => {
    cancelEditRef.current = false
    editingIdRef.current = bookmark.id
    setEditingId(bookmark.id)
    setDraft(bookmark.label)
  }

  const commitEdit = async (bookmark: Bookmark, value: string) => {
    const label = value.trim()
    endEdit()
    if (!label) {
      setError(t('书签标签不能为空'))
      return
    }
    if (label === bookmark.label) return
    try {
      await renameBookmark(bookmark.id, label)
      setError(null)
    } catch (cause) {
      setError(describeError(cause, t('重命名书签失败')))
    } finally {
      await refresh()
    }
  }

  const duplicate = Boolean(
    location &&
    location.cfi &&
    items?.some((item) => Math.abs(item.fraction - location.fraction) < 0.001),
  )
  const canAdd = Boolean(location?.cfi) && !duplicate && !busy

  const handleAdd = async () => {
    if (!location || !location.cfi || !canAdd || addBusyRef.current) return
    addBusyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await addBookmark({
        bookId,
        cfi: location.cfi,
        fraction: location.fraction,
        chapter: location.chapter?.trim() || null,
        label: defaultBookmarkLabel(location),
      })
      await refresh()
    } catch (cause) {
      setError(describeError(cause, t('添加书签失败')))
    } finally {
      addBusyRef.current = false
      setBusy(false)
    }
  }

  const handleJump = async (bookmark: Bookmark) => {
    setError(null)
    try {
      await onGoTo(bookmark.cfi)
      onClose()
    } catch (cause) {
      setError(describeError(cause, t('跳转到书签失败')))
    }
  }

  const handleDelete = async (bookmark: Bookmark) => {
    setError(null)
    try {
      await deleteBookmark(bookmark.id)
    } catch (cause) {
      setError(describeError(cause, t('删除书签失败')))
    } finally {
      await refresh()
    }
  }

  return (
    <div className="bookmarks-layer">
      <button className="bookmarks-backdrop" aria-label={t('关闭书签')} onClick={onClose} />
      <aside
        id="bookmarks-panel"
        className="bookmarks-panel"
        role="dialog"
        aria-label={t('书签')}
        tabIndex={-1}
        ref={panelRef}
      >
        <PanelHeader
          title={t('书签')}
          actions={
            <button
              type="button"
              className="ui-icon-button"
              onClick={onClose}
              aria-label={t('关闭书签')}
              title={t('关闭书签')}
            >
              <CloseIcon />
            </button>
          }
        />

        <div className="bookmarks-add">
          <button
            className="bookmarks-add-button"
            onClick={() => void handleAdd()}
            disabled={!canAdd}
            aria-label={t('在当前位置加书签')}
            title={location ? defaultBookmarkLabel(location) : t('正在定位当前位置')}
          >
            <BookmarkIcon />
            {t('在当前位置加书签')}
          </button>
          {duplicate && <p className="bookmarks-hint">{t('当前位置已有书签')}</p>}
          {!duplicate && location && !location.cfi && (
            <p className="bookmarks-hint">{t('正在定位当前位置…')}</p>
          )}
        </div>

        {error && (
          <p className="bookmarks-error" role="alert">
            {error}
          </p>
        )}

        <div className="bookmarks-scroll">
          {items === null ? (
            <p className="bookmarks-empty">{t('正在读取书签…')}</p>
          ) : items.length === 0 ? (
            <p className="bookmarks-empty">
              {t('还没有书签。读到想记住的地方，点上面的按钮存一个。')}
            </p>
          ) : (
            <ul className="bookmark-list">
              {items.map((item) => (
                <li key={item.id} className="bookmark-item" onClick={() => void handleJump(item)}>
                  <div className="bookmark-body">
                    {editingId === item.id ? (
                      <input
                        className="bookmark-input"
                        aria-label={t('书签标签')}
                        value={draft}
                        autoFocus
                        onChange={(event) => setDraft(event.target.value)}
                        onClick={(event) => event.stopPropagation()}
                        onBlur={() => {
                          if (cancelEditRef.current) {
                            cancelEditRef.current = false
                            return
                          }
                          if (editingIdRef.current !== item.id) return
                          void commitEdit(item, draft)
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation()
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            void commitEdit(item, draft)
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            cancelEditRef.current = true
                            endEdit()
                          }
                        }}
                      />
                    ) : (
                      <button
                        className="bookmark-label"
                        title={t('点击重命名')}
                        aria-label={t('重命名书签：{label}', { label: item.label })}
                        onClick={(event) => {
                          event.stopPropagation()
                          beginEdit(item)
                        }}
                      >
                        {item.label}
                      </button>
                    )}
                    {item.label.trim() !==
                      `${chapterText(item)} · ${formatUiPercent(item.fraction)}` && (
                      <p className="bookmark-meta">
                        {chapterText(item)} · {formatUiPercent(item.fraction)}
                      </p>
                    )}
                  </div>
                  <div className="bookmark-actions">
                    <button
                      className="bookmark-action"
                      aria-label={t('跳转到书签：{label}', { label: item.label })}
                      title={t('跳转')}
                      onClick={(event) => {
                        event.stopPropagation()
                        void handleJump(item)
                      }}
                    >
                      <ArrowRightIcon />
                    </button>
                    <button
                      className="bookmark-action is-danger"
                      aria-label={t('删除书签')}
                      title={t('删除书签')}
                      onClick={(event) => {
                        event.stopPropagation()
                        void handleDelete(item)
                      }}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  )
}
