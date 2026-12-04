import { useCallback, useEffect, useMemo, useState } from 'react'
import { useI18n } from '../lib/i18n'
import { isDesktopShell, listBooks, listCompileEvents, listCompileJobs } from '../lib/api'
import { describeDataError as errorText } from '../lib/error-text'
import type { Book, CompileEvent, CompileJob } from '../lib/types'
import {
  clearRuntimeTraces,
  listEvalRuns,
  listRuntimeTraces,
  type EvalRun,
  type RuntimeTrace,
} from '../lib/runtime-trace'
import {
  runRetrievalEval,
  searchEvalChunks,
  type EvalChunkCandidate,
  type RetrievalEvalCase,
  type RetrievalEvalSummary,
} from '../services/retrieval-eval'
import { AssistantTimeline } from './AssistantTimeline'
import { AssistantDiagnosis } from './AssistantDiagnosis'
import './observability.css'

type TraceKindFilter = '' | RuntimeTrace['kind']

const KIND_FILTERS: TraceKindFilter[] = ['', 'ai', 'plugin', 'retrieval', 'eval']

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`

interface RelevantPick {
  id: string
  text: string
}

interface CaseDraft {
  key: string
  query: string
  relevant: RelevantPick[]
}

interface CaseSearchState {
  busy: boolean
  candidates: EvalChunkCandidate[]
  error: string | null
  searched: boolean
}

const newCase = (): CaseDraft => ({ key: crypto.randomUUID(), query: '', relevant: [] })

const casesToJson = (cases: CaseDraft[]): string =>
  JSON.stringify(
    cases.map((item, index) => ({
      id: `c${index + 1}`,
      query: item.query,
      relevantIds: item.relevant.map((pick) => pick.id),
    })),
    null,
    2,
  )

const jsonToCases = (text: string): CaseDraft[] => {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) throw new Error('not an array')
  return parsed.map((raw) => {
    const item = raw as { query?: unknown; relevantIds?: unknown }
    const ids = Array.isArray(item.relevantIds) ? item.relevantIds : []
    return {
      key: crypto.randomUUID(),
      query: typeof item.query === 'string' ? item.query : '',
      relevant: ids
        .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
        .map((id) => ({ id, text: '' })),
    }
  })
}

/** 观测与评测：运行 trace 查看 + 本书检索评测。数据来自 runtime_traces / eval_runs。 */
export const ObservabilitySection = () => {
  const { t } = useI18n()
  const [tab, setTab] = useState<'trace' | 'compile' | 'eval' | 'assistant' | 'diagnosis'>('trace')

  const kindLabel = (kind: RuntimeTrace['kind']): string => {
    if (kind === 'ai') return t('AI 调用')
    if (kind === 'plugin') return t('插件调用')
    if (kind === 'retrieval') return t('检索')
    return t('评测')
  }

  const filterLabel = (kind: TraceKindFilter): string => (kind === '' ? t('全部') : kindLabel(kind))

  // ---- 运行 trace ----
  const [kind, setKind] = useState<TraceKindFilter>('')
  const [traces, setTraces] = useState<RuntimeTrace[]>([])
  const [traceBusy, setTraceBusy] = useState(false)
  // 「没有记录」和「读取失败」必须显示成两种状态，否则用户无从判断。
  const [traceLoadError, setTraceLoadError] = useState<string | null>(null)

  const refreshTraces = useCallback(async () => {
    setTraceBusy(true)
    setTraceLoadError(null)
    try {
      setTraces(await listRuntimeTraces(kind === '' ? undefined : kind, 200))
    } catch (cause) {
      setTraceLoadError(errorText(cause))
      setTraces([])
    } finally {
      setTraceBusy(false)
    }
  }, [kind])

  useEffect(() => {
    if (tab === 'trace') void refreshTraces()
  }, [tab, refreshTraces])

  const clearTraces = async () => {
    try {
      await clearRuntimeTraces(kind === '' ? undefined : kind)
      await refreshTraces()
    } catch (cause) {
      setTraceLoadError(errorText(cause))
    }
  }

  // ---- 编译阶段时间线 ----
  const [compileBookId, setCompileBookId] = useState('')
  const [compileJobs, setCompileJobs] = useState<CompileJob[]>([])
  const [compileJobId, setCompileJobId] = useState('')
  const [compileEvents, setCompileEvents] = useState<CompileEvent[]>([])
  const [compileError, setCompileError] = useState<string | null>(null)

  useEffect(() => {
    if (tab !== 'compile' || !compileBookId) return
    let cancelled = false
    setCompileError(null)
    void listCompileJobs(compileBookId)
      .then((jobs) => {
        if (cancelled) return
        setCompileJobs(jobs)
        setCompileJobId((current) =>
          jobs.some((job) => job.id === current) ? current : (jobs[0]?.id ?? ''),
        )
      })
      .catch((cause) => {
        if (cancelled) return
        setCompileJobs([])
        setCompileError(errorText(cause))
      })
    return () => {
      cancelled = true
    }
  }, [tab, compileBookId])

  useEffect(() => {
    if (tab !== 'compile' || !compileJobId) {
      setCompileEvents([])
      return
    }
    let cancelled = false
    setCompileError(null)
    void listCompileEvents(compileJobId)
      .then((events) => {
        if (!cancelled) setCompileEvents(events)
      })
      .catch((cause) => {
        if (cancelled) return
        setCompileEvents([])
        setCompileError(errorText(cause))
      })
    return () => {
      cancelled = true
    }
  }, [tab, compileJobId])

  const gapText = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`)

  // ---- 检索评测 ----
  const [books, setBooks] = useState<Book[]>([])
  const [bookId, setBookId] = useState('')
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [cases, setCases] = useState<CaseDraft[]>([newCase()])
  const [jsonText, setJsonText] = useState('')
  const [search, setSearch] = useState<Record<string, CaseSearchState>>({})
  const [manualId, setManualId] = useState<Record<string, string>>({})
  const [evalBusy, setEvalBusy] = useState(false)
  const [evalMessage, setEvalMessage] = useState<string | null>(null)
  const [evalError, setEvalError] = useState(false)
  const [summary, setSummary] = useState<RetrievalEvalSummary | null>(null)
  const [evalRuns, setEvalRuns] = useState<EvalRun[]>([])
  const [evalLoadError, setEvalLoadError] = useState<string | null>(null)
  const [bookLoadError, setBookLoadError] = useState<string | null>(null)

  const refreshEvalRuns = useCallback(async () => {
    setEvalLoadError(null)
    try {
      setEvalRuns(await listEvalRuns('retrieval', 50))
    } catch (cause) {
      setEvalLoadError(errorText(cause))
      setEvalRuns([])
    }
  }, [])

  useEffect(() => {
    if (tab !== 'eval' && tab !== 'compile') return
    setBookLoadError(null)
    void listBooks()
      .then((list) => {
        setBooks(list)
        const first = list[0]?.id ?? ''
        setBookId((current) => current || first)
        setCompileBookId((current) => current || first)
      })
      .catch((cause) => {
        setBooks([])
        setBookLoadError(errorText(cause))
      })
    if (tab === 'eval') void refreshEvalRuns()
  }, [tab, refreshEvalRuns])

  const setMessage = (text: string | null, isError = false) => {
    setEvalMessage(text)
    setEvalError(isError)
  }

  const patchCase = (key: string, patch: Partial<CaseDraft>) => {
    setCases((current) => current.map((item) => (item.key === key ? { ...item, ...patch } : item)))
  }

  const addCase = () => setCases((current) => [...current, newCase()])

  const removeCase = (key: string) => {
    setCases((current) =>
      current.length > 1 ? current.filter((item) => item.key !== key) : current,
    )
    setSearch((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  const addRelevant = (key: string, pick: RelevantPick) => {
    setCases((current) =>
      current.map((item) =>
        item.key === key && !item.relevant.some((entry) => entry.id === pick.id)
          ? { ...item, relevant: [...item.relevant, pick] }
          : item,
      ),
    )
  }

  const removeRelevant = (key: string, id: string) => {
    patchCase(key, {
      relevant:
        cases.find((item) => item.key === key)?.relevant.filter((entry) => entry.id !== id) ?? [],
    })
  }

  const runSearch = async (item: CaseDraft) => {
    if (!bookId) {
      setMessage(t('请先选择书籍。'), true)
      return
    }
    if (!item.query.trim()) {
      setMessage(t('先填写查询，再搜索相关片段。'), true)
      return
    }
    setMessage(null)
    setSearch((current) => ({
      ...current,
      [item.key]: { busy: true, candidates: [], error: null, searched: true },
    }))
    try {
      const candidates = await searchEvalChunks(bookId, item.query, 8)
      setSearch((current) => ({
        ...current,
        [item.key]: { busy: false, candidates, error: null, searched: true },
      }))
    } catch (error) {
      setSearch((current) => ({
        ...current,
        [item.key]: {
          busy: false,
          candidates: [],
          error: error instanceof Error ? error.message : String(error),
          searched: true,
        },
      }))
    }
  }

  const addManualId = (key: string) => {
    const id = (manualId[key] ?? '').trim()
    if (!id) return
    addRelevant(key, { id, text: '' })
    setManualId((current) => ({ ...current, [key]: '' }))
  }

  const switchMode = (next: 'form' | 'json') => {
    if (next === mode) return
    setMessage(null)
    if (next === 'json') {
      setJsonText(casesToJson(cases))
      setMode('json')
      return
    }
    try {
      const parsed = jsonToCases(jsonText)
      setCases(parsed.length > 0 ? parsed : [newCase()])
      setSearch({})
      setMode('form')
    } catch (error) {
      setMessage(
        t('用例 JSON 解析失败：{message}', {
          message: error instanceof Error ? error.message : String(error),
        }),
        true,
      )
    }
  }

  const buildCases = (): RetrievalEvalCase[] | null => {
    if (mode === 'json') {
      try {
        const parsed: unknown = JSON.parse(jsonText)
        if (!Array.isArray(parsed)) throw new Error('not an array')
        return parsed as RetrievalEvalCase[]
      } catch (error) {
        setMessage(
          t('用例 JSON 解析失败：{message}', {
            message: error instanceof Error ? error.message : String(error),
          }),
          true,
        )
        return null
      }
    }
    const built = cases
      .filter((item) => item.query.trim() !== '')
      .map((item, index) => ({
        id: `c${index + 1}`,
        query: item.query.trim(),
        relevantIds: item.relevant.map((pick) => pick.id),
      }))
    if (built.some((item) => item.relevantIds.length === 0)) {
      setMessage(t('每条用例至少选一个相关片段。'), true)
      return null
    }
    return built
  }

  const runEval = async () => {
    setMessage(null)
    if (!bookId) {
      setMessage(t('请先选择书籍。'), true)
      return
    }
    const built = buildCases()
    if (!built) return
    if (built.length === 0) {
      setMessage(t('至少需要一条用例。'), true)
      return
    }
    setEvalBusy(true)
    try {
      const result = await runRetrievalEval(bookId, built)
      setSummary(result)
      setMessage(t('评测完成'))
      await refreshEvalRuns()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error), true)
    } finally {
      setEvalBusy(false)
    }
  }

  const readyCases = useMemo(
    () => cases.filter((item) => item.query.trim() !== '' && item.relevant.length > 0).length,
    [cases],
  )

  const tabButton = (
    value: 'trace' | 'compile' | 'eval' | 'assistant' | 'diagnosis',
    label: string,
  ) => (
    <button
      type="button"
      className="obs-tab"
      aria-pressed={tab === value}
      onClick={() => setTab(value)}
    >
      {label}
    </button>
  )

  return (
    <div className="obs">
      <div className="obs-tabs" role="tablist">
        {tabButton('trace', t('运行 trace'))}
        {tabButton('compile', t('编译时间线'))}
        {tabButton('eval', t('检索评测'))}
        {tabButton('assistant', t('助手时间线'))}
        {tabButton('diagnosis', t('助手诊断'))}
      </div>

      {tab === 'trace' ? (
        <div className="obs-pane">
          <div className="obs-toolbar">
            <label className="obs-inline-field">
              <span>{t('类型')}</span>
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value as TraceKindFilter)}
              >
                {KIND_FILTERS.map((value) => (
                  <option key={value || 'all'} value={value}>
                    {filterLabel(value)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="obs-btn"
              disabled={traceBusy}
              onClick={() => void refreshTraces()}
            >
              {t('刷新')}
            </button>
            <button
              type="button"
              className="obs-btn obs-btn-ghost"
              disabled={traceBusy || traces.length === 0}
              onClick={() => void clearTraces()}
            >
              {t('清空')}
            </button>
            {!traceLoadError && (
              <span className="obs-count">{t('共 {count} 条', { count: traces.length })}</span>
            )}
          </div>

          {!isDesktopShell() ? (
            <p className="obs-note">{t('运行 trace 仅在桌面壳可用。')}</p>
          ) : traceLoadError ? (
            <p className="obs-error">{t('无法读取：{error}', { error: traceLoadError })}</p>
          ) : traces.length === 0 ? (
            <p className="obs-note">{t('暂无运行 trace。')}</p>
          ) : (
            <div className="obs-traces">
              {traces.map((trace) => {
                const tags = [
                  trace.pluginId,
                  trace.providerId,
                  trace.slot,
                  trace.method,
                  trace.stage,
                  trace.chapterId,
                  trace.segment != null ? `seg ${trace.segment}` : null,
                ].filter(Boolean)
                return (
                  <article key={trace.id} className={`obs-trace obs-trace-${trace.status}`}>
                    <header className="obs-trace-head">
                      <span className={`obs-dot obs-dot-${trace.status}`} aria-hidden="true" />
                      <span className="obs-trace-kind">{kindLabel(trace.kind)}</span>
                      <span className="obs-trace-status">
                        {trace.status === 'ok' ? t('成功') : t('失败')}
                      </span>
                      {trace.durationMs != null && (
                        <span className="obs-trace-duration">{trace.durationMs}ms</span>
                      )}
                      <time className="obs-trace-time">
                        {new Date(trace.createdAt).toLocaleTimeString()}
                      </time>
                    </header>
                    {tags.length > 0 && <div className="obs-trace-tags">{tags.join(' · ')}</div>}
                    {(trace.inputTokens != null || trace.outputTokens != null) && (
                      <div className="obs-trace-tokens">
                        <span>
                          {t('输入 token')} {trace.inputTokens ?? 0}
                        </span>
                        <span>
                          {t('输出 token')} {trace.outputTokens ?? 0}
                        </span>
                      </div>
                    )}
                    {trace.error && <div className="obs-trace-error-message">{trace.error}</div>}
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : tab === 'compile' ? (
        <div className="obs-pane">
          <div className="obs-toolbar">
            <label className="obs-inline-field obs-book">
              <span>{t('书籍')}</span>
              <select
                value={compileBookId}
                onChange={(event) => setCompileBookId(event.target.value)}
              >
                <option value="">{t('选择书籍')}</option>
                {books.map((book) => (
                  <option key={book.id} value={book.id}>
                    {book.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="obs-inline-field">
              <span>{t('任务')}</span>
              <select
                value={compileJobId}
                onChange={(event) => setCompileJobId(event.target.value)}
              >
                {compileJobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {`${job.id.slice(0, 8)} · ${job.status}`}
                  </option>
                ))}
              </select>
            </label>
            {compileError && (
              <span className="obs-error">{t('无法读取：{error}', { error: compileError })}</span>
            )}
            {bookLoadError && (
              <span className="obs-error">{t('无法读取：{error}', { error: bookLoadError })}</span>
            )}
          </div>
          {!isDesktopShell() ? (
            <p className="obs-note">{t('编译阶段时间线仅在桌面壳可用。')}</p>
          ) : compileJobs.length === 0 ? (
            <p className="obs-note">{t('这本书还没有编译任务。')}</p>
          ) : compileEvents.length === 0 ? (
            <p className="obs-note">{t('暂无编译事件。')}</p>
          ) : (
            <div className="obs-traces">
              {compileEvents.map((event, index) => {
                const next = compileEvents[index + 1]
                const failed = event.status === 'failed'
                return (
                  <article
                    key={`${event.at}-${event.stage}-${index}`}
                    className={`obs-trace obs-trace-${failed ? 'error' : 'ok'}`}
                  >
                    <header className="obs-trace-head">
                      <span
                        className={`obs-dot obs-dot-${failed ? 'error' : 'ok'}`}
                        aria-hidden="true"
                      />
                      <span className="obs-trace-kind">{event.stage}</span>
                      <span className="obs-trace-status">{event.status}</span>
                      <span className="obs-trace-duration">{percent(event.progress)}</span>
                      {next && (
                        <span className="obs-trace-duration">{gapText(next.at - event.at)}</span>
                      )}
                      <time className="obs-trace-time">
                        {new Date(event.at).toLocaleTimeString()}
                      </time>
                    </header>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : tab === 'eval' ? (
        <div className="obs-pane">
          <div className="obs-toolbar">
            <label className="obs-inline-field obs-book">
              <span>{t('书籍')}</span>
              <select value={bookId} onChange={(event) => setBookId(event.target.value)}>
                <option value="">{t('选择书籍')}</option>
                {books.map((book) => (
                  <option key={book.id} value={book.id}>
                    {book.title}
                  </option>
                ))}
              </select>
            </label>
            {bookLoadError && (
              <span className="obs-error">{t('无法读取：{error}', { error: bookLoadError })}</span>
            )}
            <div className="obs-mode" role="group" aria-label={t('用例编辑方式')}>
              <button
                type="button"
                className="obs-mode-btn"
                aria-pressed={mode === 'form'}
                onClick={() => switchMode('form')}
              >
                {t('表单')}
              </button>
              <button
                type="button"
                className="obs-mode-btn"
                aria-pressed={mode === 'json'}
                onClick={() => switchMode('json')}
              >
                JSON
              </button>
            </div>
          </div>

          {mode === 'form' ? (
            <div className="obs-cases">
              <p className="obs-hint">
                {t('填写查询，搜索本书片段并勾选相关项；无需手写 chunk id。')}
              </p>
              {cases.map((item, index) => {
                const state = search[item.key]
                const selected = new Set(item.relevant.map((pick) => pick.id))
                return (
                  <section key={item.key} className="obs-case">
                    <header className="obs-case-head">
                      <span className="obs-case-index">{t('用例 {n}', { n: index + 1 })}</span>
                      <button
                        type="button"
                        className="obs-icon-btn"
                        aria-label={t('删除用例')}
                        disabled={cases.length === 1}
                        onClick={() => removeCase(item.key)}
                      >
                        ×
                      </button>
                    </header>

                    <label className="obs-field">
                      <span>{t('查询')}</span>
                      <input
                        type="text"
                        value={item.query}
                        placeholder={t('例如：什么是刻意练习')}
                        onChange={(event) => patchCase(item.key, { query: event.target.value })}
                      />
                    </label>

                    <div className="obs-search-row">
                      <button
                        type="button"
                        className="obs-btn obs-btn-small"
                        disabled={state?.busy}
                        onClick={() => void runSearch(item)}
                      >
                        {state?.busy ? t('搜索中…') : t('搜索相关片段')}
                      </button>
                      {state?.searched && !state.busy && !state.error && (
                        <span className="obs-count">
                          {t('命中 {count} 个片段', { count: state.candidates.length })}
                        </span>
                      )}
                    </div>

                    {state?.error && <p className="obs-error">{state.error}</p>}

                    {state && state.candidates.length > 0 && (
                      <ul className="obs-candidates">
                        {state.candidates.map((candidate) => {
                          const added = selected.has(candidate.id)
                          return (
                            <li
                              key={candidate.id}
                              className={`obs-candidate${added ? ' is-added' : ''}`}
                            >
                              <div className="obs-candidate-text">
                                {candidate.text || t('（无原文预览）')}
                              </div>
                              <div className="obs-candidate-meta">
                                <code className="obs-candidate-id" title={candidate.id}>
                                  {candidate.id}
                                </code>
                                <button
                                  type="button"
                                  className="obs-chip-add"
                                  disabled={added}
                                  onClick={() =>
                                    addRelevant(item.key, {
                                      id: candidate.id,
                                      text: candidate.text,
                                    })
                                  }
                                >
                                  {added ? t('已添加') : t('添加')}
                                </button>
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    )}

                    <div className="obs-field">
                      <span>{t('相关片段')}</span>
                      {item.relevant.length === 0 ? (
                        <p className="obs-note obs-note-inline">{t('尚未选择相关片段。')}</p>
                      ) : (
                        <ul className="obs-chips">
                          {item.relevant.map((pick) => (
                            <li key={pick.id} className="obs-chip" title={pick.id}>
                              <span className="obs-chip-label">{pick.text || pick.id}</span>
                              <button
                                type="button"
                                className="obs-chip-x"
                                aria-label={t('移除相关片段')}
                                onClick={() => removeRelevant(item.key, pick.id)}
                              >
                                ×
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      <div className="obs-manual">
                        <input
                          type="text"
                          value={manualId[item.key] ?? ''}
                          placeholder={t('或手动粘贴 chunk id')}
                          onChange={(event) =>
                            setManualId((current) => ({
                              ...current,
                              [item.key]: event.target.value,
                            }))
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              addManualId(item.key)
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="obs-btn obs-btn-small obs-btn-ghost"
                          onClick={() => addManualId(item.key)}
                        >
                          {t('添加 id')}
                        </button>
                      </div>
                    </div>
                  </section>
                )
              })}

              <button
                type="button"
                className="obs-btn obs-btn-ghost obs-add-case"
                onClick={addCase}
              >
                {t('＋ 添加用例')}
              </button>
            </div>
          ) : (
            <div className="obs-field">
              <span>{t('评测用例（JSON）')}</span>
              <textarea
                className="obs-json"
                value={jsonText}
                onChange={(event) => setJsonText(event.target.value)}
                rows={10}
                spellCheck={false}
              />
              <p className="obs-hint">
                {t('数组，每项含 id / query / relevantIds（相关 chunk id）。')}
              </p>
            </div>
          )}

          <div className="obs-actions">
            <button
              type="button"
              className="obs-btn obs-btn-primary"
              disabled={evalBusy}
              onClick={() => void runEval()}
            >
              {evalBusy ? t('运行中…') : t('运行评测')}
            </button>
            {mode === 'form' && !evalLoadError && (
              <span className="obs-count">
                {t('就绪 {ready} / {total} 条', { ready: readyCases, total: cases.length })}
              </span>
            )}
            {evalMessage && (
              <span className={evalError ? 'obs-error' : 'obs-ok'}>{evalMessage}</span>
            )}
          </div>

          {summary && (
            <div className="obs-metrics">
              <div className="obs-metric">
                <span className="obs-metric-value">{summary.cases}</span>
                <span className="obs-metric-label">{t('用例数')}</span>
              </div>
              <div className="obs-metric">
                <span className="obs-metric-value">{percent(summary.meanPrecisionAtK)}</span>
                <span className="obs-metric-label">
                  {t('平均 precision@{k}', { k: summary.k })}
                </span>
              </div>
              <div className="obs-metric">
                <span className="obs-metric-value">{percent(summary.meanRecallAtK)}</span>
                <span className="obs-metric-label">{t('平均 recall@{k}', { k: summary.k })}</span>
              </div>
              <div className="obs-metric">
                <span className="obs-metric-value">{summary.meanMrr.toFixed(3)}</span>
                <span className="obs-metric-label">{t('平均 MRR')}</span>
              </div>
            </div>
          )}

          <h4 className="obs-subhead">{t('最近评测记录')}</h4>
          {evalLoadError ? (
            <p className="obs-error">{t('无法读取：{error}', { error: evalLoadError })}</p>
          ) : evalRuns.length === 0 ? (
            <p className="obs-note">{t('暂无评测记录。')}</p>
          ) : (
            <div className="obs-runs">
              {evalRuns.map((run) => {
                let metrics: { precisionAtK?: number; recallAtK?: number; mrr?: number } = {}
                try {
                  metrics = JSON.parse(run.metricsJson) as typeof metrics
                } catch {
                  metrics = {}
                }
                return (
                  <article key={run.id} className="obs-run">
                    <time className="obs-run-time">
                      {new Date(run.createdAt).toLocaleTimeString()}
                    </time>
                    <span className="obs-run-query" title={run.query}>
                      {run.query}
                    </span>
                    <span className="obs-run-metrics">
                      <span title="precision@k">P {percent(metrics.precisionAtK ?? 0)}</span>
                      <span title="recall@k">R {percent(metrics.recallAtK ?? 0)}</span>
                      <span title="MRR">MRR {(metrics.mrr ?? 0).toFixed(3)}</span>
                    </span>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      ) : tab === 'assistant' ? (
        <AssistantTimeline />
      ) : (
        <AssistantDiagnosis />
      )}
    </div>
  )
}
