import { type TocItem } from '@glossa/reader'
import { useI18n } from '../../lib/i18n'
import { ChevronDownIcon } from '../icons'

interface TocListProps {
  items: TocItem[]
  depth: number
  path: string
  collapsed: Set<string>
  onToggle(key: string): void
  onGo(href: string): void
}

export const TocList = ({ items, depth, path, collapsed, onToggle, onGo }: TocListProps) => {
  const { t } = useI18n()
  return (
    <ul className={depth === 0 ? 'toc-list' : 'toc-list nested'}>
      {items.map((item, index) => {
        const key = `${path}${index}`
        const label = item.label || t('未命名章节')
        const subitems = item.subitems ?? []
        const hasChildren = subitems.length > 0
        const isCollapsed = collapsed.has(key)
        return (
          <li key={key}>
            <div className="toc-row" style={{ paddingLeft: `${2 + depth * 16}px` }}>
              {hasChildren ? (
                <button
                  type="button"
                  className="toc-toggle"
                  aria-expanded={!isCollapsed}
                  aria-label={
                    isCollapsed ? t('展开「{label}」', { label }) : t('收起「{label}」', { label })
                  }
                  onClick={() => onToggle(key)}
                >
                  <ChevronDownIcon />
                </button>
              ) : (
                <span className="toc-toggle-spacer" aria-hidden />
              )}
              <button className="toc-item" onClick={() => onGo(item.href)}>
                {label}
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <TocList
                items={subitems}
                depth={depth + 1}
                path={`${key}/`}
                collapsed={collapsed}
                onToggle={onToggle}
                onGo={onGo}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}
