import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getCover } from '../lib/api'
import { originLabel, type BookOrigin } from '../lib/book-profile'
import { translate, useI18n } from '../lib/i18n'
import { formatUiPercent } from '../lib/language'
import { cloudProviderLabel, type CloudBookSource } from '../lib/cloud-api'
import { CardMenu, type BookActions } from './CardMenu'
import type { Book, ReadingProject } from '../lib/types'

const FINISHED_THRESHOLD = 0.999
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const NATIVE_ORIGINS: readonly BookOrigin[] = ['epub', 'pdf', 'txt', 'mobi', 'fb2', 'cbz']

/** 原生格式不挂徽标，只有转换来的书需要说明「它其实是什么」。 */
const convertedLabel = (origin?: BookOrigin): string | null =>
  origin && !NATIVE_ORIGINS.includes(origin) ? originLabel(origin) : null

interface CoverProps {
  book: Book
  className: string
  detailed?: boolean
  children?: ReactNode
}

/** 按书名取稳定色号，同一本书每次渲染的封面底色一致。 */
const coverTone = (key: string): number => {
  let hash = 0
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 997
  return hash % 6
}

export const BookCoverArtwork = ({
  cover,
  title,
  format,
  author,
  detailed = false,
}: Pick<Book, 'title' | 'format'> & {
  cover?: string | null
  author?: string | null
  detailed?: boolean
}) =>
  cover ? (
    <img src={cover} alt="" loading="lazy" decoding="async" />
  ) : detailed ? (
    <div className="cover-fallback is-detailed" data-tone={coverTone(title)} aria-hidden="true">
      <span className="cover-fallback-format">{format}</span>
      <span className="cover-fallback-title" dir="auto">
        {title}
      </span>
      {author && <span className="cover-fallback-author">{author}</span>}
    </div>
  ) : (
    <div className="cover-fallback" aria-hidden="true">
      <span>{title.slice(0, 1)}</span>
    </div>
  )

