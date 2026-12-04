import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BookCoverImage } from './BookCard'
import { CardMenu } from './CardMenu'
import { ConfirmDialog } from './ConfirmDialog'
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  TrashIcon,
} from './icons'
import { listReadingProjectNodes } from '../lib/api'
import { useI18n, translate } from '../lib/i18n'
import { formatUiPercent } from '../lib/language'
import { buildProjectTree, countTreeBooks, type ProjectTreeNode } from '../lib/reading-projects'
import type { ReaderOpenTarget } from './Reader'
import type { Book, BookShelfFlag, ReadingProject, ReadingProjectNode } from '../lib/types'

interface Props {
  project: ReadingProject
  books: Book[]
  dueByBook: Record<string, number>
  onBack(): void
  onOpen(book: Book, target?: ReaderOpenTarget): void
  onDeleteBook(book: Book): void
  onConvert?(book: Book): void
  onShelfFlag(book: Book, flag: BookShelfFlag): void
  onDeleteProject(): Promise<void>
}

const FINISHED_THRESHOLD = 0.999

const progressLabel = (fraction: number): string => {
  if (fraction >= FINISHED_THRESHOLD) return translate('已读完')
  if (fraction > 0)
    return translate('在读 {percent}', {
      percent: formatUiPercent(Math.min(99, Math.max(1, Math.round(fraction * 100))) / 100),
    })
  return translate('未读')
}

