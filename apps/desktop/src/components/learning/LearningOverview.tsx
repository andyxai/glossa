/**
 * 学习总览：唯一跨项目的页面。
 * 今日条汇总到期/待检验/错题；项目卡给出目标与下一步；最近动态可回到项目。
 */
import { FeatureHint, FeatureHintInfo, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useState } from 'react'
import { SPINE_COLORS } from './palette'
import { AppHeader, type AppView } from '../AppHeader'
import { SettingsIcon } from '../icons'
import { translate, useI18n } from '../../lib/i18n'
import { describeDataError } from '../../lib/error-text'
import { listWrongAnswers } from '../../lib/learning-api'
import {
  listProjectActivity,
  listProjects,
  type ProjectActivityRow,
  type ProjectRow,
} from '../../lib/project-api'
import type { Book } from '../../lib/types'
import { ProjectDialog } from './ProjectDialog'
import { todayProject } from './today-learning-plan'
import './project-view.css'

interface Props {
  books: Book[]
  refreshToken?: number
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenProject(projectId: string): void
  onStartToday(projectId: string | null): void
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '读取失败'

const percent = (part: number, total: number): number =>
  total > 0 ? Math.round((part / total) * 100) : 0

const pad = (value: number) => String(value).padStart(2, '0')

const dayLabel = (millis: number): string => {
  const date = new Date(millis)
  const now = new Date()
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return translate('昨天')
  }
  return `${date.getMonth() + 1}-${pad(date.getDate())}`
}

