/**
 * 领域详情五个只读/半只读分区：概览、书单、概念、页面、掌握度。
 * 所有写操作由 DomainsPanel 传入的回调完成；这里不直接调 IPC。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useState } from 'react'
import type { Book } from '../../lib/types'
import type {
  DomainBookRow,
  DomainConceptRow,
  DomainMastery,
  DomainPageRow,
  DomainReviewItem,
  DomainRow,
  DomainTopicRow,
} from '../../lib/knowledge-api'
import { useI18n } from '../../lib/i18n'
import {
  CONCEPT_MODE_LABEL,
  MASTERY_LABEL,
  MASTERY_ORDER,
  PAGE_KIND_LABEL,
  ROLE_LABEL,
  conceptName,
  formatDate,
  formatDateTime,
  parseRules,
  rulesJsonOf,
  type BookRole,
  type ConceptMode,
  type MasteryState,
} from './domain-utils'

/* ---------------------------------------------------------------- 概览 */

interface OverviewProps {
  domain: DomainRow
  books: DomainBookRow[]
  topics: DomainTopicRow[]
  pages: DomainPageRow[]
  /** 编译入口；归档或没有书单时为 undefined，按钮给出原因而非假操作。 */
  onCompile?(): void
  compileBusy?: boolean
  compileStage?: string | null
  compileDisabledHint?: string | null
  /** 平台不具备编译能力时整个入口不渲染，不是置灰。 */
  compileAvailable?: boolean
}

