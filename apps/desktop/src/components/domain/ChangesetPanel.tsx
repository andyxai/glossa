/**
 * 变更单确认面板（K2-4）。
 *
 * 受控组件：预览、忙碌态、错误都由宿主传入，面板本身不发起任何 IPC。
 * 宿主可以在助手确认流里复用它——勾选“我已核对影响”只是把用户意图
 * 交回给宿主，真正的 apply / revert 仍由 onApply / onRevert 触发。
 *
 * 后端 `stale_base` 与 `confirmation_required` 只做展示，不自动重试。
 */
import { useEffect, useId, useState } from 'react'
import type { ChangePreview } from '../../lib/knowledge-api'
import { useI18n } from '../../lib/i18n'
import { PanelHeader } from '../ui'
import './changeset.css'

/**
 * 预览行本身没有标题/意图（knowledge-api 的 ChangePreview 只有影响面），
 * 宿主可把变更单行上的 title/intent 一并传入；opCount/highRisk 用于
 * 后端字段缺失时复核“≥11 条或高风险需确认”。
 */
export interface ChangesetPreview extends ChangePreview {
  title?: string
  intent?: string
  opCount?: number
  highRisk?: boolean
}

export interface ChangesetPanelProps {
  preview: ChangesetPreview | null
  busy: boolean
  error: string | null
  onApply(): void | Promise<void>
  onRevert(): void | Promise<void>
}

export const CONFIRM_OP_THRESHOLD = 11

export type ChangesetErrorKind = 'stale_base' | 'confirmation_required' | 'other'

/** 是否需要“我已核对影响”的二次确认。 */
export const changesetNeedsConfirm = (preview: ChangesetPreview | null): boolean =>
  preview !== null &&
  (preview.requiresConfirm ||
    (preview.opCount ?? 0) >= CONFIRM_OP_THRESHOLD ||
    preview.highRisk === true)

/** 把后端错误分类；只有这两类需要专门文案，其余原样展示。 */
export const changesetErrorKind = (error: string | null): ChangesetErrorKind | null => {
  if (!error) return null
  if (error.includes('stale_base')) return 'stale_base'
  if (error.includes('confirmation_required')) return 'confirmation_required'
  return 'other'
}

const STATUS_LABEL: Record<string, string> = {
  previewed: '待应用',
  applied: '已应用',
  reverted: '已撤销',
}

const IMPACT_ITEMS = [
  { key: 'pages', label: '影响页' },
  { key: 'books', label: '涉及书' },
  { key: 'entities', label: '涉及实体' },
  { key: 'relationsNeedReview', label: '待复核关系' },
] as const

export const ChangesetPanel = ({
  preview,
  busy,
  error,
  onApply,
  onRevert,
}: ChangesetPanelProps) => {
  const { t } = useI18n()
  const confirmId = useId()
  const [checked, setChecked] = useState(false)

  // 换一张变更单或状态变化后，上一次的勾选不能顺延到新影响面。
  const previewKey = preview ? `${preview.id}:${preview.status}:${preview.requiresConfirm}` : ''
  useEffect(() => {
    setChecked(false)
  }, [previewKey])

  if (!preview) {
    return (
      <section className="changeset-panel is-empty" aria-label={t('变更单')}>
        <PanelHeader
          title={
            <>
              <span className="changeset-kicker">{t('变更单')}</span>
              {t('暂无可应用的变更')}
            </>
          }
        />
        <p className="changeset-muted">
          {t('助手提出写操作后会先生成预览，影响面与风险确认都显示在这里。')}
        </p>
      </section>
    )
  }

  const needsConfirm = changesetNeedsConfirm(preview)
  const status = preview.status || 'previewed'
  const applied = status === 'applied'
  const reverted = status === 'reverted'
  const canApply = !busy && !applied && !reverted && (!needsConfirm || checked)
  const canRevert = !busy && applied
  const errorKind = changesetErrorKind(error)
  const title = preview.title?.trim() || t('未命名变更单')
  const intent = preview.intent?.trim() || ''

  return (
    <section
      className={`changeset-panel${needsConfirm ? ' is-confirm' : ''}`}
      aria-label={t('变更单')}
      aria-busy={busy}
    >
      <PanelHeader
        title={
          <>
            <span className="changeset-kicker">{t('变更单')}</span>
            {title}
          </>
        }
        actions={
          <span className={`changeset-status is-${status}`}>
            {t(STATUS_LABEL[status] ?? status)}
          </span>
        }
      />
      {intent ? <p className="changeset-intent">{intent}</p> : null}

      <div className="changeset-impact" role="group" aria-label={t('影响面')}>
        {IMPACT_ITEMS.map((item) => (
          <div key={item.key} className="changeset-impact-item">
            <span>{t(item.label)}</span>
            <strong>{preview.impact[item.key]}</strong>
          </div>
        ))}
      </div>

      <div className="changeset-block">
        <h4>{t('风险提示')}</h4>
        {preview.warnings.length === 0 ? (
          <p className="changeset-muted">{t('无风险提示。')}</p>
        ) : (
          <ul className="changeset-warnings">
            {preview.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </div>

      {needsConfirm ? (
        <div className="changeset-confirm" role="group" aria-label={t('二次确认')}>
          <p className="changeset-confirm-title">{t('这次变更需要二次确认')}</p>
          <p className="changeset-muted">
            {t('包含 {count} 条操作或高风险操作；请先核对影响面再应用。', {
              count: preview.opCount ?? '≥11',
            })}
          </p>
          <label className="changeset-check" htmlFor={confirmId}>
            <input
              id={confirmId}
              type="checkbox"
              checked={checked}
              disabled={busy || applied || reverted}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <span>{t('我已核对影响')}</span>
          </label>
        </div>
      ) : null}

      {applied ? (
        <p className="changeset-note">{t('变更已应用；撤销会按审计逆序回滚。')}</p>
      ) : reverted ? (
        <p className="changeset-note">{t('变更已撤销，无需再次操作。')}</p>
      ) : null}

      {errorKind ? (
        <div className="changeset-error" role="alert">
          <strong>
            {errorKind === 'stale_base'
              ? t('基线已变化，请重新预览')
              : errorKind === 'confirmation_required'
                ? t('该变更需要确认后才能应用')
                : t('操作失败')}
          </strong>
          <p>
            {errorKind === 'stale_base'
              ? t('面板不会自动重试；请重新生成预览后再应用，避免覆盖他人修改。')
              : errorKind === 'confirmation_required'
                ? t('请勾选「我已核对影响」后重试，或先取消本次变更。')
                : error}
          </p>
        </div>
      ) : null}

      <div className="changeset-actions">
        <button
          type="button"
          className="changeset-primary"
          disabled={!canApply}
          aria-disabled={!canApply}
          onClick={() => void onApply()}
        >
          {busy ? t('正在应用…') : t('应用变更')}
        </button>
        <button
          type="button"
          className="changeset-secondary"
          disabled={!canRevert}
          aria-disabled={!canRevert}
          onClick={() => void onRevert()}
        >
          {t('撤销变更')}
        </button>
      </div>
      {busy ? (
        <p className="changeset-note" role="status">
          {t('正在等待后端完成，请勿重复点击。')}
        </p>
      ) : null}
    </section>
  )
}
