import { useEffect, useState } from 'react'
import { assistantMemoriesList, assistantMemoryDelete, type AssistantMemory } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { ConfirmDialog } from './ConfirmDialog'
import { DialogShell } from './ui'
import './assistant.css'

interface Props {
  open: boolean
  bookId: string | null
  onClose(): void
}

type MemoryTab = 'book' | 'library'

const errorMessage = (cause: unknown, fallback: string): string =>
  cause instanceof Error && cause.message ? cause.message : fallback

/**
 * 记忆查看与删除：助手记住的内容必须能被用户看到并纠正。
 *
 * 只读现有 IPC：本书记忆与全库记忆分页签展示，删除前二次确认；
 * 列表按接口顺序（最近使用在前），不在这里另做排序。
 */
export const AssistantMemoryDialog = ({ open, bookId, onClose }: Props) => {
  const { t, formattingLocale } = useI18n()
  const [tab, setTab] = useState<MemoryTab>(bookId ? 'book' : 'library')
  const [bookItems, setBookItems] = useState<AssistantMemory[]>([])
  const [libraryItems, setLibraryItems] = useState<AssistantMemory[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<AssistantMemory | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setTab(bookId ? 'book' : 'library')
  }, [open, bookId])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void Promise.all([
      bookId ? assistantMemoriesList('book', bookId, 50) : Promise.resolve([]),
      assistantMemoriesList('library', null, 50),
    ])
      .then(([book, library]) => {
        if (cancelled) return
        setBookItems(book)
        setLibraryItems(library)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(errorMessage(cause, t('读取记忆失败')))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, bookId, t])

  useEffect(() => {
    if (open) return
    setPending(null)
    setDeleteError(null)
  }, [open])

  if (!open) return null

  const list = tab === 'book' ? bookItems : libraryItems
  const confirmDelete = async () => {
    if (!pending) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await assistantMemoryDelete(pending.id)
      const drop = (items: AssistantMemory[]) => items.filter((item) => item.id !== pending.id)
      setBookItems(drop)
      setLibraryItems(drop)
      setPending(null)
    } catch (cause) {
      setDeleteError(errorMessage(cause, t('删除记忆失败')))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <>
      <DialogShell open={open} onClose={onClose} title={t('助手记忆')} width={560}>
        <div className="assistant-memory-tabs" role="tablist">
          {bookId && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'book'}
              className={`assistant-memory-tab ${tab === 'book' ? 'active' : ''}`}
              onClick={() => setTab('book')}
            >
              {t('本书记忆')}
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'library'}
            className={`assistant-memory-tab ${tab === 'library' ? 'active' : ''}`}
            onClick={() => setTab('library')}
          >
            {t('全库记忆')}
          </button>
        </div>
        <p className="assistant-memory-hint">
          {t('偏好对所有书生效，统一显示在「全库记忆」；本书记忆只显示本书的事实。')}
        </p>
        <div className="dialog-body assistant-memory-body">
          {loading ? (
            <p className="assistant-memory-empty">{t('加载中…')}</p>
          ) : error ? (
            <div className="dialog-error" role="alert">
              {error}
            </div>
          ) : list.length === 0 ? (
            <p className="assistant-memory-empty">{t('还没有记忆')}</p>
          ) : (
            <ul className="assistant-memory-list">
              {list.map((memory) => (
                <li key={memory.id} className="assistant-memory-item">
                  <div className="assistant-memory-meta">
                    <span className={`assistant-memory-kind ${memory.kind}`}>
                      {memory.kind === 'preference' ? t('偏好') : t('事实')}
                    </span>
                    <span>{t('使用 {count} 次', { count: memory.useCount })}</span>
                    <span>{new Date(memory.createdAt).toLocaleDateString(formattingLocale)}</span>
                  </div>
                  <p className="assistant-memory-content">{memory.content}</p>
                  <button
                    type="button"
                    className="dialog-button danger"
                    onClick={() => {
                      setDeleteError(null)
                      setPending(memory)
                    }}
                  >
                    {t('删除')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="dialog-actions">
          <button type="button" className="dialog-button primary" onClick={onClose}>
            {t('关闭')}
          </button>
        </div>
      </DialogShell>
      <ConfirmDialog
        open={pending !== null}
        title={t('删除这条记忆？')}
        description={
          pending ? `「${pending.content}」${t('删除后不会再出现在助手的记忆里。')}` : ''
        }
        confirmLabel={t('删除')}
        tone="danger"
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          if (deleting) return
          setPending(null)
          setDeleteError(null)
        }}
        onConfirm={() => void confirmDelete()}
      />
    </>
  )
}
