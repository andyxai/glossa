import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { chooseCoverFile, getCover, readFilePrefix, setCover, updateBook } from '../lib/api'
import type { Book } from '../lib/types'
import { translate, useI18n } from '../lib/i18n'
import { DialogShell } from './ui'

interface Props {
  book: Book
  onClose(): void
  onSaved(): Promise<void> | void
}

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('发生了未知错误')
}

export const EditBookDialog = ({ book, onClose, onSaved }: Props) => {
  const { t } = useI18n()
  const [title, setTitle] = useState(book.title)
  const [author, setAuthor] = useState(book.author ?? '')
  const [language, setLanguage] = useState(book.language ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [coverPath, setCoverPath] = useState<string | null>(null)
  const [coverBusy, setCoverBusy] = useState(false)
  const coverUrlRef = useRef<string | null>(null)

  const requestClose = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])

  useEffect(() => {
    if (!book.hasCover) return
    let active = true
    getCover(book.id)
      .then((value) => {
        if (active && value) {
          coverUrlRef.current = value
          setCoverUrl(value)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [book.id, book.hasCover])

  useEffect(
    () => () => {
      if (coverUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(coverUrlRef.current)
      }
    },
    [],
  )

  const pickCover = async () => {
    if (coverBusy || busy) return
    setCoverBusy(true)
    setError(null)
    try {
      const path = await chooseCoverFile()
      if (!path) return
      const buffer = await readFilePrefix(path, 8 * 1024 * 1024)
      if (coverUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(coverUrlRef.current)
      }
      const url = URL.createObjectURL(new Blob([buffer]))
      coverUrlRef.current = url
      setCoverUrl(url)
      setCoverPath(path)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setCoverBusy(false)
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const nextTitle = title.trim()
    if (!nextTitle) {
      setError(t('书名不能为空'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await updateBook(
        book.id,
        nextTitle,
        author.trim() ? author.trim() : null,
        language.trim() ? language.trim() : null,
      )
      if (coverPath) await setCover(book.id, coverPath)
      await onSaved()
      onClose()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogShell open onClose={requestClose} title={t('编辑书籍信息')}>
      <form onSubmit={handleSubmit} noValidate>
        <p className="dialog-body">
          {t('书名、作者、语言与封面保存在本机书库，不会改动原始文件。')}
        </p>

        <div className="edit-cover">
          <div className="edit-cover-preview">
            {coverUrl ? (
              <img src={coverUrl} alt={t('书籍封面预览')} />
            ) : (
              <div className="cover-fallback" aria-hidden="true">
                <span>{title.trim().slice(0, 1) || t('书')}</span>
              </div>
            )}
          </div>
          <div className="edit-cover-actions">
            <button
              type="button"
              className="dialog-button"
              onClick={() => void pickCover()}
              disabled={busy || coverBusy}
            >
              {coverBusy ? t('读取中…') : coverUrl ? t('更换封面') : t('选择封面')}
            </button>
            <p className="dialog-hint">{t('JPG / PNG / GIF / WebP，不超过 8MB。')}</p>
          </div>
        </div>

        <label className="edit-field">
          <span>{t('书名（必填）')}</span>
          <input
            value={title}
            disabled={busy}
            autoComplete="off"
            aria-required="true"
            onChange={(event) => {
              setTitle(event.target.value)
              if (error) setError(null)
            }}
          />
        </label>

        <label className="edit-field">
          <span>{t('作者（可选）')}</span>
          <input
            value={author}
            disabled={busy}
            autoComplete="off"
            placeholder={t('可留空')}
            onChange={(event) => {
              setAuthor(event.target.value)
              if (error) setError(null)
            }}
          />
        </label>

        <label className="edit-field">
          <span>{t('语言（可选）')}</span>
          <input
            value={language}
            disabled={busy}
            autoComplete="off"
            placeholder={t('如 zh、en，可留空')}
            maxLength={32}
            onChange={(event) => {
              setLanguage(event.target.value)
              if (error) setError(null)
            }}
          />
        </label>

        {error && (
          <div className="dialog-error" role="alert">
            {error}
          </div>
        )}

        <div className="dialog-actions">
          <button
            type="button"
            className="dialog-button"
            data-autofocus
            onClick={onClose}
            disabled={busy}
          >
            {t('取消')}
          </button>
          <button type="submit" className="dialog-button primary" disabled={busy}>
            {busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      </form>
    </DialogShell>
  )
}
