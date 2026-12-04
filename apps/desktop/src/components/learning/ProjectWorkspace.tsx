/**
 * 项目工作台：项目头 + 树（概览 / 书单或章节 / 复习 / 产出）。
 * 复习与产出复用 LearningView，只把范围换成项目书单；概览与章节详情用项目接口给的事实。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DIST_COLORS, SPINE_COLORS } from './palette'
import { listAnnotations, listChapters } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import { getChapterCheck, type ChapterCheckRow } from '../../lib/learning-api'
import {
  getProject,
  listProjectActivity,
  type ProjectActivityRow,
  type ProjectBookRow,
  type ProjectRow,
} from '../../lib/project-api'
import type { Annotation, Book } from '../../lib/types'
import { AppHeader, type AppView } from '../AppHeader'
import { SettingsIcon } from '../icons'
import { LearningView } from './LearningView'
import { ProjectDialog } from './ProjectDialog'
import './project-view.css'

interface Props {
  projectId: string
  books: Book[]
  initialSection?: 'overview' | 'review'
  refreshToken?: number
  onBack(): void
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenAt?(bookId: string, cfi: string): void
  onOpenChapter?(bookId: string, chapterId: string): void
  onOpenWiki?(bookId: string, path: string): void
}

type Section = 'overview' | 'books' | 'review' | 'output'

interface ChapterDetail {
  bookId: string
  chapterId: string
}

interface ChapterRow {
  id: string
  idx: number
  label: string
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '读取失败'

const percent = (part: number, total: number): number =>
  total > 0 ? Math.round((part / total) * 100) : 0

const pad = (value: number) => String(value).padStart(2, '0')

const dayLabel = (millis: number): string => {
  const date = new Date(millis)
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const ACTIVITY_LABEL: Record<ProjectActivityRow['kind'], string> = {
  chapter: '读完',
  evidence: '掌握度',
  session: '讲述',
  project: '项目',
}

const chapterState = (
  chapter: ChapterRow,
  book: ProjectBookRow,
  checks: Record<string, ChapterCheckRow>,
): 'read' | 'now' | 'pending' | 'idle' => {
  const check = checks[chapter.id]
  if (check && (check.status === 'pending' || check.status === 'shown')) return 'pending'
  if (chapter.idx < book.readChapters) return 'read'
  if (chapter.idx === book.readChapters) return 'now'
  return 'idle'
}

const STATE_TEXT = {
  read: '已读完',
  now: '在读',
  pending: '待检验',
  idle: '未开始',
} as const

export const ProjectWorkspace = ({
  projectId,
  books,
  initialSection = 'overview',
  refreshToken,
  onBack,
  onNavigate,
  onOpenSettings,
  onOpenAt,
  onOpenChapter,
  onOpenWiki,
}: Props) => {
  const { formattingLocale, t } = useI18n()
  const [project, setProject] = useState<ProjectRow | null>(null)
  const [activity, setActivity] = useState<ProjectActivityRow[]>([])
  const [section, setSection] = useState<Section>(initialSection)
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null)
  const [chapter, setChapter] = useState<ChapterDetail | null>(null)
  const [chapters, setChapters] = useState<Record<string, ChapterRow[]>>({})
  const [checks, setChecks] = useState<Record<string, ChapterCheckRow>>({})
  const attemptedChecks = useRef(new Set<string>())
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const reload = useCallback(() => setReloadKey((value) => value + 1), [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void Promise.all([getProject(projectId), listProjectActivity(projectId, 8)])
      .then(([row, recent]) => {
        if (cancelled) return
        setProject(row)
        setActivity(recent)
        setError(null)
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, reloadKey, refreshToken])

  const projectBooks = useMemo(() => project?.books ?? [], [project])
  const bookIds = useMemo(() => projectBooks.map((book) => book.bookId), [projectBooks])
  const libraryBooks = useMemo(
    () => books.filter((book) => bookIds.includes(book.id)),
    [books, bookIds],
  )
  const activeBook = useMemo(
    () => projectBooks.find((book) => book.bookId === selectedBookId) ?? projectBooks[0] ?? null,
    [projectBooks, selectedBookId],
  )

  const needsChapters = section === 'books' || project?.kind === 'single'

  useEffect(() => {
    if (!needsChapters || projectBooks.length === 0) return
    let cancelled = false
    for (const book of projectBooks) {
      if (chapters[book.bookId]) continue
      void listChapters(book.bookId)
        .then((rows) => {
          if (!cancelled) setChapters((current) => ({ ...current, [book.bookId]: rows }))
        })
        .catch(() => {
          if (!cancelled) setChapters((current) => ({ ...current, [book.bookId]: [] }))
        })
    }
    return () => {
      cancelled = true
    }
  }, [needsChapters, projectBooks, chapters])

  useEffect(() => {
    if (!needsChapters) return
    const missing: Array<{ bookId: string; chapterId: string }> = []
    for (const book of projectBooks) {
      for (const row of chapters[book.bookId] ?? []) {
        if (checks[row.id] || attemptedChecks.current.has(row.id)) continue
        attemptedChecks.current.add(row.id)
        missing.push({ bookId: book.bookId, chapterId: row.id })
      }
    }
    if (missing.length === 0) return
    void Promise.all(
      missing
        .slice(0, 300)
        .map((item) => getChapterCheck(item.bookId, item.chapterId).catch(() => null)),
    ).then((rows) => {
      setChecks((current) => {
        const next = { ...current }
        let changed = false
        for (const row of rows) {
          if (row) {
            next[row.chapterId] = row
            changed = true
          }
        }
        return changed ? next : current
      })
    })
  }, [needsChapters, projectBooks, chapters, checks])

  useEffect(() => {
    if (!chapter) {
      setAnnotations([])
      return
    }
    let cancelled = false
    void listAnnotations(chapter.bookId)
      .then((rows) => {
        if (!cancelled) setAnnotations(rows)
      })
      .catch(() => {
        if (!cancelled) setAnnotations([])
      })
    return () => {
      cancelled = true
    }
  }, [chapter])

  const openNext = () => {
    if (!project) return
    if (project.pendingChecks > 0 || project.due > 0) {
      setSection('review')
      setChapter(null)
      return
    }
    const next = project.books.find((book) => book.fraction < 0.999 && book.nextChapterId)
    if (next?.nextChapterId && onOpenChapter) {
      onOpenChapter(next.bookId, next.nextChapterId)
      return
    }
    setSection('output')
  }

  const nextCopy = useMemo(() => {
    if (!project) return null
    if (project.pendingChecks > 0) {
      return {
        kind: 'review' as const,
        title: t('先做一次章末检验'),
        meta: t('{count} 章读完还没检验 · 去复习页能找到入口', {
          count: project.pendingChecks,
        }),
        action: t('进入复习'),
      }
    }
    if (project.due > 0) {
      return {
        kind: 'review' as const,
        title: t('复习 {count} 个到期概念', { count: project.due }),
        meta: t('按项目书单过滤，排期与暂停状态不变'),
        action: t('进入复习'),
      }
    }
    const next = project.books.find((book) => book.fraction < 0.999 && book.nextChapterLabel)
    if (next) {
      return {
        kind: 'read' as const,
        title: t('读《{title}》{label}', {
          title: next.title,
          label: next.nextChapterLabel ?? '',
        }),
        meta: t('按读完比例定位下一章，是估算口径'),
        action: t('继续读'),
      }
    }
    return {
      kind: 'output' as const,
      title: t('书都读完了，整理一份产出'),
      meta: t('讲稿、大纲、观点对照或读书会提纲'),
      action: t('去产出'),
    }
  }, [project, formattingLocale, t])

  const gotoSection = (next: Section, bookId?: string) => {
    setSection(next)
    setChapter(null)
    if (bookId) setSelectedBookId(bookId)
  }

  const showBook = (bookId: string) => {
    setSelectedBookId(bookId)
    setSection('books')
    setChapter(null)
  }

  const mastery = project?.mastery
  const masteryTotal = mastery
    ? mastery.untested + mastery.weak + mastery.learning + mastery.solid + mastery.mastered
    : 0

  const renderOverview = () => {
    if (!project) return null
    const solidPercent = percent(project.solidPlus, project.conceptCount)
    return (
      <>
        <div className="pw-stat-strip">
          <div className="pw-stat">
            <span className="pv-num">{project.chapterCount}</span>
            <small>{t('章 · {books} 本书', { books: project.bookCount })}</small>
          </div>
          <div className="pw-stat">
            <span className="pv-num">{project.readChapters}</span>
            <small>
              {t('已读 · {percent}%', {
                percent: percent(project.readChapters, project.chapterCount),
              })}
            </small>
          </div>
          <div className="pw-stat">
            <span className="pv-num">{solidPercent}%</span>
            <small>{t('扎实以上')}</small>
          </div>
          <div className="pw-stat">
            <span className="pv-num">{project.due}</span>
            <small>{t('今日到期 · {count} 章待检验', { count: project.pendingChecks })}</small>
          </div>
        </div>

        {nextCopy && (
          <section className="pw-next-card">
            <div className="pv-grow">
              <p className="pv-kicker">{t('下一步')}</p>
              <h3>{nextCopy.title}</h3>
              <FeatureHintLine>{t('从这里继续当前项目的阅读、练习或产出。')}</FeatureHintLine>
              <p>{nextCopy.meta}</p>
            </div>
            <FeatureHint
              as="button"
              message={t('继续这个项目当前最合适的一步。')}
              type="button"
              className="pv-primary"
              onClick={() => {
                if (nextCopy.kind === 'review') gotoSection('review')
                else if (nextCopy.kind === 'output') gotoSection('output')
                else openNext()
              }}
            >
              {nextCopy.action}
            </FeatureHint>
          </section>
        )}

        <div className="pv-section-head">
          <h2>{t('书单进度')}</h2>
          <span className="pv-faint">{t('按项目顺序')}</span>
        </div>
        <FeatureHintLine>{t('查看每本书读到哪，打开章节继续读。')}</FeatureHintLine>
        <div className="pw-book-lines">
          {project.books.map((book, index) => (
            <div key={book.bookId} className="pw-book-line">
              <span
                className="pw-book-spine"
                style={{ background: SPINE_COLORS[index % SPINE_COLORS.length] }}
                aria-hidden="true"
              >
                {book.title.slice(0, 1)}
              </span>
              <div className="pw-book-copy">
                <div className="pw-book-name">{book.title}</div>
                <div className="pw-book-sub">
                  {book.role === 'core' ? t('核心书') : t('参考书')} ·{' '}
                  {t('{read} / {total} 章', {
                    read: book.readChapters,
                    total: book.chapterCount,
                  })}{' '}
                  · {t('{count} 个概念', { count: book.conceptCount })}
                </div>
              </div>
              <div className="pw-book-progress">
                <div className="pw-bar" aria-hidden="true">
                  <i style={{ width: `${percent(book.readChapters, book.chapterCount)}%` }} />
                </div>
                <div className="pw-book-sub">
                  {book.due > 0
                    ? t('{count} 个到期', { count: book.due })
                    : book.fraction >= 0.999
                      ? t('已读完')
                      : (book.nextChapterLabel ?? t('未开始'))}
                </div>
              </div>
              <button
                type="button"
                className="pv-secondary"
                onClick={() => {
                  if (book.nextChapterId && book.fraction < 0.999 && onOpenChapter) {
                    onOpenChapter(book.bookId, book.nextChapterId)
                  } else {
                    showBook(book.bookId)
                  }
                }}
              >
                {book.fraction >= 0.999 ? t('查看章节') : t('打开')}
              </button>
            </div>
          ))}
        </div>

        <div className="pw-mastery">
          <h3>{t('掌握度分布')}</h3>
          <div className="pw-dist" aria-hidden="true">
            {masteryTotal === 0 ? null : (
              <>
                <i
                  style={{
                    width: `${(mastery!.untested / masteryTotal) * 100}%`,
                    background: DIST_COLORS.untested,
                  }}
                />
                <i
                  style={{
                    width: `${(mastery!.weak / masteryTotal) * 100}%`,
                    background: DIST_COLORS.weak,
                  }}
                />
                <i
                  style={{
                    width: `${(mastery!.learning / masteryTotal) * 100}%`,
                    background: DIST_COLORS.learning,
                  }}
                />
                <i
                  style={{
                    width: `${(mastery!.solid / masteryTotal) * 100}%`,
                    background: DIST_COLORS.solid,
                  }}
                />
                <i
                  style={{
                    width: `${(mastery!.mastered / masteryTotal) * 100}%`,
                    background: DIST_COLORS.mastered,
                  }}
                />
              </>
            )}
          </div>
          <div className="pw-dist-legend">
            <span>
              <b style={{ background: DIST_COLORS.untested }} />
              {t('未检验 {count}', { count: mastery?.untested ?? 0 })}
            </span>
            <span>
              <b style={{ background: DIST_COLORS.weak }} />
              {t('有漏洞 {count}', { count: mastery?.weak ?? 0 })}
            </span>
            <span>
              <b style={{ background: DIST_COLORS.learning }} />
              {t('在学 {count}', { count: mastery?.learning ?? 0 })}
            </span>
            <span>
              <b style={{ background: DIST_COLORS.solid }} />
              {t('扎实 {count}', { count: mastery?.solid ?? 0 })}
            </span>
            <span>
              <b style={{ background: DIST_COLORS.mastered }} />
              {t('精通 {count}', { count: mastery?.mastered ?? 0 })}
            </span>
          </div>
        </div>

        <div className="pw-block">
          <div className="pv-section-head">
            <h2>{t('最近')}</h2>
            <span className="pv-faint">{t('本项目')}</span>
          </div>
          {activity.length === 0 ? (
            <p className="pv-empty">{t('这个项目还没有学习记录。')}</p>
          ) : (
            <ul className="pv-ledger">
              {activity.map((row) => (
                <li key={row.id}>
                  <span className="pv-when">{dayLabel(row.at)}</span>
                  <div className="pv-row-main">
                    <span className="pv-row-title">
                      <span className="pv-tag">{t(ACTIVITY_LABEL[row.kind] ?? row.kind)}</span>
                      {row.title}
                    </span>
                    <span className="pv-row-meta">{row.detail}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </>
    )
  }

  const renderChapterDetail = () => {
    if (!chapter) return null
    const book = projectBooks.find((row) => row.bookId === chapter.bookId)
    const row = (chapters[chapter.bookId] ?? []).find((item) => item.id === chapter.chapterId)
    if (!book || !row) return null
    const check = checks[row.id]
    const state = chapterState(row, book, checks)
    const chapterAnnotations = annotations.filter(
      (item) => item.chapter !== null && item.chapter === row.label,
    )
    return (
      <>
        <button type="button" className="pv-link" onClick={() => setChapter(null)}>
          ← {t('返回章节列表')}
        </button>
        <div className="pw-chapter-head">
          <div>
            <p className="pv-kicker">{book.title}</p>
            <h2>{row.label}</h2>
            <p>
              {t(STATE_TEXT[state])} · {t('{count} 条标注', { count: chapterAnnotations.length })}
              {check
                ? ` · ${t('章末检验：{status}', {
                    status:
                      check.status === 'completed'
                        ? t('已完成')
                        : check.status === 'skipped'
                          ? t('已跳过')
                          : t('待检验'),
                  })}`
                : ''}
            </p>
          </div>
          <button
            type="button"
            className="pv-primary"
            onClick={() => onOpenChapter?.(book.bookId, row.id)}
          >
            {state === 'pending'
              ? t('打开原文去检验')
              : state === 'read'
                ? t('回原文')
                : t('去读这一章')}
          </button>
        </div>

        <section className="pw-panel">
          <h3>{t('本章标注')}</h3>
          {chapterAnnotations.length === 0 ? (
            <p className="pv-empty">{t('这一章还没有标注。')}</p>
          ) : (
            chapterAnnotations.map((item) => (
              <div key={item.id} className="pw-annotation">
                <div className="pw-annotation-text">
                  {item.quote}
                  <div className="pw-annotation-meta">
                    {item.note ? `${item.note} · ` : ''}
                    {t('标注')}
                  </div>
                </div>
                {onOpenAt && (
                  <button
                    type="button"
                    className="pv-link"
                    onClick={() => onOpenAt(item.bookId, item.cfi)}
                  >
                    {t('回原文')}
                  </button>
                )}
              </div>
            ))
          )}
        </section>

        <section className="pw-panel">
          <h3>{t('这本书的复习')}</h3>
          <p className="pv-empty">
            {t(
              '现有学习记录只精确到书，不冒充「本章概念」：本书到期 {due} 个概念，项目待检验 {pending} 章。',
              {
                due: book.due,
                pending: project?.pendingChecks ?? 0,
              },
            )}
          </p>
          <div className="pw-banner">
            <span>{t('复习与检验统一在复习页处理。')}</span>
            <span className="pv-grow" />
            <button type="button" className="pv-secondary" onClick={() => gotoSection('review')}>
              {t('进入复习')}
            </button>
          </div>
        </section>
      </>
    )
  }

  const renderBooks = () => {
    if (chapter) return renderChapterDetail()
    if (projectBooks.length === 0) {
      return (
        <section className="pv-empty-state">
          <h3>{t('书单是空的')}</h3>
          <p>{t('书被删除后项目会保留；去项目设置补一本书。')}</p>
          <FeatureHint
            as="button"
            message={t('修改项目的目标、书单或归档状态。')}
            type="button"
            className="pv-primary"
            onClick={() => setSettingsOpen(true)}
          >
            {t('去补一本书')}
          </FeatureHint>
        </section>
      )
    }
    return (
      <>
        <div className="pv-section-head">
          <h2>{project?.kind === 'multi' ? t('书单') : t('章节')}</h2>
          <span className="pv-faint">
            {t('{books} 本书 · {chapters} 章', {
              books: project?.bookCount ?? 0,
              chapters: project?.chapterCount ?? 0,
            })}
          </span>
        </div>
        <FeatureHintLine>{t('查看每本书读到哪，打开章节继续读。')}</FeatureHintLine>
        {projectBooks.map((book) => (
          <section key={book.bookId} className="pw-block">
            <div className="pw-chapter-head">
              <div>
                <h2>{book.title}</h2>
                <p>
                  {book.role === 'core' ? t('核心书') : t('参考书')} ·{' '}
                  {t('{read} / {total} 章', {
                    read: book.readChapters,
                    total: book.chapterCount,
                  })}{' '}
                  · {book.due > 0 ? t('{count} 个到期', { count: book.due }) : t('无到期')}
                </p>
              </div>
              {chapters[book.bookId] === undefined ? (
                <span className="pv-faint">{t('读取章节…')}</span>
              ) : null}
            </div>
            <ul className="pw-chapter-list">
              {(chapters[book.bookId] ?? []).length === 0 && chapters[book.bookId] !== undefined ? (
                <li className="pv-empty" style={{ padding: 14 }}>
                  {t('这本书还没有章节切分。')}
                </li>
              ) : (
                (chapters[book.bookId] ?? []).map((row) => {
                  const state = chapterState(row, book, checks)
                  return (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="pw-chapter"
                        onClick={() => setChapter({ bookId: book.bookId, chapterId: row.id })}
                      >
                        <i
                          className={`pw-dot is-${state === 'pending' ? 'pending' : state === 'now' ? 'now' : state === 'read' ? 'read' : 'idle'}`}
                          aria-hidden="true"
                        />
                        <span>{row.label}</span>
                        <span className="pw-chapter-state">{t(STATE_TEXT[state])}</span>
                        <span className="pw-count">›</span>
                      </button>
                    </li>
                  )
                })
              )}
            </ul>
          </section>
        ))}
      </>
    )
  }

  return (
    <div className="learning-view">
      <AppHeader
        active="learning"
        subtitle={t('一个目标、一组书、一条下一步')}
        onNavigate={onNavigate}
      >
        <FeatureHint
          as="button"
          message={t('打开设置，调整外观和使用偏好。')}
          type="button"
          className="icon-button"
          onClick={onOpenSettings}
          aria-label={t('设置')}
        >
          <SettingsIcon />
        </FeatureHint>
      </AppHeader>

      <main className="learning-main">
        <div className="pw-crumbs">
          <FeatureHint
            as="button"
            message={t('回到学习总览，查看其他项目或今天的安排。')}
            type="button"
            onClick={onBack}
          >
            ← {t('学习总览')}
          </FeatureHint>
          <span>/</span>
          <span>{project?.title ?? t('项目')}</span>
        </div>

        {loading ? (
          <p className="pv-empty">{t('正在读取项目…')}</p>
        ) : !project ? (
          <section className="pv-empty-state">
            <h3>{t('项目不存在或已删除')}</h3>
            <p>{error ?? t('回到学习总览重新选择。')}</p>
            <FeatureHint
              as="button"
              message={t('回到学习总览，查看其他项目或今天的安排。')}
              type="button"
              className="pv-primary"
              onClick={onBack}
            >
              {t('返回学习总览')}
            </FeatureHint>
          </section>
        ) : (
          <>
            <header className="pw-head">
              <div>
                <div className="pw-title-row">
                  <span
                    className={`pv-chip ${project.kind === 'multi' ? 'is-multi' : 'is-single'}`}
                  >
                    {project.kind === 'multi' ? t('多书项目') : t('单书项目')}
                  </span>
                  {project.status === 'archived' ? (
                    <span className="pv-chip is-muted">{t('已归档')}</span>
                  ) : null}
                  <h1>{project.title}</h1>
                </div>
                <p className="pw-goal">
                  {project.goal || t('还没有写目标；进项目设置补一句「学完能做什么」。')}
                </p>
                <p className="pw-meta">
                  <span className="pv-num">{project.bookCount}</span> {t('本书')} ·{' '}
                  <span className="pv-num">{project.chapterCount}</span> {t('章')} · {t('已读')}{' '}
                  <span className="pv-num">{project.readChapters}</span> {t('章')}
                  {project.domainName ? ` · ${t('关联领域')} ${project.domainName}` : ''}
                </p>
              </div>
              <div className="pw-actions">
                <FeatureHint
                  as="button"
                  message={t('修改项目的目标、书单或归档状态。')}
                  type="button"
                  className="pv-secondary"
                  onClick={() => setSettingsOpen(true)}
                >
                  {t('项目设置')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('继续这个项目当前最合适的一步。')}
                  type="button"
                  className="pv-primary"
                  onClick={openNext}
                >
                  {t('继续学习')}
                </FeatureHint>
              </div>
            </header>

            <div className="pw-layout">
              <aside className="pw-tree" aria-label={t('项目结构')}>
                <p className="pw-tree-title">{t('项目内容')}</p>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  <li>
                    <FeatureHint
                      as="button"
                      message={t('查看项目进度、薄弱情况和下一步。')}
                      type="button"
                      className="pw-tree-row"
                      aria-current={section === 'overview' && !chapter}
                      onClick={() => gotoSection('overview')}
                    >
                      {t('概览')}
                    </FeatureHint>
                  </li>
                  <li>
                    <FeatureHint
                      as="button"
                      message={t('查看本项目的书和章节阅读进度。')}
                      type="button"
                      className="pw-tree-row"
                      aria-current={section === 'books'}
                      onClick={() => gotoSection('books', projectBooks[0]?.bookId)}
                    >
                      {project.kind === 'multi' ? t('书单') : t('章节')}
                      <span className="pw-count">
                        {project.kind === 'multi' ? project.bookCount : project.chapterCount}
                      </span>
                    </FeatureHint>
                    <ul className="pw-tree-sub">
                      {project.kind === 'multi'
                        ? projectBooks.map((book) => (
                            <li key={book.bookId}>
                              <button
                                type="button"
                                className="pw-tree-row"
                                aria-current={
                                  section === 'books' && activeBook?.bookId === book.bookId
                                }
                                onClick={() => showBook(book.bookId)}
                              >
                                {book.title}
                                <span className="pw-count">
                                  {book.readChapters}/{book.chapterCount}
                                </span>
                              </button>
                            </li>
                          ))
                        : (chapters[projectBooks[0]?.bookId] ?? []).slice(0, 12).map((row) => {
                            const book = projectBooks[0]
                            if (!book) return null
                            const state = chapterState(row, book, checks)
                            return (
                              <li key={row.id}>
                                <button
                                  type="button"
                                  className="pw-tree-row"
                                  aria-current={chapter?.chapterId === row.id}
                                  onClick={() => {
                                    setSection('books')
                                    setChapter({ bookId: book.bookId, chapterId: row.id })
                                  }}
                                >
                                  <i
                                    className={`pw-dot is-${state === 'pending' ? 'pending' : state === 'now' ? 'now' : state === 'read' ? 'read' : 'idle'}`}
                                    aria-hidden="true"
                                  />
                                  {row.label}
                                </button>
                              </li>
                            )
                          })}
                    </ul>
                  </li>
                  <li>
                    <FeatureHint
                      as="button"
                      message={t('做本项目书单内的回顾与检验。')}
                      type="button"
                      className="pw-tree-row"
                      aria-current={section === 'review'}
                      onClick={() => gotoSection('review')}
                    >
                      {t('复习')}
                      <span className="pw-count">{project.due}</span>
                    </FeatureHint>
                  </li>
                  <li>
                    <FeatureHint
                      as="button"
                      message={t('用本项目的阅读材料整理一份报告。')}
                      type="button"
                      className="pw-tree-row"
                      aria-current={section === 'output'}
                      onClick={() => gotoSection('output')}
                    >
                      {t('产出')}
                    </FeatureHint>
                  </li>
                </ul>
                <p className="pw-tree-note">
                  {t('绿：已读完；蓝：在读；赭：待检验。章节状态按读完比例估算，不伪造逐章记录。')}
                </p>
              </aside>

              <div className="pw-main">
                {section === 'overview' ? renderOverview() : null}
                {section === 'books' ? renderBooks() : null}
                {section === 'review' ? (
                  <LearningView
                    embedded
                    showOnly="review"
                    scopeBookIds={bookIds}
                    books={libraryBooks}
                    onNavigate={onNavigate}
                    onOpenSettings={onOpenSettings}
                    onOpenAt={onOpenAt}
                    onOpenChapter={onOpenChapter}
                    onOpenWiki={onOpenWiki}
                  />
                ) : null}
                {section === 'output' ? (
                  <LearningView
                    embedded
                    showOnly="output"
                    scopeBookIds={bookIds}
                    books={libraryBooks}
                    onNavigate={onNavigate}
                    onOpenSettings={onOpenSettings}
                    onOpenAt={onOpenAt}
                    onOpenChapter={onOpenChapter}
                    onOpenWiki={onOpenWiki}
                  />
                ) : null}
              </div>
            </div>
          </>
        )}

        {error && project ? (
          <p className="pv-error" role="alert">
            {error}
          </p>
        ) : null}
      </main>

      {settingsOpen && project ? (
        <ProjectDialog
          books={books}
          project={project}
          onClose={() => setSettingsOpen(false)}
          onSaved={(saved) => {
            setProject(saved)
            setSettingsOpen(false)
            reload()
          }}
          onDeleted={() => {
            setSettingsOpen(false)
            onBack()
          }}
        />
      ) : null}
    </div>
  )
}
