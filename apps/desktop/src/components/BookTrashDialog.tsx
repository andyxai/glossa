import { useEffect, useRef, useState } from 'react'
import {
  listTrashedBooks,
  permanentlyDeleteTrashedBook,
  restoreTrashedBook,
  type TrashedBook,
} from '../lib/api'
import { useI18n } from '../lib/i18n'
import { DialogShell } from './ui'

interface Props {
  onClose(): void
  onChanged(): Promise<void>
}

type TrashError = 'load' | 'restore' | 'missing-file' | 'delete'

export function BookTrashDialog({ onClose, onChanged }: Props) {
  const { t, formattingLocale } = useI18n()
  const cancel = useRef<HTMLButtonElement>(null)
  const [books, setBooks] = useState<TrashedBook[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TrashError | null>(null)
  const [pendingDelete, setPendingDelete] = useState<TrashedBook | null>(null)
  const date = new Intl.DateTimeFormat(formattingLocale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const messages = {
    load: t('无法读取回收站。'),
    restore: t('无法恢复这本书。'),
    'missing-file': t('书籍副本已丢失，无法恢复。'),
    delete: t('无法永久删除这本书。'),
  }

  useEffect(() => {
    let active = true
    void listTrashedBooks().then(
      (items) => {
        if (active) setBooks(items)
      },
      () => {
        if (active) setError('load')
      },
    )
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (pendingDelete) cancel.current?.focus()
  }, [pendingDelete])

  const change = async (book: TrashedBook, remove: boolean) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (remove) await permanentlyDeleteTrashedBook(book.id)
      else await restoreTrashedBook(book.id)
      setBooks((items) => items?.filter(({ id }) => id !== book.id) ?? null)
      setPendingDelete(null)
      await onChanged()
    } catch (cause) {
      setError(
        remove ? 'delete' : String(cause) === 'book_file_missing' ? 'missing-file' : 'restore',
      )
    } finally {
      setBusy(false)
    }
  }

  const cancelOrClose = () => {
    if (busy) return
    if (pendingDelete) {
      setPendingDelete(null)
      setError(null)
    } else {
      onClose()
    }
  }

  return (
    <DialogShell
      open
      onClose={cancelOrClose}
      title={pendingDelete ? t('永久删除书籍') : t('回收站')}
      width={560}
    >
      <div className="dialog-body" aria-busy={busy || (!books && !error)}>
        {error && (
          <p className="dialog-error" role="alert">
            {messages[error]}
          </p>
        )}
        {pendingDelete ? (
          <p>
            <bdi>{pendingDelete.title}</bdi>
            <br />
            {t('将永久删除书籍副本、阅读进度、书签和标注。')}
          </p>
        ) : (
          <>
            {!books && !error && <p>{t('加载中…')}</p>}
            {books?.length === 0 && <p>{t('回收站为空。')}</p>}
            {books && books.length > 0 && (
              <ul className="saved-passages-list">
                {books.map((book) => (
                  <li key={book.id}>
                    <strong>
                      <bdi>{book.title}</bdi>
                    </strong>
                    <p>
                      {book.author && (
                        <>
                          <bdi>{book.author}</bdi>
                          {' · '}
                        </>
                      )}
                      {date.format(book.trashedAt)}
                    </p>
                    <div className="saved-passage-actions">
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={busy}
                        onClick={() => void change(book, false)}
                      >
                        {t('恢复书籍')}
                      </button>
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={busy}
                        onClick={() => {
                          setError(null)
                          setPendingDelete(book)
                        }}
                      >
                        {t('永久删除')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          className="dialog-button"
          ref={cancel}
          data-autofocus
          disabled={busy}
          onClick={cancelOrClose}
        >
          {pendingDelete ? t('取消') : t('关闭')}
        </button>
        {pendingDelete && (
          <button
            type="button"
            className="dialog-button danger"
            disabled={busy}
            onClick={() => void change(pendingDelete, true)}
          >
            {busy ? t('删除中…') : t('永久删除')}
          </button>
        )}
      </div>
    </DialogShell>
  )
}
