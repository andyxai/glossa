import { useEffect, useMemo, useRef, useState } from 'react'
import { rebuildSearchIndex, searchIndexHealth, searchLibrary } from '../lib/api'
import { useI18n } from '../lib/i18n'
import type { LibrarySearchHit, LibrarySearchKind, SearchIndexHealth } from '../lib/types'
import { useFocusTrap } from '../lib/use-focus-trap'
import { BookIcon, CloseIcon, KnowledgeIcon, ListIcon, NotesIcon, SearchIcon } from './icons'
import { PanelHeader } from './ui'
import './library-search.css'

interface Props {
  notice?: string | null
  onOpenHit(hit: LibrarySearchHit): void
  onClose(): void
}

type Filter = 'all' | LibrarySearchKind

const KIND_ORDER: LibrarySearchKind[] = ['book', 'chapter', 'annotation', 'note', 'wiki']

const KIND_LABELS: Record<LibrarySearchKind, string> = {
  book: '书籍',
  chapter: '章节',
  annotation: '标注',
  note: '笔记',
  wiki: '知识页',
}

const KIND_ICONS: Record<LibrarySearchKind, typeof BookIcon> = {
  book: BookIcon,
  chapter: ListIcon,
  annotation: NotesIcon,
  note: NotesIcon,
  wiki: KnowledgeIcon,
}

const QUERY_LIMIT = 128
const RESULT_LIMIT = 60
const DEBOUNCE_MS = 220

const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return fallback
}

