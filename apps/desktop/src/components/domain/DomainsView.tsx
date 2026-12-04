/**
 * 知识页：图谱优先，领域管理 / 检索 / 冲突 / 导图作为工具分区。
 *
 * 只做组合与数据装载；所有写入仍由各面板经 knowledge-api 调 IPC。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useState } from 'react'
import type { Book } from '../../lib/types'
import { platformCapabilities } from '../../lib/capabilities'
import { useI18n } from '../../lib/i18n'
import {
  listDomainBooks,
  listDomainConcepts,
  listDomains,
  listDomainTopics,
  type DomainRow,
  type DomainTopicRow,
} from '../../lib/knowledge-api'
import { AppHeader, type AppView } from '../AppHeader'
import { SettingsIcon } from '../icons'
import { ConflictsPanel } from '../knowledge/ConflictsPanel'
import { DomainMindmapPanel, type DomainMindmapDomainInput } from '../knowledge/DomainMindmapPanel'
import { KnowledgeSearchPanel } from '../knowledge/KnowledgeSearchPanel'
import { ConceptGraph } from '../learning/ConceptGraph'
import { DomainsPanel } from './DomainsPanel'
import type { DomainCompileHandler } from './domain-utils'
import './domains-panel.css'
import './domains-view.css'

type Tab = 'graph' | 'domains' | 'search' | 'conflicts' | 'mindmap'

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'graph', label: '图谱' },
  { id: 'domains', label: '领域' },
  { id: 'search', label: '检索' },
  { id: 'conflicts', label: '冲突' },
  { id: 'mindmap', label: '导图' },
]

interface Props {
  books: Book[]
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenWiki?(bookId: string, path: string): void
  onOpenAt?(bookId: string, cfi: string): void
  onReviewDomain?(scope: { domainId: string; name: string; entityIds: string[] }): void
  /** 由组合层注入的领域编译；组件本身不直接接 AI 运行时。 */
  onCompileDomain?: DomainCompileHandler
}

