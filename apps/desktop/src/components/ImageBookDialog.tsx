import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  listImageFiles,
  pickImageFolder,
  pickImagePaths,
  readImageThumbnail,
  statImageFiles,
  type ImageFileEntry,
} from '../lib/api'
import {
  countImageSequenceIssues,
  imageFileName as fileName,
  sortImagePaths,
  type ImageBookSort,
} from '../lib/image-book-order'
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
  onRecognize?(paths: string[], title: string): void
}

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return translate('无法读取图片')
}

export const ImageBookDialog = ({
  paths,
  initialTitle,
  busy,
  error,
  onCancel,
  onConfirm,
  onRecognize,
}: Props) => {
  const { t } = useI18n()
  const urlsRef = useRef<string[]>([])
  const attemptedRef = useRef(new Set<string>())
  const thumbnailsQueue = useRef<string[]>([])
  const thumbnailWorkers = useRef(0)
  const previewOpen = useRef(false)
  const sortModeRef = useRef<ImageBookSort>('name')
  const fileMetadata = useRef(new Map<string, ImageFileEntry>())
  const [items, setItems] = useState(() => sortImagePaths([...new Set(paths)], 'name'))
  const sequenceIssues = useMemo(() => countImageSequenceIssues(items), [items])
  const [sortMode, setSortMode] = useState<ImageBookSort>('name')
  const [readingTimes, setReadingTimes] = useState(paths.length > 0)
  const [title, setTitle] = useState(initialTitle)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState<Record<string, string>>({})
  const [localError, setLocalError] = useState<string | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  useEffect(() => {
    if (paths.length === 0) return
    setReadingTimes(true)
    let cancelled = false
    void statImageFiles(paths)
      .then((entries) => {
        if (cancelled) return
        for (const entry of entries) fileMetadata.current.set(entry.path, entry)
        if (sortModeRef.current === 'captured' || sortModeRef.current === 'modified') {
          setItems((previous) =>
            sortImagePaths(previous, sortModeRef.current, fileMetadata.current),
          )
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReadingTimes(false)
      })
    return () => {
      cancelled = true
    }
  }, [paths])

  const requestClose = useCallback(() => {
    if (!busy) onCancel()
  }, [busy, onCancel])

  useEffect(() => {
    previewOpen.current = true
    return () => {
      previewOpen.current = false
      for (const url of urlsRef.current) URL.revokeObjectURL(url)
    }
  }, [])

  useEffect(() => {
    const pending = items.filter((path) => !attemptedRef.current.has(path))
    for (const path of pending) attemptedRef.current.add(path)
    thumbnailsQueue.current.push(...pending)

    const worker = async () => {
      thumbnailWorkers.current++
      try {
        while (previewOpen.current) {
          const path = thumbnailsQueue.current.shift()
          if (!path) return
          try {
            const bytes = await readImageThumbnail(path, 320)
            if (!previewOpen.current) return
            const url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }))
            urlsRef.current.push(url)
            setThumbs((previous) => ({ ...previous, [path]: url }))
          } catch (cause) {
            if (previewOpen.current) {
              setFailed((previous) => ({ ...previous, [path]: messageOf(cause) }))
            }
          }
        }
      } finally {
        thumbnailWorkers.current--
      }
    }
    while (thumbnailsQueue.current.length && thumbnailWorkers.current < 3) {
      void worker()
    }
  }, [items])

  const append = (next: string[], entries: ImageFileEntry[] = []) => {
    if (next.length === 0) return
    setLocalError(null)
    for (const entry of entries) fileMetadata.current.set(entry.path, entry)
    setItems((previous) => {
      const merged = [...new Set([...previous, ...next])]
      return sortImagePaths(merged, sortModeRef.current, fileMetadata.current)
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

  const changeSort = (mode: ImageBookSort) => {
    sortModeRef.current = mode
    setSortMode(mode)
    setItems((previous) => sortImagePaths(previous, mode, fileMetadata.current))
  }

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return
    sortModeRef.current = 'manual'
    setSortMode('manual')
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
              className={`image-book-sort-option${sortMode === 'captured' ? ' is-active' : ''}`}
              aria-pressed={sortMode === 'captured'}
              disabled={busy || readingTimes || items.length < 2}
              onClick={() => changeSort('captured')}
            >
              {t('按拍摄时间排序')}
            </button>
            <button
              type="button"
              className={`image-book-sort-option${sortMode === 'modified' ? ' is-active' : ''}`}
              aria-pressed={sortMode === 'modified'}
              disabled={busy || readingTimes || items.length < 2}
              onClick={() => changeSort('modified')}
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

      {(sequenceIssues.missing > 0 || sequenceIssues.repeated > 0) && (
        <p role="status" className="dialog-hint">
          {t('按文件名编号推测可能缺 {missing} 页，有 {repeated} 张编号重复。', sequenceIssues)}
        </p>
      )}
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
        {onRecognize && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy || items.length === 0}
            onClick={() => onRecognize(items, title)}
          >
            {t('导入并识别…')}
          </button>
        )}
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
