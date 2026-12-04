import { useEffect, useState } from 'react'
import { listSavedPassages, removeSavedPassage } from '../lib/api'
import { useI18n } from '../lib/i18n'
import type { Book, SavedPassage } from '../lib/types'
import type { ReaderOpenTarget } from './Reader'
import { DialogShell } from './ui'

interface Props {
  books: Book[]
  onOpenBook(book: Book, target: ReaderOpenTarget): void
  onClose(): void
}

export function SavedPassagesDialog({ books, onOpenBook, onClose }: Props) {
  const { t, formattingLocale } = useI18n()
  const [passages, setPassages] = useState<SavedPassage[] | null>(null)
  const [error, setError] = useState<'load' | 'remove' | null>(null)
  const [removing, setRemoving] = useState(false)
  const date = new Intl.DateTimeFormat(formattingLocale, { dateStyle: 'medium' })
  const bookById = new Map(books.map((book) => [book.id, book]))

  useEffect(() => {
    let active = true
    void listSavedPassages()
      .then((items) => {
        if (active) setPassages(items)
      })
      .catch(() => {
        if (active) setError('load')
      })
    return () => {
      active = false
    }
  }, [])

  const remove = async (id: string) => {
    setRemoving(true)
    setError(null)
    try {
      await removeSavedPassage(id)
      setPassages((items) => items?.filter((item) => item.id !== id) ?? null)
    } catch {
      setError('remove')
    } finally {
      setRemoving(false)
    }
  }

  return (
    <DialogShell open onClose={onClose} title={t('词句收藏')} width={560}>
      <div className="dialog-body" aria-busy={passages === null && !error}>
        {error && (
          <p className="dialog-error" role="alert">
            {error === 'load' ? t('无法读取词句收藏') : t('无法移除收藏词句')}
          </p>
        )}
        {!passages && !error && <p>{t('加载中…')}</p>}
        {passages?.length === 0 && <p>{t('还没有收藏的词句。')}</p>}
        {passages && passages.length > 0 && (
          <ul className="saved-passages-list">
            {passages.map((passage) => {
              const book = bookById.get(passage.bookId)
              return (
                <li key={passage.id}>
                  <blockquote dir="auto" lang={passage.language ?? undefined}>
                    {passage.quote}
                  </blockquote>
                  <p>
                    <bdi>{book?.title ?? t('书籍不可用')}</bdi>
                    {passage.chapter && (
                      <>
                        {' '}
                        · <bdi>{passage.chapter}</bdi>
                      </>
                    )}
                    {' · '}
                    {date.format(passage.createdAt)}
                  </p>
                  <div className="saved-passage-actions">
                    {book && (
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => onOpenBook(book, { savedPassage: passage })}
                      >
                        {t('打开原文')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="ghost-button"
                      disabled={removing}
                      onClick={() => void remove(passage.id)}
                    >
                      {t('移除')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" className="dialog-button" onClick={onClose}>
          {t('关闭')}
        </button>
      </div>
    </DialogShell>
  )
}
