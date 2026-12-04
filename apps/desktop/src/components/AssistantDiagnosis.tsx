import { useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'
import {
  assistantConsolidationStats,
  isDesktopShell,
  type AssistantConsolidationStats,
} from '../lib/api'
import { describeDataError as errorText } from '../lib/error-text'
import { exportAssistantTrace } from '../lib/assistant-trace'
import {
  diagnoseTrace,
  diagnosisMarkdown,
  parseTraceExport,
  type DiagnosisResult,
  type MetricValue,
} from '../lib/assistant-diagnosis'
import './observability.css'

type Baseline = { metrics?: Record<string, unknown> } | null

const RATIO_METRICS: Array<[keyof DiagnosisResult['metrics'], string]> = [
  ['successRate', '成功率'],
  ['interruptRate', '中断率'],
  ['toolErrorRate', '工具错误率'],
  ['selfHealRate', '自愈率'],
  ['redundancyRate', '冗余率'],
  ['downvoteRate', '差评率'],
  ['emptyRecallRate', '空召回率'],
  ['expandTriggerRate', '扩召回触发率'],
  ['repairTriggerRate', '补检触发率'],
  ['repairYieldRate', '补检收益率'],
  ['noEvidenceRate', '无依据率'],
  ['budgetHitRate', '预算触顶率'],
  ['citationRetention', '引用校验保留率'],
]

const NUMBER_METRICS: Array<[keyof DiagnosisResult['metrics'], string, string]> = [
  ['durationMs', '耗时 p50', 'ms'],
  ['durationMsP95', '耗时 p95', 'ms'],
  ['contextChars', '上下文 p50', '字'],
  ['contextCharsP95', '上下文 p95', '字'],
  ['recallMs', '召回 p50', 'ms'],
  ['recallMsP95', '召回 p95', 'ms'],
  ['recallChars', '召回 p50', '字'],
  ['recallCharsP95', '召回 p95', '字'],
  ['costCny', '单轮费用 p50', '元'],
  ['costCnyP95', '单轮费用 p95', '元'],
]

const metricText = (metric: unknown, kind: 'ratio' | 'number', unit = ''): string => {
  if (!metric || typeof metric !== 'object') return '—'
  const { n, value } = metric as MetricValue
  if (typeof value !== 'number') return `样本 ${n ?? 0}`
  return kind === 'ratio'
    ? `${(value * 100).toFixed(1)}%`
    : `${Math.round(value * 100) / 100}${unit}`
}

const download = (name: string, body: string, type: string): void => {
  const blob = new Blob([body], { type })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

const today = (): string => new Date().toISOString().slice(0, 10)

/** 助手诊断：读取 trace 导出并在本地计算确定性指标、失败聚类与候选提案（L1）。 */
export const AssistantDiagnosis = () => {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<DiagnosisResult | null>(null)
  const [baseline, setBaseline] = useState<Baseline>(null)
  const [baselineName, setBaselineName] = useState('')
  const baselineInput = useRef<HTMLInputElement | null>(null)
  const [jobs, setJobs] = useState<AssistantConsolidationStats | null>(null)

  const loadJobs = async () => {
    if (!isDesktopShell()) return
    setJobs(await assistantConsolidationStats().catch(() => null))
  }

  useEffect(() => {
    void loadJobs()
  }, [])

  const generate = async () => {
    setBusy(true)
    setError(null)
    try {
      const text = await exportAssistantTrace(undefined, 1000)
      if (!text.trim()) {
        setResult(null)
        setError(t('暂无助手运行记录，先跑几轮再诊断。'))
        return
      }
      const data = parseTraceExport(text)
      setResult(diagnoseTrace(data, baseline))
    } catch (cause) {
      setResult(null)
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  const loadBaseline = async (file: File | undefined) => {
    if (!file) return
    try {
      const parsed: unknown = JSON.parse(await file.text())
      if (!parsed || typeof parsed !== 'object') throw new Error(t('基线文件不是对象'))
      setBaseline(parsed as Baseline)
      setBaselineName(file.name)
      setError(null)
    } catch (cause) {
      setBaseline(null)
      setBaselineName('')
      setError(errorText(cause))
    }
  }

  const summary = useMemo(() => {
    if (!result) return null
    return {
      runs: result.metrics.sample.runs,
      events: result.metrics.sample.events,
      feedback: result.metrics.sample.feedback,
      downvoteNotes: result.metrics.downvoteNotes,
    }
  }, [result])

  return (
    <div className="obs-pane">
      <div className="obs-toolbar">
        <button type="button" className="obs-btn" disabled={busy} onClick={() => void generate()}>
          {busy ? t('诊断中…') : t('生成诊断')}
        </button>
        <button
          type="button"
          className="obs-btn obs-btn-ghost"
          onClick={() => baselineInput.current?.click()}
        >
          {t('载入基线')}
        </button>
        <input
          ref={baselineInput}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(event) => void loadBaseline(event.target.files?.[0])}
        />
        <button
          type="button"
          className="obs-btn obs-btn-ghost obs-btn-small"
          onClick={() => void loadJobs()}
        >
          {t('刷新补算')}
        </button>
        {baselineName && (
          <span className="obs-count">{t('基线：{name}', { name: baselineName })}</span>
        )}
        {result && (
          <>
            <button
              type="button"
              className="obs-btn obs-btn-small"
              onClick={() =>
                download(
                  `diagnosis-${today()}.json`,
                  JSON.stringify(result, null, 2),
                  'application/json',
                )
              }
            >
              {t('下载 JSON')}
            </button>
            <button
              type="button"
              className="obs-btn obs-btn-small"
              onClick={() =>
                download(`diagnosis-${today()}.md`, diagnosisMarkdown(result), 'text/markdown')
              }
            >
              {t('下载 Markdown')}
            </button>
            <button
              type="button"
              className="obs-btn obs-btn-small obs-btn-ghost"
              onClick={() =>
                download(
                  `baseline-${today()}.json`,
                  JSON.stringify({ metrics: result.metrics }, null, 2),
                  'application/json',
                )
              }
            >
              {t('设为基线')}
            </button>
          </>
        )}
      </div>

      {isDesktopShell() && (
        <>
          <div className="obs-diag-grid">
            <div className="obs-diag-card">
              <span className="obs-metric-value">{jobs ? jobs.pending : '—'}</span>
              <span className="obs-metric-label">{t('待补算会话')}</span>
            </div>
            <div className="obs-diag-card">
              <span className="obs-metric-value">{jobs ? jobs.failed : '—'}</span>
              <span className="obs-metric-label">{t('补算失败')}</span>
            </div>
          </div>
          {jobs?.lastError && (
            <p className="obs-note">{t('最近失败：{error}', { error: jobs.lastError })}</p>
          )}
        </>
      )}

      {!isDesktopShell() ? (
        <p className="obs-note">{t('助手诊断仅在桌面壳可用。')}</p>
      ) : error ? (
        <p className="obs-error">{t('诊断失败：{error}', { error })}</p>
      ) : !result || !summary ? (
        <p className="obs-note">
          {t('诊断只读现有 trace 导出；样本 <30 的指标只给计数，不判断趋势。')}
        </p>
      ) : (
        <>
          <p className="obs-note">
            {t('样本：run {runs} / event {events} / feedback {feedback}；差评备注 {notes} 条。', {
              runs: summary.runs,
              events: summary.events,
              feedback: summary.feedback,
              notes: summary.downvoteNotes,
            })}
          </p>

          <div className="obs-diag-grid">
            {RATIO_METRICS.map(([key, label]) => (
              <div key={key} className="obs-diag-card">
                <span className="obs-metric-value">{metricText(result.metrics[key], 'ratio')}</span>
                <span className="obs-metric-label">{t(label)}</span>
              </div>
            ))}
            {NUMBER_METRICS.map(([key, label, unit]) => (
              <div key={key} className="obs-diag-card">
                <span className="obs-metric-value">
                  {metricText(result.metrics[key], 'number', unit)}
                </span>
                <span className="obs-metric-label">{t(label)}</span>
              </div>
            ))}
          </div>

          <h4 className="obs-subhead">{t('超阈候选')}</h4>
          {result.candidates.length === 0 ? (
            <p className="obs-note">{t('没有超过阈值的指标；样本不足的指标不触发告警。')}</p>
          ) : (
            <div className="obs-diag-table">
              {result.candidates.map((candidate) => (
                <div key={`${candidate.metric}-${candidate.hypothesis}`} className="obs-diag-row">
                  <strong>{candidate.metric}</strong>
                  <span>{Math.round(candidate.observed * 1000) / 1000}</span>
                  <span>{t('面：{face}', { face: candidate.face })}</span>
                  <span>{candidate.hypothesis}</span>
                </div>
              ))}
            </div>
          )}

          <h4 className="obs-subhead">{t('失败聚类')}</h4>
          {result.clusters.length === 0 ? (
            <p className="obs-note">{t('没有失败的工具调用。')}</p>
          ) : (
            <div className="obs-diag-table">
              {result.clusters.slice(0, 10).map((cluster) => (
                <div key={`${cluster.errorCode}-${cluster.tool}`} className="obs-diag-row">
                  <strong>{cluster.errorCode}</strong>
                  <span>{cluster.tool}</span>
                  <span>× {cluster.count}</span>
                </div>
              ))}
            </div>
          )}

          <h4 className="obs-subhead">{t('相邻工具对')}</h4>
          {result.adjacentPairs.length === 0 ? (
            <p className="obs-note">{t('没有可统计的工具序列。')}</p>
          ) : (
            <div className="obs-diag-table">
              {result.adjacentPairs.slice(0, 10).map((pair) => (
                <div key={pair.pair} className="obs-diag-row">
                  <strong>{pair.pair}</strong>
                  <span>× {pair.count}</span>
                </div>
              ))}
            </div>
          )}

          <h4 className="obs-subhead">{t('候选提案（待人批）')}</h4>
          {result.proposals.length === 0 ? (
            <p className="obs-note">{t('没有达到门槛的配置面提案。')}</p>
          ) : (
            <div className="obs-diag-table">
              {result.proposals.map((proposal) => (
                <div key={proposal.hash} className="obs-diag-row">
                  <strong>{proposal.face}</strong>
                  <span>{proposal.hypothesis}</span>
                  <span className="obs-count">[{proposal.hash}]</span>
                </div>
              ))}
            </div>
          )}
          {result.skipped.length > 0 && (
            <p className="obs-note">
              {t('已跳过 {n} 条重复或曾被拒的提案。', { n: result.skipped.length })}
            </p>
          )}
        </>
      )}
    </div>
  )
}
