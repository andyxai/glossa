/**
 * 领域面板：列表、新建、归档/删除、详情五个分区与领域包导入导出。
 *
 * 只经 knowledge-api.ts 调 IPC；编译、掌握度写入都不在这里发生。
 * 任何异步失败都落到顶部错误条，不静默忽略。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import type { Book } from '../../lib/types'
import {
  addDomainBook,
  archiveDomain,
  createDomain,
  deleteDomain,
  exportDomainPack,
  getDomainMastery,
  getDomainPage,
  importDomainPack,
  listDomainBooks,
  listDomainConcepts,
  listDomainPages,
  listDomainReviewQueue,
  listDomains,
  listDomainTopics,
  removeDomainBook,
  removeDomainConcept,
  setDomainConcept,
  type DomainBookRow,
  type DomainConceptRow,
  type DomainMastery,
  type DomainPageRow,
  type DomainPackReport,
  type DomainReviewItem,
  type DomainRow,
  type DomainTopicRow,
} from '../../lib/knowledge-api'
import { useI18n } from '../../lib/i18n'
import { platformCapabilities } from '../../lib/capabilities'
import { ConfirmDialog } from '../ConfirmDialog'
import {
  DomainBooksTab,
  DomainConceptsTab,
  DomainMasteryTab,
  DomainOverviewTab,
  DomainPagesTab,
} from './DomainTabs'
import {
  RELATION_TYPES,
  buildRulesJson,
  conceptName,
  downloadTextFile,
  formatDate,
  messageOf,
  missingBookLabel,
  missingBookReadonly,
  packFileName,
  type BookRole,
  type ConceptMode,
  type DomainCompileHandler,
} from './domain-utils'
import { PanelHeader } from '../ui'
import { tabNavigationIndex } from '../ui/dialog.ts'
import './domains-panel.css'

interface Props {
  books: Book[]
  /** 移动端只读：可浏览、检索与导入领域包；新建/编译/导出/改书单/改取舍/归档/删除入口不渲染。 */
  readOnly?: boolean
  /** 领域筛选复习入口：只把实体范围带到学习页，不改任何复习数据。 */
  onReviewDomain?(scope: { domainId: string; name: string; entityIds: string[] }): void
  /** 领域编译入口；由组合层提供，未注入时概览里的编译按钮不可用。 */
  onCompileDomain?: DomainCompileHandler
}

type Tab = 'overview' | 'books' | 'concepts' | 'pages' | 'mastery'

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'overview', label: '概览' },
  { id: 'books', label: '书单' },
  { id: 'concepts', label: '概念' },
  { id: 'pages', label: '页面' },
  { id: 'mastery', label: '掌握度' },
]

const DEFAULT_FORM = {
  name: '',
  description: '',
  max: 8,
  minEntities: 3,
  types: ['前置'] as string[],
}