export const LibrarySearchPanel = ({ notice, onOpenHit, onClose }: Props) => {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<LibrarySearchHit[]>([])
  const [filter, setFilter] = useState<Filter>('all')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [health, setHealth] = useState<SearchIndexHealth | null>(null)
  const [rebuilding, setRebuilding] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  useFocusTrap(panelRef, { initialFocus: inputRef })

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    let cancelled = false
    void searchIndexHealth()
      .then((next) => {
        if (!cancelled) setHealth(next)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      setHits([])
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(() => {
      void searchLibrary(trimmed.slice(0, QUERY_LIMIT), RESULT_LIMIT)
        .then((next) => {
          if (cancelled) return
          setHits(next)
          setError(null)
        })
        .catch((cause) => {
          if (cancelled) return
          setHits([])
          setError(messageOf(cause, t('搜索失败，请重试')))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, reloadKey])

  const rebuildIndex = () => {
    if (rebuilding) return
    setRebuilding(true)
    void rebuildSearchIndex()
      .then((next) => {
        setHealth(next)
        setError(null)
        setReloadKey((value) => value + 1)
      })
      .catch((cause) => setError(messageOf(cause, t('搜索失败，请重试'))))
      .finally(() => setRebuilding(false))
  }

  const counts = useMemo(() => {
    const next: Record<LibrarySearchKind, number> = {
      book: 0,
      chapter: 0,
      annotation: 0,
      note: 0,
      wiki: 0,
    }
    for (const hit of hits) next[hit.kind] += 1
    return next
  }, [hits])

  const groups = useMemo(() => {
    const map = new Map<LibrarySearchKind, LibrarySearchHit[]>()
    for (const hit of hits) {
      if (filter !== 'all' && hit.kind !== filter) continue
      const list = map.get(hit.kind) ?? []
      list.push(hit)
      map.set(hit.kind, list)
    }
    return KIND_ORDER.filter((kind) => (map.get(kind)?.length ?? 0) > 0).map((kind) => ({
      kind,
      items: map.get(kind) ?? [],
    }))
  }, [hits, filter])

  const openFirst = () => {
    const first = groups[0]?.items[0]
    if (first) onOpenHit(first)
  }

  const filters: Filter[] = ['all', ...KIND_ORDER]

  return (
    <div
      className="library-search-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        className="library-search"
        role="dialog"
        aria-modal="true"
        aria-label={t('全库搜索')}
      >
        <PanelHeader
          title={t('全库搜索')}
          actions={
            <button
              type="button"
              className="ui-icon-button"
              onClick={onClose}
              aria-label={t('关闭搜索')}
            >
              <CloseIcon width={16} height={16} />
            </button>
          }
        />
        <div className="library-search-row">
          <span className="library-search-mark" aria-hidden="true">
            <SearchIcon width={18} height={18} />
          </span>
          <input
            ref={inputRef}
            className="library-search-input"
            type="search"
            value={query}
            dir="auto"
            placeholder={t('搜索书名、章节、标注、笔记、知识页')}
            aria-label={t('搜索书库')}
            maxLength={QUERY_LIMIT}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              openFirst()
            }}
          />
          {loading && <span className="library-search-spinner" aria-hidden="true" />}
        </div>

        {hits.length > 0 && (
          <div className="library-search-filters" role="group" aria-label={t('按类型筛选')}>
            {filters.map((option) => {
              const count = option === 'all' ? hits.length : counts[option]
              return (
                <button
                  key={option}
                  type="button"
                  className="library-search-chip"
                  aria-pressed={filter === option}
                  disabled={option !== 'all' && count === 0}
                  onClick={() => setFilter(option)}
                >
                  {option === 'all' ? t('全部') : t(KIND_LABELS[option])}
                  <span>{count}</span>
                </button>
              )
            })}
          </div>
        )}

        {notice && (
          <p className="library-search-notice" role="alert">
            {notice}
          </p>
        )}

        {health && !health.ok && (
          <div className="library-search-health" role="alert">
            <span>
              {health.detail
                ? t('搜索索引需要重建（{detail}），当前结果使用逐字扫描，可能较慢。', {
                    detail: health.detail,
                  })
                : t('搜索索引需要重建，当前结果使用逐字扫描，可能较慢。')}
            </span>
            <button
              type="button"
              className="library-search-rebuild"
              disabled={rebuilding}
              onClick={rebuildIndex}
            >
              {rebuilding ? t('重建中…') : t('重建索引')}
            </button>
          </div>
        )}

        <div className="library-search-body">
          {error ? (
            <p className="library-search-empty" role="alert">
              {error}
            </p>
          ) : !query.trim() ? (
            <div className="library-search-empty">
              <p>{t('输入关键词搜索整个书库。')}</p>
              <p className="library-search-hint">
                {t('覆盖书名、章节正文、标注、笔记与知识页；结果只来自本机。')}
              </p>
            </div>
          ) : loading && hits.length === 0 ? (
            <p className="library-search-empty">{t('正在搜索…')}</p>
          ) : hits.length === 0 ? (
            <p className="library-search-empty">{t('没有找到匹配内容，换个关键词试试。')}</p>
          ) : groups.length === 0 ? (
            <p className="library-search-empty">{t('当前类型下没有结果。')}</p>
          ) : (
            groups.map((group) => {
              const Icon = KIND_ICONS[group.kind]
              return (
                <section key={group.kind} className="library-search-group">
                  <h2>
                    {t(KIND_LABELS[group.kind])}
                    <span>{group.items.length}</span>
                  </h2>
                  <ul>
                    {group.items.map((hit, index) => (
                      <li
                        key={`${hit.kind}:${hit.bookId}:${hit.cfi ?? hit.path ?? hit.title}:${index}`}
                      >
                        <button
                          type="button"
                          className="library-search-hit"
                          onClick={() => onOpenHit(hit)}
                        >
                          <span
                            className={`library-search-icon library-search-icon-${hit.kind}`}
                            aria-hidden="true"
                          >
                            <Icon width={15} height={15} />
                          </span>
                          <span className="library-search-copy">
                            <span className="library-search-title">
                              <bdi>{hit.title || hit.bookTitle}</bdi>
                            </span>
                            {hit.kind !== 'book' && (
                              <span className="library-search-meta">
                                <bdi>{hit.bookTitle}</bdi>
                                {typeof hit.stablePage === 'number' &&
                                  ` · ${t('稳定页 {page}', { page: hit.stablePage })}`}
                              </span>
                            )}
                            {hit.snippet && (
                              <span className="library-search-snippet" dir="auto">
                                {hit.snippet}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })
          )}
        </div>

        <footer className="library-search-foot">
          <span>{t('Esc 关闭 · Enter 打开首条')}</span>
          <span>
            {hits.length > 0 ? t('共 {count} 条结果', { count: hits.length }) : t('仅搜索本地内容')}
          </span>
        </footer>
      </div>
    </div>
  )
}
