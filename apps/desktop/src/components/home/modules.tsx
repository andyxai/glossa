import { useEffect, useState } from 'react'
import { BookCoverImage } from '../BookCard'
import type { Book } from '../../lib/types'
import { BookIcon, ImportIcon, RefreshIcon, ScrollIcon } from '../icons'
import { currentFormattingLocale, formatUiPercent } from '../../lib/language'
import { formatUiClockDate, translate, useI18n } from '../../lib/i18n'
import { quoteOfDay } from '../../lib/home/quotes'
import { registerBuiltinUi, uiRegistry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import type { HomeModuleContext, HomeModuleDef } from '../../lib/home/registry'

const FINISHED_THRESHOLD = 0.999
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const recentTime = (book: Book): number => book.lastOpenedAt ?? book.createdAt

const byRecent = (a: Book, b: Book): number => recentTime(b) - recentTime(a)

const relativeTime = (value: number | null): string => {
  if (!value) return translate('尚未打开')
  const diff = Date.now() - value
  if (diff < MINUTE) return translate('刚刚')
  if (diff < HOUR) return translate('{count} 分钟前', { count: Math.floor(diff / MINUTE) })
  if (diff < DAY) return translate('{count} 小时前', { count: Math.floor(diff / HOUR) })
  if (diff < 30 * DAY) return translate('{count} 天前', { count: Math.floor(diff / DAY) })
  if (diff < 365 * DAY) return translate('{count} 个月前', { count: Math.floor(diff / (30 * DAY)) })
  return translate('{count} 年前', { count: Math.floor(diff / (365 * DAY)) })
}

const percentOf = (book: Book): number =>
  book.fraction >= FINISHED_THRESHOLD
    ? 100
    : Math.min(99, Math.max(0, Math.round(book.fraction * 100)))

const progressLabel = (book: Book): string => {
  if (book.fraction >= FINISHED_THRESHOLD) return translate('已读完')
  if (book.fraction > 0)
    return translate('已读 {percent}', { percent: formatUiPercent(percentOf(book) / 100) })
  return translate('未读')
}

const EmptyBooks = ({
  title,
  hint,
  onImport,
}: {
  title: string
  hint: string
  onImport(): void
}) => (
  <div className="home-empty">
    <BookIcon width={26} height={26} />
    <strong>{title}</strong>
    <p>{hint}</p>
    <button type="button" className="ghost-button" onClick={onImport}>
      {translate('导入书籍')}
    </button>
  </div>
)

const ContinueModule = ({ books, onOpen, onImport }: HomeModuleContext) => {
  const { t } = useI18n()
  if (books.length === 0) {
    return (
      <EmptyBooks
        title={t('还没有开始阅读的书')}
        hint={t('导入一本 EPUB、TXT 或 PDF，文件只保存在本机。')}
        onImport={onImport}
      />
    )
  }

  const sorted = [...books].sort(byRecent)
  const book =
    sorted.find((item) => item.fraction > 0 && item.fraction < FINISHED_THRESHOLD) ?? sorted[0]
  const percent = percentOf(book)
  const action =
    book.fraction >= FINISHED_THRESHOLD
      ? t('再读一遍')
      : book.fraction > 0
        ? t('继续阅读')
        : t('开始阅读')

  return (
    <div className="home-continue">
      <button
        type="button"
        className="home-continue-cover"
        aria-label={t('打开《{title}》', { title: book.title })}
        onClick={() => onOpen(book)}
      >
        <BookCoverImage book={book} className="home-continue-cover-img" />
      </button>
      <div className="home-continue-body">
        <p className="home-kicker">{t('上次读到')}</p>
        <h2 title={book.title}>{book.title}</h2>
        <p className="home-continue-author">{book.author || t('未知作者')}</p>
        <div
          className="home-progress"
          aria-label={t('已读 {percent}', { percent: formatUiPercent(percent / 100) })}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
        <div className="home-continue-meta">
          <span>{progressLabel(book)}</span>
          <span>{relativeTime(book.lastOpenedAt)}</span>
        </div>
        <button
          type="button"
          className="primary-button home-continue-action"
          onClick={() => onOpen(book)}
        >
          {action}
        </button>
      </div>
    </div>
  )
}

const BookTile = ({ book, onOpen }: { book: Book; onOpen(book: Book): void }) => {
  const { t } = useI18n()
  return (
    <button
      type="button"
      className="home-book-tile"
      aria-label={t('打开《{title}》', { title: book.title })}
      onClick={() => onOpen(book)}
    >
      <BookCoverImage book={book} className="home-book-tile-cover">
        {book.fraction > 0 && (
          <span className="home-book-tile-progress" aria-hidden="true">
            <span style={{ width: `${percentOf(book)}%` }} />
          </span>
        )}
      </BookCoverImage>
      <span className="home-book-tile-title" title={book.title}>
        {book.title}
      </span>
      <span className="home-book-tile-meta">
        {book.author || t('未知作者')} · {progressLabel(book)}
      </span>
    </button>
  )
}

const RecentModule = ({ books, settings, onOpen, onImport }: HomeModuleContext) => {
  const { t } = useI18n()
  if (books.length === 0) {
    return (
      <EmptyBooks
        title={t('最近还没有打开过书')}
        hint={t('从书库挑一本开始，这里会记住你最近的阅读。')}
        onImport={onImport}
      />
    )
  }

  const count = Number(settings.count ?? 6)
  const recent = [...books].sort(byRecent).slice(0, Number.isFinite(count) ? count : 6)
  return (
    <div className="home-book-row">
      {recent.map((book) => (
        <BookTile key={book.id} book={book} onOpen={onOpen} />
      ))}
    </div>
  )
}

const LibraryModule = ({ books, settings, onOpen, onOpenLibrary, onImport }: HomeModuleContext) => {
  const { t } = useI18n()
  if (books.length === 0) {
    return (
      <EmptyBooks
        title={t('书库还是空的')}
        hint={t('导入后，这里的书会按最近阅读排序。')}
        onImport={onImport}
      />
    )
  }

  const limitSetting = settings.limit ?? '6'
  const limit = limitSetting === 'all' ? books.length : Number(limitSetting) || 6
  const sorted = [...books].sort(byRecent).slice(0, limit)
  const view = settings.view === 'list' ? 'list' : 'grid'

  return (
    <div className="home-library">
      {view === 'list' ? (
        <div className="home-book-lines">
          {sorted.map((book) => (
            <button
              key={book.id}
              type="button"
              className="home-book-line"
              onClick={() => onOpen(book)}
            >
              <BookCoverImage book={book} className="home-book-line-cover" />
              <span className="home-book-line-title" title={book.title}>
                {book.title}
              </span>
              <span className="home-book-line-author">{book.author || t('未知作者')}</span>
              <span className="home-book-line-progress">{progressLabel(book)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="home-book-row">
          {sorted.map((book) => (
            <BookTile key={book.id} book={book} onOpen={onOpen} />
          ))}
        </div>
      )}
      <div className="home-library-footer">
        <span>{t('共 {count} 本 · 仅保存在本机', { count: books.length })}</span>
        <button type="button" className="ghost-button" onClick={onOpenLibrary}>
          {t('打开书库')}
        </button>
      </div>
    </div>
  )
}

const StatsModule = ({ books }: HomeModuleContext) => {
  const finished = books.filter((book) => book.fraction >= FINISHED_THRESHOLD).length
  const reading = books.filter(
    (book) => book.fraction > 0 && book.fraction < FINISHED_THRESHOLD,
  ).length
  const unread = books.filter((book) => book.fraction === 0).length
  const cards = [
    { label: '藏书', value: books.length, hint: '本' },
    { label: '在读', value: reading, hint: '本' },
    { label: '读完', value: finished, hint: '本' },
    { label: '未读', value: unread, hint: '本' },
  ]
  const formatNumber = new Intl.NumberFormat(currentFormattingLocale()).format
  return (
    <div className="home-stats">
      {cards.map((card) => (
        <div key={card.label} className="home-stat">
          <span className="home-stat-label">{translate(card.label)}</span>
          <strong>{formatNumber(card.value)}</strong>
          <span className="home-stat-hint">{translate(card.hint, { count: card.value })}</span>
        </div>
      ))}
    </div>
  )
}

const QuoteModule = () => {
  const quote = quoteOfDay()
  return (
    <figure className="home-quote" lang="zh-Hans" dir="ltr">
      <blockquote>{quote.text}</blockquote>
      <figcaption>
        {quote.author}
        {quote.source ? ` · ${quote.source}` : ''}
      </figcaption>
    </figure>
  )
}

const ClockModule = () => {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const time = now.toLocaleTimeString(currentFormattingLocale(), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })

  return (
    <div className="home-clock">
      <strong>{time}</strong>
      <span>{formatUiClockDate(now)}</span>
    </div>
  )
}

const QuickActionsModule = ({
  books,
  onImport,
  onOpenLibrary,
  onOpen,
  onReload,
}: HomeModuleContext) => {
  const openRandom = () => {
    if (books.length === 0) return
    const book = books[Math.floor(Math.random() * books.length)]
    onOpen(book)
  }

  return (
    <div className="home-quick-actions">
      <button type="button" onClick={onImport}>
        <ImportIcon />
        <span>{translate('导入书籍')}</span>
      </button>
      <button type="button" onClick={onOpenLibrary}>
        <BookIcon />
        <span>{translate('打开书库')}</span>
      </button>
      <button type="button" onClick={openRandom} disabled={books.length === 0}>
        <ScrollIcon />
        <span>{translate('随便读一本')}</span>
      </button>
      <button type="button" onClick={() => void onReload()}>
        <RefreshIcon />
        <span>{translate('刷新书库')}</span>
      </button>
    </div>
  )
}

const SpacerModule = ({ settings }: HomeModuleContext) => {
  const size = settings.size === 'sm' || settings.size === 'lg' ? settings.size : 'md'
  return <div className={`home-spacer is-${size}`} aria-hidden="true" />
}

const MODULES: readonly HomeModuleDef[] = [
  {
    slot: 'home.modules',
    order: 10,
    id: 'continue',
    title: '继续阅读',
    description: '上次在读的书，带进度与继续按钮',
    icon: 'book',
    category: 'books',
    defaultSpan: 6,
    render: ContinueModule,
  },
  {
    slot: 'home.modules',
    order: 20,
    id: 'recent',
    title: '最近在读',
    description: '最近打开过的书，封面网格',
    icon: 'history',
    category: 'books',
    defaultSpan: 6,
    defaultSettings: { count: 6 },
    options: [
      {
        key: 'count',
        label: '显示本数',
        type: 'select',
        choices: [
          { value: 4, label: '4 本' },
          { value: 6, label: '6 本' },
          { value: 8, label: '8 本' },
        ],
      },
    ],
    render: RecentModule,
  },
  {
    slot: 'home.modules',
    order: 30,
    id: 'library',
    title: '全部书籍',
    description: '按最近阅读排序的书架，可切换网格或列表',
    icon: 'shelf',
    category: 'books',
    defaultSpan: 6,
    defaultSettings: { limit: '6', view: 'grid' },
    options: [
      {
        key: 'limit',
        label: '显示数量',
        type: 'select',
        choices: [
          { value: '6', label: '6 本' },
          { value: '12', label: '12 本' },
          { value: 'all', label: '全部' },
        ],
      },
      {
        key: 'view',
        label: '排列方式',
        type: 'select',
        choices: [
          { value: 'grid', label: '封面网格' },
          { value: 'list', label: '列表' },
        ],
      },
    ],
    render: LibraryModule,
  },
  {
    slot: 'home.modules',
    order: 40,
    id: 'stats',
    title: '阅读统计',
    description: '藏书、在读、读完与未读数量',
    icon: 'chart',
    category: 'stats',
    defaultSpan: 6,
    render: StatsModule,
  },
  {
    slot: 'home.modules',
    order: 50,
    id: 'quote',
    title: '每日一句',
    description: '每天换一条读书相关的古文名句',
    icon: 'quote',
    category: 'extras',
    defaultSpan: 3,
    render: QuoteModule,
  },
  {
    slot: 'home.modules',
    order: 60,
    id: 'clock',
    title: '时钟',
    description: '当前时间与日期',
    icon: 'clock',
    category: 'extras',
    defaultSpan: 3,
    render: ClockModule,
  },
  {
    slot: 'home.modules',
    order: 70,
    id: 'quick-actions',
    title: '快捷操作',
    description: '导入、书库、随机阅读与刷新',
    icon: 'bolt',
    category: 'shortcuts',
    defaultSpan: 6,
    render: QuickActionsModule,
  },
  {
    slot: 'home.modules',
    order: 80,
    id: 'spacer',
    title: '留白',
    description: '模块之间的空白，可调整高度',
    icon: 'space',
    category: 'extras',
    defaultSpan: 2,
    defaultSettings: { size: 'md' },
    bare: true,
    options: [
      {
        key: 'size',
        label: '高度',
        type: 'select',
        choices: [
          { value: 'sm', label: '小' },
          { value: 'md', label: '中' },
          { value: 'lg', label: '大' },
        ],
      },
    ],
    render: SpacerModule,
  },
]

const homeModulesManifest: PluginManifest = {
  id: 'builtin.home',
  name: '书房模块',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/home-modules.js',
  contributes: {
    ui: MODULES.map((module) => ({ slot: 'home.modules', id: module.id })),
  },
  permissions: { required: ['data:read:library'] },
}

const pending = MODULES.filter((module) => !uiRegistry.has('home.modules', module.id))
if (pending.length > 0) {
  registerBuiltinUi(
    homeModulesManifest,
    pending.map((module) => ({
      slot: 'home.modules' as const,
      id: module.id,
      order: module.order,
      value: module,
    })),
  )
}