export const DomainsPanel = ({
  books,
  readOnly = false,
  onReviewDomain,
  onCompileDomain,
}: Props) => {
  const { t } = useI18n()
  const [domains, setDomains] = useState<DomainRow[]>([])
  const [includeArchived, setIncludeArchived] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [packBusy, setPackBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(DEFAULT_FORM)
  const [deleteTarget, setDeleteTarget] = useState<DomainRow | null>(null)
  const [report, setReport] = useState<DomainPackReport | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)

  const selected = useMemo(
    () => domains.find((domain) => domain.id === selectedId) ?? null,
    [domains, selectedId],
  )

  const maxValid = Number.isInteger(form.max) && form.max >= 3 && form.max <= 24
  const minValid =
    Number.isInteger(form.minEntities) && form.minEntities >= 2 && form.minEntities <= 8
  const canCreate = form.name.trim().length > 0 && maxValid && minValid && !busy

  const loadDomains = async (preferId?: string | null) => {
    setLoading(true)
    try {
      const rows = await listDomains(includeArchived)
      setDomains(rows)
      setSelectedId((current) => {
        const wanted = preferId === undefined ? current : preferId
        if (wanted && rows.some((row) => row.id === wanted)) return wanted
        return rows[0]?.id ?? null
      })
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadDomains()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [includeArchived])

  const submitCreate = async () => {
    const name = form.name.trim()
    if (!name) {
      setError(t('领域名称不能为空。'))
      return
    }
    if (!maxValid || !minValid) {
      setError(t('主题上限需在 3–24 之间，主题最少实体需在 2–8 之间。'))
      return
    }
    setBusy(true)
    try {
      const created = await createDomain({
        name,
        description: form.description.trim(),
        rulesJson: buildRulesJson({
          max: form.max,
          minEntities: form.minEntities,
          preferRelationTypes: form.types,
        }),
      })
      setCreating(false)
      setForm(DEFAULT_FORM)
      setNotice(t('已创建领域「{name}」。', { name: created.name }))
      await loadDomains(created.id)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const toggleArchive = async (domain: DomainRow) => {
    setBusy(true)
    try {
      const archived = domain.status !== 'archived'
      await archiveDomain(domain.id, archived)
      setNotice(
        archived
          ? t('已归档「{name}」，页面仍会保留。', { name: domain.name })
          : t('已恢复「{name}」。', { name: domain.name }),
      )
      await loadDomains(domain.id)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    const target = deleteTarget
    if (!target) return
    setBusy(true)
    try {
      await deleteDomain(target.id)
      setDeleteTarget(null)
      setNotice(t('已删除领域「{name}」；书本身不受影响。', { name: target.name }))
      await loadDomains(null)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const exportPack = async (domain: DomainRow) => {
    setPackBusy(true)
    try {
      const json = await exportDomainPack(domain.id)
      downloadTextFile(packFileName(domain.name), json)
      setNotice(t('已导出领域包「{name}」。', { name: domain.name }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPackBusy(false)
    }
  }

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    event.target.value = ''
    if (!file) return
    setPackBusy(true)
    setReport(null)
    try {
      const json = await file.text()
      const imported = await importDomainPack({ json, mode: 'rename' })
      setReport(imported)
      setNotice(
        imported.domainName
          ? t('已导入领域「{name}」。', { name: imported.domainName })
          : t('已导入领域包；导入只新建副本，不覆盖现有领域。'),
      )
      await loadDomains()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPackBusy(false)
    }
  }

  const readonlyMissing =
    report !== null && report.missingBooks.some((item) => missingBookReadonly(item))

  return (
    <div className="domains-panel">
      <PanelHeader
        title={
          <>
            <span className="domains-kicker">{t('知识层')}</span>
            {t('领域')}
          </>
        }
        actions={
          <div className="domains-head-actions">
            <input
              ref={fileRef}
              className="domains-file-input"
              type="file"
              accept=".json,application/json"
              onChange={(event) => void handleFile(event)}
            />
            <FeatureHint
              as="button"
              message={t('从文件导入一个领域副本。')}
              type="button"
              className="domains-secondary"
              disabled={packBusy}
              onClick={() => fileRef.current?.click()}
            >
              {packBusy ? t('导入中…') : t('导入领域包')}
            </FeatureHint>
            {readOnly ? null : (
              <FeatureHint
                as="button"
                message={creating ? undefined : t('创建一个跨书主题，开始挑选书和概念。')}
                type="button"
                className="domains-primary"
                disabled={busy}
                onClick={() => {
                  setCreating((value) => !value)
                  setError(null)
                }}
              >
                {creating ? t('取消新建') : t('新建领域')}
              </FeatureHint>
            )}
          </div>
        }
      />
      <p className="domains-note">
        {platformCapabilities().learning
          ? t('领域把多本书的主题、概念与掌握度放在一起；页面由编译生成，概念取舍与书单由你决定。')
          : t('领域把多本书的主题与概念放在一起；页面在桌面端编译后导出，再在本机导入浏览。')}
      </p>

      {error ? (
        <p className="domains-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="domains-notice" role="status">
          {notice}
        </p>
      ) : null}

      {report ? (
        <section className="domains-report" aria-label={t('领域包导入报告')}>
          <div className="domains-report-head">
            <strong>{t('领域包导入完成')}</strong>
            <button type="button" className="domains-link" onClick={() => setReport(null)}>
              {t('关闭')}
            </button>
          </div>
          <ul className="domains-report-list">
            <li>{t('导入页面 {count} 页', { count: report.importedPages })}</li>
            <li>{t('绑定书籍 {count} 本', { count: report.importedBooks })}</li>
          </ul>
          {report.missingBooks.length > 0 ? (
            <div className="domains-report-warn">
              <span>{t('缺少来源书（相关页面只读，不会伪造书籍）：')}</span>
              <ul>
                {report.missingBooks.map((item, index) => (
                  <li key={`${missingBookLabel(item)}-${index}`}>{missingBookLabel(item)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {report.warnings.length > 0 ? (
            <div className="domains-report-warn">
              <span>{t('跳过或提示：')}</span>
              <ul>
                {report.warnings.map((warning, index) => (
                  <li key={`${warning}-${index}`}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {readonlyMissing ? (
            <p className="domains-note">
              {t('部分页面缺少来源书，标记为只读缺源；补齐书后可重新编译。')}
            </p>
          ) : null}
        </section>
      ) : null}

      {creating && !readOnly ? (
        <section className="domains-create" aria-label={t('新建领域')}>
          <div className="domains-create-grid">
            <label className="domains-field is-grow">
              <span>{t('名称')}</span>
              <input
                type="text"
                maxLength={120}
                value={form.name}
                disabled={busy}
                placeholder={t('例如 机器学习')}
                onChange={(event) =>
                  setForm((current) => ({ ...current, name: event.target.value }))
                }
              />
            </label>
            <label className="domains-field is-grow">
              <span>{t('描述')}</span>
              <input
                type="text"
                maxLength={200}
                value={form.description}
                disabled={busy}
                placeholder={t('可选：这个领域想回答什么问题')}
                onChange={(event) =>
                  setForm((current) => ({ ...current, description: event.target.value }))
                }
              />
            </label>
            <label className="domains-field">
              <span>{t('主题上限（3–24）')}</span>
              <input
                type="number"
                min={3}
                max={24}
                step={1}
                value={Number.isFinite(form.max) ? form.max : 0}
                disabled={busy}
                onChange={(event) =>
                  setForm((current) => ({ ...current, max: Number(event.target.value) }))
                }
              />
            </label>
            <label className="domains-field">
              <span>{t('主题最少实体（2–8）')}</span>
              <input
                type="number"
                min={2}
                max={8}
                step={1}
                value={Number.isFinite(form.minEntities) ? form.minEntities : 0}
                disabled={busy}
                onChange={(event) =>
                  setForm((current) => ({ ...current, minEntities: Number(event.target.value) }))
                }
              />
            </label>
          </div>
          <fieldset className="domains-types">
            <legend>{t('偏好关系类型')}</legend>
            {RELATION_TYPES.map((type) => (
              <label key={type} className="domains-check">
                <input
                  type="checkbox"
                  checked={form.types.includes(type)}
                  disabled={busy}
                  onChange={() =>
                    setForm((current) => ({
                      ...current,
                      types: current.types.includes(type)
                        ? current.types.filter((item) => item !== type)
                        : [...current.types, type],
                    }))
                  }
                />
                <span>{type}</span>
              </label>
            ))}
          </fieldset>
          <div className="domains-create-actions">
            <button
              type="button"
              className="domains-primary"
              disabled={!canCreate}
              onClick={() => void submitCreate()}
            >
              {busy ? t('创建中…') : t('创建领域')}
            </button>
            {!maxValid || !minValid ? (
              <span className="domains-muted">
                {t('主题上限需在 3–24 之间，主题最少实体需在 2–8 之间。')}
              </span>
            ) : (
              <span className="domains-muted">
                {t('规则以 JSON 存库；这里只填最常用的三项，其余字段可后续再改。')}
              </span>
            )}
          </div>
        </section>
      ) : null}

      <div className="domains-layout">
        <aside className="domains-sidebar" aria-label={t('领域列表')}>
          <div className="domains-filter" role="group" aria-label={t('领域筛选')}>
            <FeatureHint
              as="button"
              message={t('切换是否在列表中显示归档的领域。')}
              type="button"
              className="domains-filter-button"
              aria-pressed={!includeArchived}
              onClick={() => setIncludeArchived(false)}
            >
              {t('活跃')}
            </FeatureHint>
            <FeatureHint
              as="button"
              message={t('切换是否在列表中显示归档的领域。')}
              type="button"
              className="domains-filter-button"
              aria-pressed={includeArchived}
              onClick={() => setIncludeArchived(true)}
            >
              {t('包含归档')}
            </FeatureHint>
          </div>

          {loading && domains.length === 0 ? (
            <p className="domains-muted">{t('正在读取领域列表…')}</p>
          ) : domains.length === 0 ? (
            <div className="domains-empty-card">
              <p>
                {platformCapabilities().learning
                  ? t('还没有领域。领域能跨书归纳主题、比较说法，并给出聚合掌握度。')
                  : t(
                      '还没有领域。领域能跨书归纳主题、比较说法；请在桌面端编译后导出领域包，再在本机导入。',
                    )}
              </p>
              {readOnly ? null : (
                <>
                  <p className="domains-note">
                    {t(
                      '可以先新建一个领域再加书；也可以对助手说「把这两本书归到机器学习，别收深度学习」。',
                    )}
                  </p>
                  <FeatureHint
                    as="button"
                    message={t('创建一个跨书主题，开始挑选书和概念。')}
                    type="button"
                    className="domains-primary"
                    onClick={() => setCreating(true)}
                  >
                    {t('新建领域')}
                  </FeatureHint>
                </>
              )}
            </div>
          ) : (
            <ul className="domains-list">
              {domains.map((domain) => (
                <li key={domain.id}>
                  <FeatureHint
                    as="button"
                    message={t('打开领域详情，查看书单、主题和页面。')}
                    type="button"
                    className={`domains-item ${domain.id === selectedId ? 'is-active' : ''}`}
                    aria-current={domain.id === selectedId ? 'true' : undefined}
                    onClick={() => setSelectedId(domain.id)}
                  >
                    <span className="domains-item-name">
                      {domain.name}
                      {domain.status === 'archived' ? (
                        <span className="domains-tag">{t('已归档')}</span>
                      ) : null}
                    </span>
                    <span className="domains-item-meta">
                      {t('{books} 本书 · {topics} 个主题', {
                        books: domain.bookCount,
                        topics: domain.topicCount,
                      })}
                    </span>
                    <span className="domains-item-meta">
                      {t('更新于 {date}', { date: formatDate(domain.updatedAt) })}
                    </span>
                  </FeatureHint>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="domains-detail" aria-label={t('领域详情')}>
          {selected ? (
            <DomainDetail
              key={selected.id}
              domain={selected}
              library={books}
              busy={busy || packBusy}
              readOnly={readOnly}
              onError={setError}
              onNotice={setNotice}
              onChanged={() => {
                void loadDomains(selected.id)
              }}
              onArchive={(domain) => void toggleArchive(domain)}
              onDelete={setDeleteTarget}
              onExport={(domain) => void exportPack(domain)}
              onReviewDomain={onReviewDomain}
              onCompileDomain={onCompileDomain}
            />
          ) : (
            <div className="domains-placeholder">
              <p>
                {platformCapabilities().learning
                  ? t('选择左侧的领域查看概览、书单、概念、页面与掌握度。')
                  : t('选择一个领域查看概览、书单、概念与页面。')}
              </p>
              {readOnly ? null : (
                <p className="domains-note">
                  {t('新建领域后先加入至少两本书，再编译；未编译前概览里的页面数会是 0。')}
                </p>
              )}
            </div>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget ? t('删除领域「{name}」？', { name: deleteTarget.name }) : t('删除领域？')
        }
        description={
          <p>
            {t(
              '会删除该领域的书单、概念取舍、主题与页面；书本身与学习记录不受影响。此操作不可撤销。',
            )}
          </p>
        }
        confirmLabel={t('删除')}
        cancelLabel={t('取消')}
        busy={busy}
        busyLabel={t('删除中…')}
        tone="danger"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  )
}

/* ---------------------------------------------------------------- 详情 */

interface DetailProps {
  domain: DomainRow
  library: Book[]
  busy: boolean
  readOnly: boolean
  onError(message: string): void
  onNotice(message: string): void
  onChanged(): void
  onArchive(domain: DomainRow): void
  onDelete(domain: DomainRow): void
  onExport(domain: DomainRow): void
  onReviewDomain?(scope: { domainId: string; name: string; entityIds: string[] }): void
  onCompileDomain?: DomainCompileHandler
}

const DomainDetail = ({
  domain,
  library,
  busy,
  readOnly,
  onError,
  onNotice,
  onChanged,
  onArchive,
  onDelete,
  onExport,
  onReviewDomain,
  onCompileDomain,
}: DetailProps) => {
  const { t } = useI18n()
  // 掌握度属学习域：移动端不读学习记录，这个子页整个不渲染。
  const tabs = TABS.filter((item) => item.id !== 'mastery' || platformCapabilities().learning)
  const [tab, setTab] = useState<Tab>('overview')
  const [bookRows, setBookRows] = useState<DomainBookRow[]>([])
  const [concepts, setConcepts] = useState<DomainConceptRow[]>([])
  const [topics, setTopics] = useState<DomainTopicRow[]>([])
  const [pages, setPages] = useState<DomainPageRow[]>([])
  const [normalized, setNormalized] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [actionBusy, setActionBusy] = useState(false)
  const [preview, setPreview] = useState<DomainPageRow | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [mastery, setMastery] = useState<DomainMastery | null>(null)
  const [queue, setQueue] = useState<DomainReviewItem[]>([])
  const [masteryBusy, setMasteryBusy] = useState(false)
  const [compileBusy, setCompileBusy] = useState(false)
  const [compileStage, setCompileStage] = useState<string | null>(null)

  const titleOf = (bookId: string) => library.find((book) => book.id === bookId)?.title ?? bookId

  const applyLists = (
    nextBooks: DomainBookRow[],
    nextConcepts: DomainConceptRow[],
    nextTopics: DomainTopicRow[],
    nextPages: DomainPageRow[],
  ) => {
    setBookRows(nextBooks)
    setConcepts(nextConcepts)
    setTopics(nextTopics)
    setPages(nextPages)
  }

  const fetchLists = async () => {
    const [nextBooks, nextConcepts, nextTopics, nextPages] = await Promise.all([
      listDomainBooks(domain.id),
      listDomainConcepts(domain.id),
      listDomainTopics(domain.id),
      listDomainPages(domain.id),
    ])
    return { nextBooks, nextConcepts, nextTopics, nextPages }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setPreview(null)
    setNormalized([])
    setMastery(null)
    setQueue([])
    void fetchLists()
      .then((lists) => {
        if (cancelled) return
        applyLists(lists.nextBooks, lists.nextConcepts, lists.nextTopics, lists.nextPages)
      })
      .catch((cause: unknown) => {
        if (!cancelled) onError(messageOf(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domain.id])

  const loadMastery = async () => {
    setMasteryBusy(true)
    try {
      const [view, items] = await Promise.all([
        getDomainMastery(domain.id),
        listDomainReviewQueue({ domainId: domain.id, limit: 50 }),
      ])
      setMastery(view)
      setQueue(items)
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setMasteryBusy(false)
    }
  }

  useEffect(() => {
    if (tab !== 'mastery') return
    void loadMastery()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, domain.id])

  const refreshLists = async () => {
    const lists = await fetchLists()
    applyLists(lists.nextBooks, lists.nextConcepts, lists.nextTopics, lists.nextPages)
  }

  const compilePages = async () => {
    if (!onCompileDomain) return
    setCompileBusy(true)
    setCompileStage(t('准备编译'))
    try {
      const result = await onCompileDomain(domain.id, (progress) => {
        setCompileStage(
          progress.stage === 'overview'
            ? t('生成概览')
            : progress.stage === 'done'
              ? t('收尾')
              : t('综合主题 {done}/{total}', { done: progress.done, total: progress.total }),
        )
      })
      await refreshLists()
      onChanged()
      const firstWarning = result.warnings[0]
      onNotice(
        firstWarning
          ? t('编译完成：{topics} 个主题、{pages} 个页面。有 {count} 条告警：{first}', {
              topics: result.topics,
              pages: result.pages,
              count: result.warnings.length,
              first: firstWarning,
            })
          : t('编译完成：{topics} 个主题、{pages} 个页面。', {
              topics: result.topics,
              pages: result.pages,
            }),
      )
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setCompileBusy(false)
      setCompileStage(null)
    }
  }

  const compileBlocked =
    domain.status !== 'active'
      ? t('已归档的领域不能编译，请先恢复。')
      : bookRows.length === 0
        ? t('书单为空，先加入至少一本书再编译。')
        : !onCompileDomain
          ? t('编译入口不可用。')
          : null

  const addBook = async (input: {
    bookId: string
    role: BookRole
    weight: number
  }): Promise<boolean> => {
    setActionBusy(true)
    try {
      const row = await addDomainBook({
        domainId: domain.id,
        bookId: input.bookId,
        role: input.role,
        weight: input.weight,
      })
      await refreshLists()
      onChanged()
      onNotice(t('已把《{title}》加入书单。', { title: row.title || titleOf(input.bookId) }))
      return true
    } catch (cause) {
      onError(messageOf(cause))
      return false
    } finally {
      setActionBusy(false)
    }
  }

  const updateBook = async (bookId: string, role: BookRole, weight: number) => {
    setActionBusy(true)
    try {
      await addDomainBook({ domainId: domain.id, bookId, role, weight })
      await refreshLists()
      onChanged()
      onNotice(
        t('已更新《{title}》的{role}与权重。', {
          title: titleOf(bookId),
          role: t(role === 'core' ? '核心角色' : '邻近角色'),
        }),
      )
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setActionBusy(false)
    }
  }

  const removeBook = async (bookId: string) => {
    setActionBusy(true)
    try {
      await removeDomainBook(domain.id, bookId)
      await refreshLists()
      onChanged()
      onNotice(t('已从书单移除《{title}》；领域页会标为待重编。', { title: titleOf(bookId) }))
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setActionBusy(false)
    }
  }

  const setConcept = async (entityId: string, mode: ConceptMode): Promise<boolean> => {
    setActionBusy(true)
    try {
      const row = await setDomainConcept({ domainId: domain.id, entityId, mode })
      if (row.entityId !== entityId) {
        setNormalized((current) =>
          current.includes(row.entityId) ? current : [...current, row.entityId],
        )
        onNotice(t('该实体已合并，已归一到「{name}」。', { name: conceptName(row) }))
      } else {
        onNotice(
          mode === 'pin'
            ? t('已钉选「{name}」。', { name: conceptName(row) })
            : t('已排除「{name}」。', { name: conceptName(row) }),
        )
      }
      await refreshLists()
      onChanged()
      return true
    } catch (cause) {
      onError(messageOf(cause))
      return false
    } finally {
      setActionBusy(false)
    }
  }

  const removeConcept = async (entityId: string) => {
    setActionBusy(true)
    try {
      await removeDomainConcept(domain.id, entityId)
      await refreshLists()
      onChanged()
      onNotice(t('已移除该概念的取舍设置。'))
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setActionBusy(false)
    }
  }

  const previewPage = async (path: string) => {
    if (preview?.path === path) {
      setPreview(null)
      return
    }
    setPreviewBusy(true)
    try {
      setPreview(await getDomainPage(domain.id, path))
    } catch (cause) {
      onError(messageOf(cause))
    } finally {
      setPreviewBusy(false)
    }
  }

  const controlsBusy = busy || actionBusy
  const stalePages = pages.filter((page) => page.stale).length

  const handleTabKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    )
    const current = buttons.findIndex((button) => button === event.target)
    const next = tabNavigationIndex(event.key, buttons.length, current)
    if (next === null) return
    event.preventDefault()
    setTab(tabs[next].id)
    buttons[next].focus()
  }

  return (
    <div className="domains-detail-inner">
      <PanelHeader
        title={
          <>
            <span className="domains-kicker">
              {domain.status === 'archived' ? t('已归档领域') : t('领域')}
            </span>
            {domain.name}
          </>
        }
        actions={
          <div className="domains-detail-actions">
            {readOnly ? null : (
              <>
                <FeatureHint
                  as="button"
                  message={t('把领域内容保存成可导入的文件。')}
                  type="button"
                  className="domains-link"
                  disabled={controlsBusy}
                  onClick={() => onExport(domain)}
                >
                  {t('导出领域包')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('切换领域是否出现在活跃列表中。')}
                  type="button"
                  className="domains-link"
                  disabled={controlsBusy}
                  onClick={() => onArchive(domain)}
                >
                  {domain.status === 'archived' ? t('恢复领域') : t('归档领域')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('删除领域和它的页面，保留来源书。')}
                  type="button"
                  className="domains-danger-link"
                  disabled={controlsBusy}
                  onClick={() => onDelete(domain)}
                >
                  {t('删除领域')}
                </FeatureHint>
              </>
            )}
          </div>
        }
      />
      <div className="domains-detail-intro">
        <FeatureHintLine className="domains-note">
          {t('用书单和概念组织主题，再查看领域页与学习进展。')}
        </FeatureHintLine>
        <p className="domains-note">{domain.description || t('没有描述。')}</p>
        <p className="domains-meta">
          {t('{books} 本书 · {topics} 个主题 · 更新于 {date}', {
            books: domain.bookCount,
            topics: domain.topicCount,
            date: formatDate(domain.updatedAt),
          })}
          {stalePages > 0 ? ` · ${t('{count} 页待重编', { count: stalePages })}` : ''}
        </p>
      </div>

      <nav
        className="domains-tabs"
        role="tablist"
        aria-label={t('领域详情分区')}
        onKeyDown={handleTabKeyDown}
      >
        {tabs.map((item) => (
          <FeatureHint
            as="button"
            message={t(
              {
                overview: '查看领域规则、主题以及编译入口。',
                books: '挑选参与领域的书，调整角色和权重。',
                concepts: '指定哪些概念要保留、哪些要排除。',
                pages: '浏览已生成的领域知识页和更新状态。',
                mastery: '查看本领域概念的掌握情况和到期回顾。',
              }[item.id],
            )}
            key={item.id}
            type="button"
            role="tab"
            id={`domains-tab-${item.id}`}
            className="domains-tab"
            aria-selected={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
            aria-controls="domains-tab-panel"
            onClick={() => setTab(item.id)}
          >
            {t(item.label)}
          </FeatureHint>
        ))}
      </nav>

      <div
        id="domains-tab-panel"
        className="domains-tab-panel"
        role="tabpanel"
        aria-labelledby={`domains-tab-${tab}`}
      >
        {loading ? (
          <p className="domains-empty">{t('正在读取领域…')}</p>
        ) : tab === 'overview' ? (
          <DomainOverviewTab
            domain={domain}
            books={bookRows}
            topics={topics}
            pages={pages}
            onCompile={compileBlocked === null ? () => void compilePages() : undefined}
            compileBusy={compileBusy}
            compileStage={compileStage}
            compileDisabledHint={compileBlocked}
            compileAvailable={!readOnly}
          />
        ) : tab === 'books' ? (
          <DomainBooksTab
            rows={bookRows}
            library={library}
            busy={controlsBusy}
            readOnly={readOnly}
            onAdd={addBook}
            onUpdate={updateBook}
            onRemove={removeBook}
          />
        ) : tab === 'concepts' ? (
          <DomainConceptsTab
            rows={concepts}
            normalized={normalized}
            busy={controlsBusy}
            readOnly={readOnly}
            onSet={setConcept}
            onRemove={removeConcept}
          />
        ) : tab === 'pages' ? (
          <DomainPagesTab
            pages={pages}
            preview={preview}
            previewBusy={previewBusy}
            onPreview={(path) => void previewPage(path)}
            onClosePreview={() => setPreview(null)}
            compileAvailable={!readOnly}
          />
        ) : tab === 'mastery' ? (
          <DomainMasteryTab
            mastery={mastery}
            queue={queue}
            busy={masteryBusy}
            onRefresh={() => void loadMastery()}
            onReviewDomain={
              readOnly || !onReviewDomain || domain.status !== 'active'
                ? undefined
                : () =>
                    onReviewDomain({
                      domainId: domain.id,
                      name: domain.name,
                      entityIds: (mastery?.entities ?? []).map((entity) => entity.entityId),
                    })
            }
          />
        ) : null}
      </div>
    </div>
  )
}
