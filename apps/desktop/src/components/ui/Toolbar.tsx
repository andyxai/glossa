import type { ReactNode } from 'react'
import './ui.css'

export interface ToolbarProps {
  children: ReactNode
  /** 排布方向：start（默认）/ center / end / between。 */
  align?: 'start' | 'center' | 'end' | 'between'
  className?: string
}

/**
 * 统一工具条：按钮间距 8px、图标 16px 规格、统一禁用态。
 * 收编阅读器顶部/底部/选区工具条的按钮排布。
 */
export const Toolbar = ({ children, align = 'start', className }: ToolbarProps) => (
  <div
    role="toolbar"
    className={`ui-toolbar ui-toolbar--${align}${className ? ` ${className}` : ''}`}
  >
    {children}
  </div>
)
