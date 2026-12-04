import { useId, useState } from 'react'
import { isAndroidShell } from '../lib/api'
import { useI18n } from '../lib/i18n'
import { GridIcon } from './library-icons'
import { ChevronDownIcon, ListIcon } from './icons'
import type { BookShelfFlag } from '../lib/types'

export type LibraryView = 'grid' | 'list'
export type StatusFilter = 'all' | 'reading' | 'unread' | 'finished'
export type FormatFilter = 'all' | 'epub' | 'pdf' | 'txt' | 'mobi' | 'fb2' | 'cbz'
export type SortKey = 'recent' | 'added' | 'title' | 'progress'

export const LIBRARY_VIEWS: readonly LibraryView[] = ['grid', 'list']
export const LIBRARY_SORTS: readonly SortKey[] = ['recent', 'added', 'title', 'progress']

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'reading', label: '在读' },
  { value: 'unread', label: '未读' },
  { value: 'finished', label: '已读完' },
]

const FORMAT_OPTIONS: { value: FormatFilter; label: string }[] = [
  { value: 'all', label: '全部格式' },
  { value: 'epub', label: 'EPUB' },
  { value: 'pdf', label: 'PDF' },
  { value: 'txt', label: 'TXT' },
  { value: 'mobi', label: 'MOBI/AZW3' },
  { value: 'fb2', label: 'FB2' },
  { value: 'cbz', label: '漫画' },
]

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'recent', label: '最近阅读' },
  { value: 'added', label: '添加时间' },
  { value: 'title', label: '书名' },
  { value: 'progress', label: '进度' },
]

interface Props {
  view: LibraryView
  status: StatusFilter
  format: FormatFilter
  sort: SortKey
  favoriteOnly: boolean
  readLaterOnly: boolean
  author: string | null
  authors: { name: string; count: number }[]
  onViewChange(view: LibraryView): void
  onStatusChange(status: StatusFilter): void
  onFormatChange(format: FormatFilter): void
  onSortChange(sort: SortKey): void
  onToggleShelfFilter(flag: BookShelfFlag): void
  onAuthorChange(author: string | null): void
}

export const LibraryToolbar = ({
  view,
  status,
  format,
  sort,
  favoriteOnly,
  readLaterOnly,
  author,
  authors,
  onViewChange,
  onStatusChange,
  onFormatChange,
  onSortChange,
  onToggleShelfFilter,
  onAuthorChange,
}: Props) => {
  const { t, formattingLocale } = useI18n()
  const numbers = new Intl.NumberFormat(formattingLocale)
  const android = isAndroidShell()
  const filterId = useId()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const activeFilters = [
    status !== 'all',
    format !== 'all',
    favoriteOnly,
    readLaterOnly,
    author !== null,
  ].filter(Boolean).length

  const filters = (
    <>
      <div className="toolbar-group" role="group" aria-label={t('按阅读状态筛选')}>
        {STATUS_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="toolbar-chip"
            aria-pressed={status === option.value}
            onClick={() => onStatusChange(option.value)}
          >
            {t(option.label)}
          </button>
        ))}
      </div>

      <div className="toolbar-group" role="group" aria-label={t('按书籍标记筛选')}>
        <button
          type="button"
          className="toolbar-chip"
          aria-pressed={favoriteOnly}
          onClick={() => onToggleShelfFilter('favorite')}
        >
          {t('收藏')}
        </button>
        <button
          type="button"
          className="toolbar-chip"
          aria-pressed={readLaterOnly}
          onClick={() => onToggleShelfFilter('readLater')}
        >
          {t('待读')}
        </button>
      </div>

      <label className="toolbar-sort">
        <span>{t('作者')}</span>
        <select
          value={author === null ? 'all' : `author:${author}`}
          onChange={(event) =>
            onAuthorChange(event.target.value === 'all' ? null : event.target.value.slice(7))
          }
        >
          <option value="all">{t('全部作者')}</option>
          {authors.map(({ name, count }) => (
            <option key={name} value={`author:${name}`}>
              {name || t('未知作者')} ({numbers.format(count)})
            </option>
          ))}
        </select>
      </label>

      <div className="toolbar-group" role="group" aria-label={t('按格式筛选')}>
        {FORMAT_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="toolbar-chip"
            aria-pressed={format === option.value}
            onClick={() => onFormatChange(option.value)}
          >
            {t(option.label)}
          </button>
        ))}
      </div>
    </>
  )

  return (
    <div className={android ? 'library-toolbar library-toolbar-android' : 'library-toolbar'}>
      {android ? (
        <button
          type="button"
          className="ghost-button library-filter-toggle"
          aria-expanded={filtersOpen}
          aria-controls={filterId}
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          {t('筛选')}
          {activeFilters > 0 && (
            <span className="library-filter-count">{numbers.format(activeFilters)}</span>
          )}
          <ChevronDownIcon width={16} height={16} />
        </button>
      ) : (
        filters
      )}
      <label className="toolbar-sort">
        <span>{t('排序')}</span>
        <select
          value={sort}
          aria-label={t('排序方式')}
          onChange={(event) => onSortChange(event.target.value as SortKey)}
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      </label>

      <div className="toolbar-view" role="group" aria-label={t('视图切换')}>
        <button
          type="button"
          className="toolbar-view-button"
          aria-label={t('网格视图')}
          title={t('网格视图')}
          aria-pressed={view === 'grid'}
          onClick={() => onViewChange('grid')}
        >
          <GridIcon />
        </button>
        <button
          type="button"
          className="toolbar-view-button"
          aria-label={t('列表视图')}
          title={t('列表视图')}
          aria-pressed={view === 'list'}
          onClick={() => onViewChange('list')}
        >
          <ListIcon />
        </button>
      </div>
      {android && (
        <div id={filterId} className="library-filter-options" hidden={!filtersOpen}>
          {filters}
        </div>
      )}
    </div>
  )
}