export const DomainsView = ({
  books,
  onNavigate,
  onOpenSettings,
  onOpenWiki,
  onOpenAt,
  onReviewDomain,
  onCompileDomain,
}: Props) => {
  const { t } = useI18n()
  const caps = platformCapabilities()
  const readOnly = !caps.knowledgeWrite
  const tabs = useMemo(
    () =>
      TABS.filter((item) => {
        if (item.id === 'conflicts') return !readOnly
        if (item.id === 'graph') return caps.conceptGraph
        return true
      }),
    [readOnly, caps.conceptGraph],
  )
  const [tab, setTab] = useState<Tab>(caps.conceptGraph ? 'graph' : 'domains')
  const [domains, setDomains] = useState<DomainRow[]>([])
  const [graphDomainId, setGraphDomainId] = useState('')
  const [domainBooks, setDomainBooks] = useState<Record<string, string[]>>({})
  const [domainEntityIds, setDomainEntityIds] = useState<string[]>([])
  const [topics, setTopics] = useState<Record<string, DomainTopicRow[]>>({})
  const [entityNames, setEntityNames] = useState<Record<string, Record<string, string>>>({})
  const [mindmapLoading, setMindmapLoading] = useState(false)
  const [mindmapError, setMindmapError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listDomains(true)
      .then((rows) => {
        if (!cancelled) setDomains(rows)
      })
      .catch(() => {
        if (!cancelled) setDomains([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const activeDomains = useMemo(
    () => domains.filter((domain) => domain.status === 'active'),
    [domains],
  )
  const graphDomain = useMemo(
    () => activeDomains.find((domain) => domain.id === graphDomainId) ?? null,
    [activeDomains, graphDomainId],
  )
  const graphBookIds = graphDomain ? domainBooks[graphDomain.id] : undefined

  /** 图谱按领域筛选走成员书：不复制概念，只换 ConceptGraph 的范围。 */
  useEffect(() => {
    if (tab !== 'graph') return
    const pending = activeDomains.filter((domain) => !domainBooks[domain.id])
    if (pending.length === 0) return
    let cancelled = false
    void Promise.all(
      pending.map((domain) =>
        listDomainBooks(domain.id)
          .then((rows) => [domain.id, rows.map((row) => row.bookId)] as const)
          .catch(() => [domain.id, [] as string[]] as const),
      ),
    ).then((entries) => {
      if (cancelled) return
      setDomainBooks((current) => {
        const next = { ...current }
        for (const [id, bookIds] of entries) next[id] = bookIds
        return next
      })
    })
    return () => {
      cancelled = true
    }
  }, [tab, activeDomains, domainBooks])

  useEffect(() => {
    if (!graphDomain) {
      setDomainEntityIds([])
      return
    }
    let cancelled = false
    void listDomainConcepts(graphDomain.id)
      .then((rows) => {
        if (!cancelled) {
          setDomainEntityIds(
            rows.filter((row) => row.mode !== 'exclude').map((row) => row.entityId),
          )
        }
      })
      .catch(() => {
        if (!cancelled) setDomainEntityIds([])
      })
    return () => {
      cancelled = true
    }
  }, [graphDomain])

  useEffect(() => {
    if (tab !== 'mindmap') return
    let cancelled = false
    setMindmapLoading(true)
    setMindmapError(null)
    void (async () => {
      const nextTopics: Record<string, DomainTopicRow[]> = {}
      const nextNames: Record<string, Record<string, string>> = {}
      for (const domain of domains) {
        const [domainTopics, concepts] = await Promise.all([
          listDomainTopics(domain.id).catch(() => [] as DomainTopicRow[]),
          listDomainConcepts(domain.id).catch(() => []),
        ])
        nextTopics[domain.id] = domainTopics
        nextNames[domain.id] = Object.fromEntries(
          concepts.map((concept) => [concept.entityId, concept.entityName]),
        )
      }
      if (cancelled) return
      setTopics(nextTopics)
      setEntityNames(nextNames)
    })()
      .catch((error: unknown) => {
        if (!cancelled) setMindmapError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (!cancelled) setMindmapLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [tab, domains])

  const bookTitles = useMemo(
    () => Object.fromEntries(books.map((book) => [book.id, book.title])),
    [books],
  )

  const mindmapDomains = useMemo<DomainMindmapDomainInput[]>(
    () =>
      domains
        .filter((domain) => domain.status === 'active')
        .map((domain) => ({
          id: domain.id,
          title: domain.name,
          topics: topics[domain.id] ?? [],
          entityNames: entityNames[domain.id] ?? {},
          bookTitles,
        })),
    [domains, topics, entityNames, bookTitles],
  )

  const firstDomainId = mindmapDomains[0]?.id ?? null

  return (
    <main className="domains-view">
      <AppHeader active="domains" subtitle={t('知识图谱与领域')} onNavigate={onNavigate}>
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
      <div className="domains-view-inner">
        <nav className="domains-view-tabs" aria-label={t('领域分区')}>
          {tabs.map(({ id, label }) => (
            <FeatureHint
              as="button"
              message={t(
                {
                  graph: '看全库或一个领域的概念关系与掌握状态。',
                  domains: '用多本书组织主题、概念和知识页。',
                  search: '输入关键词，查找已有知识页。',
                  conflicts: '对照有分歧的说法，决定怎么处理。',
                  mindmap: '按领域主题整理概念与来源书，方便导出。',
                }[id],
              )}
              key={id}
              type="button"
              className={`domains-view-tab${tab === id ? ' is-active' : ''}`}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => setTab(id)}
            >
              {t(label)}
            </FeatureHint>
          ))}
        </nav>

        {tab === 'graph' ? (
          <section className="domains-view-section kg-pane" aria-label={t('知识图谱')}>
            <div className="kg-head">
              <div>
                <h1>{t('知识')}</h1>
                <FeatureHintLine>{t('从全库或一个领域查看概念、掌握状态和出处。')}</FeatureHintLine>
                <p className="kg-summary">
                  {t('{books} 本书 · {domains} 个活跃领域 · 图谱是默认视图', {
                    books: books.length,
                    domains: activeDomains.length,
                  })}
                </p>
              </div>
              <div className="kg-actions">
                <FeatureHint
                  as="button"
                  message={t('用多本书组织主题、概念和知识页。')}
                  type="button"
                  onClick={() => setTab('domains')}
                >
                  {t('管理领域')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('输入关键词，查找已有知识页。')}
                  type="button"
                  onClick={() => setTab('search')}
                >
                  {t('检索')}
                </FeatureHint>
              </div>
            </div>

            <div className="kg-chips" role="group" aria-label={t('按领域筛选图谱')}>
              <FeatureHint
                as="button"
                message={t('显示全库的概念与关系。')}
                type="button"
                className={graphDomain ? '' : 'is-active'}
                aria-pressed={!graphDomain}
                onClick={() => setGraphDomainId('')}
              >
                {t('全部知识')}
                <span>{books.length}</span>
              </FeatureHint>
              {activeDomains.map((domain) => (
                <FeatureHint
                  as="button"
                  message={t('只看这个领域成员书的概念和关系。')}
                  key={domain.id}
                  type="button"
                  className={graphDomainId === domain.id ? 'is-active' : ''}
                  aria-pressed={graphDomainId === domain.id}
                  onClick={() => setGraphDomainId(domain.id)}
                >
                  {domain.name}
                  <span>{domain.bookCount}</span>
                </FeatureHint>
              ))}
            </div>

            {graphDomain && graphBookIds === undefined ? (
              <p className="domains-muted">{t('正在读取领域书单…')}</p>
            ) : graphDomain && (graphBookIds ?? []).length === 0 ? (
              <div className="kg-empty">
                <p>{t('这个领域还没有绑定书，图谱里没有可显示的概念。')}</p>
                <FeatureHint
                  as="button"
                  message={t('打开领域管理，为领域添加可用的书。')}
                  type="button"
                  onClick={() => setTab('domains')}
                >
                  {t('去绑定书')}
                </FeatureHint>
              </div>
            ) : (
              <div className="kg-graph">
                <ConceptGraph
                  bookId={null}
                  bookTitle={graphDomain?.name}
                  scope={
                    graphDomain
                      ? { kind: 'domain', id: graphDomain.id, bookIds: graphBookIds ?? [] }
                      : undefined
                  }
                  onGoTo={(cfi, nodeBookId) => {
                    if (nodeBookId) onOpenAt?.(nodeBookId, cfi)
                  }}
                  onOpenWiki={(path, nodeBookId) => {
                    if (nodeBookId) onOpenWiki?.(nodeBookId, path)
                  }}
                />
              </div>
            )}

            <div className="kg-foot">
              <p className="kg-desc">
                {graphDomain
                  ? graphDomain.description || t('这个领域还没有描述。')
                  : t('整张图包含所有书的概念与关系；选一个领域只看它的成员书。')}
              </p>
              {graphDomain ? (
                <div className="kg-stats">
                  <span>
                    <b>{graphDomain.bookCount}</b> {t('本书')}
                  </span>
                  <span>
                    <b>{graphDomain.topicCount}</b> {t('主题')}
                  </span>
                  <span>
                    <b>{graphDomain.pageCount}</b> {t('页 wiki')}
                  </span>
                  {graphDomain.stalePageCount > 0 ? (
                    <span className="kg-stale">
                      {t('{count} 页待更新', { count: graphDomain.stalePageCount })}
                    </span>
                  ) : null}
                </div>
              ) : null}
              <div className="kg-actions">
                {graphDomain && onReviewDomain ? (
                  <FeatureHint
                    as="button"
                    message={t('到学习页回顾这个领域已到期的概念。')}
                    type="button"
                    disabled={domainEntityIds.length === 0}
                    onClick={() =>
                      onReviewDomain({
                        domainId: graphDomain.id,
                        name: graphDomain.name,
                        entityIds: domainEntityIds,
                      })
                    }
                  >
                    {t('按这个领域复习')}
                  </FeatureHint>
                ) : null}
                {graphDomain ? (
                  <FeatureHint
                    as="button"
                    message={t('按领域主题整理概念与来源书，方便导出。')}
                    type="button"
                    onClick={() => setTab('mindmap')}
                  >
                    {t('看导图')}
                  </FeatureHint>
                ) : null}
                {activeDomains.length === 0 ? (
                  <FeatureHint
                    as="button"
                    message={t('创建一个跨书主题，开始挑选书和概念。')}
                    type="button"
                    onClick={() => setTab('domains')}
                  >
                    {t('建第一个领域')}
                  </FeatureHint>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}

        {tab === 'domains' ? (
          <DomainsPanel
            books={books}
            readOnly={readOnly}
            onReviewDomain={onReviewDomain}
            onCompileDomain={onCompileDomain}
          />
        ) : null}
        {tab === 'search' ? (
          <section className="domains-view-section" aria-label={t('知识检索')}>
            <KnowledgeSearchPanel
              domainId={firstDomainId}
              initialScope="library"
              onOpen={(path, scope, ownerId) => {
                if (scope === 'book' && ownerId) onOpenWiki?.(ownerId, path)
              }}
            />
          </section>
        ) : null}
        {tab === 'conflicts' ? (
          <section className="domains-view-section" aria-label={t('知识冲突')}>
            <ConflictsPanel scope="library" />
          </section>
        ) : null}
        {tab === 'mindmap' ? (
          <section className="domains-view-section" aria-label={t('领域导图')}>
            {mindmapError ? <p className="domains-error">{mindmapError}</p> : null}
            {mindmapLoading ? (
              <p className="domains-muted">{t('正在加载领域导图…')}</p>
            ) : mindmapDomains.length === 0 ? (
              <p className="domains-muted">{t('还没有可绘制导图的领域。')}</p>
            ) : (
              <DomainMindmapPanel
                domains={mindmapDomains}
                initialDomainId={firstDomainId ?? undefined}
              />
            )}
          </section>
        ) : null}
      </div>
    </main>
  )
}
