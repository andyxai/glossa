import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SelectionInfo } from '../lib/annotations'
import { KNOWLEDGE_PROVIDER_ID } from '../lib/lookup-results'
import type { LookupHistoryEntry, LookupResponse, LookupResult } from '../lib/types'
import { useI18n } from '../lib/i18n'
import { CloseIcon } from './icons'
import { DictionaryDownloads, lookupDictionaryLanguage } from './DictionaryDownloads'
import './lookup.css'

export interface LookupSourceOption {
  id: string
  label: string
}

interface Props {
  term: string
  rect: SelectionInfo['rect']
  response: LookupResponse | null
  loading: boolean
  error: string | null
  history: LookupHistoryEntry[]
  sources: LookupSourceOption[]
  activeSourceId: string | null
  currentBookId?: string | null
  onSelectSource(id: string): void
  onRetry(): void
  onPick(term: string): void
  onManage(): void
  onOpenKnowledge?(result: LookupResult): void
  onAskAssistant?(term: string): void
  onLookupDictionary?(): void
  onSavePassage?(): void
  onClose(): void
}

const KNOWLEDGE_TYPE_LABELS: Record<string, string> = {
  concept: '概念',
  entity: '实体',
  person: '人物',
  term: '术语',
  work: '作品',
  event: '事件',
  wiki: '知识页',
}

const knowledgeTypeLabel = (type: string): string => KNOWLEDGE_TYPE_LABELS[type] ?? type

interface ResultSection {
  key: string
  dictId: string
  label: string
  results: LookupResult[]
}

const EDGE = 12
const GAP = 10

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max)

const groupByDictionary = (results: LookupResult[]): ResultSection[] => {
  const sections = new Map<string, ResultSection>()
  for (const result of results) {
    const label = result.dictName?.trim() || result.source?.trim() || '词典'
    const key = result.dictId || label
    const section = sections.get(key)
    if (section) {
      section.results.push(result)
    } else {
      sections.set(key, { key, dictId: result.dictId, label, results: [result] })
    }
  }
  return [...sections.values()]
}

