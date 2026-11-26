import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { OpenedBook, SearchGroup, SearchHit, TextAvailability } from '@glossa/reader'
import { createSearchSession, type SearchRequestOptions, type SearchSession } from '../lib/search'
import { translate, useI18n } from '../lib/i18n'
import { logPerf } from '../lib/perf'
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, SearchIcon } from './icons'
import { PanelHeader } from './ui'
import './search.css'

interface Props {
  view: OpenedBook['view']
  format: string
  /** partial 时提示结果可能不全；none 时宿主不会打开面板。 */
  textAvailability?: TextAvailability
  onClose(): void
}

/** 输入停止后多久开始搜索 */
const DEBOUNCE_MS = 300

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

interface FlatHit {
  hit: SearchHit
  key: string
}

/** session.select 抛出的已是中文提示，直接展示，避免重复拼接前缀 */
const selectErrorMessage = (cause: unknown): string => {
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''
  const detail = raw.trim()
  return detail || translate('跳转到搜索结果失败')
}

export const SearchPanel = ({ view, format, textAvailability, onClose }: Props) => {
  const { t } = useI18n()
  const isPdf = format.trim().toLowerCase() === 'pdf'
  const session = useMemo<SearchSession>(() => createSearchSession(view, format), [view, format])

  const [query, setQuery] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [matchWholeWords, setMatchWholeWords] = useState(false)
  const [regex, setRegex] = useState(false)
  const [proximity, setProximity] = useState(false)
  const [proximityA, setProximityA] = useState('')
  const [proximityB, setProximityB] = useState('')
  const [proximityDistance, setProximityDistance] = useState(50)
  const [groups, setGroups] = useState<SearchGroup[]>([])
  const [progress, setProgress] = useState(0)
  const [searching, setSearching] = useState(false)
  const [total, setTotal] = useState<number | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)

  const panelRef = useRef<HTMLElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map())

  const flatHits = useMemo<FlatHit[]>(() => {
    const list: FlatHit[] = []
    groups.forEach((group, groupIndex) => {
      group.items.forEach((hit, itemIndex) => {
        list.push({ hit, key: `${groupIndex}:${itemIndex}` })
      })
    })
    return list
  }, [groups])

  const executeSearch = useCallback(
    async (request: SearchRequestOptions) => {
      const started = performance.now()
      setSearching(true)
      setProgress(0)
      setTotal(null)
      setGroups([])
      setCancelled(false)
      setError(null)
      setActiveKey(null)

      await session.run(request, {
        onGroups: (next) => setGroups(next),
        onProgress: (value) => setProgress(value),
        onDone: (count) => {
          setSearching(false)
          setProgress(1)
          setTotal(count)
          logPerf(
            'search',
            performance.now() - started,
            `format=${format} hits=${count} chars=${request.query.length}`,
          )
        },
        onError: (message) => {
          setSearching(false)
          setError(message)
        },
      })
    },
    [session, format],
  )

  // 输入 300ms 防抖后搜索；缺少必要输入时回到引导态
  useEffect(() => {
    const proximityReady = proximity && proximityA.trim() && proximityB.trim()
    if (proximity && !proximityReady) {
      session.clear()
      setGroups([])
      setTotal(null)
      setSearching(false)
      setCancelled(false)
      setError(null)
      setProgress(0)
      setActiveKey(null)
      return
    }
    if (!query.trim() && !proximityReady) {
      session.clear()
      setGroups([])
      setTotal(null)
      setSearching(false)
      setCancelled(false)
      setError(null)
      setProgress(0)
      setActiveKey(null)
      return
    }
    const request: SearchRequestOptions = proximity
      ? {
          query,
          matchCase,
          matchWholeWords,
          proximity: {
            a: proximityA.trim(),
            b: proximityB.trim(),
            distance: proximityDistance,
          },
        }
      : { query, matchCase, matchWholeWords, regex }
    session.cancel()
    setSearching(true)
    setProgress(0)
    setCancelled(false)
    setError(null)
    const timer = window.setTimeout(() => {
      void executeSearch(request)
    }, DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [
    query,
    matchCase,
    matchWholeWords,
    regex,
    proximity,
    proximityA,
    proximityB,
    proximityDistance,
    session,
    executeSearch,
  ])

  // 卸载时清掉搜索高亮与监听
  useEffect(() => () => session.clear(), [session])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // 当前命中滚动到列表可见区域
  useEffect(() => {
    if (!activeKey) return
    itemRefs.current.get(activeKey)?.scrollIntoView({ block: 'nearest' })
  }, [activeKey])

  const jump = useCallback(
    async (direction: 1 | -1) => {
      if (flatHits.length === 0) return
      const currentIndex = activeKey ? flatHits.findIndex((entry) => entry.key === activeKey) : -1
      const nextIndex =
        currentIndex < 0
          ? direction > 0
            ? 0
            : flatHits.length - 1
          : (currentIndex + direction + flatHits.length) % flatHits.length
      const entry = flatHits[nextIndex]
      setActiveKey(entry.key)
      try {
        await session.select(entry.hit)
        setError(null)
      } catch (cause) {
        setError(selectErrorMessage(cause))
      }
    },
    [activeKey, flatHits, session],
  )

  const activate = useCallback(
    async (entry: FlatHit) => {
      setActiveKey(entry.key)
      try {
        await session.select(entry.hit)
        setError(null)
      } catch (cause) {
        setError(selectErrorMessage(cause))
      }
    },
    [session],
  )

  const handleCancel = () => {
    session.cancel()
    setSearching(false)
    setCancelled(true)
  }

  const handleClose = useCallback(() => {
    session.clear()
    onClose()
  }, [session, onClose])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      handleClose()
      return
    }
    if (event.key !== 'Tab') return

    const panel = panelRef.current
    if (!panel) return
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.offsetParent !== null,
    )
    if (focusables.length === 0) {
      event.preventDefault()
      panel.focus()
      return
    }

    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    const outside = !(active instanceof Node) || !panel.contains(active)

    if (event.shiftKey) {
      if (active === first || active === panel || outside) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === panel || outside) {
      event.preventDefault()
      first.focus()
    }
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    void jump(event.shiftKey ? -1 : 1)
  }

  const progressPercent = Math.round(Math.min(1, Math.max(0, progress)) * 100)
  const canSearch = proximity
    ? Boolean(proximityA.trim() && proximityB.trim())
    : Boolean(query.trim())

  return (
    <div className="search-layer" onKeyDown={handleKeyDown}>
      <button className="search-backdrop" aria-label={t('关闭书内搜索')} onClick={handleClose} />
      <aside
        id="search-panel"
        className="search-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('书内搜索')}
        tabIndex={-1}
        ref={panelRef}
      >
        <PanelHeader
          title={t('书内搜索')}
          actions={
            <button
              type="button"
              className="ui-icon-button"
              onClick={handleClose}
              aria-label={t('关闭书内搜索')}
              title={t('关闭书内搜索')}
            >
              <CloseIcon />
            </button>
          }
        />

        {textAvailability === 'partial' && (
          <p className="search-text-notice" role="status">
            {t('部分页面是图片，结果可能不全')}
          </p>
        )}

        <div className="search-controls">
          <div className="search-input-row">
            <SearchIcon className="search-input-icon" />
            <input
              ref={inputRef}
              id="search-input"
              name="book-search"
              className="search-input"
              type="text"
              value={query}
              placeholder={t('搜索本书内容')}
              aria-label={t('搜索本书内容')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleInputKeyDown}
            />
          </div>

          <div className="search-options" role="group" aria-label={t('搜索选项')}>
            <button
              type="button"
              className="search-chip"
              aria-pressed={matchCase}
              title={t('区分大小写')}
              onClick={() => setMatchCase((value) => !value)}
            >
              {t('大小写')}
            </button>
            <button
              type="button"
              className="search-chip"
              aria-pressed={matchWholeWords}
              title={t('仅匹配完整词语')}
              onClick={() => setMatchWholeWords((value) => !value)}
            >
              {t('整词')}
            </button>
            <button
              type="button"
              className="search-chip"
              aria-pressed={regex}
              title={t('把输入当作正则表达式')}
              onClick={() => {
                setRegex((value) => !value)
                setProximity(false)
              }}
            >
              {t('正则')}
            </button>
            <button
              type="button"
              className="search-chip"
              aria-pressed={proximity}
              title={t('查找两个词在一定距离内同时出现')}
              onClick={() => {
                setProximity((value) => !value)
                setRegex(false)
              }}
            >
              {t('邻近词')}
            </button>
          </div>

          {proximity && (
            <div className="search-proximity" role="group" aria-label={t('邻近词设置')}>
              <input
                className="search-proximity-input"
                type="text"
                value={proximityA}
                placeholder={t('词 A')}
                aria-label={t('邻近词 A')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setProximityA(event.target.value)}
              />
              <input
                className="search-proximity-input"
                type="text"
                value={proximityB}
                placeholder={t('词 B')}
                aria-label={t('邻近词 B')}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setProximityB(event.target.value)}
              />
              <label className="search-proximity-distance">
                <span>{t('距离')}</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={proximityDistance}
                  aria-label={t('两词最大距离')}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    if (Number.isFinite(next)) {
                      setProximityDistance(Math.min(500, Math.max(1, Math.trunc(next))))
                    }
                  }}
                />
              </label>
            </div>
          )}

          {isPdf ? (
            <p className="search-hint">{t('PDF 依赖文字层，扫描件可能搜不到内容')}</p>
          ) : (
            <p className="search-hint">{t('Enter 下一个 · Shift + Enter 上一个')}</p>
          )}
        </div>

        {error && (
          <p className="search-error" role="alert">
            {error}
          </p>
        )}

        <div className="search-status">
          {searching ? (
            <>
              <div
                className="search-progress"
                role="progressbar"
                aria-label={t('搜索进度')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent}
              >
                <span style={{ width: `${Math.max(4, progressPercent)}%` }} />
              </div>
              <span className="search-status-text" role="status" aria-live="polite">
                {t('搜索中…')}
                {flatHits.length > 0 ? t('已找到 {count} 处', { count: flatHits.length }) : ''}
              </span>
              <button type="button" className="search-cancel" onClick={handleCancel}>
                {t('取消')}
              </button>
            </>
          ) : cancelled ? (
            <span className="search-status-text" role="status" aria-live="polite">
              {t('搜索已取消')}
            </span>
          ) : total !== null ? (
            <>
              <span className="search-status-text" role="status" aria-live="polite">
                {total > 0 ? t('共 {count} 处', { count: total }) : t('没有找到匹配的内容')}
              </span>
              <div className="search-nav">
                <button
                  type="button"
                  className="search-nav-button"
                  aria-label={t('上一个结果')}
                  title={t('上一个结果（Shift + Enter）')}
                  disabled={flatHits.length === 0}
                  onClick={() => void jump(-1)}
                >
                  <ArrowLeftIcon />
                </button>
                <button
                  type="button"
                  className="search-nav-button"
                  aria-label={t('下一个结果')}
                  title={t('下一个结果（Enter）')}
                  disabled={flatHits.length === 0}
                  onClick={() => void jump(1)}
                >
                  <ArrowRightIcon />
                </button>
              </div>
            </>
          ) : null}
        </div>

        <div className="search-results">
          {!canSearch ? (
            <p className="search-guide">
              {proximity
                ? t('填写两个词，查找它们在限定距离内同时出现的位置。')
                : t('输入关键词，在本书全文中查找。')}
            </p>
          ) : total === 0 && !searching ? (
            <p className="search-guide">{t('换个关键词试试，或关闭大小写 / 整词限制。')}</p>
          ) : null}

          {groups.map((group, groupIndex) => (
            <section key={`${group.label}-${groupIndex}`} className="search-group">
              <h3 className="search-group-head">
                {group.label} · {t('{count} 处', { count: group.items.length })}
              </h3>
              <ul className="search-hit-list">
                {group.items.map((hit, itemIndex) => {
                  const key = `${groupIndex}:${itemIndex}`
                  const active = key === activeKey
                  return (
                    <li key={hit.id ?? hit.cfi ?? key}>
                      <button
                        type="button"
                        ref={(element) => {
                          if (element) itemRefs.current.set(key, element)
                          else itemRefs.current.delete(key)
                        }}
                        className={active ? 'search-hit is-active' : 'search-hit'}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => void activate({ hit, key })}
                      >
                        <span className="search-hit-text">
                          {hit.excerpt.pre}
                          <mark className="search-mark">{hit.excerpt.match}</mark>
                          {hit.excerpt.post}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </div>
      </aside>
    </div>
  )
}
