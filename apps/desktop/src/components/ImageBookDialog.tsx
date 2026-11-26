import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listImageFiles,
  pickImageFolder,
  pickImagePaths,
  readImageThumbnail,
  statImageFiles,
  type ImageFileEntry,
} from '../lib/api'
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, PlusIcon } from './icons'
import { translate, useI18n } from '../lib/i18n'
import { DialogShell } from './ui'
import './image-book.css'

interface Props {
  paths: string[]
  initialTitle: string
  busy: boolean
  error: string | null
  onCancel(): void
  onConfirm(paths: string[], title: string): void
}

type SortMode = 'name' | 'time'

const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' })

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('无法读取图片')
}

const fileName = (path: string): string => path.split(/[\\/]/).pop() || path

const sortPaths = (paths: string[], mode: SortMode, modified: Record<string, number>): string[] =>
  [...paths].sort((a, b) =>
    mode === 'time'
      ? (modified[a] ?? 0) - (modified[b] ?? 0) || collator.compare(a, b)
      : collator.compare(a, b),
  )

export const ImageBookDialog = ({
  paths,
  initialTitle,
  busy,
  error,
  onCancel,
  onConfirm,
}: Props) => {
  const { t } = useI18n()
  const urlsRef = useRef<string[]>([])
  const attemptedRef = useRef(new Set<string>())
  const sortModeRef = useRef<SortMode>('name')
  const [items, setItems] = useState(() => sortPaths(paths, 'name', {}))
  const [sortMode, setSortMode] = useState<SortMode>('name')
  const [modified, setModified] = useState<Record<string, number>>({})
  const [title, setTitle] = useState(initialTitle)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [localError, setLocalError] = useState<string | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  useEffect(() => {
    if (paths.length === 0) return
    let cancelled = false
    void statImageFiles(paths)
      .then((entries) => {
        if (cancelled) return
        const added = Object.fromEntries(entries.map((entry) => [entry.path, entry.modified]))
        setModified((previous) => ({ ...previous, ...added }))
        if (sortModeRef.current === 'time') {
          setItems((previous) => sortPaths(previous, 'time', added))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [paths])

  const requestClose = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  useEffect(
    () => () => {
      for (const url of urlsRef.current) URL.revokeObjectURL(url)
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    const pending = items.filter((path) => !attemptedRef.current.has(path))
    if (pending.length === 0) return
    for (const path of pending) attemptedRef.current.add(path)

    let cursor = 0
    const worker = async () => {
      while (!cancelled && cursor < pending.length) {
        const path = pending[cursor]
        cursor += 1
        try {
          const bytes = await readImageThumbnail(path, 320)
          if (cancelled) return
          const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
          urlsRef.current.push(url)
          setThumbs((previous) => ({ ...previous, [path]: url }))
        } catch (cause) {
          if (!cancelled) {
            setFailed((previous) => ({ ...previous, [path]: messageOf(cause) }))
          }
        }
      }
    }
    void Promise.all([worker(), worker(), worker()])
    return () => {
      cancelled = true
    }
  }, [items])

  const append = (next: string[], entries: ImageFileEntry[] = []) => {
    if (next.length === 0) return
    setLocalError(null)
    const added = Object.fromEntries(entries.map((entry) => [entry.path, entry.modified]))
    setModified((previous) => ({ ...previous, ...added }))
    setItems((previous) => {
      const known = new Set(previous)
      const merged = [...previous, ...next.filter((path) => !known.has(path))]
      return sortPaths(merged, sortMode, { ...modified, ...added })
    })
  }

  const addImages = async () => {
    try {
      const picked = await pickImagePaths()
      if (picked.length === 0) return
      append(picked, await statImageFiles(picked).catch(() => []))
    } catch (cause) {
      setLocalError(messageOf(cause))
    }
  }

  const addFolder = async () => {
    try {
      const folder = await pickImageFolder()
      if (!folder) return
      const found = await listImageFiles(folder)
      append(
        found.map((entry) => entry.path),
        found,
      )
    } catch (cause) {
      setLocalError(messageOf(cause))
    }
  }

  const changeSort = (mode: SortMode) => {
    sortModeRef.current = mode
    setSortMode(mode)
    setItems((previous) => sortPaths(previous, mode, modified))
  }

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return
    setItems((previous) => {
      const next = [...previous]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  const dropAt = (index: number) => {
    if (dragIndex === null) return
    move(dragIndex, index)
    setDragIndex(null)
  }

  const remove = (index: number) => {
    setItems((previous) => previous.filter((_, itemIndex) => itemIndex !== index))
  }

  return (
    <DialogShell open onClose={requestClose} title={t('导入图片书')} width={680}>
      <p className="dialog-body">
        {t('每张图片一页，顺序决定页序。导入后可以在页面上框选标注或写页笔记。')}
      </p>

      <label className="image-book-title">
        <span>{t('书名')}</span>
        <input
          value={title}
          disabled={busy}
          maxLength={300}
          placeholder={t('给这组图片起个名字')}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>

      <div className="image-book-toolbar">
        <div className="image-book-toolbar-meta">
          <span className="image-book-count">{t('{count} 页', { count: items.length })}</span>
          <div className="image-book-sort" role="group" aria-label={t('图片顺序')}>
            <button
              type="button"
              className={`image-book-sort-option${sortMode === 'name' ? ' is-active' : ''}`}
              aria-pressed={sortMode === 'name'}
              disabled={busy || items.length < 2}
              onClick={() => changeSort('name')}
            >
              {t('按文件名排序')}
            </button>
            <button
              type="button"
              className={`image-book-sort-option${sortMode === 'time' ? ' is-active' : ''}`}
              aria-pressed={sortMode === 'time'}
              disabled={busy || items.length < 2}
              onClick={() => changeSort('time')}
            >
              {t('按修改时间排序')}
            </button>
          </div>
        </div>
        <div className="image-book-toolbar-actions">
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void addImages()}
          >
            {t('添加图片')}
          </button>
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void addFolder()}
          >
            {t('添加文件夹')}
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="image-book-empty">
          <PlusIcon width={22} height={22} />
          <p>{t('还没有图片。添加图片或选择一个文件夹开始。')}</p>
        </div>
      ) : (
        <ol className="image-book-list">
          {items.map((path, index) => (
            <li
              key={path}
              className={`image-book-item${dragIndex === index ? ' is-dragging' : ''}`}
              draggable={!busy}
              onDragStart={() => setDragIndex(index)}
              onDragEnd={() => setDragIndex(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => dropAt(index)}
            >
              <span className="image-book-page">{index + 1}</span>
              <span className="image-book-thumb">
                {thumbs[path] ? (
                  <img src={thumbs[path]} alt="" draggable={false} />
                ) : (
                  <span className="image-book-thumb-state">
                    {failed[path] ? t('无法预览') : '…'}
                  </span>
                )}
              </span>
              <span className="image-book-name" title={path}>
                {fileName(path)}
              </span>
              <span className="image-book-item-actions">
                <button
                  type="button"
                  className="image-book-icon-button"
                  aria-label={t('上移 {name}', { name: fileName(path) })}
                  title={t('上移')}
                  disabled={busy || index === 0}
                  onClick={() => move(index, index - 1)}
                >
                  <ArrowLeftIcon width={15} height={15} />
                </button>
                <button
                  type="button"
                  className="image-book-icon-button"
                  aria-label={t('下移 {name}', { name: fileName(path) })}
                  title={t('下移')}
                  disabled={busy || index === items.length - 1}
                  onClick={() => move(index, index + 1)}
                >
                  <ArrowRightIcon width={15} height={15} />
                </button>
                <button
                  type="button"
                  className="image-book-icon-button"
                  aria-label={t('移除 {name}', { name: fileName(path) })}
                  title={t('移除')}
                  disabled={busy}
                  onClick={() => remove(index)}
                >
                  <CloseIcon width={15} height={15} />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}

      {(localError || error) && (
        <div className="dialog-error" role="alert">
          {localError || error}
        </div>
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="dialog-button"
          data-autofocus
          onClick={onCancel}
          disabled={busy}
        >
          {t('取消')}
        </button>
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy || items.length === 0}
          onClick={() => onConfirm(items, title)}
        >
          {busy ? t('导入中…') : t('导入 {count} 页', { count: items.length })}
        </button>
      </div>
    </DialogShell>
  )
}