export const LookupPopover = ({
  term,
  rect,
  response,
  loading,
  error,
  history,
  sources,
  activeSourceId,
  currentBookId,
  onSelectSource,
  onRetry,
  onPick,
  onManage,
  onOpenKnowledge,
  onAskAssistant,
  onLookupDictionary,
  onSavePassage,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [activeDictId, setActiveDictId] = useState<string | null>(null)

  useLayoutEffect(() => {
    const element = cardRef.current
    if (!element) return
    const measured = element.getBoundingClientRect()
    let left = rect.left
    let top = rect.bottom + GAP
    if (top + measured.height > window.innerHeight - EDGE) {
      top = rect.top - measured.height - GAP
    }
    left = clamp(left, EDGE, Math.max(EDGE, window.innerWidth - measured.width - EDGE))
    top = clamp(top, EDGE, Math.max(EDGE, window.innerHeight - measured.height - EDGE))
    setPosition((current) =>
      current && Math.abs(current.left - left) < 0.5 && Math.abs(current.top - top) < 0.5
        ? current
        : { left, top },
    )
  }, [rect, response, loading, error, sources])

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const results = response?.results ?? []
  const missing = response?.missing ?? false
  const sourceStatus = (id: string) => response?.sources?.find((item) => item.id === id)
  const knowledgeError = response?.sourceErrors?.find((item) => item.id === KNOWLEDGE_PROVIDER_ID)
  const knowledgeMissing =
    !knowledgeError &&
    (activeSourceId === KNOWLEDGE_PROVIDER_ID
      ? missing
      : sourceStatus(KNOWLEDGE_PROVIDER_ID)?.missing === true)
  const uncompiled =
    !knowledgeError &&
    response?.currentBookCompiled === false &&
    (activeSourceId === null || activeSourceId === '' || activeSourceId === KNOWLEDGE_PROVIDER_ID)
  const sections = useMemo(() => groupByDictionary(results), [results])
  const dictionaryOptions = useMemo(
    () => sections.map((section) => ({ id: section.dictId, label: section.label })),
    [sections],
  )
  const visibleSections = activeDictId
    ? sections.filter((section) => section.dictId === activeDictId)
    : sections

  useEffect(() => {
    setActiveDictId(null)
  }, [term])

  useEffect(() => {
    if (activeDictId && !sections.some((section) => section.dictId === activeDictId)) {
      setActiveDictId(null)
    }
  }, [sections, activeDictId])

  const activeIndex = sources.findIndex((source) => source.id === activeSourceId)
  const activeLabel = activeIndex >= 0 ? sources[activeIndex].label : null
  const nextSource = activeIndex >= 0 ? sources[activeIndex + 1] : undefined

  return (
    <div
      ref={cardRef}
      className="lookup-popover"
      role="dialog"
      aria-label={t('查词：{term}', { term })}
      style={{
        left: position?.left ?? rect.left,
        top: position?.top ?? rect.bottom + GAP,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <div className="lookup-head">
        <div>
          <strong className="lookup-term">{term}</strong>
          {!loading && activeLabel && <span className="lookup-source">{t(activeLabel)}</span>}
        </div>
        <button
          ref={closeRef}
          type="button"
          className="icon-button lookup-close"
          aria-label={t('关闭查词')}
          onClick={onClose}
        >
          <CloseIcon width={16} height={16} />
        </button>
      </div>

      <div className="lookup-body">
        {onSavePassage && (
          <button type="button" className="ghost-button" onClick={onSavePassage}>
            {t('收藏词句')}
          </button>
        )}
        {!loading && !error && sources.length > 1 && (
          <div className="lookup-sources" role="group" aria-label={t('查词来源')}>
            {sources.map((source) => (
              <button
                key={source.id}
                type="button"
                className="lookup-source-tab"
                aria-pressed={source.id === activeSourceId}
                onClick={() => onSelectSource(source.id)}
              >
                {t(source.label)}
              </button>
            ))}
          </div>
        )}

        {!loading && !error && dictionaryOptions.length > 1 && (
          <div className="lookup-sources" role="group" aria-label={t('词典来源')}>
            <button
              type="button"
              className="lookup-source-tab"
              aria-pressed={activeDictId === null}
              onClick={() => setActiveDictId(null)}
            >
              {t('全部')}
            </button>
            {dictionaryOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                className="lookup-source-tab"
                aria-pressed={activeDictId === option.id}
                onClick={() => setActiveDictId(option.id)}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
        )}

        {loading && (
          <div className="lookup-loading">
            <div className="spinner small" />
            <span>{t('正在查词…')}</span>
          </div>
        )}

        {!loading && error && (
          <div className="lookup-error" role="alert">
            <p>{error}</p>
            <div className="lookup-error-actions">
              <button type="button" className="ghost-button" onClick={onRetry}>
                {t('重试')}
              </button>
              {nextSource && (
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => onSelectSource(nextSource.id)}
                >
                  {t('切换到「{source}」', { source: t(nextSource.label) })}
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && missing && (
          <div className="lookup-missing">
            <p>{t('没有找到「{term}」的释义。', { term })}</p>
            <DictionaryDownloads
              key={term}
              lang={lookupDictionaryLanguage(term)}
              onInstalled={onRetry}
            />
            {uncompiled && (
              <p className="lookup-hint">
                {t('本书尚未编译知识库，当前只查询了其他已编译的书与本地词典。')}
              </p>
            )}
            <div className="lookup-error-actions">
              <button type="button" className="ghost-button" onClick={onLookupDictionary}>
                {t('查词典')}
              </button>
              {onAskAssistant && (
                <button type="button" className="ghost-button" onClick={() => onAskAssistant(term)}>
                  {t('问助手解释')}
                </button>
              )}
            </div>
            <button type="button" className="lookup-link-button" onClick={onManage}>
              {t('词典管理')}
            </button>
          </div>
        )}

        {!loading && !error && !missing && knowledgeMissing && (
          <p className="lookup-note">{t('知识库暂无「{term}」的解释。', { term })}</p>
        )}

        {!loading && !error && uncompiled && !missing && (
          <p className="lookup-note">{t('本书尚未编译知识库，其他书结果照常展示。')}</p>
        )}

        {!loading &&
          response?.sourceErrors?.map((sourceError) => (
            <p className="lookup-note lookup-note-error" key={sourceError.id}>
              {t('{source}暂不可用：{message}', {
                source: t(sourceError.label),
                message: sourceError.message,
              })}
            </p>
          ))}

        {!loading &&
          !error &&
          visibleSections.map((section) => (
            <section className="lookup-section" key={section.key}>
              <h3 className="lookup-section-head">
                <span>{t(section.label)}</span>
                <span className="lookup-section-count">
                  {t('{count} 条', { count: section.results.length })}
                </span>
              </h3>
              {section.results.map((result, index) => {
                const knowledge = result.knowledge
                const currentBook = Boolean(knowledge) && knowledge?.bookId === currentBookId
                const canOpen = knowledge
                  ? currentBook
                    ? Boolean(knowledge.wikiPath || knowledge.sourceCfis.length > 0)
                    : true
                  : false
                return (
                  <article
                    className="lookup-entry"
                    key={`${result.dictId}-${result.headword}-${index}`}
                  >
                    <h4 className="lookup-entry-head">
                      <span>{result.headword}</span>
                      {knowledge && knowledge.type !== 'wiki' && (
                        <span className="lookup-entry-type">
                          {t(knowledgeTypeLabel(knowledge.type))}
                        </span>
                      )}
                      {knowledge?.stale && (
                        <span className="lookup-entry-stale">{t('待校验')}</span>
                      )}
                    </h4>
                    {knowledge && knowledge.aliases.length > 0 && (
                      <p className="lookup-entry-aliases">
                        {t('别名：{aliases}', { aliases: knowledge.aliases.join(' / ') })}
                      </p>
                    )}
                    {knowledge ? (
                      <>
                        <p className="lookup-entry-definition">{knowledge.definition}</p>
                        {knowledge.points.filter((point) => point.trim()).length > 0 && (
                          <ul className="lookup-entry-points">
                            {knowledge.points
                              .filter((point) => point.trim())
                              .slice(0, 3)
                              .map((point) => (
                                <li key={point}>{point}</li>
                              ))}
                          </ul>
                        )}
                      </>
                    ) : (
                      <pre className="lookup-entry-body">{result.body}</pre>
                    )}
                    <footer className="lookup-entry-foot">
                      <span>{result.source}</span>
                      {knowledge?.wikiPath && <span>{knowledge.wikiPath}</span>}
                      {knowledge && canOpen && (
                        <button
                          type="button"
                          className="lookup-link-button"
                          onClick={() => onOpenKnowledge?.(result)}
                        >
                          {currentBook
                            ? knowledge.wikiPath
                              ? t('打开知识页')
                              : t('跳转原文')
                            : t('打开《{title}》', { title: knowledge.bookTitle })}
                        </button>
                      )}
                    </footer>
                  </article>
                )
              })}
            </section>
          ))}

        {!loading && history.length > 0 && (
          <div className="lookup-history">
            <span className="lookup-history-label">{t('最近查词')}</span>
            <div className="lookup-history-list">
              {history.slice(0, 6).map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="lookup-history-chip"
                  onClick={() => onPick(entry.term)}
                >
                  {entry.term}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