export const DomainOverviewTab = ({
  domain,
  books,
  topics,
  pages,
  onCompile,
  compileBusy = false,
  compileStage = null,
  compileDisabledHint = null,
  compileAvailable = true,
}: OverviewProps) => {
  const { t } = useI18n()
  const rules = parseRules(rulesJsonOf(domain))
  const rulesVersion =
    rules.version ?? (Number.isFinite(domain.rulesVersion) ? domain.rulesVersion : null)
  const coreBooks = books.filter((book) => book.role === 'core')
  const adjacentBooks = books.filter((book) => book.role === 'adjacent')
  const stalePages = pages.filter((page) => page.stale)
  const sumWeight = (rows: DomainBookRow[]) =>
    Math.round(rows.reduce((total, row) => total + row.weight, 0) * 10) / 10

  return (
    <div className="domains-tab-body">
      <div className="domains-stats">
        <div className="domains-stat">
          <span>{t('书数')}</span>
          <strong>{books.length}</strong>
        </div>
        <div className="domains-stat">
          <span>{t('核心书数')}</span>
          <strong>{coreBooks.length}</strong>
        </div>
        <div className="domains-stat">
          <span>{t('主题数')}</span>
          <strong>{topics.length}</strong>
        </div>
        <div className="domains-stat">
          <span>{t('页面数')}</span>
          <strong>{pages.length}</strong>
        </div>
        <div className={`domains-stat ${stalePages.length > 0 ? 'is-warn' : ''}`}>
          <span>{t('待重编页数')}</span>
          <strong>{stalePages.length}</strong>
        </div>
        <div className="domains-stat is-text">
          <span>{t('角色权重')}</span>
          <strong>
            {t('核心 {core} / 邻近 {adjacent}', {
              core: sumWeight(coreBooks),
              adjacent: sumWeight(adjacentBooks),
            })}
          </strong>
        </div>
      </div>

      <section className="domains-block" aria-label={t('领域范围与规则')}>
        <h3>{t('范围与规则')}</h3>
        <dl className="domains-rules">
          <div>
            <dt>{t('规则版本')}</dt>
            <dd>{rulesVersion ?? '—'}</dd>
          </div>
          <div>
            <dt>{t('主题上限')}</dt>
            <dd>{rules.max === null ? t('未设置') : rules.max}</dd>
          </div>
          <div>
            <dt>{t('主题最少实体')}</dt>
            <dd>{rules.minEntities === null ? t('未设置') : rules.minEntities}</dd>
          </div>
          <div>
            <dt>{t('偏好关系类型')}</dt>
            <dd>
              {rules.preferRelationTypes.length === 0
                ? t('未设置')
                : rules.preferRelationTypes.join('、')}
            </dd>
          </div>
        </dl>
        <p className="domains-note">
          {t('规则以 JSON 存库，未知字段会原样保留；这里只展示常用三项。')}
        </p>
      </section>

      <section className="domains-block" aria-label={t('主题地图')}>
        <h3>{t('主题地图')}</h3>
        {topics.length === 0 ? (
          <p className="domains-muted">
            {compileAvailable
              ? t('还没有主题。编译领域后会按规则聚类出主题。')
              : t('还没有主题。主题在桌面端编译领域时按规则聚类生成。')}
          </p>
        ) : (
          <ul className="domains-chip-list">
            {topics.map((topic) => (
              <li key={topic.id} className="domains-chip">
                <span>{topic.title || topic.slug}</span>
                <small>
                  {t('{count} 个实体 · 权重 {weight}', {
                    count: topic.entityIds.length,
                    weight: Math.round(topic.weight * 10) / 10,
                  })}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="domains-block" aria-label={t('领域页')}>
        <div className="domains-block-head">
          <h3>{t('领域页')}</h3>
          {compileAvailable ? (
            <FeatureHint
              as="button"
              message={t('根据书单和概念整理领域概览与主题页。')}
              type="button"
              className="domains-primary"
              disabled={!onCompile || compileBusy}
              onClick={onCompile}
            >
              {compileBusy ? t('正在编译…') : t('编译领域')}
            </FeatureHint>
          ) : null}
        </div>
        {pages.length === 0 ? (
          <p className="domains-empty">
            {compileAvailable
              ? t('还没有领域页，先编译或添加书')
              : t('还没有领域页。请在桌面端编译后导出领域包，再在本机导入。')}
          </p>
        ) : (
          <>
            <ul className="domains-page-list">
              {pages.slice(0, 8).map((page) => (
                <li key={page.id}>
                  <span className={`domains-kind is-${page.kind}`}>
                    {t(PAGE_KIND_LABEL[page.kind])}
                  </span>
                  <span className="domains-page-path">{page.path}</span>
                  {page.stale ? <span className="domains-tag is-warn">{t('待重编')}</span> : null}
                  <span className="domains-muted">v{page.version}</span>
                </li>
              ))}
            </ul>
            <p className="domains-note">{t('同一批页面在「页面」分区可预览 Markdown 原文。')}</p>
          </>
        )}
        {compileAvailable ? (
          <p className="domains-note" role={compileBusy ? 'status' : undefined}>
            {compileBusy
              ? t('正在编译：{stage}', { stage: compileStage ?? t('准备编译') })
              : !onCompile && compileDisabledHint
                ? compileDisabledHint
                : t('编译会用书里的概念与出处生成概览与主题页；只写领域页，不改书里的内容。')}
          </p>
        ) : null}
      </section>
    </div>
  )
}

/* ---------------------------------------------------------------- 书单 */

interface BooksTabProps {
  rows: DomainBookRow[]
  library: Book[]
  busy: boolean
  /** 移动端只读：隐藏添加/改角色/改权重/移除入口。 */
  readOnly?: boolean
  onAdd(input: { bookId: string; role: BookRole; weight: number }): Promise<boolean>
  onUpdate(bookId: string, role: BookRole, weight: number): Promise<void>
  onRemove(bookId: string): Promise<void>
}

export const DomainBooksTab = ({
  rows,
  library,
  busy,
  readOnly = false,
  onAdd,
  onUpdate,
  onRemove,
}: BooksTabProps) => {
  const { t } = useI18n()
  const [addId, setAddId] = useState('')
  const [addRole, setAddRole] = useState<BookRole>('core')
  const [addWeight, setAddWeight] = useState('1')
  const [drafts, setDrafts] = useState<Record<string, string>>({})

  const available = library.filter((book) => !rows.some((row) => row.bookId === book.id))
  const titleOf = (bookId: string) => library.find((book) => book.id === bookId)?.title ?? bookId
  const weightOf = (row: DomainBookRow) => {
    const draft = drafts[row.bookId]
    const value = draft === undefined ? row.weight : Number(draft)
    return { draft: draft ?? String(row.weight), value }
  }
  const invalidWeight = (value: number) => !Number.isFinite(value) || value < 0.1 || value > 2

  const submitAdd = async () => {
    if (!addId) return
    const weight = Number(addWeight)
    if (invalidWeight(weight)) return
    const done = await onAdd({ bookId: addId, role: addRole, weight })
    if (done) {
      setAddId('')
      setAddWeight('1')
    }
  }

  return (
    <div className="domains-tab-body">
      {readOnly ? null : (
        <section className="domains-block" aria-label={t('添加书')}>
          <h3>{t('添加书')}</h3>
          {available.length === 0 ? (
            <p className="domains-muted">{t('书库里的书都已在书单中。')}</p>
          ) : (
            <div className="domains-inline-form">
              <label className="domains-field">
                <span>{t('书')}</span>
                <select
                  value={addId}
                  disabled={busy}
                  onChange={(event) => setAddId(event.target.value)}
                >
                  <option value="">{t('选择一本书')}</option>
                  {available.map((book) => (
                    <option key={book.id} value={book.id}>
                      {book.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="domains-field">
                <span>{t('角色')}</span>
                <select
                  value={addRole}
                  disabled={busy}
                  onChange={(event) => setAddRole(event.target.value as BookRole)}
                >
                  <option value="core">{t(ROLE_LABEL.core)}</option>
                  <option value="adjacent">{t(ROLE_LABEL.adjacent)}</option>
                </select>
              </label>
              <label className="domains-field">
                <span>{t('权重（0.1–2）')}</span>
                <input
                  type="number"
                  min={0.1}
                  max={2}
                  step={0.1}
                  value={addWeight}
                  disabled={busy}
                  onChange={(event) => setAddWeight(event.target.value)}
                />
              </label>
              <FeatureHint
                as="button"
                message={t('将这本书加入领域，作为整理主题的来源。')}
                type="button"
                className="domains-primary"
                disabled={busy || !addId || invalidWeight(Number(addWeight))}
                onClick={() => void submitAdd()}
              >
                {t('加入书单')}
              </FeatureHint>
            </div>
          )}
          <p className="domains-note">
            {t(
              '核心书参与主题归纳，邻近书只提供对照；权重范围 0.1–2。书单变化会把该领域页标为待重编。',
            )}
          </p>
        </section>
      )}

      <section className="domains-block" aria-label={t('书单')}>
        <h3>{t('书单')}</h3>
        {rows.length === 0 ? (
          <p className="domains-muted">
            {readOnly
              ? t('书单还是空的。请在桌面端把书加入领域后导出领域包，再在本机导入。')
              : t('书单还是空的。先加入至少两本书，领域才有跨书内容。')}
          </p>
        ) : (
          <ul className="domains-book-list">
            {rows.map((row) => {
              const { draft, value } = weightOf(row)
              const changed = Math.abs(value - row.weight) > 0.0001 && !invalidWeight(value)
              return (
                <li key={row.bookId} className="domains-book-row">
                  <div className="domains-book-main">
                    <strong>{row.title || titleOf(row.bookId)}</strong>
                    <span className={`domains-tag is-${row.role}`}>{t(ROLE_LABEL[row.role])}</span>
                  </div>
                  <label className="domains-field is-inline">
                    <span>{t('权重')}</span>
                    <input
                      className="domains-weight"
                      type="number"
                      min={0.1}
                      max={2}
                      step={0.1}
                      value={draft}
                      disabled={busy || readOnly}
                      aria-label={t('「{title}」的权重', {
                        title: row.title || titleOf(row.bookId),
                      })}
                      onChange={(event) =>
                        setDrafts((current) => ({ ...current, [row.bookId]: event.target.value }))
                      }
                    />
                  </label>
                  {readOnly ? null : (
                    <div className="domains-row-actions">
                      <FeatureHint
                        as="button"
                        message={t('调整这本书在归纳领域主题时的角色。')}
                        type="button"
                        className="domains-link"
                        disabled={busy || row.role === 'core'}
                        aria-pressed={row.role === 'core'}
                        onClick={() => void onUpdate(row.bookId, 'core', row.weight)}
                      >
                        {t('设为核心')}
                      </FeatureHint>
                      <FeatureHint
                        as="button"
                        message={t('调整这本书在归纳领域主题时的角色。')}
                        type="button"
                        className="domains-link"
                        disabled={busy || row.role === 'adjacent'}
                        aria-pressed={row.role === 'adjacent'}
                        onClick={() => void onUpdate(row.bookId, 'adjacent', row.weight)}
                      >
                        {t('设为邻近')}
                      </FeatureHint>
                      <FeatureHint
                        as="button"
                        message={t('保存这本书在整理领域主题时的相对分量。')}
                        type="button"
                        className="domains-link"
                        disabled={busy || !changed}
                        onClick={() => void onUpdate(row.bookId, row.role, value)}
                      >
                        {t('保存权重')}
                      </FeatureHint>
                      <FeatureHint
                        as="button"
                        message={t('将这本书移出领域，并标记相关页面待更新。')}
                        type="button"
                        className="domains-danger-link"
                        disabled={busy}
                        onClick={() => void onRemove(row.bookId)}
                      >
                        {t('移除')}
                      </FeatureHint>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ---------------------------------------------------------------- 概念 */

interface ConceptsTabProps {
  rows: DomainConceptRow[]
  normalized: string[]
  busy: boolean
  /** 移动端只读：隐藏保存与改/移除入口。 */
  readOnly?: boolean
  onSet(entityId: string, mode: ConceptMode): Promise<boolean>
  onRemove(entityId: string): Promise<void>
}

export const DomainConceptsTab = ({
  rows,
  normalized,
  busy,
  readOnly = false,
  onSet,
  onRemove,
}: ConceptsTabProps) => {
  const { t } = useI18n()
  const [entityId, setEntityId] = useState('')
  const [mode, setMode] = useState<ConceptMode>('pin')

  const submit = async () => {
    const trimmed = entityId.trim()
    if (!trimmed) return
    const done = await onSet(trimmed, mode)
    if (done) setEntityId('')
  }

  return (
    <div className="domains-tab-body">
      {readOnly ? null : (
        <section className="domains-block" aria-label={t('钉选或排除概念')}>
          <h3>{t('钉选或排除概念')}</h3>
          <div className="domains-inline-form">
            <label className="domains-field is-grow">
              <span>{t('实体 ID')}</span>
              <input
                type="text"
                value={entityId}
                disabled={busy}
                placeholder={t('例如 entity:xxxx')}
                onChange={(event) => setEntityId(event.target.value)}
              />
            </label>
            <label className="domains-field">
              <span>{t('模式')}</span>
              <select
                value={mode}
                disabled={busy}
                onChange={(event) => setMode(event.target.value as ConceptMode)}
              >
                <option value="pin">{t(CONCEPT_MODE_LABEL.pin)}</option>
                <option value="exclude">{t(CONCEPT_MODE_LABEL.exclude)}</option>
              </select>
            </label>
            <FeatureHint
              as="button"
              message={t('保存这个概念是否应进入领域。')}
              type="button"
              className="domains-primary"
              disabled={busy || entityId.trim() === ''}
              onClick={() => void submit()}
            >
              {t('保存取舍')}
            </FeatureHint>
          </div>
          <p className="domains-note">
            {t('实体 ID 可从概念页复制；已合并的实体会沿合并链归一到目标实体，不会写入旧 ID。')}
          </p>
        </section>
      )}

      <section className="domains-block" aria-label={t('概念取舍')}>
        <h3>{t('概念取舍')}</h3>
        {rows.length === 0 ? (
          <p className="domains-muted">
            {readOnly
              ? t('还没有钉选或排除的概念。概念取舍在桌面端设置，随领域包一起导入。')
              : t('还没有钉选或排除的概念。钉选的概念一定会进入领域，排除的不会出现。')}
          </p>
        ) : (
          <ul className="domains-concept-list">
            {rows.map((row) => (
              <li key={row.entityId} className="domains-concept-row">
                <div className="domains-concept-main">
                  <strong>{conceptName(row)}</strong>
                  <span className={`domains-tag is-${row.mode}`}>
                    {t(CONCEPT_MODE_LABEL[row.mode])}
                  </span>
                  {normalized.includes(row.entityId) ? (
                    <span className="domains-tag is-normalized">{t('已归一')}</span>
                  ) : null}
                </div>
                <span className="domains-mono">{row.entityId}</span>
                {row.note ? <p className="domains-concept-note">{row.note}</p> : null}
                {readOnly ? null : (
                  <div className="domains-row-actions">
                    <FeatureHint
                      as="button"
                      message={t('保存这个概念是否应进入领域。')}
                      type="button"
                      className="domains-link"
                      disabled={busy || row.mode === 'pin'}
                      onClick={() => void onSet(row.entityId, 'pin')}
                    >
                      {t('改为钉选')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('保存这个概念是否应进入领域。')}
                      type="button"
                      className="domains-link"
                      disabled={busy || row.mode === 'exclude'}
                      onClick={() => void onSet(row.entityId, 'exclude')}
                    >
                      {t('改为排除')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('取消对该概念的手动取舍。')}
                      type="button"
                      className="domains-danger-link"
                      disabled={busy}
                      onClick={() => void onRemove(row.entityId)}
                    >
                      {t('移除')}
                    </FeatureHint>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

/* ---------------------------------------------------------------- 页面 */

interface PagesTabProps {
  pages: DomainPageRow[]
  preview: DomainPageRow | null
  previewBusy: boolean
  onPreview(path: string): void
  onClosePreview(): void
  /** 平台不具备编译能力时，空态改为指引桌面端导出，而不是让用户去编译。 */
  compileAvailable?: boolean
}

export const DomainPagesTab = ({
  pages,
  preview,
  previewBusy,
  onPreview,
  onClosePreview,
  compileAvailable = true,
}: PagesTabProps) => {
  const { t } = useI18n()
  return (
    <div className="domains-tab-body">
      <section className="domains-block" aria-label={t('领域页')}>
        <div className="domains-block-head">
          <h3>{t('领域页')}</h3>
          <span className="domains-muted">{t('共 {count} 页', { count: pages.length })}</span>
        </div>
        {pages.length === 0 ? (
          <p className="domains-empty">
            {compileAvailable
              ? t('还没有领域页，先编译或添加书')
              : t('还没有领域页。请在桌面端编译后导出领域包，再在本机导入。')}
          </p>
        ) : (
          <div className="domains-table-wrap">
            <table className="domains-table">
              <thead>
                <tr>
                  <th scope="col">{t('类型')}</th>
                  <th scope="col">{t('路径')}</th>
                  <th scope="col">{t('版本')}</th>
                  <th scope="col">{t('状态')}</th>
                  <th scope="col">{t('更新时间')}</th>
                  <th scope="col">{t('原文')}</th>
                </tr>
              </thead>
              <tbody>
                {pages.map((page) => (
                  <tr key={page.id}>
                    <td>
                      <span className={`domains-kind is-${page.kind}`}>
                        {t(PAGE_KIND_LABEL[page.kind])}
                      </span>
                    </td>
                    <td>
                      <span className="domains-mono">{page.path}</span>
                      {page.title ? <span className="domains-page-title">{page.title}</span> : null}
                    </td>
                    <td>v{page.version}</td>
                    <td>
                      {page.stale ? (
                        <span className="domains-tag is-warn">{t('待重编')}</span>
                      ) : (
                        <span className="domains-muted">{t('最新')}</span>
                      )}
                    </td>
                    <td>{formatDateTime(page.updatedAt)}</td>
                    <td>
                      <FeatureHint
                        as="button"
                        message={t('展开或收起领域页的原文预览。')}
                        type="button"
                        className="domains-link"
                        disabled={previewBusy}
                        onClick={() => onPreview(page.path)}
                      >
                        {preview?.path === page.path ? t('收起') : t('预览')}
                      </FeatureHint>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {preview ? (
        <section className="domains-block domains-preview" aria-label={t('页面原文预览')}>
          <div className="domains-block-head">
            <h3>{preview.title || preview.path}</h3>
            <FeatureHint
              as="button"
              message={t('展开或收起领域页的原文预览。')}
              type="button"
              className="domains-link"
              onClick={onClosePreview}
            >
              {t('关闭预览')}
            </FeatureHint>
          </div>
          <pre className="domains-preview-text">{preview.content}</pre>
        </section>
      ) : null}
    </div>
  )
}

/* ---------------------------------------------------------------- 掌握度 */

interface MasteryTabProps {
  mastery: DomainMastery | null
  queue: DomainReviewItem[]
  busy: boolean
  onRefresh(): void
  /** 领域页入口：带着本领域实体去学习页筛选复习；不改 due 与 FSRS。 */
  onReviewDomain?(): void
}

export const DomainMasteryTab = ({
  mastery,
  queue,
  busy,
  onRefresh,
  onReviewDomain,
}: MasteryTabProps) => {
  const { t } = useI18n()
  const stateLabel = (state: string): string => MASTERY_LABEL[state as MasteryState] ?? state

  return (
    <div className="domains-tab-body">
      <section className="domains-block" aria-label={t('领域掌握度')}>
        <div className="domains-block-head">
          <div>
            <h3>{t('领域掌握度')}</h3>
            <FeatureHintLine className="domains-note">
              {t('查看领域概念的学习表现和已到期的回顾。')}
            </FeatureHintLine>
            <p className="domains-note">
              {t('只读视图：聚合实体的既有证据，不写掌握度、不改复习排期。')}
            </p>
          </div>
          <FeatureHint
            as="button"
            message={t('重新读取本领域的学习表现与到期概念。')}
            type="button"
            className="domains-link"
            disabled={busy}
            onClick={onRefresh}
          >
            {busy ? t('正在读取…') : t('刷新')}
          </FeatureHint>
        </div>

        {mastery === null ? (
          <p className="domains-empty">
            {busy ? t('正在读取领域掌握度…') : t('还没有读到领域掌握度。')}
          </p>
        ) : (
          <>
            <div className="domains-stats is-five">
              {MASTERY_ORDER.map((state) => (
                <div key={state} className={`domains-stat is-${state}`}>
                  <span>{t(MASTERY_LABEL[state])}</span>
                  <strong>{mastery.buckets[state]}</strong>
                </div>
              ))}
            </div>
            <p className="domains-note">
              {t('范围 {total} 个实体；未检验显示为「未检验」，不记 0 分。', {
                total: mastery.total,
              })}
            </p>

            {mastery.entities.length === 0 ? (
              <p className="domains-empty">
                {t('领域里还没有实体。加入书并编译后，这里会显示聚合掌握度。')}
              </p>
            ) : (
              <div className="domains-table-wrap">
                <table className="domains-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('概念')}</th>
                      <th scope="col">{t('状态')}</th>
                      <th scope="col">{t('掌握度')}</th>
                      <th scope="col">{t('置信度')}</th>
                      <th scope="col">{t('证据')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mastery.entities.map((entity) => (
                      <tr key={entity.entityId}>
                        <td>
                          <span className="domains-concept-name">{entity.name}</span>
                          {entity.lowConfidence ? (
                            <span className="domains-tag is-warn">{t('低置信')}</span>
                          ) : null}
                        </td>
                        <td>
                          <span className={`domains-state is-${entity.state}`}>
                            {t(stateLabel(entity.state))}
                          </span>
                        </td>
                        <td>
                          {entity.value === null ? (
                            <span className="domains-muted">{t('未检验')}</span>
                          ) : (
                            Math.round(entity.value)
                          )}
                        </td>
                        <td>{Math.round(entity.confidence * 100)}%</td>
                        <td>{entity.evidenceCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      <section className="domains-block" aria-label={t('到期复习')}>
        <div className="domains-block-head">
          <h3>{t('到期复习')}</h3>
          {onReviewDomain ? (
            <FeatureHint
              as="button"
              message={t('到学习页回顾这个领域已到期的概念。')}
              type="button"
              className="domains-link"
              disabled={busy || queue.length === 0}
              onClick={onReviewDomain}
            >
              {t('复习本领域（{count} 项）', { count: queue.length })}
            </FeatureHint>
          ) : null}
        </div>
        {queue.length === 0 ? (
          <p className="domains-muted">{t('本领域今天没有到期复习。')}</p>
        ) : (
          <>
            <ul className="domains-review-list">
              {queue.map((item) => (
                <li key={item.id}>
                  <strong>{item.entityName}</strong>
                  <span className="domains-muted">{t(stateLabel(item.state))}</span>
                  <span>{t('{date} 到期', { date: formatDate(item.dueAt) })}</span>
                  <span className="domains-muted">
                    {t('间隔 {days} 天 · 已复习 {reps} 次', {
                      days: Math.round(item.intervalDays),
                      reps: item.reps,
                    })}
                  </span>
                </li>
              ))}
            </ul>
            <p className="domains-note">
              {t('这里只列出本领域成员的到期项；复习仍在学习页按实体进行，排期不受领域筛选影响。')}
            </p>
          </>
        )}
      </section>
    </div>
  )
}
