/**
 * 知识检索面板：查询框 + 范围切换（当前书 / 当前领域 / 全库）。
 * 结果来自 `knowledge_search`；stale 与 notIndexed 是后端给的降级信号，
 * 这里只做展示，不自行判断索引状态。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import { searchKnowledge, type KnowledgeHit, type KnowledgeScope } from '../../lib/knowledge-api'
import { PanelHeader } from '../ui'
import './knowledge-panels.css'

const SEARCH_DEBOUNCE_MS = 250
const SEARCH_LIMIT = 20

const SCOPE_LABELS: Record<KnowledgeScope, string> = {
  book: '当前书',
  domain: '当前领域',
  library: '全库',
}

const SCOPES: KnowledgeScope[] = ['book', 'domain', 'library']

export interface KnowledgeSearchPanelProps {
  bookId?: string | null
  domainId?: string | null
  initialScope?: KnowledgeScope
  onOpen?(path: string, scope: KnowledgeScope, ownerId: string | null): void
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '检索失败'

export const KnowledgeSearchPanel = ({
  bookId,
  domainId,
  initialScope,
  onOpen,
}: KnowledgeSearchPanelProps) => {
  const { locale, t } = useI18n()

  const ownerOf = (scope: KnowledgeScope): string | null =>
    scope === 'book' ? bookId?.trim() || null : scope === 'domain' ? domainId?.trim() || null : null

  const [scope, setScope] = useState<KnowledgeScope>(
    () => initialScope ?? (bookId ? 'book' : domainId ? 'domain' : 'library'),
  )
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<KnowledgeHit[]>([])
  const [searchedQuery, setSearchedQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 按 scope/owner 记住是否见过降级命中：空结果时用它区分“索引未就绪”与“没有匹配”。
  const [degradedByOwner, setDegradedByOwner] = useState<Record<string, boolean>>({})
  const requestRef = useRef(0)

  const ownerId = ownerOf(scope)
  const ownerKey = `${scope}:${ownerId ?? ''}`

  // 书/领域被取消后自动退到仍可用的范围。
  useEffect(() => {
    if (scope === 'book' && !ownerOf('book')) {
      setScope(ownerOf('domain') ? 'domain' : 'library')
    } else if (scope === 'domain' && !ownerOf('domain')) {
      setScope(ownerOf('book') ? 'book' : 'library')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, domainId, scope])

  useEffect(() => {
    const trimmed = query.trim()
    const ticket = ++requestRef.current
    if (!trimmed) {
      setHits([])
      setSearchedQuery('')
      setLoading(false)
      setError(null)
      return
    }
    setLoading(true)
    const timer = window.setTimeout(() => {
      searchKnowledge({ scope, ownerId, query: trimmed, limit: SEARCH_LIMIT })
        .then((next) => {
          if (ticket !== requestRef.current) return
          setHits(next)
          setSearchedQuery(trimmed)
          setError(null)
          if (next.length > 0) {
            setDegradedByOwner((current) => ({
              ...current,
              [ownerKey]: next.some((hit) => hit.notIndexed),
            }))
          }
        })
        .catch((cause) => {
          if (ticket !== requestRef.current) return
          setHits([])
          setSearchedQuery(trimmed)
          setError(messageOf(cause))
        })
        .finally(() => {
          if (ticket === requestRef.current) setLoading(false)
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query, scope, ownerId, ownerKey])

  // 换范围时清空旧结果，避免把上一范围的内容当成本范围命中。
  useEffect(() => {
    setHits([])
    setSearchedQuery('')
    setError(null)
  }, [scope])

  const degradedState = degradedByOwner[ownerKey]
  const allDegraded = hits.length > 0 && hits.every((hit) => hit.notIndexed)
  const trimmedQuery = query.trim()

  const emptyMessage = useMemo(() => {
    if (!trimmedQuery) return null
    if (degradedState === true) {
      return t('索引未就绪：当前范围还没有可用索引，暂时无法确认是否有匹配。')
    }
    return t('没有匹配「{query}」', { query: searchedQuery || trimmedQuery })
  }, [degradedState, searchedQuery, locale, t, trimmedQuery])

  return (
    <section className="kpanel ksearch" aria-label={t('知识检索')} aria-busy={loading}>
      <PanelHeader
        title={
          <>
            <span className="kpanel-kicker">{t('知识检索')}</span>
            {t('在知识页里搜索')}
          </>
        }
      />
      <FeatureHintLine className="kpanel-note">
        {t('输入关键词，在指定范围内查找已有知识页。')}
      </FeatureHintLine>

      <div className="ksearch-controls">
        <label className="kpanel-field is-grow">
          <span>{t('关键词')}</span>
          <FeatureHint
            as="input"
            message={t('输入概念、主题或原文片段，查找知识页。')}
            type="search"
            value={query}
            placeholder={t('输入概念、主题或原文片段')}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="ksearch-scope" role="group" aria-label={t('检索范围')}>
          {SCOPES.map((candidate) => {
            const available = candidate === 'library' || ownerOf(candidate) !== null
            return (
              <FeatureHint
                as="button"
                message={t(
                  {
                    book: '只检索当前书的知识页。',
                    domain: '只检索当前选定领域的知识页。',
                    library: '在整个知识库中查找匹配项。',
                  }[candidate],
                )}
                key={candidate}
                type="button"
                aria-pressed={scope === candidate}
                disabled={!available}
                onClick={() => setScope(candidate)}
              >
                {t(SCOPE_LABELS[candidate])}
              </FeatureHint>
            )
          })}
        </div>
        {SCOPES.filter((candidate) => candidate !== 'library' && ownerOf(candidate) === null).map(
          (candidate) => (
            <p className="kpanel-note ksearch-scope-reason" key={candidate}>
              {t('当前没有可用的{scope}', { scope: t(SCOPE_LABELS[candidate]) })}
            </p>
          ),
        )}
      </div>

      {error && (
        <p className="kpanel-error" role="alert">
          {t('检索失败：{message}', { message: error })}
        </p>
      )}

      {allDegraded && (
        <p className="kpanel-note" role="status">
          {t('索引未就绪，已降级为全文扫描，结果可能不完整。')}
        </p>
      )}

      {loading && hits.length === 0 && trimmedQuery ? (
        <p className="kpanel-muted">{t('正在检索…')}</p>
      ) : hits.length === 0 ? (
        trimmedQuery ? (
          <>
            <p className="kpanel-empty">{emptyMessage}</p>
            {degradedState === undefined && (
              <p className="kpanel-muted">
                {t('若刚导入或尚未编译，索引可能还未就绪；完成编译后重试。')}
              </p>
            )}
          </>
        ) : (
          <p className="kpanel-muted">{t('输入关键词后开始检索。')}</p>
        )
      ) : (
        <>
          <p className="kpanel-muted">
            {t('{count} 条结果 · {scope}', {
              count: hits.length,
              scope: t(SCOPE_LABELS[scope]),
            })}
          </p>
          <ul className="ksearch-results">
            {hits.map((hit) => (
              <li key={`${hit.path}:${hit.bookId ?? ''}:${hit.domainId ?? ''}`}>
                <FeatureHint
                  as="button"
                  message={t('查看命中内容，结果可跳转时打开知识页。')}
                  type="button"
                  className="ksearch-item"
                  disabled={!onOpen}
                  onClick={() => onOpen?.(hit.path, scope, ownerId)}
                >
                  <span className="ksearch-item-head">
                    <span className="ksearch-title">{hit.title || hit.path}</span>
                    {hit.stale && <span className="ksearch-badge is-stale">{t('已过期')}</span>}
                    {hit.notIndexed && (
                      <span className="ksearch-badge is-degraded">{t('未建索引')}</span>
                    )}
                  </span>
                  <span className="ksearch-path">{hit.path}</span>
                  {hit.snippet && <span className="ksearch-snippet">{hit.snippet}</span>}
                </FeatureHint>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
