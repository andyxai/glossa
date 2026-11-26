import { useCallback, useEffect, useState } from 'react'
import { useI18n } from '../lib/i18n'
import { isDesktopShell } from '../lib/api'
import { describeDataError as errorText } from '../lib/error-text'
import {
  addAssistantFeedback,
  exportAssistantTrace,
  getAssistantRun,
  listAssistantRuns,
  type AssistantRun,
  type AssistantRunDetail,
} from '../lib/assistant-trace'
import './observability.css'

type StatusFilter = '' | AssistantRun['status']

const STATUS_FILTERS: StatusFilter[] = [
  '',
  'completed',
  'failed',
  'aborted',
  'interrupted',
  'running',
]

const dotClass = (status: AssistantRun['status']): string =>
  status === 'completed' ? 'obs-dot-ok' : status === 'failed' ? 'obs-dot-error' : 'obs-dot-neutral'

const payloadPreview = (json: string): string => {
  try {
    const value = JSON.parse(json) as Record<string, unknown>
    return Object.entries(value)
      .map(([key, val]) => `${key}=${typeof val === 'object' ? JSON.stringify(val) : String(val)}`)
      .join(' ')
      .slice(0, 240)
  } catch {
    return json.slice(0, 240)
  }
}

/** 助手时间线：单轮运行的过程数据（白名单元数据，不含正文），可导出 JSONL 供效果分析。 */
export const AssistantTimeline = () => {
  const { t } = useI18n()
  const [status, setStatus] = useState<StatusFilter>('')
  const [runs, setRuns] = useState<AssistantRun[]>([])
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<AssistantRunDetail | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  // 读取失败与「没有记录」分开显示，别让异常变成空态。
  const [loadError, setLoadError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setBusy(true)
    setLoadError(null)
    try {
      setRuns(await listAssistantRuns(status === '' ? undefined : status, 200))
    } catch (cause) {
      setLoadError(errorText(cause))
      setRuns([])
    } finally {
      setBusy(false)
    }
  }, [status])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const openRun = async (runId: string) => {
    setSelected(runId)
    setDetailBusy(true)
    try {
      setDetail(await getAssistantRun(runId))
    } catch (cause) {
      setDetail(null)
      setLoadError(errorText(cause))
    } finally {
      setDetailBusy(false)
    }
  }

  const exportJsonl = async () => {
    try {
      const text = await exportAssistantTrace(status === '' ? undefined : status, 5000)
      if (!text) return
      const blob = new Blob([text], { type: 'application/x-ndjson' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `glossa-assistant-trace-${new Date().toISOString().slice(0, 10)}.jsonl`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (cause) {
      setLoadError(errorText(cause))
    }
  }

  const sendFeedback = async (runId: string, rating: 'up' | 'down') => {
    try {
      await addAssistantFeedback({
        id: `fb:${crypto.randomUUID()}`,
        runId,
        messageId: null,
        rating,
      })
      if (selected === runId) setDetail(await getAssistantRun(runId))
    } catch (cause) {
      setLoadError(errorText(cause))
    }
  }

  const statusLabel = (value: AssistantRun['status']): string => {
    if (value === 'completed') return t('完成')
    if (value === 'failed') return t('失败')
    if (value === 'aborted') return t('已中止')
    if (value === 'interrupted') return t('中断')
    return t('运行中')
  }

  const filterLabel = (value: StatusFilter): string =>
    value === '' ? t('全部') : statusLabel(value)

  return (
    <div className="obs-pane">
      <div className="obs-toolbar">
        <label className="obs-inline-field">
          <span>{t('状态')}</span>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
          >
            {STATUS_FILTERS.map((value) => (
              <option key={value || 'all'} value={value}>
                {filterLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="obs-btn" disabled={busy} onClick={() => void refresh()}>
          {t('刷新')}
        </button>
        <button
          type="button"
          className="obs-btn obs-btn-ghost"
          disabled={busy || runs.length === 0}
          onClick={() => void exportJsonl()}
        >
          {t('导出 JSONL')}
        </button>
        {!loadError && (
          <span className="obs-count">{t('共 {count} 条', { count: runs.length })}</span>
        )}
      </div>

      {!isDesktopShell() ? (
        <p className="obs-note">{t('助手时间线仅在桌面壳可用。')}</p>
      ) : loadError ? (
        <p className="obs-error">{t('无法读取：{error}', { error: loadError })}</p>
      ) : runs.length === 0 ? (
        <p className="obs-note">{t('暂无助手运行记录。')}</p>
      ) : (
        <div className="obs-assist-layout">
          <div className="obs-traces obs-assist-list">
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                className={`obs-run-row${selected === run.id ? ' is-selected' : ''}`}
                onClick={() => void openRun(run.id)}
              >
                <span className={`obs-dot ${dotClass(run.status)}`} aria-hidden="true" />
                <span className="obs-trace-kind">{statusLabel(run.status)}</span>
                <span className="obs-trace-status">
                  {run.mode ?? 'direct'} · {run.scope ?? 'book'}
                </span>
                {run.durationMs != null && (
                  <span className="obs-trace-duration">{run.durationMs}ms</span>
                )}
                <time className="obs-trace-time">
                  {new Date(run.startedAt).toLocaleTimeString()}
                </time>
                <span className="obs-assist-rowmeta">
                  {t('模型 {n}', { n: run.modelCalls })} · {t('工具 {n}', { n: run.toolCalls })} ·{' '}
                  {t('引用 {n}', { n: run.citationCount })}
                </span>
              </button>
            ))}
          </div>

          <div className="obs-assist-detail">
            {detailBusy ? (
              <p className="obs-note">{t('加载中…')}</p>
            ) : !detail ? (
              <p className="obs-note">{t('选择左侧一条运行查看过程时间线。')}</p>
            ) : (
              <>
                <div className="obs-metrics">
                  <div className="obs-metric">
                    <span className="obs-metric-value">{detail.run.durationMs ?? 0}</span>
                    <span className="obs-metric-label">{t('耗时 ms')}</span>
                  </div>
                  <div className="obs-metric">
                    <span className="obs-metric-value">{detail.run.modelCalls}</span>
                    <span className="obs-metric-label">{t('模型调用')}</span>
                  </div>
                  <div className="obs-metric">
                    <span className="obs-metric-value">{detail.run.toolCalls}</span>
                    <span className="obs-metric-label">{t('工具调用')}</span>
                  </div>
                  <div className="obs-metric">
                    <span className="obs-metric-value">
                      {detail.run.inputTokens}/{detail.run.outputTokens}
                    </span>
                    <span className="obs-metric-label">{t('输入/输出 token')}</span>
                  </div>
                  <div className="obs-metric">
                    <span className="obs-metric-value">{detail.run.recallFinalPassages}</span>
                    <span className="obs-metric-label">{t('召回片段')}</span>
                  </div>
                  <div className="obs-metric">
                    <span className="obs-metric-value">{detail.run.citationCount}</span>
                    <span className="obs-metric-label">{t('引用数')}</span>
                  </div>
                </div>

                <div className="obs-feedback">
                  <span className="obs-count">{t('这个回答')}</span>
                  <button
                    type="button"
                    className="obs-btn obs-btn-small"
                    onClick={() => void sendFeedback(detail.run.id, 'up')}
                  >
                    {t('有帮助')}
                  </button>
                  <button
                    type="button"
                    className="obs-btn obs-btn-small obs-btn-ghost"
                    onClick={() => void sendFeedback(detail.run.id, 'down')}
                  >
                    {t('需改进')}
                  </button>
                  {detail.feedback.length > 0 && (
                    <span className="obs-count">
                      {t('已反馈 {n} 次', { n: detail.feedback.length })}
                    </span>
                  )}
                </div>

                {detail.run.errorMessage && <p className="obs-error">{detail.run.errorMessage}</p>}

                <h4 className="obs-subhead">{t('过程时间线')}</h4>
                {detail.events.length === 0 ? (
                  <p className="obs-note">{t('暂无事件。')}</p>
                ) : (
                  <div className="obs-timeline">
                    {detail.events.map((event) => (
                      <div key={event.seq} className="obs-event">
                        <span className="obs-event-seq">{event.seq}</span>
                        <span className="obs-event-type">{event.eventType}</span>
                        <time className="obs-event-time">
                          {new Date(event.ts).toLocaleTimeString()}
                        </time>
                        <span className="obs-event-payload">
                          {payloadPreview(event.payloadJson)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
