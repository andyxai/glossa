import type { ReactNode } from 'react'
import { useI18n } from '../../lib/i18n'
import { ArrowLeftIcon, CloseIcon } from '../icons'
import './ui.css'

export interface PanelHeaderProps {
  /** 面板标题；可传节点以携带徽标等附属元素（如助手面板的 scope 标签）。 */
  title: ReactNode
  /** 右置操作区（图标按钮等），渲染在关闭按钮左侧。 */
  actions?: ReactNode
  onClose?(): void
  onBack?(): void
  className?: string
}

/**
 * 统一面板头部：--sans + --text-xl + 600 字重标题，操作区右置，可选返回/关闭。
 * 收编 notes/assistant/domains/knowledge 等面板自写的 head 形态。
 */
export const PanelHeader = ({ title, actions, onClose, onBack, className }: PanelHeaderProps) => {
  const { t } = useI18n()
  return (
    <header className={`ui-panel-header${className ? ` ${className}` : ''}`}>
      <div className="ui-panel-header-lead">
        {onBack && (
          <button
            type="button"
            className="ui-icon-button"
            aria-label={t('返回')}
            title={t('返回')}
            onClick={onBack}
          >
            <ArrowLeftIcon width={16} height={16} />
          </button>
        )}
        <h2 className="ui-panel-header-title">{title}</h2>
      </div>
      {(actions || onClose) && (
        <div className="ui-panel-header-actions">
          {actions}
          {onClose && (
            <button
              type="button"
              className="ui-icon-button"
              aria-label={t('关闭')}
              title={t('关闭')}
              onClick={onClose}
            >
              <CloseIcon width={16} height={16} />
            </button>
          )}
        </div>
      )}
    </header>
  )
}
