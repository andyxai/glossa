import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SelectionInfo } from '../lib/annotations'
import {
  isRtlLanguage,
  type TranslationErrorCode,
  type TranslationMode,
  type TranslationResult,
} from '../services/translation'
import { useI18n } from '../lib/i18n'
import { CloseIcon } from './icons'
import { AiSourceSelect, useAiSources } from './AiSourceSelect.tsx'
import type { AiSourceId } from '../services/ai/settings.ts'
import './translation.css'

interface Props {
  quote: string
  rect: SelectionInfo['rect']
  mode: TranslationMode
  loading: boolean
  streamingText: string
  targetLang: string | null
  error: string | null
  errorCode: TranslationErrorCode | null
  result: TranslationResult | null
  engineLabel: string
  inline: boolean
  canInline: boolean
  source?: AiSourceId | null
  approval?: { destination: string; text: string; instruction: string }
  onSourceChange?(source: AiSourceId | undefined): void
  onApprove?(): void
  onRetry(): void
  onToggleInline(): void
  onManage(): void
  onClose(): void
}

const EDGE = 12
const GAP = 10

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max)

const shortQuote = (text: string): string => (text.length > 48 ? `${text.slice(0, 48)}…` : text)

export const TranslationPopover = ({
  quote,
  rect,
  mode,
  loading,
  streamingText,
  targetLang,
  error,
  errorCode,
  result,
  engineLabel,
  inline,
  canInline,
  source,
  approval,
  onSourceChange,
  onApprove,
  onRetry,
  onToggleInline,
  onManage,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const sources = useAiSources()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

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
  }, [rect, loading, error, result, inline, streamingText, approval, sources])

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('.ui-dialog-layer')) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const needsConfig = errorCode === 'engine_unavailable'
  const explain = mode === 'explain'
  const streaming = loading && streamingText.length > 0
  const streamingDir = targetLang && isRtlLanguage(targetLang) ? 'rtl' : undefined
  const usage = result?.usage
  const inputTokens = typeof usage?.inputTokens === 'number' ? usage.inputTokens : null
  const outputTokens = typeof usage?.outputTokens === 'number' ? usage.outputTokens : null
  const usageText =
    inputTokens !== null && outputTokens !== null
      ? t('输入 {input} · 输出 {output} tokens', {
          input: inputTokens,
          output: outputTokens,
        })
      : inputTokens !== null
        ? t('输入 {input} tokens', { input: inputTokens })
        : outputTokens !== null
          ? t('输出 {output} tokens', { output: outputTokens })
          : ''

  return (
    <div
      ref={cardRef}
      className="translation-popover"
      role="dialog"
      aria-label={t(explain ? '段落释义' : '段落翻译')}
      style={{
        left: position?.left ?? rect.left,
        top: position?.top ?? rect.bottom + GAP,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      <div className="translation-head">
        <div className="translation-head-copy">
          <strong className="translation-title">{t(explain ? '查含义' : '翻译')}</strong>
          <span className="translation-quote">
            {t('「{quote}」', { quote: shortQuote(quote) })}
          </span>
        </div>
        <button
          ref={closeRef}
          type="button"
          className="icon-button translation-close"
          aria-label={t(explain ? '关闭释义' : '关闭翻译')}
          onClick={onClose}
        >
          <CloseIcon width={16} height={16} />
        </button>
      </div>
      {sources && onSourceChange && (
        <div className="assistant-source-row">
          <AiSourceSelect
            label={t('翻译来源')}
            value={source ?? undefined}
            options={sources.options}
            disabled={loading}
            onChange={onSourceChange}
          />
          <button type="button" className="dialog-button" onClick={onManage}>
            {t('AI 与模型')}
          </button>
        </div>
      )}
      {approval && (
        <div className="translation-preview">
          <p>{t('发送给 {source}', { source: approval.destination })}</p>
          <div className="assistant-send-preview">{approval.text}</div>
          <details>
            <summary>{t('查看翻译指令和术语')}</summary>
            <div className="assistant-send-preview">{approval.instruction}</div>
          </details>
          <button type="button" className="dialog-button primary" onClick={onApprove}>
            {t('确认发送')}
          </button>
        </div>
      )}

      <div className="translation-body">
        <div className="translation-engine">
          <span className="translation-engine-name">{engineLabel}</span>
        </div>

        {loading && !streaming && (
          <div className="translation-loading">
            <div className="spinner small" />
            <span>{t(explain ? '正在查含义…' : '正在翻译…')}</span>
          </div>
        )}

        {streaming && (
          <div className="translation-result">
            <p className="translation-text" dir={streamingDir}>
              {streamingText}
              <span className="translation-caret" aria-hidden="true" />
            </p>
          </div>
        )}

        {!loading && error && (
          <div className="translation-error" role="alert">
            <p>{error}</p>
            <div className="translation-actions">
              {needsConfig ? (
                <button type="button" className="ghost-button" onClick={onManage}>
                  {t('翻译设置')}
                </button>
              ) : (
                <button type="button" className="ghost-button" onClick={onRetry}>
                  {t('重试')}
                </button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && result && (
          <div className="translation-result">
            <p
              className="translation-text"
              dir={isRtlLanguage(result.targetLang) ? 'rtl' : undefined}
            >
              {result.text}
            </p>
            <div className="translation-actions">
              {canInline && (
                <button type="button" className="ghost-button" onClick={onToggleInline}>
                  {inline ? t('收起段后译文') : t('在段后显示译文')}
                </button>
              )}
              <span className="translation-meta">
                {result.cached ? t('本机缓存') : t(explain ? '首次释义' : '首次翻译')}
                {usageText ? ` · ${usageText}` : ''}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
