/**
 * 新建 / 编辑学习项目：名称、目标、书单、领域。
 * 书单选 1 本就是单书项目，多本就是多书项目；类型由书单数量推导，不让用户另选。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArchiveIcon, CloseIcon, RestoreIcon, SearchIcon, TrashIcon } from '../icons'
import { useI18n } from '../../lib/i18n'
import { DialogShell } from '../ui'
import { listDomains, type DomainRow } from '../../lib/knowledge-api'
import {
  createProject,
  deleteProject,
  setProjectBooks,
  updateProject,
  type ProjectBookRole,
  type ProjectRow,
} from '../../lib/project-api'
import type { Book } from '../../lib/types'

interface Props {
  books: Book[]
  project?: ProjectRow | null
  onClose(): void
  onSaved(project: ProjectRow): void
  onDeleted?(): void
}

interface Selection {
  bookId: string
  role: ProjectBookRole
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '操作失败'

export const ProjectDialog = ({ books, project, onClose, onSaved, onDeleted }: Props) => {
  const { t } = useI18n()
  const editing = Boolean(project)
  const [title, setTitle] = useState(project?.title ?? '')
  const [titleTouched, setTitleTouched] = useState(Boolean(project))
  const [goal, setGoal] = useState(project?.goal ?? '')
  const [domainId, setDomainId] = useState(project?.domainId ?? '')
  const [selection, setSelection] = useState<Selection[]>(
    project?.books.map((book) => ({ bookId: book.bookId, role: book.role })) ?? [],
  )
  const [search, setSearch] = useState('')
  const [domains, setDomains] = useState<DomainRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    let cancelled = false
    void listDomains()
      .then((rows) => {
        if (!cancelled) setDomains(rows.filter((row) => row.status === 'active'))
      })
      .catch(() => {
        // 领域是可选引用，读取失败不阻塞项目创建。
      })
    return () => {
      cancelled = true
    }
  }, [])

  const requestClose = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])

  const selectedIds = useMemo(() => new Set(selection.map((item) => item.bookId)), [selection])
  const bookMap = useMemo(() => Object.fromEntries(books.map((book) => [book.id, book])), [books])
  const filtered = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    if (!keyword) return books
    return books.filter(
      (book) =>
        book.title.toLowerCase().includes(keyword) ||
        (book.author ?? '').toLowerCase().includes(keyword),
    )
  }, [books, search])

  const toggleBook = (book: Book) => {
    setError(null)
    if (selection.some((item) => item.bookId === book.id)) {
      setSelection((current) => current.filter((item) => item.bookId !== book.id))
      return
    }
    if (!titleTouched && selection.length === 0) setTitle(book.title)
    setSelection((current) => [...current, { bookId: book.id, role: 'core' }])
  }

  const move = (index: number, offset: number) => {
    setSelection((current) => {
      const next = [...current]
      const target = index + offset
      if (target < 0 || target >= next.length) return current
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const setRole = (bookId: string, role: ProjectBookRole) => {
    setSelection((current) =>
      current.map((item) => (item.bookId === bookId ? { ...item, role } : item)),
    )
  }

  const save = async () => {
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError(t('给项目起个名字。'))
      return
    }
    if (cleanTitle.length > 120) {
      setError(t('名称最多 120 字。'))
      return
    }
    if (goal.trim().length > 500) {
      setError(t('目标最多 500 字。'))
      return
    }
    if (selection.length === 0) {
      setError(t('至少选一本书。'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (project) {
        const updated = await updateProject({
          id: project.id,
          title: cleanTitle,
          goal: goal.trim(),
          domainId: domainId || null,
          status: project.status,
        })
        const same =
          project.books.length === selection.length &&
          project.books.every(
            (book, index) =>
              book.bookId === selection[index].bookId && book.role === selection[index].role,
          )
        const saved = same ? updated : await setProjectBooks(project.id, selection)
        onSaved(saved)
      } else {
        const created = await createProject({
          title: cleanTitle,
          goal: goal.trim(),
          domainId: domainId || null,
          books: selection,
        })
        onSaved(created)
      }
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const setStatus = async (status: 'active' | 'archived') => {
    if (!project) return
    setBusy(true)
    setError(null)
    try {
      const saved = await updateProject({
        id: project.id,
        title: project.title,
        goal: project.goal,
        domainId: project.domainId,
        status,
      })
      onSaved(saved)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!project) return
    setBusy(true)
    setError(null)
    try {
      await deleteProject(project.id)
      onDeleted?.()
    } catch (cause) {
      setError(messageOf(cause))
      setBusy(false)
    }
  }

  return (
    <DialogShell open onClose={requestClose} labelledBy="pd-title" width={720}>
      <header className="ui-panel-header">
        <div className="ui-panel-header-lead">
          <div>
            <p className="pd-kicker">{editing ? t('项目设置') : t('新建项目')}</p>
            <h2 id="pd-title" className="ui-panel-header-title">
              {editing ? t('调整目标与书单') : t('给这轮学习一个目标')}
            </h2>
            <p className="pd-sub">
              {t('选一本书是精读，选多本是一组书；只存目标与书单，进度照旧从学习记录算。')}
            </p>
          </div>
        </div>
        <div className="ui-panel-header-actions">
          <button
            type="button"
            className="ui-icon-button"
            aria-label={t('关闭')}
            title={t('关闭')}
            onClick={onClose}
            disabled={busy}
          >
            <CloseIcon width={16} height={16} />
          </button>
        </div>
      </header>

      <div className="pd-body">
        <label className="pd-field">
          <span>{t('名称')}</span>
          <input
            value={title}
            maxLength={120}
            data-autofocus
            placeholder={t('例如：认知科学入门')}
            onChange={(event) => {
              setTitleTouched(true)
              setTitle(event.target.value)
            }}
          />
        </label>

        <label className="pd-field">
          <span>{t('目标')}</span>
          <textarea
            value={goal}
            maxLength={500}
            rows={2}
            placeholder={t('一句话：学完能做什么？例如：能讲清工作记忆、组块与认知负荷。')}
            onChange={(event) => setGoal(event.target.value)}
          />
        </label>

        <div className="pd-field">
          <span>
            {t('书单')} <small>{t('选 1 本 = 单书项目；多本 = 多书项目')}</small>
          </span>
          {selection.length > 0 && (
            <ol className="pd-selected">
              {selection.map((item, index) => (
                <li key={item.bookId}>
                  <span className="pd-order">{index + 1}</span>
                  <span className="pd-book-title">
                    {bookMap[item.bookId]?.title ?? item.bookId}
                  </span>
                  <button
                    type="button"
                    className="pd-role"
                    aria-label={t('切换核心或参考')}
                    onClick={() =>
                      setRole(item.bookId, item.role === 'core' ? 'reference' : 'core')
                    }
                  >
                    {item.role === 'core' ? t('核心') : t('参考')}
                  </button>
                  <button
                    type="button"
                    className="pd-mini"
                    aria-label={t('上移')}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="pd-mini"
                    aria-label={t('下移')}
                    disabled={index === selection.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="pd-mini"
                    aria-label={t('移除这本书')}
                    onClick={() =>
                      setSelection((current) =>
                        current.filter((entry) => entry.bookId !== item.bookId),
                      )
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ol>
          )}
          <div className="pd-search">
            <SearchIcon width={15} height={15} />
            <input
              value={search}
              placeholder={t('搜索书名或作者')}
              aria-label={t('搜索书库')}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <ul className="pd-book-list">
            {filtered.length === 0 ? (
              <li className="pd-empty">{t('书库里没有匹配的书。')}</li>
            ) : (
              filtered.map((book) => {
                const checked = selectedIds.has(book.id)
                return (
                  <li key={book.id}>
                    <label className={`pd-book-option${checked ? ' is-checked' : ''}`}>
                      <input type="checkbox" checked={checked} onChange={() => toggleBook(book)} />
                      <span className="pd-book-title">{book.title}</span>
                      <span className="pd-book-meta">{book.author ?? ''}</span>
                    </label>
                  </li>
                )
              })
            )}
          </ul>
        </div>

        <label className="pd-field">
          <span>
            {t('领域')} <small>{t('可选，只存引用')}</small>
          </span>
          <select value={domainId} onChange={(event) => setDomainId(event.target.value)}>
            <option value="">{t('暂不关联')}</option>
            {domains.map((domain) => (
              <option key={domain.id} value={domain.id}>
                {domain.name}
              </option>
            ))}
          </select>
        </label>

        {editing && project && (
          <div className="pd-manage">
            <p className="pd-manage-title">{t('项目管理')}</p>
            <div className="pd-manage-actions">
              {project.status === 'active' ? (
                <button
                  type="button"
                  className="pd-secondary"
                  disabled={busy}
                  onClick={() => void setStatus('archived')}
                >
                  <ArchiveIcon width={15} height={15} />
                  {t('归档')}
                </button>
              ) : (
                <button
                  type="button"
                  className="pd-secondary"
                  disabled={busy}
                  onClick={() => void setStatus('active')}
                >
                  <RestoreIcon width={15} height={15} />
                  {t('恢复')}
                </button>
              )}
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="pd-danger"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    {t('确认删除项目')}
                  </button>
                  <button type="button" className="pd-link" onClick={() => setConfirmDelete(false)}>
                    {t('取消')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="pd-secondary is-danger"
                  disabled={busy}
                  onClick={() => setConfirmDelete(true)}
                >
                  <TrashIcon width={15} height={15} />
                  {t('删除项目')}
                </button>
              )}
            </div>
            <p className="pd-manage-note">
              {t('删除只去掉项目与书单关系，不删书、不删掌握度与复习项。')}
            </p>
          </div>
        )}

        {error && (
          <p className="pd-error" role="alert">
            {error}
          </p>
        )}
      </div>

      <footer className="pd-foot">
        <button type="button" className="pd-link" onClick={onClose} disabled={busy}>
          {t('取消')}
        </button>
        <button
          type="button"
          className="pd-primary"
          disabled={busy || selection.length === 0 || title.trim() === ''}
          onClick={() => void save()}
        >
          {busy ? t('保存中…') : editing ? t('保存设置') : t('创建项目')}
        </button>
      </footer>
    </DialogShell>
  )
}
