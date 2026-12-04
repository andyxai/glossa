import { useEffect, useMemo, useRef, useState } from 'react'
import { useAssistantAvailable } from '../hooks/use-assistant-available'
import {
  chooseBackupDestination,
  chooseBackupFile,
  createBackup,
  deleteBook,
  inspectBackup,
  isAndroidShell,
  isDesktopShell,
  listBookOrigins,
  restoreBackup,
  releaseBackupPreview,
} from '../lib/api'
import { originFor } from '../lib/book-profile'
import { platformCapabilities } from '../lib/capabilities'
import type { CloudBookSource } from '../lib/cloud-api'
import { importAnnotations } from '../lib/export'
import { useI18n } from '../lib/i18n'
import { currentFormattingLocale } from '../lib/language'
import { getLearningAttention } from '../lib/learning-api'
import {
  groupBooksByProject,
  isSingleBookProject,
  projectLastOpened,
  projectProgress,
} from '../lib/reading-projects'
import { loadLibraryPreferences, saveSetting } from '../lib/settings'
import type {
  BackupSummary,
  Book,
  BookShelfFlag,
  LibrarySearchHit,
  ReadingProject,
} from '../lib/types'
import { AppHeader, type AppView } from './AppHeader'
import { AssistantPanel } from './AssistantPanel'
import { BookCard, BookRow, ProjectCard, ProjectRow } from './BookCard'
import { BookConversionDialog } from './BookConversionDialog'
import { ConfirmDialog } from './ConfirmDialog'
import { DictionaryPanel } from './DictionaryPanel'
import { EditBookDialog } from './EditBookDialog'
import { ExportDialog } from './ExportDialog'
import { HeaderMenu } from './HeaderMenu'
import { BookImportMenu } from './BookImportMenu'
import { LibrarySearchPanel } from './LibrarySearchPanel'
import type { FormatFilter, LibraryView, SortKey, StatusFilter } from './LibraryToolbar'
import { LibraryToolbar } from './LibraryToolbar'
import { LicensesDialog } from './LicensesDialog'
import { ProjectView } from './ProjectView'
import { SavedPassagesDialog } from './SavedPassagesDialog'
import { BookTrashDialog } from './BookTrashDialog'
import type { ReaderOpenTarget } from './Reader'
import { ShortcutsDialog } from './ShortcutsDialog'
import {
  ArchiveIcon,
  AssistantIcon,
  BookIcon,
  DictionaryIcon,
  ExportIcon,
  ImportIcon,
  InfoIcon,
  KeyboardIcon,
  PlusIcon,
  RefreshIcon,
  RestoreIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from './icons'
import { FilterIcon } from './library-icons'
import type { BackupAction } from './settings/general'

interface Props {
  books: Book[]
  projects: ReadingProject[]
  cloudSources?: Record<string, CloudBookSource>
  activeProjectId: string | null
  loading: boolean
  importing: boolean
  error: string | null
  notice?: string | null
  folderReminder?: React.ReactNode
  dragging?: boolean
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenAiSettings?(): void
  onImport(): void
  onImportImages(): void
  onImportFolder(): void
  onImportDownloads?(): void
  onScanFolders?(): void
  backupRequest?: { action: BackupAction } | null
  onBackupRequestHandled?(): void
  onImportProject(): void
  onImportCloud(): void
  onOpenProject(projectId: string | null): void
  onDeleteProject(projectId: string, title: string): Promise<void>
  onShelfFlag(book: Book, flag: BookShelfFlag): Promise<void>
  onReload(): Promise<void>
  onOpen(book: Book, target?: ReaderOpenTarget): void
}

const VIEW_KEY = 'glossa.library.view'
const SORT_KEY = 'glossa.library.sort'
const FINISHED_THRESHOLD = 0.999

const readStored = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
  try {
    const stored = window.localStorage.getItem(key)
    if (stored && (allowed as readonly string[]).includes(stored)) return stored as T
  } catch {
    // 隐私模式或存储不可用时退回默认值
  }
  return fallback
}