const nextActionOf = (
  project: ProjectRow,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string => {
  if (project.pendingChecks > 0) {
    return t('下一步：检验 {count} 个章节', { count: project.pendingChecks })
  }
  if (project.due > 0) {
    return t('下一步：复习 {count} 个概念', { count: project.due })
  }
  // 章节数未知（例如刚导入、尚未解析目录）不等于读完了：退回「开始阅读」。
  if (project.chapterCount <= 0) {
    const first = project.books[0]
    return first
      ? t('下一步：读《{title}》{label}', { title: first.title, label: '' })
      : t('开始阅读')
  }
  const next = project.books.find((book) => book.fraction < 0.999 && book.nextChapterLabel)
  if (next) {
    return t('下一步：读《{title}》{label}', {
      title: next.title,
      label: next.nextChapterLabel ?? '',
    })
  }
  return t('书都读完了，可以整理产出')
}

const ACTIVITY_LABEL: Record<ProjectActivityRow['kind'], string> = {
  chapter: '读完',
  evidence: '掌握度',
  session: '讲述',
  project: '项目',
}

export const LearningOverview = ({
  books,
  refreshToken,
  onNavigate,
  onOpenSettings,
  onOpenProject,
  onStartToday,
}: Props) => {
  const { t } = useI18n()
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [activity, setActivity] = useState<ProjectActivityRow[]>([])
  const [wrongCount, setWrongCount] = useState(0)
  const [wrongError, setWrongError] = useState<string | null>(null)
  const [includeArchived, setIncludeArchived] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    let wrongFailure: string | null = null
    setLoading(true)
    void Promise.all([
      listProjects(true),
      listProjectActivity(null, 8),
      listWrongAnswers(null, 20).catch((cause) => {
        wrongFailure = describeDataError(cause)
        return []
      }),
    ])
      .then(([rows, recent, wrong]) => {
        if (cancelled) return
        setProjects(rows)
        setActivity(recent)
        setWrongCount(wrong.filter((row) => !row.retestId).length)
        setWrongError(wrongFailure)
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
  }, [refreshToken])

  const active = useMemo(
    () => projects.filter((project) => project.status === 'active'),
    [projects],
  )
  const visible = includeArchived ? projects : active
  const totals = useMemo(
    () => ({
      due: active.reduce((sum, project) => sum + project.due, 0),
      pending: active.reduce((sum, project) => sum + project.pendingChecks, 0),
      bookCount: active.reduce((sum, project) => sum + project.bookCount, 0),
      today: active.reduce((sum, project) => sum + project.due + project.pendingChecks, 0),
    }),
    [active],
  )
  const wrong = wrongCount
  const todayTotal = totals.today + wrong

  return (
    <div className="learning-view">
      <AppHeader active="learning" subtitle={t('把想学的东西组织成项目')} onNavigate={onNavigate}>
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

      <main className="learning-main pv-overview">
        <section className="pv-page-head">
          <div>
            <h1>{t('学习')}</h1>
            <p className="pv-summary">
              <span className="pv-num">{active.length}</span> {t('个进行中项目')} ·{' '}
              <span className="pv-num">{totals.bookCount}</span> {t('本书')} · {t('今日')}{' '}
              <span className="pv-num">{todayTotal}</span> {t('项')}
            </p>
          </div>
          <div className="pv-head-actions">
            <FeatureHint
              as="button"
              message={t('选择要读的书，写下这个项目的学习目标。')}
              type="button"
              className="pv-primary"
              disabled={books.length === 0}
              onClick={() => setDialogOpen(true)}
            >
              {t('新建项目')}
            </FeatureHint>
          </div>
        </section>

        <section className="pv-today" aria-label={t('今日学习')}>
          <div>
            <p className="pv-kicker">{t('今天')}</p>
            <p className="pv-today-title">
              {todayTotal > 0
                ? t('{concepts} 个概念到期 · {chapters} 章待检验{wrong}', {
                    concepts: totals.due,
                    chapters: totals.pending,
                    wrong: wrong > 0 ? t(' · {count} 道错题', { count: wrong }) : '',
                  })
                : t('今天没有到期复习，也没有待检验章节')}
            </p>
            <FeatureHintLine className="pv-today-sub">
              {t('从今天最值得做的一项开始。')}
            </FeatureHintLine>
            {wrongError && (
              <p className="pv-today-error">
                {t('错题数量读取失败：{error}', { error: wrongError })}
              </p>
            )}
          </div>
          <span className="pv-grow" />
          {books.length > 0 ? (
            <FeatureHint
              as="button"
              message={t('打开当天的练习流程，直接看到下一步。')}
              type="button"
              className="pv-primary"
              disabled={loading || !!error}
              onClick={() => onStartToday(todayProject(projects)?.id ?? null)}
            >
              {t('开始今日学习')}
            </FeatureHint>
          ) : (
            <FeatureHint
              as="button"
              message={t('选择要读的书，写下这个项目的学习目标。')}
              type="button"
              className="pv-primary"
              disabled={books.length === 0}
              onClick={() => setDialogOpen(true)}
            >
              {t('新建第一个项目')}
            </FeatureHint>
          )}
        </section>

        {error && (
          <p className="pv-error" role="alert">
            {error}
          </p>
        )}

        <div className="pv-section-head">
          <h2>
            {t('项目')}
            <FeatureHintInfo
              feature={t('项目')}
              message={t('把一个学习目标和要读的书放在一起。')}
            />
          </h2>
          <div className="pv-segments" role="group" aria-label={t('项目筛选')}>
            <FeatureHint
              as="button"
              message={t('切换查看进行中的项目或全部项目。')}
              type="button"
              aria-pressed={!includeArchived}
              className={!includeArchived ? 'is-active' : ''}
              onClick={() => setIncludeArchived(false)}
            >
              {t('进行中 {count}', { count: active.length })}
            </FeatureHint>
            <FeatureHint
              as="button"
              message={t('切换查看进行中的项目或全部项目。')}
              type="button"
              aria-pressed={includeArchived}
              className={includeArchived ? 'is-active' : ''}
              onClick={() => setIncludeArchived(true)}
            >
              {t('全部 {count}', { count: projects.length })}
            </FeatureHint>
          </div>
        </div>

        {loading ? (
          <p className="pv-empty">{t('正在读取项目…')}</p>
        ) : books.length === 0 ? (
          <section className="pv-empty-state">
            <h3>{t('书库还是空的')}</h3>
            <p>{t('先导入一本书，再把它组织成项目。')}</p>
            <button type="button" className="pv-primary" onClick={() => onNavigate('library')}>
              {t('去书库导入')}
            </button>
          </section>
        ) : projects.length === 0 ? (
          <section className="pv-empty-state">
            <h3>{t('还没有学习项目')}</h3>
            <p>{t('项目可以只绑一本书，也可以围绕一个主题绑多本。')}</p>
            <FeatureHint
              as="button"
              message={t('选择要读的书，写下这个项目的学习目标。')}
              type="button"
              className="pv-primary"
              onClick={() => setDialogOpen(true)}
            >
              {t('新建项目')}
            </FeatureHint>
          </section>
        ) : (
          <div className="pv-grid">
            {visible.map((project) => {
              const readPercent = percent(project.readChapters, project.chapterCount)
              const solidPercent = percent(project.solidPlus, project.conceptCount)
              return (
                <article
                  key={project.id}
                  className={`pv-card${project.status === 'archived' ? ' is-archived' : ''}`}
                >
                  <div className="pv-card-top">
                    <span
                      className={`pv-chip ${project.kind === 'multi' ? 'is-multi' : 'is-single'}`}
                    >
                      {project.kind === 'multi' ? t('多书项目') : t('单书项目')}
                    </span>
                    {project.status === 'archived' ? (
                      <span className="pv-chip is-muted">{t('已归档')}</span>
                    ) : null}
                    <span className="pv-faint">
                      {t('{books} 本书 · {chapters} 章', {
                        books: project.bookCount,
                        chapters: project.chapterCount,
                      })}
                    </span>
                  </div>
                  <h3>{project.title}</h3>
                  <p className="pv-goal">
                    {project.goal || t('还没有写目标；进项目设置补一句「学完能做什么」。')}
                  </p>
                  <div className="pv-shelf" aria-hidden="true">
                    {project.books.slice(0, 4).map((book, index) => (
                      <span
                        key={book.bookId}
                        className="pv-spine"
                        style={{ background: SPINE_COLORS[index % SPINE_COLORS.length] }}
                      >
                        {book.title.slice(0, 1)}
                      </span>
                    ))}
                    {project.bookCount > 4 ? (
                      <span className="pv-spine-more">
                        {t('+{count}', { count: project.bookCount - 4 })}
                      </span>
                    ) : null}
                  </div>
                  <div className="pv-metrics">
                    <div>
                      <span className="pv-num">{readPercent}%</span>
                      <span className="pv-label">{t('读完')}</span>
                    </div>
                    <div>
                      <span className="pv-num">{solidPercent}%</span>
                      <span className="pv-label">{t('扎实以上')}</span>
                    </div>
                    <div>
                      <span className="pv-num">{project.due}</span>
                      <span className="pv-label">{t('今日到期')}</span>
                    </div>
                  </div>
                  <div className="pv-progress" aria-hidden="true">
                    <i style={{ width: `${readPercent}%` }} />
                  </div>
                  <div className="pv-card-foot">
                    <span className="pv-next">{nextActionOf(project, t)}</span>
                    <FeatureHint
                      as="button"
                      message={t('查看这个项目的书单、进度和下一步。')}
                      type="button"
                      className="pv-secondary"
                      onClick={() => onOpenProject(project.id)}
                    >
                      {project.status === 'archived' ? t('查看') : t('继续')}
                    </FeatureHint>
                  </div>
                </article>
              )
            })}
            {books.length > 0 && (
              <FeatureHint
                as="button"
                message={t('选择要读的书，写下这个项目的学习目标。')}
                type="button"
                className="pv-new-tile"
                onClick={() => setDialogOpen(true)}
              >
                <span>{t('＋ 新建项目')}</span>
                <span className="pv-faint">{t('选一本或多本书，给学习一个目标')}</span>
              </FeatureHint>
            )}
          </div>
        )}

        <section className="pv-recent" aria-label={t('最近')}>
          <div className="pv-section-head">
            <h2>
              {t('最近')}
              <FeatureHintInfo feature={t('最近')} message={t('回看近期阅读、练习和项目动态。')} />
            </h2>
            <span className="pv-faint">{t('全部项目')}</span>
          </div>
          {activity.length === 0 ? (
            <p className="pv-empty">{t('读完一章、讲一遍或新建项目后，这里会有记录。')}</p>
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
                    <span className="pv-row-meta">
                      {row.projectTitle ? `${row.projectTitle} · ` : ''}
                      {row.detail}
                    </span>
                  </div>
                  {row.projectId ? (
                    <FeatureHint
                      as="button"
                      message={t('查看这个项目的书单、进度和下一步。')}
                      type="button"
                      className="pv-link"
                      onClick={() => onOpenProject(row.projectId as string)}
                    >
                      {t('打开')}
                    </FeatureHint>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {dialogOpen && (
        <ProjectDialog
          books={books}
          onClose={() => setDialogOpen(false)}
          onSaved={(project) => {
            setDialogOpen(false)
            onOpenProject(project.id)
          }}
        />
      )}
    </div>
  )
}
