import { useCallback, useEffect, useRef, useState } from 'react'
import { Home } from './components/home/Home'
import { Library } from './components/Library'
import { AssistantLauncherContext } from './components/AppHeader'
import { AssistantPanel } from './components/AssistantPanel'
import { CloudImportDialog } from './components/CloudImportDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ImageBookDialog } from './components/ImageBookDialog'
import { BookConversionDialog } from './components/BookConversionDialog'
import { DocumentImportDialog } from './components/DocumentImportDialog'
import { LearningHubView } from './components/learning/LearningHubView'
import { platformCapabilities } from './lib/capabilities'
import { DomainsView } from './components/domain/DomainsView'
import { AiOnboarding } from './components/onboarding/AiOnboarding'
import { Reader, type ReaderOpenTarget } from './components/Reader'
import { ReaderScanDialog, type ScanContinuation } from './components/ReaderScanDialog'
import { SettingsPage } from './components/SettingsPage'
import { BackupSettingsContext, type BackupAction } from './components/settings/general'
import { TxtImportDialog } from './components/TxtImportDialog'
import { useReaderFolderChanges } from './hooks/use-reader-folder-changes'
import { useAndroidBack } from './hooks/use-android-back'
import {
  getBookOrigin,
  importBookPath,
  importDocumentPath,
  importImageBook,
  importProjectFolder,
  deleteReadingProject,
  isAndroidShell,
  isDesktopShell,
  listBooks,
  listImageFiles,
  listMarkdownFiles,
  listReadingProjects,
  pickBookPaths,
  pickImagePaths,
  pickMarkdownFolder,
  pickProjectFolder,
  restoreTrashedBook,
  setBookShelfFlag,
  type DocumentReadingMode,
} from './lib/api'
import { AI_ONBOARDING_EVENT } from './lib/ai-onboarding'
import { listCloudSources, type CloudBookSource } from './lib/cloud-api'
import { ensureOllamaRunning, loadLocalAiSettings } from './services/ai/ollama'
import { createDefaultConfig } from './lib/home/config'
import type { HomeConfig } from './lib/home/types'
import { translate, uiListSeparator, uiSentenceEnd, useI18n } from './lib/i18n'
import type { I18nParams } from './lib/i18n/catalog'
import { bootElapsed, logPerf } from './lib/perf'
import {
  pickReaderBooks,
  releaseReaderBooks,
  stageReaderBooks,
  type ReaderBookSelection,
} from './lib/reader-platform'
import { initializePluginSettings } from './lib/plugins'
import { loadUserPlugins } from './lib/user-plugins'
import { applyPluginSlotConfig } from './services/plugins/slots.ts'
import { installFrameAiService } from './services/ai/gateway.ts'
import { compileDomain } from './services/knowledge/domain.ts'
import {
  loadGlobalSetting,
  loadHomeConfig,
  migrateLegacySettings,
  migrateSpreadDefaults,
  saveHomeConfig,
  saveSetting,
  type TxtImportSettings,
} from './lib/settings'
import type { Book, BookShelfFlag, ReadingProject } from './lib/types'

type View = 'home' | 'library' | 'learning' | 'domains'

const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return fallback
}

const isTxtPath = (path: string): boolean => /\.txt$/i.test(path)
const isImagePath = (path: string): boolean => /\.(jpe?g|png|webp)$/i.test(path)
const isDocumentPath = (path: string): boolean => /\.(md|markdown|html|htm|docx)$/i.test(path)
const isLongTailPath = (path: string): boolean => /\.(mobi|azw3?|fb2|fbz|cbz)$/i.test(path)
const isSupportedPath = (path: string): boolean =>
  /\.(epub|pdf|txt)$/i.test(path) || isDocumentPath(path) || isLongTailPath(path)
const fileLabel = (path: string): string => {
  const segments = path.split(/[\\/]/)
  return segments[segments.length - 1] || path
}
const imageTitleFor = (paths: string[], folder?: string): string => {
  if (folder) return fileLabel(folder)
  if (paths.length === 0) return translate('图片书')
  return fileLabel(paths[0]).replace(/\.[^.]+$/, '')
}

interface ImageBookDraft {
  paths: string[]
  title: string
  openFirst: boolean
  preserveBatchResults?: boolean
}

interface ImportOutcome {
  name: string
  ok: boolean
  message: string | LocalizedMessage
  duplicate?: boolean
  trashedId?: string
}

const importFailure = (name: string, message: string) => ({
  name,
  ok: false,
  message,
  trashedId: /^book_in_trash:([a-zA-Z0-9_-]{1,160})$/.exec(message)?.[1],
})

interface ImportBatch {
  outcomes: ImportOutcome[]
  books: Book[]
  knownIds: Set<string>
  openFirst: boolean
  readerBatchId?: string
  completedPaths: string[]
  fromScan?: boolean
  finishing?: boolean
}

interface LocalizedMessage {
  key: string
  params?: I18nParams
}

