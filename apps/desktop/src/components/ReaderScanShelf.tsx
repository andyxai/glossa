import { useEffect, useRef, useState } from 'react'
import {
  readScanPreview,
  type ReaderBookCandidate,
  type ReaderBookSelection,
} from '../lib/reader-platform'
import { BookCoverArtwork } from './BookCard'
import './reader/reader-tools.css'

const extensionOf = (file: ReaderBookCandidate): string =>
  file.name.split('.').pop()?.toLowerCase() ?? ''

const loadCover = async (selection: ReaderBookSelection, index: number, signal: AbortSignal) => {
  const file = selection.files[index]
  const extension = extensionOf(file)
  if (extension === 'epub') {
    const bytes = await readScanPreview(selection.id, index)
    return bytes.byteLength ? new Blob([bytes], { type: 'image/jpeg' }) : null
  }
  if (extension === 'pdf' && file.sizeBytes) {
    const { renderPdfThumbnail } = await import('@glossa/reader/pdf-thumbnail')
    return renderPdfThumbnail(
      file.sizeBytes,
      (offset, length) => readScanPreview(selection.id, index, { offset, length }),
      signal,
    )
  }
  return null
}

export function ReaderScanShelf({
  selection,
  showSize,
  selectedIndexes,
  onToggle,
}: {
  selection: ReaderBookSelection
  showSize(size: number | undefined): string
  selectedIndexes: ReadonlySet<number>
  onToggle(index: number): void
}) {
  const shelf = useRef<HTMLUListElement>(null)
  const [covers, setCovers] = useState<Record<number, string>>({})

  useEffect(() => {
    const root = shelf.current
    if (!root) return
    const controller = new AbortController()
    const urls: string[] = []
    const pending: number[] = []
    let running = 0
    const drain = () => {
      while (!controller.signal.aborted && running < 2 && pending.length) {
        const index = pending.shift()!
        running++
        void loadCover(selection, index, controller.signal)
          .then((cover) => {
            if (!cover || controller.signal.aborted) return
            const url = URL.createObjectURL(cover)
            urls.push(url)
            setCovers((current) => ({ ...current, [index]: url }))
          })
          .catch(() => undefined)
          .finally(() => {
            running--
            drain()
          })
      }
    }
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-scan-cover]'))
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (!entry.isIntersecting) continue
                observer?.unobserve(entry.target)
                pending.push(Number((entry.target as HTMLElement).dataset.scanCover))
              }
              drain()
            },
            { root, rootMargin: '120px 0px' },
          )
    if (observer) cards.forEach((card) => observer.observe(card))
    else {
      pending.push(...cards.slice(0, 6).map((card) => Number(card.dataset.scanCover)))
      drain()
    }
    return () => {
      controller.abort()
      observer?.disconnect()
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [selection])

  return (
    <ul ref={shelf} className="reader-scan-results">
      {selection.files.map((file, index) => {
        const format = extensionOf(file)
        const title = file.name.replace(/\.[^.]+$/, '') || file.name
        const path = file.relativePath ?? file.name
        return (
          <li
            key={index}
            className="reader-scan-card"
            data-selected={selectedIndexes.has(index)}
            data-scan-cover={
              format === 'epub' || (format === 'pdf' && file.sizeBytes) ? index : undefined
            }
          >
            <label className="reader-scan-card-label">
              <div className="book-cover">
                <BookCoverArtwork title={title} format={format} cover={covers[index]} detailed />
              </div>
              <input
                aria-label={path}
                className="reader-scan-card-check"
                type="checkbox"
                checked={selectedIndexes.has(index)}
                onChange={() => onToggle(index)}
              />
              <bdi className="reader-scan-file-path" title={path}>
                {path}
              </bdi>
              <bdi className="reader-scan-file-size">{showSize(file.sizeBytes)}</bdi>
            </label>
          </li>
        )
      })}
    </ul>
  )
}
