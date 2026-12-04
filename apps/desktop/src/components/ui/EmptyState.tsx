import type { ReactNode } from 'react'
import { useI18n } from '../../lib/i18n'
import './ui.css'

export interface EmptyStateProps {
  icon?: ReactNode
  /** 中文源文案，内部经 t() 国际化。 */
  title: string
  /** 中文源文案，内部经 t() 国际化。 */
  hint?: string
  /** 可选动作（按钮等），文案由调用方经 t() 传入。 */
  action?: ReactNode
}

/** 统一空态：图标 + 一句话 + 可选动作，文案全部走 t()。 */
export const EmptyState = ({ icon, title, hint, action }: EmptyStateProps) => {
  const { t } = useI18n()
  return (
    <div className="ui-empty-state">
      {icon && (
        <span className="ui-empty-state-icon" aria-hidden>
          {icon}
        </span>
      )}
      <p className="ui-empty-state-title">{t(title)}</p>
      {hint && <p className="ui-empty-state-hint">{t(hint)}</p>}
      {action && <div className="ui-empty-state-action">{action}</div>}
    </div>
  )
}