export const App = () => {
  const { t } = useI18n()
  const [books, setBooks] = useState<Book[]>([])
  const [projects, setProjects] = useState<ReadingProject[]>([])
  const [cloudSources, setCloudSources] = useState<Record<string, CloudBookSource>>({})
  const [cloudImportOpen, setCloudImportOpen] = useState(false)
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [androidImport, setAndroidImport] = useState<ReaderBookSelection | null>(null)
  const [folderScanOpen, setFolderScanOpen] = useState(false)
  const [scanContinuation, setScanContinuation] = useState<ScanContinuation | null>(null)
  const [readerImportBusy, setReaderImportBusy] = useState(false)
  const androidPicking = useRef(false)
  const [error, setError] = useState<string | ImportOutcome[] | null>(null)
  const [restoreImports, setRestoreImports] = useState<ImportOutcome[]>([])
  const [restoringImports, setRestoringImports] = useState(false)
  const [restoreImportError, setRestoreImportError] = useState<string | null>(null)
  const [notice, setNotice] = useState<LocalizedMessage | LocalizedMessage[] | null>(null)
  const [dragging, setDragging] = useState(false)
  const [active, setActive] = useState<Book | null>(null)
  const [autoResumed, setAutoResumed] = useState(false)
  const [startupResume, setStartupResume] = useState<boolean | null>(null)
  const startupNavigation = useRef(false)
  const [activeTarget, setActiveTarget] = useState<ReaderOpenTarget | null>(null)
  const [settingsReady, setSettingsReady] = useState(false)
  const { folders: scanSources, reload: reloadScanSources } = useReaderFolderChanges(
    isAndroidShell() && settingsReady,
    !folderScanOpen && !importing && !readerImportBusy,
  )
  const [view, setView] = useState<View>('home')
  const viewHistory = useRef<View[]>([])
  const [learningScope, setLearningScope] = useState<{
    domainId: string
    name: string
    entityIds: string[]
  } | null>(null)
  const [learningProjectId, setLearningProjectId] = useState<string | null>(null)
  /** 助手写入/撤销后递增，让学习页重新拉项目与书单。 */
  const [learningRevision, setLearningRevision] = useState(0)
  const [homeConfig, setHomeConfig] = useState<HomeConfig>(createDefaultConfig)
  const [screenId, setScreenId] = useState('home')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined)
  const [backupRequest, setBackupRequest] = useState<{ action: BackupAction } | null>(null)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [txtQueue, setTxtQueue] = useState<string[]>([])
  const [txtBusy, setTxtBusy] = useState(false)
  const [txtError, setTxtError] = useState<string | null>(null)
  const [docQueue, setDocQueue] = useState<string[]>([])
  const [docBusy, setDocBusy] = useState(false)
  const [imageBook, setImageBook] = useState<ImageBookDraft | null>(null)
  const [imageBookToRecognize, setImageBookToRecognize] = useState<Book | null>(null)
  const [imageBusy, setImageBusy] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const pendingImagesRef = useRef<ImageBookDraft | null>(null)
  const pendingTxtRef = useRef<string[]>([])
  const batchRef = useRef<ImportBatch | null>(null)
  const saveChain = useRef<Promise<void>>(Promise.resolve())

  const reload = useCallback(
    async (preserveError = false) => {
      setLoading(true)
      try {
        const [nextBooks, nextProjects, nextSources] = await Promise.all([
          listBooks(),
          listReadingProjects(),
          listCloudSources(),
        ])
        setBooks(nextBooks)
        setProjects(nextProjects)
        setCloudSources(Object.fromEntries(nextSources.map((source) => [source.bookId, source])))
        if (!preserveError) setError(null)
      } catch (cause) {
        setError(messageOf(cause, t('发生了未知错误')))
      } finally {
        setLoading(false)
      }
    },
    [t],
  )

  const changeBookShelfFlag = async (book: Book, flag: BookShelfFlag) => {
    const enabled = book[flag] !== true
    await setBookShelfFlag(book.id, flag, enabled)
    setBooks((current) =>
      current.map((item) => (item.id === book.id ? { ...item, [flag]: enabled } : item)),
    )
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      await migrateLegacySettings()
      await migrateSpreadDefaults()
      installFrameAiService()
      try {
        await loadUserPlugins()
      } catch (cause) {
        console.warn('用户插件加载失败', cause)
      }
      await initializePluginSettings()
      const config = await loadHomeConfig()
      if (cancelled) return
      setHomeConfig(config)
      setView(config.startOnHome ? 'home' : 'library')
      setSettingsReady(true)
      const resume = await loadGlobalSetting('reader.resumeOnStart').catch(() => false)
      await reload()
      if (!cancelled) {
        setStartupResume(resume === true)
        logPerf('startup', bootElapsed())
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reload])

  useEffect(() => {
    document.documentElement.dataset.accent = homeConfig.accent
  }, [homeConfig.accent])

  const openAssistant = useCallback(() => setAssistantOpen(true), [])

  const handleAssistantDataChanged = useCallback(() => {
    setLearningRevision((value) => value + 1)
    void reload()
  }, [reload])

  // 学习/知识页没有阅读器里的快捷键，⌘J 在这里补入口；阅读器打开时让位给阅读器。
  useEffect(() => {
    if (active || (view !== 'learning' && view !== 'domains')) return
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'j'
      ) {
        event.preventDefault()
        setAssistantOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, view])

  useEffect(() => {
    const open = () => {
      setSettingsOpen(false)
      setOnboardingOpen(true)
    }
    window.addEventListener(AI_ONBOARDING_EVENT, open)
    return () => window.removeEventListener(AI_ONBOARDING_EVENT, open)
  }, [])

  // 本地模型随应用自动拉起：只在配置过本机服务且没关掉自动启动时执行。
  useEffect(() => {
    if (!settingsReady || !isDesktopShell()) return
    let cancelled = false
    void (async () => {
      const [local, providers] = await Promise.all([
        loadLocalAiSettings(),
        loadGlobalSetting('ai.providers'),
      ])
      if (cancelled || !local.autoStart) return
      const record =
        providers && typeof providers === 'object' ? (providers as Record<string, unknown>) : {}
      if (!record['ollama-local']) return
      await ensureOllamaRunning()
    })().catch(() => {
      // 后台预热失败不影响阅读，用户可在设置里手动启用
    })
    return () => {
      cancelled = true
    }
  }, [settingsReady])

  const openSettings = useCallback((section?: string) => {
    setSettingsSection(section)
    setSettingsOpen(true)
  }, [])

  const finishOnboarding = useCallback(
    (mode: 'local' | 'cloud' | 'skip') => {
      setOnboardingOpen(false)
      if (mode === 'cloud') openSettings('settings.ai')
    },
    [openSettings],
  )

  // 槽位解析按书覆盖优先；切书与回到书库时同步重算。
  useEffect(() => {
    void applyPluginSlotConfig(active?.id ?? null)
  }, [active?.id])

  useEffect(() => {
    if (screenId !== 'home' && !homeConfig.screens.some((screen) => screen.id === screenId)) {
      setScreenId('home')
    }
  }, [homeConfig.screens, screenId])

  const updateHomeConfig = useCallback(
    (next: HomeConfig) => {
      setHomeConfig(next)
      saveChain.current = saveChain.current
        .then(() => saveHomeConfig(next))
        .catch((cause) => setError(messageOf(cause, t('发生了未知错误'))))
    },
    [t],
  )

  const finishBatch = useCallback(async () => {
    const batch = batchRef.current
    if (!batch || batch.finishing) return
    batch.finishing = true
    try {
      if (batch.readerBatchId) {
        await releaseReaderBooks(batch.readerBatchId, batch.completedPaths).catch(() => undefined)
        if (batch.fromScan) await reloadScanSources()
      }
      await reload()
      const failed = batch.outcomes.filter((outcome) => !outcome.ok && !outcome.trashedId)
      const inTrash = batch.outcomes.filter((outcome) => outcome.trashedId)
      if (inTrash.length > 0) {
        setRestoreImportError(null)
        setRestoreImports(inTrash)
      }
      const imported = batch.outcomes.filter((outcome) => outcome.ok && !outcome.duplicate).length
      const duplicates = batch.outcomes.filter((outcome) => outcome.duplicate).length
      if (imported + duplicates + failed.length > 0) {
        const parts: LocalizedMessage[] = []
        if (imported > 0) parts.push({ key: '已导入 {count} 本', params: { count: imported } })
        if (duplicates > 0) parts.push({ key: '{count} 本已存在', params: { count: duplicates } })
        if (failed.length > 0)
          parts.push({ key: '{count} 本未导入', params: { count: failed.length } })
        setNotice(parts)
      }
      setError(failed.length > 0 ? failed : null)
      const pendingImages = pendingImagesRef.current
      if (pendingImages) {
        setImageError(null)
        setImageBook(pendingImages)
      }
      if (
        inTrash.length === 0 &&
        !pendingImages?.preserveBatchResults &&
        batch.openFirst &&
        batch.books[0]
      ) {
        setActive(batch.books[0])
      }
    } finally {
      pendingImagesRef.current = null
      batchRef.current = null
      setImporting(false)
    }
  }, [reload, reloadScanSources])

  const continueAfterDocuments = useCallback(async () => {
    const txtPaths = pendingTxtRef.current
    pendingTxtRef.current = []
    if (txtPaths.length > 0) {
      setTxtQueue(txtPaths)
      setTxtError(null)
      return
    }
    await finishBatch()
  }, [finishBatch])

  const startImport = useCallback(
    async (
      paths: string[],
      openFirst: boolean,
      staged?: { id: string; failures: ImportOutcome[]; fromScan: boolean },
    ) => {
      if (importing || batchRef.current) return
      startupNavigation.current = true
      const batch: ImportBatch = {
        outcomes: staged?.failures ?? [],
        books: [],
        knownIds: new Set(books.map((book) => book.id)),
        openFirst,
        readerBatchId: staged?.id,
        completedPaths: [],
        fromScan: staged?.fromScan,
      }
      batchRef.current = batch
      setImporting(true)
      let waitingForDialog = false
      try {
        const supported = paths.filter(isSupportedPath)
        const directImages = paths.filter(isImagePath)
        const markdownFolders: string[] = []
        let folder: string | undefined
        for (const path of paths.filter((item) => !isImagePath(item) && !isSupportedPath(item))) {
          try {
            const markdownFiles = await listMarkdownFiles(path)
            const found = await listImageFiles(path).catch(() => [])
            // 图片夹里夹一份 README 仍按图片书导入；成篇的 Markdown 才算书稿目录。
            if (markdownFiles.length >= 2 || (markdownFiles.length === 1 && found.length === 0)) {
              markdownFolders.push(path)
              continue
            }
            if (found.length > 0) {
              directImages.push(...found.map((entry) => entry.path))
              folder ??= path
            }
          } catch {
            // 既不是图片文件夹也不是 Markdown 目录：按不支持的格式处理
          }
        }
        const imagePaths = Array.from(new Set(directImages))
        if (supported.length === 0 && imagePaths.length === 0 && markdownFolders.length === 0) {
          if (staged) {
            await releaseReaderBooks(staged.id).catch(() => undefined)
            setError(staged.failures.length > 0 ? staged.failures : t('没有可导入的文件'))
            return
          }
          setError(
            t(
              '只支持 EPUB、PDF、TXT、Markdown、HTML、Word、JPG/PNG/WebP 图片，以及 Markdown 书稿文件夹',
            ),
          )
          return
        }
        if (imagePaths.length > 0) {
          const imageOnly = supported.length === 0 && markdownFolders.length === 0
          const draft: ImageBookDraft = {
            paths: imagePaths,
            title: imageTitleFor(imagePaths, folder),
            openFirst: openFirst && supported.length === 0,
            preserveBatchResults: supported.length === 0 && markdownFolders.length > 0,
          }
          if (imageOnly) {
            setError(null)
            setNotice(null)
            setImageError(null)
            setImageBook(draft)
            return
          }
          pendingImagesRef.current = draft
        }

        setError(null)
        setNotice(null)

        for (const path of markdownFolders) {
          try {
            const book = await importDocumentPath(path, 'epub')
            batch.books.push(book)
            const duplicate = batch.knownIds.has(book.id)
            batch.knownIds.add(book.id)
            batch.outcomes.push({
              name: fileLabel(path),
              ok: true,
              duplicate,
              message: duplicate ? t('已存在') : t('已导入（按目录合并为一本书）'),
            })
          } catch (cause) {
            batch.outcomes.push(
              importFailure(fileLabel(path), messageOf(cause, t('发生了未知错误'))),
            )
          }
        }

        for (const path of supported.filter((item) => !isTxtPath(item) && !isDocumentPath(item))) {
          try {
            const book = await importBookPath(path)
            if (batch.fromScan) batch.completedPaths.push(path)
            batch.books.push(book)
            const duplicate = batch.knownIds.has(book.id)
            batch.knownIds.add(book.id)
            batch.outcomes.push({
              name: fileLabel(path),
              ok: true,
              duplicate,
              message: duplicate ? t('已存在') : t('已导入'),
            })
          } catch (cause) {
            const failure = importFailure(fileLabel(path), messageOf(cause, t('发生了未知错误')))
            if (batch.fromScan && failure.trashedId) batch.completedPaths.push(path)
            batch.outcomes.push(failure)
          }
        }

        pendingTxtRef.current = supported.filter(isTxtPath)
        const documentPaths = supported.filter(isDocumentPath)
        waitingForDialog = documentPaths.length > 0 || pendingTxtRef.current.length > 0
        if (documentPaths.length > 0) {
          setDocQueue(documentPaths)
          return
        }
        await continueAfterDocuments()
      } finally {
        if (!waitingForDialog && batchRef.current === batch) {
          batchRef.current = null
          pendingImagesRef.current = null
          setImporting(false)
        }
      }
    },
    [books, continueAfterDocuments, importing, t],
  )

  const handleDocumentConfirm = async (mode: DocumentReadingMode) => {
    const batch = batchRef.current
    if (!batch || docQueue.length === 0 || docBusy) return
    setDocBusy(true)
    for (const path of docQueue) {
      try {
        const book = await importDocumentPath(path, mode)
        if (batch.fromScan) batch.completedPaths.push(path)
        batch.books.push(book)
        const duplicate = batch.knownIds.has(book.id)
        batch.knownIds.add(book.id)
        let message = duplicate
          ? t('已存在')
          : mode === 'native'
            ? t('已导入（原样）')
            : t('已导入（EPUB）')
        if (!duplicate && mode === 'epub') {
          const origin = await getBookOrigin(book.id).catch(() => null)
          const degraded = (origin?.detail as { degraded?: unknown } | undefined)?.degraded
          if (Array.isArray(degraded) && degraded.length > 0) {
            message = t('已导入（部分排版已简化）')
          }
        }
        batch.outcomes.push({
          name: fileLabel(path),
          ok: true,
          duplicate,
          message,
        })
      } catch (cause) {
        const failure = importFailure(fileLabel(path), messageOf(cause, t('发生了未知错误')))
        if (batch.fromScan && failure.trashedId) batch.completedPaths.push(path)
        batch.outcomes.push(failure)
      }
    }
    setDocQueue([])
    setDocBusy(false)
    await continueAfterDocuments()
  }

  const handleDocumentSkip = () => {
    const batch = batchRef.current
    if (batch) {
      for (const path of docQueue) {
        batch.outcomes.push({
          name: fileLabel(path),
          ok: false,
          message: { key: '已跳过' },
        })
      }
    }
    setDocQueue([])
    void continueAfterDocuments()
  }

  const advanceTxtQueue = useCallback(
    (remaining: string[]) => {
      setTxtQueue(remaining)
      setTxtError(null)
      if (remaining.length === 0) {
        setTxtBusy(false)
        void finishBatch()
      }
    },
    [finishBatch],
  )

  const handleTxtConfirm = async (settings: TxtImportSettings) => {
    const target = txtQueue[0]
    const batch = batchRef.current
    if (!target || !batch) return
    setTxtBusy(true)
    setTxtError(null)
    try {
      const book = await importBookPath(target)
      await saveSetting('txt.import', book.id, settings)
      if (batch.fromScan) batch.completedPaths.push(target)
      batch.books.push(book)
      const duplicate = batch.knownIds.has(book.id)
      batch.knownIds.add(book.id)
      batch.outcomes.push({
        name: fileLabel(target),
        ok: true,
        duplicate,
        message: duplicate ? t('已存在') : t('已导入'),
      })
      advanceTxtQueue(txtQueue.slice(1))
    } catch (cause) {
      const failed = importFailure(fileLabel(target), messageOf(cause, t('发生了未知错误')))
      if (failed.trashedId) {
        if (batch.fromScan) batch.completedPaths.push(target)
        batch.outcomes.push(failed)
        advanceTxtQueue(txtQueue.slice(1))
      } else {
        setTxtError(failed.message)
        setTxtBusy(false)
      }
    }
  }

  const handleTxtSkip = () => {
    const target = txtQueue[0]
    if (target && batchRef.current) {
      batchRef.current.outcomes.push({
        name: fileLabel(target),
        ok: false,
        message: { key: '已跳过' },
      })
    }
    advanceTxtQueue(txtQueue.slice(1))
  }

  const handleAndroidImport = async (downloads: boolean) => {
    if (importing || androidImport || readerImportBusy || androidPicking.current) return
    startupNavigation.current = true
    androidPicking.current = true
    try {
      setAndroidImport(await pickReaderBooks(downloads))
    } catch {
      setError(t('无法打开文件选择器'))
    } finally {
      androidPicking.current = false
    }
  }

  const cancelAndroidImport = () => {
    if (!androidImport || readerImportBusy) return
    void releaseReaderBooks(androidImport.id).catch(() => undefined)
    setAndroidImport(null)
  }

  const confirmReaderImport = async (
    selection: ReaderBookSelection,
    selectedIndexes?: number[],
  ) => {
    if (readerImportBusy || importing || batchRef.current) return
    setReaderImportBusy(true)
    try {
      const { paths, failures } = await stageReaderBooks(selection.id, selectedIndexes)
      setAndroidImport(null)
      const fromScan = selection.files.some((file) => file.relativePath !== undefined)
      await startImport(paths, !(fromScan && isDesktopShell()), {
        id: selection.id,
        fromScan,
        failures: failures.map(({ name, code }) => ({
          name,
          ok: false,
          message: {
            key:
              code === 'unsupported'
                ? '不支持的文件格式'
                : code === 'oversized'
                  ? '文件超过 512 MB'
                  : '无法读取选中的文件',
          },
        })),
      })
    } catch {
      await releaseReaderBooks(selection.id).catch(() => undefined)
      setAndroidImport(null)
      setError(t('无法读取选中的文件'))
    } finally {
      setReaderImportBusy(false)
    }
  }

  const handleImport = async () => {
    if (importing || readerImportBusy) return
    if (isAndroidShell()) {
      await handleAndroidImport(false)
      return
    }
    try {
      const paths = await pickBookPaths()
      if (paths.length === 0) return
      await startImport(paths, true)
    } catch (cause) {
      setError(messageOf(cause, t('发生了未知错误')))
    }
  }

  const openFolderScan = (showChanges = false) => {
    if (androidImport || readerImportBusy || importing || androidPicking.current) return
    if (showChanges) {
      const folder = scanSources.find((item) => item.available && item.pending > 0)
      if (folder) setScanContinuation({ sourceId: folder.id, offset: 0, changesOnly: true })
    }
    startupNavigation.current = true
    setFolderScanOpen(true)
  }

  const closeFolderScan = () => {
    setFolderScanOpen(false)
    void reloadScanSources()
  }

  const handleImportImages = async () => {
    if (importing) return
    try {
      const paths = await pickImagePaths()
      if (paths.length === 0) return
      setError(null)
      setNotice(null)
      setImageError(null)
      setImageBook({ paths, title: imageTitleFor(paths), openFirst: true })
    } catch (cause) {
      setError(messageOf(cause, t('发生了未知错误')))
    }
  }

  const handleImportFolder = async () => {
    if (importing) return
    try {
      const path = await pickMarkdownFolder()
      if (!path) return
      await startImport([path], true)
    } catch (cause) {
      setError(messageOf(cause, t('发生了未知错误')))
    }
  }

  const handleImportProject = async () => {
    if (importing) return
    try {
      const path = await pickProjectFolder()
      if (!path) return
      setImporting(true)
      setError(null)
      setNotice(null)
      const report = await importProjectFolder(path)
      await reload()
      const parts: LocalizedMessage[] = []
      if (report.books.length > 0) {
        setActiveProjectId(report.project.id)
        parts.push({
          key: '已导入阅读项目《{title}》：{count} 本',
          params: { title: report.project.title, count: report.project.bookCount },
        })
      }
      if (report.skipped.length > 0) {
        parts.push({ key: '跳过 {count} 项', params: { count: report.skipped.length } })
      }
      setNotice(parts.length > 0 ? parts : null)
      const skipped = report.skipped.map(({ name, reason }) => importFailure(name, reason))
      const inTrash = skipped.filter(({ trashedId }) => trashedId)
      if (inTrash.length > 0) {
        setRestoreImportError(null)
        setRestoreImports(inTrash)
      }
      const failed = skipped.filter(({ trashedId }) => !trashedId)
      setError(failed.length > 0 ? failed : null)
    } catch (cause) {
      setError(messageOf(cause, t('发生了未知错误')))
    } finally {
      setImporting(false)
    }
  }

  const handleDeleteProject = async (projectId: string, title: string) => {
    setImporting(true)
    setError(null)
    try {
      await deleteReadingProject(projectId)
      setActiveProjectId(null)
      await reload()
      setNotice({ key: '项目《{title}》里的书已移到回收站。', params: { title } })
    } catch (cause) {
      const message = messageOf(cause, t('发生了未知错误'))
      setError(message === 'book_trash_busy' ? t('请先暂停或结束相关编译任务。') : message)
    } finally {
      setImporting(false)
    }
  }

  const handleImageConfirm = async (paths: string[], title: string, recognize = false) => {
    if (!imageBook || imageBusy) return
    setImageBusy(true)
    setImageError(null)
    try {
      const book = await importImageBook(paths, title.trim() || undefined)
      const { openFirst, preserveBatchResults } = imageBook
      setImageBook(null)
      await reload(preserveBatchResults)
      const params = { title: book.title }
      if (preserveBatchResults) {
        setNotice((current) => [
          ...(Array.isArray(current) ? current : []),
          { key: '已导入《{title}》', params },
        ])
      } else {
        setNotice({ key: '已导入《{title}》。', params })
      }
      if (recognize) setImageBookToRecognize(book)
      else if (openFirst) setActive(book)
    } catch (cause) {
      const failure = importFailure(
        title.trim() || imageBook.title,
        messageOf(cause, t('发生了未知错误')),
      )
      if (failure.trashedId) {
        setImageBook(null)
        setRestoreImportError(null)
        setRestoreImports((current) => [...current, failure])
      } else {
        setImageError(failure.message)
      }
    } finally {
      setImageBusy(false)
    }
  }

  const restoreDuplicateImports = async () => {
    if (restoringImports) return
    setRestoringImports(true)
    setRestoreImportError(null)
    const remaining: ImportOutcome[] = []
    const restored = new Set<string>()
    let missingFile = false
    for (const item of restoreImports) {
      if (!item.trashedId || restored.has(item.trashedId)) continue
      try {
        await restoreTrashedBook(item.trashedId)
        restored.add(item.trashedId)
      } catch (cause) {
        if (messageOf(cause, '') === 'book_file_missing') missingFile = true
        remaining.push(item)
      }
    }
    setRestoreImports(remaining)
    if (remaining.length > 0) {
      setRestoreImportError(missingFile ? t('书籍副本已丢失，无法恢复。') : t('无法恢复这本书。'))
    }
    setRestoringImports(false)
    if (restored.size > 0) {
      await reload()
      setNotice({ key: '已从回收站恢复书籍。' })
    }
  }

  useEffect(() => {
    if (!isDesktopShell()) return
    let disposed = false
    let unlisten: (() => void) | undefined

    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragging(true)
          } else if (payload.type === 'leave') {
            setDragging(false)
          } else if (payload.type === 'drop') {
            setDragging(false)
            if (payload.paths.length > 0) {
              void startImport(payload.paths, false)
            }
          }
        }),
      )
      .then((stop) => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch(() => {
        // 拖拽导入不可用时仍可用文件选择
      })

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [startImport])

  const handleCloseReader = () => {
    setActive(null)
    setActiveTarget(null)
    setAutoResumed(false)
    void reload()
  }

  const handleOpenBook = useCallback(
    (book: Book, target?: ReaderOpenTarget) => {
      startupNavigation.current = true
      setAutoResumed(false)
      setActive(book)
      setActiveTarget(target ?? null)
      // 从项目树外打开多书项目里的书，关闭阅读器后回到该项目树。
      if (book.projectId) {
        const siblings = books.filter((item) => item.projectId === book.projectId)
        if (siblings.length > 1) setActiveProjectId(book.projectId)
      }
    },
    [books],
  )

  const handleAutoResumeFailure = useCallback(() => {
    setAutoResumed(false)
    setActive(null)
    setActiveTarget(null)
    setError(t('无法打开上次阅读的书籍。'))
  }, [t])

  useEffect(() => {
    if (startupResume === null || startupNavigation.current) return
    startupNavigation.current = true
    if (!startupResume || active || importing || settingsOpen) return
    const last = books
      .filter((book) => book.lastOpenedAt != null && (book.cfi || book.fraction > 0))
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))[0]
    if (!last) return
    handleOpenBook(last)
    setAutoResumed(true)
  }, [active, books, handleOpenBook, importing, settingsOpen, startupResume])

  /** 离开学习页就清掉领域筛选，避免下次进来仍被旧范围过滤。 */
  const navigate = (next: View) => {
    if (next !== 'learning') setLearningScope(null)
    setAssistantOpen(false)
    if (isAndroidShell() && next !== view) viewHistory.current.push(view)
    setView(next)
  }

  // 移动壳没有学习域：任何入口（顶栏、命令面板、领域复习）落到学习页都改回书库。
  const caps = platformCapabilities()
  const shownView: View = view === 'learning' && !caps.learning ? 'library' : view

  useAndroidBack('app', () => {
    if (!settingsReady || active) return true
    if (settingsOpen) setSettingsOpen(false)
    else if (assistantOpen) setAssistantOpen(false)
    else if (shownView === 'library' && activeProjectId) setActiveProjectId(null)
    else if (shownView === 'home' && screenId !== 'home') setScreenId('home')
    else {
      const previous = viewHistory.current.pop()
      if (!previous) return false
      setView(previous)
    }
    return true
  })

  if (active) {
    return (
      <Reader
        key={active.id}
        book={active}
        initialTarget={activeTarget ?? undefined}
        onInitialOpenError={autoResumed ? handleAutoResumeFailure : undefined}
        onClose={handleCloseReader}
        onOpenLearning={() => {
          setActive(null)
          setActiveTarget(null)
          setLearningScope(null)
          setView('learning')
        }}
        onOpenConverted={(converted) => handleOpenBook(converted)}
        onOpenBook={(bookId, target) => {
          const targetBook = books.find((item) => item.id === bookId)
          if (!targetBook) return false
          handleOpenBook(targetBook, target)
          return true
        }}
      />
    )
  }

  if (!settingsReady) return null

  const renderMessage = (message: string | LocalizedMessage) =>
    typeof message === 'string' ? message : t(message.key, message.params)
  const errorText = Array.isArray(error)
    ? error.map(({ name, message }) => `${name}：${renderMessage(message)}`).join('；')
    : error
  const noticeText = Array.isArray(notice)
    ? `${notice.map(renderMessage).join(uiListSeparator())}${uiSentenceEnd()}`
    : notice && renderMessage(notice)
  const pendingFolderFiles = scanSources.reduce((total, folder) => total + folder.pending, 0)
  const folderReminder = pendingFolderFiles > 0 && (
    <div className="notice-banner" role="status">
      {t('扫描目录发现 {count} 个新文件。', { count: pendingFolderFiles })}{' '}
      <button type="button" className="ghost-button" onClick={() => openFolderScan(true)}>
        {t('查看新文件')}
      </button>
    </div>
  )

  return (
    <>
      {shownView === 'home' ? (
        <Home
          books={books}
          loading={loading}
          error={errorText}
          notice={noticeText}
          folderReminder={folderReminder}
          dragging={dragging}
          config={homeConfig}
          screenId={screenId}
          onConfigChange={updateHomeConfig}
          onScreenChange={setScreenId}
          onOpen={handleOpenBook}
          onNavigate={navigate}
          onOpenLibrary={() => navigate('library')}
          onOpenSettings={() => openSettings()}
          onImport={() => void handleImport()}
          importing={importing || readerImportBusy}
          onImportDownloads={isAndroidShell() ? () => void handleAndroidImport(true) : undefined}
          onScanFolders={isAndroidShell() || isDesktopShell() ? () => openFolderScan() : undefined}
          onReload={reload}
        />
      ) : shownView === 'library' ? (
        <Library
          books={books}
          projects={projects}
          cloudSources={cloudSources}
          activeProjectId={activeProjectId}
          loading={loading}
          importing={importing || readerImportBusy}
          error={errorText}
          notice={noticeText}
          folderReminder={folderReminder}
          dragging={dragging}
          onNavigate={navigate}
          onOpenSettings={() => openSettings()}
          onImport={() => void handleImport()}
          onImportImages={() => void handleImportImages()}
          onOpenAiSettings={() => openSettings('settings.ai')}
          onImportFolder={() => void handleImportFolder()}
          onImportDownloads={isAndroidShell() ? () => void handleAndroidImport(true) : undefined}
          onScanFolders={isAndroidShell() || isDesktopShell() ? () => openFolderScan() : undefined}
          backupRequest={backupRequest}
          onBackupRequestHandled={() => setBackupRequest(null)}
          onImportProject={() => void handleImportProject()}
          onImportCloud={() => setCloudImportOpen(true)}
          onOpenProject={setActiveProjectId}
          onDeleteProject={handleDeleteProject}
          onShelfFlag={changeBookShelfFlag}
          onReload={reload}
          onOpen={handleOpenBook}
        />
      ) : shownView === 'domains' ? (
        <AssistantLauncherContext.Provider value={openAssistant}>
          <DomainsView
            books={books}
            onNavigate={navigate}
            onOpenSettings={() => openSettings()}
            onReviewDomain={(scope) => {
              setLearningScope(scope)
              setView('learning')
            }}
            onCompileDomain={(domainId, onProgress) =>
              compileDomain(domainId, {
                onProgress: (progress) => onProgress?.(progress),
              })
            }
            onOpenWiki={(bookId, wikiPath) => {
              const book = books.find((item) => item.id === bookId)
              if (book) handleOpenBook(book, { wikiPath, knowledge: true })
            }}
            onOpenAt={(bookId, cfi) => {
              const book = books.find((item) => item.id === bookId)
              if (book) handleOpenBook(book, { cfi })
            }}
          />
        </AssistantLauncherContext.Provider>
      ) : (
        <AssistantLauncherContext.Provider value={openAssistant}>
          <LearningHubView
            books={books}
            projectId={learningProjectId}
            refreshToken={learningRevision}
            onOpenProject={setLearningProjectId}
            domainScope={learningScope}
            onClearDomainScope={() => setLearningScope(null)}
            onNavigate={navigate}
            onOpenSettings={() => openSettings()}
            onOpenAt={(bookId, cfi) => {
              const book = books.find((item) => item.id === bookId)
              if (book) handleOpenBook(book, { cfi })
            }}
            onOpenChapter={(bookId, chapterId) => {
              const book = books.find((item) => item.id === bookId)
              if (book) handleOpenBook(book, { chapterId })
            }}
            onOpenWiki={(bookId, wikiPath) => {
              const book = books.find((item) => item.id === bookId)
              if (book) handleOpenBook(book, { wikiPath, knowledge: true })
            }}
          />
        </AssistantLauncherContext.Provider>
      )}
      {assistantOpen && (shownView === 'learning' || shownView === 'domains') && (
        <div className="assistant-overlay">
          <AssistantPanel
            bookId={null}
            scope="library"
            pageContext={{
              view: shownView,
              projectOpen: shownView === 'learning' && Boolean(learningProjectId),
              projectId: learningProjectId ?? undefined,
            }}
            onDataChanged={handleAssistantDataChanged}
            onOpenBook={(bookId, target) => {
              const book = books.find((item) => item.id === bookId)
              if (!book) return
              setAssistantOpen(false)
              handleOpenBook(book, target)
            }}
            onOpenWiki={(bookId, path) => {
              const book = books.find((item) => item.id === bookId)
              if (!book) return
              setAssistantOpen(false)
              handleOpenBook(book, { wikiPath: path, knowledge: true })
            }}
            resolveBookTitle={(id) => books.find((book) => book.id === id)?.title}
            onOpenSettings={() => openSettings('settings.ai')}
            onClose={() => setAssistantOpen(false)}
          />
        </div>
      )}
      {settingsOpen && (
        <BackupSettingsContext.Provider
          value={(action) => {
            setSettingsOpen(false)
            setView('library')
            setBackupRequest({ action })
          }}
        >
          <SettingsPage initialSection={settingsSection} onClose={() => setSettingsOpen(false)} />
        </BackupSettingsContext.Provider>
      )}
      {onboardingOpen && caps.localModel && (
        <AiOnboarding onDone={finishOnboarding} onOpenSettings={() => finishOnboarding('cloud')} />
      )}
      {folderScanOpen && (
        <ReaderScanDialog
          initialContinuation={scanContinuation}
          trackChanges={isAndroidShell()}
          onClose={closeFolderScan}
          onImportDownloads={
            isAndroidShell()
              ? () => {
                  closeFolderScan()
                  void handleAndroidImport(true)
                }
              : undefined
          }
          onImport={(selection, selectedIndexes, continuation) => {
            if (importing || readerImportBusy || batchRef.current) return false
            setScanContinuation(continuation)
            setFolderScanOpen(false)
            void confirmReaderImport(selection, selectedIndexes)
            return true
          }}
        />
      )}
      {androidImport && (
        <ConfirmDialog
          open
          title={t('确认导入文件')}
          description={t('支持的文件将导入书库。')}
          confirmLabel={t('导入书籍')}
          confirmDisabled={!androidImport.files.some((file) => file.supported)}
          busy={readerImportBusy}
          onConfirm={() => void confirmReaderImport(androidImport)}
          onCancel={cancelAndroidImport}
        >
          <ul className="reader-import-files">
            {androidImport.files.map((file, index) => (
              <li key={index} dir="auto">
                {file.name}
                {!file.supported && ` · ${t('不支持的文件格式')}`}
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      )}
      {docQueue.length > 0 && (
        <DocumentImportDialog
          fileNames={docQueue.map(fileLabel)}
          busy={docBusy}
          onCancel={handleDocumentSkip}
          onConfirm={(mode) => void handleDocumentConfirm(mode)}
        />
      )}
      {txtQueue.length > 0 && (
        <TxtImportDialog
          key={txtQueue[0]}
          path={txtQueue[0]}
          fileName={fileLabel(txtQueue[0])}
          busy={txtBusy}
          error={txtError}
          onCancel={handleTxtSkip}
          onConfirm={(settings) => void handleTxtConfirm(settings)}
        />
      )}
      {imageBook && (
        <ImageBookDialog
          paths={imageBook.paths}
          initialTitle={imageBook.title}
          busy={imageBusy}
          error={imageError}
          onCancel={() => {
            if (imageBusy) return
            setImageBook(null)
            setImageError(null)
          }}
          onConfirm={(paths, title) => void handleImageConfirm(paths, title)}
          onRecognize={
            isDesktopShell()
              ? (paths, title) => void handleImageConfirm(paths, title, true)
              : undefined
          }
        />
      )}
      {imageBookToRecognize && (
        <BookConversionDialog
          book={imageBookToRecognize}
          initialOcr
          onClose={() => setImageBookToRecognize(null)}
        />
      )}
      {cloudImportOpen && (
        <CloudImportDialog
          onClose={() => setCloudImportOpen(false)}
          onChanged={() => void reload()}
          onImportError={(name, message) => {
            const failure = importFailure(name ?? t('从网盘导入'), message)
            if (!failure.trashedId) return false
            setCloudImportOpen(false)
            setRestoreImportError(null)
            setRestoreImports((current) => [...current, failure])
            return true
          }}
        />
      )}
      <ConfirmDialog
        open={restoreImports.length > 0 && !imageBook}
        title={t('导入的书籍已在回收站')}
        description={t('恢复原书可以找回阅读进度、书签和标注。')}
        confirmLabel={t('恢复书籍')}
        error={restoreImportError}
        busy={restoringImports}
        onCancel={() => setRestoreImports([])}
        onConfirm={() => void restoreDuplicateImports()}
      >
        <ul className="reader-import-files">
          {restoreImports.map((item, index) => (
            <li key={index} dir="auto">
              {item.name}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    </>
  )
}