export const BookCoverImage = ({ book, className, detailed = false, children }: CoverProps) => {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [cover, setCover] = useState<string | null>(null)

  useEffect(() => {
    if (visible) return
    const node = ref.current
    if (!node) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '240px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => {
    if (!visible || !book.hasCover) return
    let active = true
    getCover(book.id)
      .then((value) => {
        if (active) setCover(value)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [visible, book.id, book.hasCover])

  return (
    <div ref={ref} className={className}>
      <BookCoverArtwork
        cover={cover}
        title={book.title}
        format={book.format}
        author={book.author}
        detailed={detailed}
      />
      {children}
    </div>
  )
}

const progressOf = (fraction: number): { label: string; percent: number; state: string } => {
  if (fraction >= FINISHED_THRESHOLD)
    return { label: translate('已读完'), percent: 100, state: 'finished' }
  if (fraction > 0) {
    const percent = Math.min(99, Math.max(1, Math.round(fraction * 100)))
    return {
      label: translate('在读 {percent}', { percent: formatUiPercent(percent / 100) }),
      percent,
      state: 'reading',
    }
  }
  return { label: translate('未读'), percent: 0, state: 'unread' }
}

const progressClass = (state: string): string => {
  if (state === 'unread') return 'book-progress-label is-unread'
  if (state === 'finished') return 'book-progress-label is-finished'
  return 'book-progress-label'
}

const relativeTime = (value: number | null): string => {
  if (!value) return '—'
  const diff = Date.now() - value
  if (diff < MINUTE) return translate('刚刚')
  if (diff < HOUR) return translate('{count} 分钟前', { count: Math.floor(diff / MINUTE) })
  if (diff < DAY) return translate('{count} 小时前', { count: Math.floor(diff / HOUR) })
  if (diff < 30 * DAY) return translate('{count} 天前', { count: Math.floor(diff / DAY) })
  if (diff < 365 * DAY) return translate('{count} 个月前', { count: Math.floor(diff / (30 * DAY)) })
  return translate('{count} 年前', { count: Math.floor(diff / (365 * DAY)) })
}

export const BookCard = ({
  book,
  origin,
  cloudSource,
  dueCount = 0,
  onOpen,
  onKnowledge,
  onCompile,
  onEdit,
  onConvert,
  onDelete,
  onShelfFlag,
}: {
  book: Book
  origin?: BookOrigin
  cloudSource?: CloudBookSource
  dueCount?: number
} & BookActions) => {
  const { t } = useI18n()
  const progress = progressOf(book.fraction)
  const badge = convertedLabel(origin)
  const cloudLabel = cloudSource ? cloudProviderLabel(cloudSource.provider) : null

  return (
    <div className="book-card">
      <button
        type="button"
        className="book-card-open"
        aria-label={t('打开《{title}》', { title: book.title })}
        onClick={() => onOpen(book)}
      >
        <BookCoverImage book={book} className="book-cover" detailed>
          {progress.percent > 0 && (
            <div
              className="cover-progress"
              aria-label={t('已读 {percent}', { percent: formatUiPercent(progress.percent / 100) })}
            >
              <span style={{ width: `${progress.percent}%` }} />
            </div>
          )}
        </BookCoverImage>
        <div className="book-meta">
          <h3 title={book.title}>{book.title}</h3>
          <p>
            <span>{book.author || t('未知作者')}</span>
            {badge && (
              <span className="book-origin-badge" title={t('来源：{origin}', { origin: badge })}>
                {badge}
              </span>
            )}
            {cloudLabel && (
              <span
                className="book-origin-badge"
                title={t('来源：{origin}', { origin: cloudLabel })}
              >
                {cloudLabel}
              </span>
            )}
            <span className={progressClass(progress.state)}>{progress.label}</span>
            {dueCount > 0 && (
              <span
                className="book-due-badge"
                title={t('{count} 张卡片今天到期', { count: dueCount })}
              >
                {t('{count} 待复习', { count: dueCount })}
              </span>
            )}
          </p>
        </div>
      </button>
      <CardMenu
        book={book}
        onOpen={onOpen}
        onKnowledge={onKnowledge}
        onCompile={onCompile}
        onEdit={onEdit}
        onConvert={onConvert}
        onDelete={onDelete}
        onShelfFlag={onShelfFlag}
      />
    </div>
  )
}

interface ProjectCardProps {
  project: ReadingProject
  books: Book[]
  progress: number
  onOpen(): void
}

const projectProgressLabel = (progress: number): string => {
  if (progress >= FINISHED_THRESHOLD) return translate('已读完')
  if (progress > 0)
    return translate('平均进度 {percent}%', {
      percent: Math.min(99, Math.max(1, Math.round(progress * 100))),
    })
  return translate('未读')
}

export const ProjectCard = ({ project, books, progress, onOpen }: ProjectCardProps) => {
  const { t } = useI18n()
  const first = books[0]

  return (
    <div className="book-card project-card">
      <button
        type="button"
        className="book-card-open"
        aria-label={t('打开项目《{title}》', { title: project.title })}
        onClick={onOpen}
      >
        <div className="project-cover-stack">
          {first && <BookCoverImage book={first} className="book-cover project-cover" />}
          <span className="project-count-badge">{t('{count} 本', { count: books.length })}</span>
        </div>
        <div className="book-meta">
          <h3 title={project.title}>{project.title}</h3>
          <p>
            <span className="book-origin-badge">{t('阅读项目')}</span>
            <span className="book-progress-label">{projectProgressLabel(progress)}</span>
          </p>
        </div>
      </button>
    </div>
  )
}

export const ProjectRow = ({
  project,
  books,
  progress,
  lastOpenedAt,
  onOpen,
}: {
  project: ReadingProject
  books: Book[]
  progress: number
  lastOpenedAt: number
  onOpen(): void
}) => {
  const { t } = useI18n()
  const first = books[0]

  return (
    <li className="book-row project-row">
      <button
        type="button"
        className="book-row-open"
        aria-label={t('打开项目《{title}》', { title: project.title })}
        onClick={onOpen}
      >
        <div className="project-row-cover">
          {first ? (
            <BookCoverImage book={first} className="book-row-cover" />
          ) : (
            <span className="book-row-cover" aria-hidden="true" />
          )}
          <span className="project-row-count">{books.length}</span>
        </div>
        <span className="book-row-title" title={project.title}>
          {project.title}
        </span>
        <span className="book-row-author">{t('{count} 本书', { count: books.length })}</span>
        <span className="book-row-format">{t('阅读项目')}</span>
        <span className="book-row-progress-cell">
          <span className="book-row-progress">{projectProgressLabel(progress)}</span>
        </span>
        <span className="book-row-time">{relativeTime(lastOpenedAt)}</span>
        <span aria-hidden="true" />
      </button>
    </li>
  )
}

export const BookRow = ({
  book,
  origin,
  cloudSource,
  dueCount = 0,
  onOpen,
  onKnowledge,
  onCompile,
  onEdit,
  onConvert,
  onDelete,
  onShelfFlag,
}: {
  book: Book
  origin?: BookOrigin
  cloudSource?: CloudBookSource
  dueCount?: number
} & BookActions) => {
  const { t } = useI18n()
  const progress = progressOf(book.fraction)
  const badge = convertedLabel(origin)
  const cloudLabel = cloudSource ? cloudProviderLabel(cloudSource.provider) : null
  const progressClassName =
    progress.state === 'unread'
      ? 'book-row-progress is-unread'
      : progress.state === 'finished'
        ? 'book-row-progress is-finished'
        : 'book-row-progress'

  return (
    <li className="book-row">
      <button
        type="button"
        className="book-row-open"
        aria-label={t('打开《{title}》', { title: book.title })}
        onClick={() => onOpen(book)}
      >
        <BookCoverImage book={book} className="book-row-cover" />
        <span className="book-row-title" title={book.title}>
          {book.title}
        </span>
        <span className="book-row-author" title={book.author ?? undefined}>
          {book.author || t('未知作者')}
        </span>
        <span
          className="book-row-format"
          title={
            [book.format.toUpperCase(), badge, cloudLabel].filter(Boolean).join(' · ') || undefined
          }
        >
          {book.format.toUpperCase()}
          {badge && <span className="book-origin-inline"> · {badge}</span>}
          {cloudLabel && <span className="book-origin-inline"> · {cloudLabel}</span>}
        </span>
        <span className="book-row-progress-cell">
          <span className={progressClassName}>{progress.label}</span>
          {dueCount > 0 && (
            <span
              className="book-due-badge"
              title={t('{count} 张卡片今天到期', { count: dueCount })}
            >
              {t('{count} 待复习', { count: dueCount })}
            </span>
          )}
        </span>
        <span className="book-row-time">{relativeTime(book.lastOpenedAt)}</span>
        <span aria-hidden="true" />
      </button>
      <CardMenu
        book={book}
        onOpen={onOpen}
        onKnowledge={onKnowledge}
        onCompile={onCompile}
        onEdit={onEdit}
        onConvert={onConvert}
        onDelete={onDelete}
        onShelfFlag={onShelfFlag}
      />
    </li>
  )
}