const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return fallback
}

const backupErrorMessage = (error: unknown, fallback: string): string => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return fallback

  switch (error.code) {
    case 'unreadable':
      return '无法读取选中的备份文件。'
    case 'invalidArchive':
      return '备份格式无效或文件已损坏。'
    case 'integrity':
      return '备份完整性校验失败。'
    case 'newerVersion':
      return '此备份需要较新版本的 Glossa。请更新后重试。'
    case 'insufficientSpace':
      return '储存空间不足。请腾出空间后重试。'
    case 'restoreMarker':
      return '无法开始恢复，原书库仍可使用。请重试。'
    case 'selectAgain':
      return '请重新选择要恢复的备份。'
    default:
      return fallback
  }
}

const statusOf = (book: Book): Exclude<StatusFilter, 'all'> => {
  if (book.fraction >= FINISHED_THRESHOLD) return 'finished'
  if (book.fraction > 0) return 'reading'
  return 'unread'
}

const matchesFormat = (bookFormat: string, filter: FormatFilter): boolean => {
  const value = bookFormat.toLowerCase()
  if (filter === 'mobi') return value === 'mobi' || value === 'azw' || value === 'azw3'
  if (filter === 'fb2') return value === 'fb2' || value === 'fbz'
  return value === filter
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`
}

const formatTime = (ms: number): string => new Date(ms).toLocaleString(currentFormattingLocale())

export const Library = ({
  books,
  projects,
  cloudSources = {},
  activeProjectId,
  loading,
  importing,
  error,
  notice = null,
  folderReminder,
  dragging = false,
  onNavigate,
  onOpenSettings,
  onOpenAiSettings,
  onImport,
  onImportImages,
  onImportFolder,
  onImportDownloads,
  onScanFolders,
  backupRequest,
  onBackupRequestHandled,
  onImportProject,
  onImportCloud,
  onOpenProject,
  onDeleteProject,
  onShelfFlag,
  onReload,
  onOpen,
}: Props) => {
  const { t, formattingLocale } = useI18n()
  const platform = platformCapabilities()
  const [view, setView] = useState<LibraryView>(() =>
    readStored(VIEW_KEY, ['grid', 'list'] as const, 'grid'),
  )
  const [sort, setSort] = useState<SortKey>(() =>
    readStored(SORT_KEY, ['recent', 'added', 'title', 'progress'] as const, 'recent'),
  )
  const [status, setStatus] = useState<StatusFilter>('all')
  const [format, setFormat] = useState<FormatFilter>('all')
  const [shelfFilters, setShelfFilters] = useState({ favorite: false, readLater: false })
  const [author, setAuthor] = useState<string | null>(null)
  const [shelfError, setShelfError] = useState(false)
  const [editing, setEditing] = useState<Book | null>(null)
  const [converting, setConverting] = useState<Book | null>(null)
  const openConversion = isDesktopShell() ? setConverting : undefined
  const [pendingDelete, setPendingDelete] = useState<Book | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [annotationImportBusy, setAnnotationImportBusy] = useState(false)
  const [annotationNotice, setAnnotationNotice] = useState<string | null>(null)
  const [prefsLoaded, setPrefsLoaded] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [dueByBook, setDueByBook] = useState<Record<string, number>>({})
  const [origins, setOrigins] = useState<Record<string, string>>({})
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchNotice, setSearchNotice] = useState<string | null>(null)
  const [dictionaryOpen, setDictionaryOpen] = useState(false)
  const [savedPassagesOpen, setSavedPassagesOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [licensesOpen, setLicensesOpen] = useState(false)
  const [backupBusy, setBackupBusy] = useState(false)
  const [backupError, setBackupError] = useState<string | null>(null)
  const [backupNotice, setBackupNotice] = useState<
    (BackupSummary & { action: BackupAction }) | null
  >(null)
  const [restoreCandidate, setRestoreCandidate] = useState<{
    path: string
    summary: BackupSummary
  } | null>(null)
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  const openedBackupRequest = useRef<Props['backupRequest']>(null)
  const assistantAvailable = useAssistantAvailable()

  useEffect(() => {
    let active = true
    listBookOrigins()
      .then((value) => {
        if (active) setOrigins(value)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [books])

  useEffect(() => {
    if (!assistantAvailable) setAssistantOpen(false)
  }, [assistantAvailable])

  useEffect(() => {
    let cancelled = false
    void getLearningAttention()
      .then((rows) => {
        if (cancelled) return
        setDueByBook(
          Object.fromEntries(rows.filter((row) => row.due > 0).map((row) => [row.bookId, row.due])),
        )
      })
      .catch(() => {
        // 学习数据读取失败不影响书库浏览
      })
    return () => {
      cancelled = true
    }
  }, [books])

  useEffect(() => {
    let cancelled = false
    void loadLibraryPreferences()
      .then((prefs) => {
        if (cancelled) return
        setView(prefs.view)
        setSort(prefs.sort)
      })
      .catch(() => {
        // 读取失败时保留默认视图
      })
      .finally(() => {
        if (!cancelled) setPrefsLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!prefsLoaded) return
    void saveSetting('library.view', 'global', view).catch(() => {
      // 持久化失败不影响当前视图
    })
  }, [prefsLoaded, view])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (!event.altKey && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchNotice(null)
        setSearchOpen(true)
        return
      }
      if (
        !event.altKey &&
        ((event.key === '?' && !event.metaKey && !event.ctrlKey) ||
          ((event.metaKey || event.ctrlKey) && event.key === '/'))
      ) {
        event.preventDefault()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!prefsLoaded) return
    void saveSetting('library.sort', 'global', sort).catch(() => {
      // 持久化失败不影响当前排序
    })
  }, [prefsLoaded, sort])

  const entries = useMemo(() => groupBooksByProject(projects, books), [projects, books])
  const authors = useMemo(() => {
    const counts = new Map<string, number>()
    for (const book of books) {
      const name = book.author?.trim() ?? ''
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) =>
        (a.name || t('未知作者')).localeCompare(b.name || t('未知作者'), formattingLocale),
      )
  }, [books, formattingLocale, t])
  const activeEntry = useMemo(
    () =>
      activeProjectId
        ? (entries.find((entry) => entry.project.id === activeProjectId) ?? null)
        : null,
    [entries, activeProjectId],
  )

  // 项目被删掉或最后一本书被删除后，项目页自动退回书库。
  useEffect(() => {
    if (!loading && activeProjectId && !activeEntry) onOpenProject(null)
  }, [activeEntry, activeProjectId, loading, onOpenProject])

  const visibleEntries = useMemo(() => {
    const matches = (book: Book) => {
      if (status !== 'all' && statusOf(book) !== status) return false
      if (format !== 'all' && !matchesFormat(book.format, format)) return false
      if (shelfFilters.favorite && !book.favorite) return false
      if (shelfFilters.readLater && !book.readLater) return false
      if (author !== null && (book.author?.trim() ?? '') !== author) return false
      return true
    }
    const filtered = entries.filter((entry) => entry.books.some(matches))
    return filtered.sort((a, b) => {
      switch (sort) {
        case 'recent':
          return projectLastOpened(b) - projectLastOpened(a)
        case 'added':
          return b.project.createdAt - a.project.createdAt
        case 'title':
          return a.project.title.localeCompare(b.project.title, formattingLocale)
        case 'progress':
          return projectProgress(b.books) - projectProgress(a.books)
        default:
          return 0
      }
    })
  }, [entries, status, format, sort, shelfFilters, author, formattingLocale])

  const clearFilters = () => {
    setStatus('all')
    setFormat('all')
    setShelfFilters({ favorite: false, readLater: false })
    setAuthor(null)
  }

  const changeShelfFlag = (book: Book, flag: BookShelfFlag) => {
    setShelfError(false)
    void onShelfFlag(book, flag).catch(() => setShelfError(true))
  }

  const requestDelete = (book: Book) => {
    setDeleteError(null)
    setPendingDelete(book)
  }

  const openSearchHit = (hit: LibrarySearchHit) => {
    const target = books.find((book) => book.id === hit.bookId)
    if (!target) {
      setSearchNotice(t('这本书已不在本地书库，无法打开检索结果。'))
      return
    }
    setSearchNotice(null)
    setSearchOpen(false)
    onOpen(target, {
      cfi: hit.cfi ?? undefined,
      chapterId: hit.chapterId ?? undefined,
      wikiPath: hit.kind === 'wiki' ? (hit.path ?? undefined) : undefined,
    })
  }

  const cancelDelete = () => {
    if (deleteBusy) return
    setPendingDelete(null)
    setDeleteError(null)
  }

  const confirmDelete = async () => {
    if (!pendingDelete || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteBook(pendingDelete.id)
      setPendingDelete(null)
      await onReload()
    } catch (cause) {
      const message = messageOf(cause, t('发生了未知错误'))
      setDeleteError(message === 'book_trash_busy' ? t('请先暂停或结束相关编译任务。') : message)
    } finally {
      setDeleteBusy(false)
    }
  }

  const importAnnotationBackup = async () => {
    if (annotationImportBusy) return
    setAnnotationImportBusy(true)
    setAnnotationNotice(null)
    try {
      const summary = await importAnnotations()
      if (!summary) return
      await onReload()
      const missing =
        summary.missingBooks > 0
          ? t('，{count} 条缺少对应书籍', { count: summary.missingBooks })
          : ''
      setAnnotationNotice(
        t('已导入 {imported} 条，跳过 {skipped} 条{missing}', {
          imported: summary.imported,
          skipped: summary.skipped,
          missing,
        }),
      )
    } catch (cause) {
      setAnnotationNotice(messageOf(cause, t('导入标注失败')))
    } finally {
      setAnnotationImportBusy(false)
    }
  }

  const startBackup = async () => {
    if (backupBusy || restoreBusy) return
    setBackupError(null)
    setBackupNotice(null)
    try {
      const path = await chooseBackupDestination()
      if (!path) return
      setBackupBusy(true)
      const summary = await createBackup(path)
      setBackupNotice({ ...summary, action: 'create' })
    } catch (cause) {
      setBackupError(backupErrorMessage(cause, '无法创建备份。'))
    } finally {
      setBackupBusy(false)
    }
  }

  const startRestore = async () => {
    if (backupBusy || restoreBusy) return
    setBackupError(null)
    setBackupNotice(null)
    setRestoreError(null)
    try {
      const path = await chooseBackupFile()
      if (!path) return
      setRestoreBusy(true)
      const summary = await inspectBackup(path)
      setRestoreCandidate({ path, summary })
    } catch (cause) {
      setBackupError(backupErrorMessage(cause, '无法预览备份。'))
    } finally {
      setRestoreBusy(false)
    }
  }

  const cancelRestore = () => {
    if (restoreBusy) return
    if (restoreCandidate) void releaseBackupPreview(restoreCandidate.path).catch(() => undefined)
    setRestoreCandidate(null)
    setRestoreError(null)
  }

  useEffect(() => {
    if (!backupRequest || openedBackupRequest.current === backupRequest) return
    openedBackupRequest.current = backupRequest
    onBackupRequestHandled?.()
    void (backupRequest.action === 'create' ? startBackup() : startRestore())
  }, [backupRequest, onBackupRequestHandled, startBackup, startRestore])

  const confirmRestore = async () => {
    if (!restoreCandidate || restoreBusy) return
    setRestoreBusy(true)
    setRestoreError(null)
    try {
      const summary = await restoreBackup(restoreCandidate.path)
      setRestoreCandidate(null)
      setBackupNotice({ ...summary, action: 'restore' })
      await onReload()
    } catch (cause) {
      setRestoreError(backupErrorMessage(cause, '无法恢复备份。'))
    } finally {
      setRestoreBusy(false)
    }
  }

  return (
    <div className={`library${dragging ? ' is-dragging' : ''}`}>
      <AppHeader active="library" subtitle={t('本地优先的学习型阅读器')} onNavigate={onNavigate}>
        <button
          type="button"
          className="icon-button"
          onClick={() => {
            setSearchNotice(null)
            setSearchOpen(true)
          }}
          aria-label={t('搜索书库')}
          aria-expanded={searchOpen}
          title={t('搜索书库（⌘/Ctrl K）')}
        >
          <SearchIcon />
        </button>
        <span className="header-divider" aria-hidden="true" />
        <button
          type="button"
          className="icon-button"
          onClick={onOpenSettings}
          aria-label={t('设置')}
          title={t('设置')}
        >
          <SettingsIcon />
        </button>
        <HeaderMenu
          label={t('更多操作')}
          items={[
            ...(isAndroidShell() && onOpenAiSettings
              ? [
                  {
                    label: t('AI 与模型'),
                    icon: <AssistantIcon width={17} height={17} />,
                    onSelect: onOpenAiSettings,
                  },
                ]
              : []),
            ...(onImportDownloads
              ? [
                  {
                    label: t('从下载选书'),
                    icon: <ImportIcon width={17} height={17} />,
                    onSelect: onImportDownloads,
                  },
                ]
              : []),
            ...(onScanFolders
              ? [
                  {
                    label: t('扫描指定文件夹'),
                    icon: <ImportIcon width={17} height={17} />,
                    disabled: importing,
                    onSelect: onScanFolders,
                  },
                ]
              : []),
            {
              label: t('导入图片书'),
              icon: <ImportIcon width={17} height={17} />,
              onSelect: onImportImages,
            },
            {
              label: t('导入 Markdown 文件夹'),
              icon: <ImportIcon width={17} height={17} />,
              onSelect: onImportFolder,
            },
            {
              label: t('导入阅读项目文件夹'),
              icon: <ImportIcon width={17} height={17} />,
              onSelect: onImportProject,
            },
            ...(platform.cloudImport
              ? [
                  {
                    label: t('从网盘导入'),
                    icon: <ImportIcon width={17} height={17} />,
                    onSelect: onImportCloud,
                  },
                ]
              : []),
            {
              label: t('刷新书库'),
              icon: <RefreshIcon width={17} height={17} />,
              onSelect: () => void onReload(),
            },
            {
              label: t('备份数据'),
              icon: <ArchiveIcon width={17} height={17} />,
              disabled: backupBusy || restoreBusy,
              onSelect: () => void startBackup(),
            },
            {
              label: t('恢复数据'),
              icon: <RestoreIcon width={17} height={17} />,
              disabled: backupBusy || restoreBusy,
              onSelect: () => void startRestore(),
            },
            {
              label: t('导出全库标注'),
              icon: <ExportIcon width={17} height={17} />,
              onSelect: () => setExportOpen(true),
            },
            {
              label: annotationImportBusy ? t('导入中…') : t('导入 JSON 标注'),
              icon: <ImportIcon width={17} height={17} />,
              disabled: annotationImportBusy,
              onSelect: () => void importAnnotationBackup(),
            },
            {
              label: t('词句收藏'),
              icon: <DictionaryIcon width={17} height={17} />,
              onSelect: () => setSavedPassagesOpen(true),
            },
            {
              label: t('回收站'),
              icon: <TrashIcon width={17} height={17} />,
              onSelect: () => setTrashOpen(true),
            },
            {
              label: t('词典管理'),
              icon: <DictionaryIcon width={17} height={17} />,
              onSelect: () => setDictionaryOpen(true),
            },
            {
              label: t('键盘快捷键'),
              icon: <KeyboardIcon width={17} height={17} />,
              onSelect: () => setShortcutsOpen(true),
            },
            ...(assistantAvailable
              ? [
                  {
                    label: t('问助手'),
                    icon: <AssistantIcon width={17} height={17} />,
                    onSelect: () => setAssistantOpen(true),
                  },
                ]
              : []),
            {
              label: t('开源许可'),
              icon: <InfoIcon width={17} height={17} />,
              onSelect: () => setLicensesOpen(true),
            },
          ]}
        />
        <BookImportMenu
          onImport={onImport}
          onScanFolders={onScanFolders}
          onImportDownloads={onImportDownloads}
          importing={importing}
          compact={isAndroidShell()}
        />
      </AppHeader>

      <div className="library-content">
        <div className="library-summary">
          <div className="summary-info">
            <span className="summary-count">
              {entries.length > 0
                ? t('{count} 个项目 · {books} 本书', {
                    count: entries.length,
                    books: books.length,
                  })
                : t('本地书库')}
            </span>
            <span className="summary-note">
              {t('EPUB / PDF / TXT / 文档 / 图片 · 全部本地解析')}
            </span>
          </div>
          {books.length > 0 && !activeEntry && (
            <LibraryToolbar
              view={view}
              status={status}
              format={format}
              sort={sort}
              favoriteOnly={shelfFilters.favorite}
              readLaterOnly={shelfFilters.readLater}
              author={author}
              authors={authors}
              onViewChange={setView}
              onStatusChange={setStatus}
              onFormatChange={setFormat}
              onSortChange={setSort}
              onToggleShelfFilter={(flag) =>
                setShelfFilters((prev) => ({ ...prev, [flag]: !prev[flag] }))
              }
              onAuthorChange={setAuthor}
            />
          )}
        </div>

        {error && <div className="error-banner">{error}</div>}
        {shelfError && (
          <div className="error-banner" role="alert">
            {t('无法保存书籍标记')}
          </div>
        )}
        {notice && (
          <div className="notice-banner" role="status">
            {notice}
          </div>
        )}
        {folderReminder}
        {backupError && (
          <div className="error-banner" role="alert">
            {t(backupError)}
          </div>
        )}
        {backupNotice && (
          <div className="notice-banner" role="status">
            {backupNotice.action === 'create'
              ? t('已备份 {files} 个文件（{size}），包含 {books} 本书、{annotations} 条标注。', {
                  files: backupNotice.fileCount,
                  size: formatBytes(backupNotice.totalBytes),
                  books: backupNotice.bookCount,
                  annotations: backupNotice.annotationCount,
                })
              : t('已恢复 {books} 本书、{annotations} 条标注与 {bookmarks} 个书签。', {
                  books: backupNotice.bookCount,
                  annotations: backupNotice.annotationCount,
                  bookmarks: backupNotice.bookmarkCount,
                })}
          </div>
        )}
        {annotationNotice && (
          <div className="notice-banner" role="status">
            {annotationNotice}
          </div>
        )}

        {activeEntry ? (
          <ProjectView
            key={activeEntry.project.id}
            project={activeEntry.project}
            books={activeEntry.books}
            dueByBook={dueByBook}
            onBack={() => onOpenProject(null)}
            onOpen={onOpen}
            onDeleteBook={requestDelete}
            onConvert={openConversion}
            onShelfFlag={changeShelfFlag}
            onDeleteProject={() =>
              onDeleteProject(activeEntry.project.id, activeEntry.project.title)
            }
          />
        ) : loading ? (
          <div className="library-state">
            <div className="spinner" />
            <p>{t('正在打开书库…')}</p>
          </div>
        ) : books.length === 0 ? (
          <div className="library-state empty">
            <div className="empty-icon">
              <BookIcon width={30} height={30} />
            </div>
            <h2>{t('书库还是空的')}</h2>
            <p>
              {t(
                '导入 EPUB、PDF、TXT、MOBI、AZW3、FB2、CBZ、Markdown、HTML、Word 或图片书，开始第一次阅读。文件只保存在本机。',
              )}
            </p>
            <button
              type="button"
              className="primary-button"
              onClick={onImport}
              disabled={importing}
            >
              <PlusIcon />
              {importing ? t('导入中…') : t('选择书籍文件')}
            </button>
            {onScanFolders && (
              <button
                type="button"
                className="ghost-button"
                onClick={onScanFolders}
                disabled={importing}
              >
                {t('扫描指定文件夹')}
              </button>
            )}
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="library-state empty">
            <div className="empty-icon">
              <FilterIcon width={28} height={28} />
            </div>
            <h2>{t('没有符合条件的项目')}</h2>
            <p>
              {t('试试调整筛选条件，或清除筛选查看全部 {count} 个项目。', {
                count: entries.length,
              })}
            </p>
            <button type="button" className="ghost-button clear-filters" onClick={clearFilters}>
              {t('清除筛选')}
            </button>
          </div>
        ) : view === 'list' ? (
          <div className="book-list-wrap">
            <div className="book-list-head" aria-hidden="true">
              <span />
              <span>{t('书名')}</span>
              <span>{t('作者')}</span>
              <span className="book-col-format">{t('格式')}</span>
              <span>{t('进度')}</span>
              <span className="book-col-time">{t('最近阅读')}</span>
              <span />
            </div>
            <ul className="book-list">
              {visibleEntries.map((entry) => {
                const single = isSingleBookProject(entry) ? entry.books[0] : null
                return single ? (
                  <BookRow
                    key={entry.project.id}
                    book={single}
                    cloudSource={cloudSources[single.id]}
                    origin={originFor(single.format, origins[single.id])}
                    dueCount={dueByBook[single.id] ?? 0}
                    onOpen={onOpen}
                    onKnowledge={(book) => onOpen(book, { knowledge: true })}
                    onCompile={(book) => onOpen(book, { knowledge: true, compile: true })}
                    onEdit={setEditing}
                    onConvert={openConversion}
                    onDelete={requestDelete}
                    onShelfFlag={changeShelfFlag}
                  />
                ) : (
                  <ProjectRow
                    key={entry.project.id}
                    project={entry.project}
                    books={entry.books}
                    progress={projectProgress(entry.books)}
                    lastOpenedAt={projectLastOpened(entry)}
                    onOpen={() => onOpenProject(entry.project.id)}
                  />
                )
              })}
            </ul>
          </div>
        ) : (
          <div className="book-grid">
            {visibleEntries.map((entry) => {
              const single = isSingleBookProject(entry) ? entry.books[0] : null
              return single ? (
                <BookCard
                  key={entry.project.id}
                  book={single}
                  cloudSource={cloudSources[single.id]}
                  origin={originFor(single.format, origins[single.id])}
                  dueCount={dueByBook[single.id] ?? 0}
                  onOpen={onOpen}
                  onKnowledge={(book) => onOpen(book, { knowledge: true })}
                  onCompile={(book) => onOpen(book, { knowledge: true, compile: true })}
                  onEdit={setEditing}
                  onConvert={openConversion}
                  onDelete={requestDelete}
                  onShelfFlag={changeShelfFlag}
                />
              ) : (
                <ProjectCard
                  key={entry.project.id}
                  project={entry.project}
                  books={entry.books}
                  progress={projectProgress(entry.books)}
                  onOpen={() => onOpenProject(entry.project.id)}
                />
              )
            })}
          </div>
        )}

        {editing && (
          <EditBookDialog
            key={editing.id}
            book={editing}
            onClose={() => setEditing(null)}
            onSaved={onReload}
          />
        )}
        {converting && (
          <BookConversionDialog
            key={converting.id}
            book={converting}
            initialOcr={origins[converting.id] === 'image-book'}
            onClose={() => setConverting(null)}
          />
        )}

        {assistantOpen && (
          <AssistantPanel
            bookId={null}
            scope="library"
            onOpenBook={(id, target) => {
              const book = books.find((candidate) => candidate.id === id)
              if (!book) return
              setAssistantOpen(false)
              onOpen(book, target)
            }}
            onOpenWiki={(bookId, path) => {
              const target = books.find((book) => book.id === bookId)
              if (!target) return
              setAssistantOpen(false)
              onOpen(target, { wikiPath: path })
            }}
            resolveBookTitle={(id) => books.find((book) => book.id === id)?.title}
            onOpenSettings={onOpenAiSettings ?? onOpenSettings}
            onClose={() => setAssistantOpen(false)}
          />
        )}

        {dictionaryOpen && <DictionaryPanel onClose={() => setDictionaryOpen(false)} />}

        {savedPassagesOpen && (
          <SavedPassagesDialog
            books={books}
            onClose={() => setSavedPassagesOpen(false)}
            onOpenBook={(book, target) => {
              setSavedPassagesOpen(false)
              onOpen(book, target)
            }}
          />
        )}

        {searchOpen && (
          <LibrarySearchPanel
            notice={searchNotice}
            onOpenHit={openSearchHit}
            onClose={() => {
              setSearchOpen(false)
              setSearchNotice(null)
            }}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsDialog context="library" onClose={() => setShortcutsOpen(false)} />
        )}

        {licensesOpen && <LicensesDialog onClose={() => setLicensesOpen(false)} />}
        {trashOpen && <BookTrashDialog onClose={() => setTrashOpen(false)} onChanged={onReload} />}

        {exportOpen && (
          <ExportDialog bookId={null} title={t('整个书库')} onClose={() => setExportOpen(false)} />
        )}

        <ConfirmDialog
          open={pendingDelete !== null}
          title={t('移到回收站')}
          description={
            <p>
              <bdi>{pendingDelete?.title}</bdi>
              <br />
              {t('可以从回收站恢复书籍、阅读进度、书签和标注。')}
            </p>
          }
          confirmLabel={t('移到回收站')}
          cancelLabel={t('取消')}
          busy={deleteBusy}
          error={deleteError}
          onCancel={cancelDelete}
          onConfirm={() => void confirmDelete()}
        />

        <ConfirmDialog
          open={restoreCandidate !== null}
          title={t('恢复这份备份？')}
          description={
            <>
              <p>
                {t(
                  '恢复会用备份覆盖当前书库、阅读进度、标注与设置。恢复过程出错会自动回滚到当前数据。',
                )}
              </p>
              {restoreCandidate && (
                <dl className="backup-summary">
                  <div>
                    <dt>{t('备份时间')}</dt>
                    <dd>{formatTime(restoreCandidate.summary.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>{t('书籍')}</dt>
                    <dd>{t('{count} 本书', { count: restoreCandidate.summary.bookCount })}</dd>
                  </div>
                  <div>
                    <dt>{t('标注 / 书签')}</dt>
                    <dd>
                      {restoreCandidate.summary.annotationCount} /{' '}
                      {restoreCandidate.summary.bookmarkCount}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('文件')}</dt>
                    <dd>
                      {t('{count} 个 · {size}', {
                        count: restoreCandidate.summary.fileCount,
                        size: formatBytes(restoreCandidate.summary.totalBytes),
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('数据库版本')}</dt>
                    <dd>{restoreCandidate.summary.schemaVersion}</dd>
                  </div>
                </dl>
              )}
            </>
          }
          confirmLabel={t('恢复')}
          cancelLabel={t('取消')}
          busy={restoreBusy}
          busyLabel={t('恢复中…')}
          error={restoreError ? t(restoreError) : null}
          tone="danger"
          onCancel={cancelRestore}
          onConfirm={() => void confirmRestore()}
        />

        {dragging && (
          <div className="drop-overlay" aria-hidden="true">
            <div className="drop-overlay-card">
              <BookIcon width={30} height={30} />
              <strong>{t('松开以导入')}</strong>
              <span>
                {t('支持 EPUB / PDF / TXT / Markdown / HTML / Word / 图片，文件只保存在本机')}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