export const ProjectView = ({
  project,
  books,
  dueByBook,
  onBack,
  onOpen,
  onDeleteBook,
  onConvert,
  onShelfFlag,
  onDeleteProject,
}: Props) => {
  const { t } = useI18n()
  const [nodes, setNodes] = useState<ReadingProjectNode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void listReadingProjectNodes(project.id)
      .then((rows) => {
        if (cancelled) return
        setNodes(rows)
        setExpanded(new Set(rows.filter((node) => node.kind === 'folder').map((node) => node.id)))
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [project.id, books.length])

  const tree = useMemo(() => buildProjectTree(nodes), [nodes])
  const bookById = useMemo(() => new Map(books.map((book) => [book.id, book])), [books])

  const toggle = (id: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const expandAll = () =>
    setExpanded(new Set(nodes.filter((node) => node.kind === 'folder').map((node) => node.id)))
  const collapseAll = () => setExpanded(new Set())

  const confirmDelete = async () => {
    if (deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteProject()
      setDeleteOpen(false)
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDeleteBusy(false)
    }
  }

  const renderBooks = (list: Book[]) => (
    <ul className="project-book-list">
      {list.map((book) => {
        const due = dueByBook[book.id] ?? 0
        return (
          <li key={book.id} className="project-book">
            <button
              type="button"
              className="project-book-open"
              aria-label={t('打开《{title}》', { title: book.title })}
              onClick={() => onOpen(book)}
            >
              <BookCoverImage book={book} className="project-book-cover" />
              <span className="project-book-title" title={book.title}>
                {book.title}
              </span>
              <span className="project-book-format">{book.format.toUpperCase()}</span>
              <span className="project-book-progress">{progressLabel(book.fraction)}</span>
              {due > 0 && (
                <span
                  className="book-due-badge"
                  title={t('{count} 张卡片今天到期', { count: due })}
                >
                  {t('{count} 待复习', { count: due })}
                </span>
              )}
            </button>
            <CardMenu
              book={book}
              onOpen={onOpen}
              onDelete={onDeleteBook}
              onConvert={onConvert}
              onShelfFlag={onShelfFlag}
            />
          </li>
        )
      })}
    </ul>
  )

  const renderNodes = (list: ProjectTreeNode[], depth: number): ReactNode =>
    list.map((node) => {
      if (node.kind === 'book') {
        const book = node.bookId ? bookById.get(node.bookId) : undefined
        if (!book) return null
        const due = dueByBook[book.id] ?? 0
        return (
          <li
            key={node.id}
            className="project-tree-book"
            style={{ paddingInlineStart: `${depth * 18}px` }}
          >
            <button
              type="button"
              className="project-tree-book-open"
              aria-label={t('打开《{title}》', { title: book.title })}
              onClick={() => onOpen(book)}
            >
              <BookCoverImage book={book} className="project-tree-cover" />
              <span className="project-tree-book-title" title={book.title}>
                {book.title}
              </span>
              <span className="project-book-format">{book.format.toUpperCase()}</span>
              <span className="project-book-progress">{progressLabel(book.fraction)}</span>
              {due > 0 && (
                <span
                  className="book-due-badge"
                  title={t('{count} 张卡片今天到期', { count: due })}
                >
                  {t('{count} 待复习', { count: due })}
                </span>
              )}
            </button>
            <CardMenu
              book={book}
              onOpen={onOpen}
              onDelete={onDeleteBook}
              onConvert={onConvert}
              onShelfFlag={onShelfFlag}
            />
          </li>
        )
      }

      const open = expanded.has(node.id)
      const bookCount = countTreeBooks(node.children)
      return (
        <li key={node.id} className="project-tree-folder">
          <button
            type="button"
            className="project-tree-folder-head"
            aria-expanded={open}
            onClick={() => toggle(node.id)}
            style={{ paddingInlineStart: `${depth * 18}px` }}
          >
            {open ? (
              <ChevronDownIcon width={16} height={16} />
            ) : (
              <ChevronRightIcon width={16} height={16} />
            )}
            <FolderOpenIcon width={16} height={16} />
            <span className="project-tree-folder-name">{node.name}</span>
            <span className="project-tree-folder-count">
              {t('{count} 本书', { count: bookCount })}
            </span>
          </button>
          {open && (
            <ul className="project-tree-children">{renderNodes(node.children, depth + 1)}</ul>
          )}
        </li>
      )
    })

  return (
    <section className="project-page" aria-label={t('阅读项目')}>
      <div className="project-page-bar">
        <button type="button" className="ghost-button project-back" onClick={onBack}>
          <ArrowLeftIcon width={16} height={16} />
          {t('返回书库')}
        </button>
        <div className="project-page-title">
          <h2>{project.title}</h2>
          <span>
            {t('{count} 本书', { count: books.length })}
            {project.sourcePath && (
              <span className="project-page-source" title={project.sourcePath}>
                {' · '}
                {project.sourcePath}
              </span>
            )}
          </span>
        </div>
        <div className="project-page-actions">
          <button type="button" className="ghost-button" onClick={expandAll}>
            {t('展开全部')}
          </button>
          <button type="button" className="ghost-button" onClick={collapseAll}>
            {t('收起全部')}
          </button>
          <button
            type="button"
            className="ghost-button project-delete"
            onClick={() => {
              setDeleteError(null)
              setDeleteOpen(true)
            }}
          >
            <TrashIcon width={16} height={16} />
            {t('移到回收站')}
          </button>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <div className="library-state">
          <div className="spinner" />
          <p>{t('正在读取项目目录…')}</p>
        </div>
      ) : tree.length === 0 ? (
        <div className="project-page-empty">
          <p>{t('项目里还没有书')}</p>
          {books.length > 0 && renderBooks(books)}
        </div>
      ) : (
        <ul className="project-tree">{renderNodes(tree, 0)}</ul>
      )}

      <ConfirmDialog
        open={deleteOpen}
        title={t('移到回收站')}
        description={
          <p>
            <bdi>{project.title}</bdi>
            <br />
            {t('将项目里的 {count} 本书移到回收站，可逐本恢复。', {
              count: books.length,
            })}
          </p>
        }
        confirmLabel={t('移到回收站')}
        cancelLabel={t('取消')}
        busy={deleteBusy}
        error={deleteError}
        onCancel={() => {
          if (!deleteBusy) setDeleteOpen(false)
        }}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  )
}
