import { events } from '@glossa/core'
import {
  type OpenedBook,
  type ReaderRenderer,
  type RelocateDetail,
  type TextAvailability,
  type TextSelectionDetail,
  type TocItem,
  FootnoteHandler,
  isLookupText,
  jumpToEpubCfi,
  openBook,
} from '@glossa/reader'
import { type TextFlowPreset } from '@glossa/text-flow'
import { ExternalLink, Headphones, Moon, Sun } from 'lucide-react'
import { useAndroidBack } from '../hooks/use-android-back'
import { type CSSProperties, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FeatureHint } from './FeatureHint'
import { HeaderMenu, type HeaderMenuItem } from './HeaderMenu'
import { useAssistantAvailable } from '../hooks/use-assistant-available'
import {
  type SelectionInfo,
  drawAnnotationMark,
  isPageNote,
  readEpubSelection,
} from '../lib/annotations'
import {
  addBookmark,
  convertBookToEpub,
  getBookFile,
  getBookOrigin,
  getProgress,
  isAndroidShell,
  isDesktopShell,
  listAnnotations,
  listChapters,
  listEntities,
  listLookupHistory,
  renderDocument,
  replaceChapters,
  saveProgress,
  saveReaderPassage,
} from '../lib/api'
import {
  type BookCapabilities,
  type BookOrigin,
  type BookProfile,
  applyTextProbe,
  deriveCapabilities,
  mergeProfile,
  originFor,
  profileFor,
} from '../lib/book-profile'
import { platformCapabilities } from '../lib/capabilities'
import { platformProfile } from '../lib/platform-profile'
import { type ReaderPanel, commandPaletteItems } from '../lib/commands'
import {
  createWheelPageTurn,
  pageTurnForKey,
  pageTurnForSide,
  readingIsRtl,
} from '../lib/direction-paging'
import {
  FLICK_WINDOW_MS,
  flickVelocity,
  shouldSnapTurn,
  type FlickSample,
} from '@glossa/reader/touch-gesture'
import { importAnnotations } from '../lib/export'
import { importExternalAnnotations, resolveExternalConflict } from '../lib/external-import'
import { txtChapterLabels, useI18n } from '../lib/i18n'
import { sameLanguage } from '../lib/language'
import {
  enqueueReview,
  getChapterCheck,
  setChapterCheck as saveChapterCheck,
} from '../lib/learning-api'
import { BUILTIN_PROVIDER_ID, listLookupProviders, requestLookup } from '../lib/lookup'
import { toSpreadAttr } from '../lib/pdf-settings'
import { logPerf } from '../lib/perf'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'
import { epubContentStyles, paletteOf, txtContentVars } from '../lib/reading-settings'
import { relocateByQuote } from '../lib/search'
import {
  type ReadingMode,
  type SettingsScope,
  type SettingsSnapshot,
  type TxtImportSettings,
  type TypographySettings,
  MODE_DEFAULT,
  TXT_IMPORT_DEFAULT,
  TYPOGRAPHY_DEFAULTS,
  loadLearningSettings,
  loadGlobalSetting,
  loadSettings,
  saveSetting,
  setReaderSettingsScope,
} from '../lib/settings'
import {
  createAnnotationTool,
  deleteAnnotationTool,
  updateAnnotationTool,
} from '../lib/tool-runtime'
import { injectTranslation, translationParagraphs } from '../lib/translation-dom'
import {
  type Annotation,
  type AnnotationPatch,
  type ExternalImportReport,
  type LookupHistoryEntry,
  type LookupResult,
} from '../lib/types'
import {
  resolveSelectionReviewEntity,
  selectionActions,
  selectionReviewRejection,
} from '../lib/ui-slots'
import { checkAiGate } from '../services/ai/settings.ts'
import { chapterPageSpans } from '../services/knowledge/graph.ts'
import {
  completeChapterPractice,
  startChapterPractice,
} from '../services/learning/chapter-practice'
import { generateUnderstandingMap } from '../services/learning/graph.ts'
import {
  buildSelectionQuizMaterial,
  ChapterQuizSourceUnavailable,
} from '../services/learning/quiz-material'
import { type QuizConceptMaterial, type QuizRun, startQuizRun } from '../services/learning/quiz.ts'
import { applyPluginSlotConfig } from '../services/plugins/slots.ts'
import {
  currentTextFlow,
  currentTextFlowPlan,
  detectTextDirection,
  directionForLanguageTag,
  resolveTextFlow,
  saveTextFlowSelection,
  textFlowDeclaresAxis,
  textFlowOptions,
  textFlowSelectionFor,
} from '../services/plugins/text-flow'
import { type ReadingBound, indexBookChunks } from '../services/retrieval.ts'
import {
  engineLabel,
  getChapterTranslationStatus,
  indexSectionTranslations,
  hashText,
  loadSectionTranslations,
  loadTranslationSettings,
  resolveTranslationEngine,
  resolveTranslationMode,
  translationDefaults,
} from '../services/translation'
import { AnnotationEditor } from './AnnotationEditor'
import {
  type AnnotationDraft,
  type SelectionLearningFeedback,
  AnnotationToolbar,
} from './AnnotationToolbar'
import { AssistantPanel } from './AssistantPanel'
import { type ReaderLocation, BookmarksPanel, defaultBookmarkLabel } from './BookmarksPanel'
import { CommandPalette } from './CommandPalette'
import { ConfirmDialog } from './ConfirmDialog'
import { DictionaryPanel } from './DictionaryPanel'
import { ExportDialog } from './ExportDialog'
import { ExternalImportDialog } from './ExternalImportDialog'
import { FootnotePopover } from './FootnotePopover'
import { ImageViewer } from './ImageViewer'
import { KnowledgePanel } from './KnowledgePanel'
import { LookupPopover } from './LookupPopover'
import { NotesPanel } from './NotesPanel'
import { PdfToolbar } from './PdfToolbar'
import { ReadingSettingsPanel } from './ReadingSettingsPanel'
import { SearchPanel } from './SearchPanel'
import { SettingsPage } from './SettingsPage'
import { ShortcutsDialog } from './ShortcutsDialog'
import { TranslationPopover } from './TranslationPopover'
import { LearningWorkbench } from './feynman/LearningWorkbench'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  AssistantIcon,
  BookmarkIcon,
  BookmarkPlusIcon,
  ChevronLeftIcon,
  CloseIcon,
  CommandIcon,
  KeyboardIcon,
  KnowledgeIcon,
  LanguagesIcon,
  ListIcon,
  NotesIcon,
  PagesIcon,
  ScrollIcon,
  SearchIcon,
  SettingsIcon,
} from './icons'
import { ChapterCheckCard } from './quiz/ChapterCheckCard'
import { QuizPanel } from './quiz/QuizPanel'
import { TocList } from './reader/TocList.tsx'
import { AndroidBrightnessGesture } from './reader/AndroidBrightnessGesture'
import {
  effectiveCfi,
  isAnchored,
  removeAnnotationMark,
  replayAnnotation,
  resolveAnnotationTarget,
  textAnnotationItems,
} from './reader/annotations.ts'
import {
  type BookView,
  type ChapterCheckUi,
  type InlineTranslation,
  type LoadDetail,
  type LookupSource,
  type LookupState,
  type Pending,
  type Props,
  type ReaderOpenTarget,
  type Status,
  type ToastState,
  type TranslationJobState,
  type TranslationState,
  type ViewHistory,
} from './reader/contracts.ts'
import {
  CHAPTER_CHECK_AUTO_HIDE_MS,
  CHAPTER_EXTRACT_VERSION,
  FORMAT_MIME,
  blockSource,
  isEditableTarget,
  isFoliateTextFormat,
  messageOf,
  toLocation,
} from './reader/helpers.ts'
import { useReaderTranslation } from './reader/useReaderTranslation.ts'
import { ReaderToolsDialog } from './reader/ReaderToolsDialog'
import { useReadingWindow } from './reader/useReadingWindow'
import { ReaderSpeechPanel } from './reader/ReaderSpeechPanel'
import { captureSpeechSelection, type SpeechSelection } from './reader/speech-text'

const PAGE_INDICATORS = [
  { id: 'both', label: '页码和进度' },
  { id: 'page', label: '仅页码' },
  { id: 'progress', label: '仅进度' },
  { id: 'hidden', label: '隐藏页码和进度' },
] as const

// A reopened reader must see the settings saved by the previous instance.
let readingSettingsWrites = Promise.resolve()
const queueReadingSettingsWrite = <Result,>(write: () => Promise<Result>): Promise<Result> => {
  const pending = readingSettingsWrites.then(write)
  readingSettingsWrites = pending.then(
    () => undefined,
    () => undefined,
  )
  return pending
}

const READER_ASSISTANT_DOCK_QUERY = '(min-width: 860px)'

export const Reader = ({
  book,
  initialTarget,
  onInitialOpenError,
  onClose,
  onOpenLearning,
  onOpenConverted,
  onOpenBook,
}: Props) => {
  const { t, formattingLocale } = useI18n()
  const hostRef = useRef<HTMLDivElement>(null)
  const openedRef = useRef<OpenedBook | null>(null)
  const initialLoadSucceeded = useRef(false)
  const pendingRef = useRef<Pending | null>(null)
  const progressWrites = useRef<Promise<void> | null>(null)
  const leavingReaderRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const locationRef = useRef<ReaderLocation | null>(null)
  // 重载（换 TXT 编码/分章）时 locationRef 会被清理，位置串单独留一份用于恢复
  const resumeCfiRef = useRef<string | null>(null)
  const historyRef = useRef<ViewHistory | null>(null)
  const bookmarkButtonRef = useRef<HTMLButtonElement>(null)
  const settingsButtonRef = useRef<HTMLButtonElement>(null)
  const searchButtonRef = useRef<HTMLButtonElement>(null)
  const notesButtonRef = useRef<HTMLButtonElement>(null)
  const paletteButtonRef = useRef<HTMLButtonElement>(null)
  const assistantButtonRef = useRef<HTMLButtonElement>(null)
  const toastTimerRef = useRef<number | null>(null)
  const selectionCleanupRef = useRef<(() => void) | null>(null)
  const frameWheelRef = useRef<((event: WheelEvent) => void) | null>(null)
  const selectionTimerRef = useRef<number | null>(null)
  const annotationsRef = useRef<Annotation[]>([])
  const cfiOverrideRef = useRef<Map<string, string>>(new Map())
  const readingSectionRef = useRef<{ index: number; chapter: string | null } | null>(null)
  const scanStreakRef = useRef(0)
  const scanDismissedRef = useRef(false)
  const lookupSessionRef = useRef(0)
  // 双击后浏览器还会再发一轮 selectionchange；不挡住它，120ms 防抖会把工具条顶出来。
  const suppressSelectionUntilRef = useRef(0)
  const lookupRequestRef = useRef<
    | ((
        term: string,
        rect: SelectionInfo['rect'],
        providerId?: string,
        selection?: SelectionInfo,
      ) => void)
    | null
  >(null)
  const lookupSelectionRef = useRef<SelectionInfo | undefined>(undefined)
  const translationSessionRef = useRef(0)
  const translationJobRef = useRef<AbortController | null>(null)
  const docsRef = useRef(new Map<number, Document>())
  const translationMemoryRef = useRef(new Map<number, Map<string, InlineTranslation>>())
  const settingsScopeRef = useRef<SettingsScope>('global')
  const settingsScopePending = useRef(false)
  const typographyTimer = useRef<number | null>(null)
  // 已生效的文字排版预设；变化时要重建节视图，paginator 仅在加载时读一次方向
  const appliedFlowRef = useRef<string | null>(null)
  const pendingTypography = useRef<{
    typography: TypographySettings
    scope: string
  } | null>(null)
  const footnoteHostRef = useRef<HTMLDivElement>(null)
  const initialTargetRef = useRef(initialTarget)
  const chapterStartPageRef = useRef<Map<number, number>>(new Map())

  const format = (book.format || 'epub').toLowerCase()
  const initialOrigin = originFor(format)
  const originRef = useRef<BookOrigin>(initialOrigin)
  const profileRef = useRef<BookProfile>(profileFor(initialOrigin))
  const textCharsRef = useRef<number | undefined>(undefined)

  const [status, setStatus] = useState<Status>('loading')
  const platform = platformCapabilities()
  const knowledgeUnavailableId = useId()
  const [stage, setStage] = useState('正在读取书籍文件…')
  const [origin, setOrigin] = useState<BookOrigin>(initialOrigin)
  const [caps, setCaps] = useState<BookCapabilities>(() =>
    deriveCapabilities(profileFor(initialOrigin), initialOrigin, { format }),
  )
  const [textAvailability, setTextAvailability] = useState<TextAvailability>(
    profileFor(initialOrigin).text,
  )
  const [error, setError] = useState<string | null>(null)
  const [toc, setToc] = useState<TocItem[]>([])
  const [tocOpen, setTocOpen] = useState(false)
  const [tocCollapsed, setTocCollapsed] = useState<Set<string>>(() => new Set())
  const [bookmarksOpen, setBookmarksOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [readerSettings, setReaderSettings] = useState<SettingsSnapshot | null>(null)
  const [settingsScope, setSettingsScope] = useState<SettingsScope>('global')
  const [switchingSettingsScope, setSwitchingSettingsScope] = useState(false)
  const [flowRevision, setFlowRevision] = useState(0)
  // 当前节实际生效的排版轴；预设在切换后、重载完成前为空，交给预设计划兜底
  const [layoutAxis, setLayoutAxis] = useState<{ vertical: boolean; rtl: boolean } | null>(null)
  const [panelTextFlowId, setPanelTextFlowId] = useState(() => currentTextFlow().id)
  const [footnote, setFootnote] = useState<{ view: HTMLElement } | null>(null)
  const [imageView, setImageView] = useState<{ src: string; alt?: string } | null>(null)
  const [location, setLocation] = useState<ReaderLocation | null>(null)
  const [label, setLabel] = useState('')
  const [percent, setPercent] = useState(Math.round(book.fraction * 100))
  const [stablePage, setStablePage] = useState<number | null>(null)
  const [pageIndicators, setPageIndicators] =
    useState<(typeof PAGE_INDICATORS)[number]['id']>('both')
  const indicatorWrites = useRef(Promise.resolve())
  const indicatorTouched = useRef(false)
  const showPage = pageIndicators === 'both' || pageIndicators === 'page'
  const showProgress = pageIndicators === 'both' || pageIndicators === 'progress'
  const bookmarkPending = useRef(false)
  const pageNumber = useMemo(() => new Intl.NumberFormat(formattingLocale), [formattingLocale])
  const percentNumber = useMemo(
    () => new Intl.NumberFormat(formattingLocale, { style: 'percent', maximumFractionDigits: 0 }),
    [formattingLocale],
  )
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [annotationsLoadState, setAnnotationsLoadState] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  )
  const [selection, setSelection] = useState<SelectionInfo | null>(null)
  const [selectionLearning, setSelectionLearning] = useState<{
    selection: SelectionInfo
    feedback?: SelectionLearningFeedback
  } | null>(null)
  const rememberPending = useRef(false)
  const [speechRequest, setSpeechRequest] = useState<{
    id: number
    selection?: SpeechSelection
  } | null>(null)
  const speechRequestId = useRef(0)
  const android = isAndroidShell()
  const nativeReaderTools = isDesktopShell() || android
  const [unlocatedPassage, setUnlocatedPassage] = useState<string | null>(null)
  const [readerTool, setReaderTool] = useState<{
    mode: 'search' | 'ask' | 'lookup'
    quote: string
  } | null>(null)
  const [translation, setTranslation] = useState<TranslationState | null>(null)
  const [translationJob, setTranslationJob] = useState<TranslationJobState | null>(null)
  const [translateMenuOpen, setTranslateMenuOpen] = useState(false)
  const [bookTranslateConfirm, setBookTranslateConfirm] = useState(false)
  const [chapterTranslationSetup, setChapterTranslationSetup] = useState<{
    section: 'settings.language' | 'settings.ai'
    message: string
  } | null>(null)
  const [translationTarget, setTranslationTarget] = useState(() => translationDefaults().targetLang)
  const [online, setOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine !== false,
  )
  const [lookup, setLookup] = useState<LookupState | null>(null)
  const [lookupSources, setLookupSources] = useState<LookupSource[]>([])
  const [lookupHistory, setLookupHistory] = useState<LookupHistoryEntry[]>([])
  const [dictionaryOpen, setDictionaryOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [annotationBusy, setAnnotationBusy] = useState(false)
  const [transferBusy, setTransferBusy] = useState(false)
  const [exportTargetId, setExportTargetId] = useState<string | null>(null)
  const [convertBusy, setConvertBusy] = useState(false)
  const [externalReport, setExternalReport] = useState<ExternalImportReport | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [assistantState, setAssistantState] = useState<'closed' | 'open' | 'collapsed'>('closed')
  const [wideReader, setWideReader] = useState(
    () => window.matchMedia(READER_ASSISTANT_DOCK_QUERY).matches,
  )
  const assistantOpen = assistantState === 'open'
  const assistantDocked = !android && wideReader
  const assistantAvailable = useAssistantAvailable()
  const [knowledgeOpen, setKnowledgeOpen] = useState(false)
  const [knowledgeInitialPath, setKnowledgeInitialPath] = useState<string | null>(null)
  const [knowledgeFocus, setKnowledgeFocus] = useState<'compile' | null>(null)
  const [assistantDraft, setAssistantDraft] = useState<{
    prompt: string
    quote?: string
    cfi?: string
    scope?: 'paragraph' | 'chapter' | 'book'
    task?: 'summary'
    chapterIndex?: number
  } | null>(null)
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false)
  const [settingsInitialSection, setSettingsInitialSection] = useState<string>()
  const onChapterTranslationSetup = useCallback(
    (section: 'settings.language' | 'settings.ai', message: string) => {
      setTranslateMenuOpen(false)
      setChapterTranslationSetup({ section, message })
    },
    [],
  )
  const openAiSettings = () => {
    setSettingsInitialSection('settings.ai')
    setSettingsDialogOpen(true)
  }
  const [editorAnnotation, setEditorAnnotation] = useState<Annotation | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const [leaveWithUnsavedProgress, setLeaveWithUnsavedProgress] = useState<(() => void) | null>(
    null,
  )
  const [pdfPage, setPdfPage] = useState(0)
  const [pdfTotal, setPdfTotal] = useState(0)
  const [pdfScanned, setPdfScanned] = useState(false)
  const [pdfScanDismissed, setPdfScanDismissed] = useState(false)
  const [pdfSelecting, setPdfSelecting] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [quizRun, setQuizRun] = useState<(QuizRun & { chapterCheckId?: string }) | null>(null)
  const quizStartingRef = useRef(false)
  const [workbench, setWorkbench] = useState<{
    concept: QuizConceptMaterial
    mode: 'feynman' | 'socratic'
  } | null>(null)
  const [chapterCheckUi, setChapterCheckUi] = useState<ChapterCheckUi | null>(null)
  const chapterCheckDismissedRef = useRef(new Set<string>())
  const chapterPromptDisablePendingRef = useRef(false)
  const chapterCheckTimerRef = useRef<number | null>(null)
  const [mapPrompt, setMapPrompt] = useState<'hidden' | 'offer' | 'busy'>('hidden')
  const mapPromptedRef = useRef(false)
  const [brightnessActive, setBrightnessActive] = useState(false)

  useEffect(() => {
    if (settingsDialogOpen) return
    let cancelled = false
    void loadTranslationSettings(book.id)
      .then((settings) => {
        if (!cancelled) setTranslationTarget(settings.targetLang)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [book.id, settingsDialogOpen])

  const bookIsTargetLanguage = sameLanguage(book.language, translationTarget)

  const typography: TypographySettings = readerSettings?.typography ?? TYPOGRAPHY_DEFAULTS
  const previousLightTheme = useRef<TypographySettings['theme']>('light')
  const readingWindow = useReadingWindow(
    status === 'ready' &&
      (isDesktopShell() ||
        (!settingsOpen &&
          !settingsDialogOpen &&
          !readerTool &&
          !searchOpen &&
          !dictionaryOpen &&
          !editorAnnotation)),
  )
  const desktopBrightness = readingWindow?.desktopBrightness
  useEffect(() => {
    let active = true
    void loadGlobalSetting('reader.pageIndicators')
      .then((value) => {
        const known = PAGE_INDICATORS.find(({ id }) => id === value)
        if (active && known && !indicatorTouched.current) setPageIndicators(known.id)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])
  const changePageIndicators = (value: string) => {
    const known = PAGE_INDICATORS.find(({ id }) => id === value)
    if (!known) return
    indicatorTouched.current = true
    setPageIndicators(known.id)
    indicatorWrites.current = indicatorWrites.current
      .then(() => saveSetting('reader.pageIndicators', 'global', known.id))
      .catch(() => showToast(t('无法保存设置')))
  }
  const flushTypography = useCallback(() => {
    if (typographyTimer.current !== null) window.clearTimeout(typographyTimer.current)
    typographyTimer.current = null
    const pending = pendingTypography.current
    pendingTypography.current = null
    return pending
      ? queueReadingSettingsWrite(() =>
          saveSetting('reader.typography', pending.scope, pending.typography),
        )
      : Promise.resolve()
  }, [])
  useEffect(() => () => void flushTypography().catch(() => undefined), [flushTypography])

  const changeTypography = (next: TypographySettings) => {
    if (!readerSettings || settingsScopePending.current) return
    pendingTypography.current = { typography: next, scope: scopeKey(settingsScopeRef.current) }
    setReaderSettings((current) => (current ? { ...current, typography: next } : current))
    if (typographyTimer.current !== null) window.clearTimeout(typographyTimer.current)
    typographyTimer.current = window.setTimeout(() => {
      void flushTypography().catch(() => showToast(t('无法保存设置')))
    }, 250)
  }
  const toggleDayNight = () => {
    if (typography.theme !== 'dark') previousLightTheme.current = typography.theme
    changeTypography({
      ...typography,
      theme: typography.theme === 'dark' ? previousLightTheme.current : 'dark',
    })
  }
  const mode: ReadingMode = readerSettings?.mode ?? MODE_DEFAULT
  // 原书方向：EPUB 看 page-progression-direction，缺失时用 dc:language 兜底。
  const bookDirectionHint = useCallback((): 'ltr' | 'rtl' | null => {
    const opened = openedRef.current
    const dir = opened?.book?.dir
    if (dir === 'ltr' || dir === 'rtl') return dir
    return (
      directionForLanguageTag(opened?.book?.metadata?.language) ??
      directionForLanguageTag(book.language)
    )
  }, [book.language])
  const textFlow = useMemo(() => currentTextFlow(), [flowRevision])
  const textFlowPlan = useMemo(
    () => currentTextFlowPlan(bookDirectionHint()),
    [flowRevision, status, bookDirectionHint],
  )
  const flowOptions = useMemo(() => textFlowOptions(), [flowRevision])
  // 翻页方向以实际排版轴为准（含书自带竖排/RTL），重载完成前用预设计划兜底。
  const rtlReading =
    isFoliateTextFormat(format) && readingIsRtl(layoutAxis, textFlowPlan.progression)
  const scopeKey = useCallback(
    (scope: SettingsScope) => (scope === 'book' ? book.id : 'global'),
    [book.id],
  )
  // 阅读主题只染阅读面（舞台底色/贴页控件）；工具栏、面板等外壳继承系统浅色/深色
  const paletteVars = useMemo(() => {
    const palette = paletteOf(typography.theme)
    return {
      '--reader-content-bg': palette.contentBg,
      '--reader-content-ink': palette.contentInk,
    } as CSSProperties
  }, [typography.theme])

  const showToast = useCallback((message: string, action?: { label: string; run: () => void }) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    setToast(action ? { message, actionLabel: action.label, onAction: action.run } : { message })
    toastTimerRef.current = window.setTimeout(
      () => {
        toastTimerRef.current = null
        setToast(null)
      },
      action ? 5000 : 3000,
    )
  }, [])

  const addCurrentBookmark = async () => {
    const position = locationRef.current
    if (!position?.cfi || bookmarkPending.current) return
    bookmarkPending.current = true
    try {
      await addBookmark({
        bookId: book.id,
        cfi: position.cfi,
        fraction: position.fraction,
        chapter: position.chapter?.trim() || null,
        label: defaultBookmarkLabel(position),
      })
      showToast(t('书签已保存'))
    } catch {
      showToast(t('添加书签失败'))
    } finally {
      bookmarkPending.current = false
    }
  }

  const openSpeech = (source?: SelectionInfo) => {
    const opened = openedRef.current
    if (!opened) return
    setSpeechRequest({
      id: ++speechRequestId.current,
      selection: source ? captureSpeechSelection(opened.view, source.quote) : undefined,
    })
    if (source) setSelection(null)
  }

  const savePassage = async (source: SelectionInfo) => {
    try {
      await saveReaderPassage({
        bookId: book.id,
        cfi: source.cfi,
        quote: source.quote,
        section: source.section,
        fraction: source.fraction,
        chapter: source.chapter,
        language: book.language,
        anchor: source.anchor,
        anchorKind: source.anchorKind,
      })
      showToast(t('词句已收藏'))
    } catch {
      showToast(t('无法收藏词句'))
    }
  }

  const runToastAction = () => {
    const action = toast?.onAction
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setToast(null)
    action?.()
  }

  useEffect(
    () => () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    },
    [],
  )

  useEffect(
    () => () => {
      translationJobRef.current?.abort()
      translationJobRef.current = null
    },
    [],
  )

  useEffect(() => {
    if (!translateMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest?.('.reader-translate-anchor')) return
      setTranslateMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTranslateMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [translateMenuOpen])

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine !== false)
    window.addEventListener('online', sync)
    window.addEventListener('offline', sync)
    return () => {
      window.removeEventListener('online', sync)
      window.removeEventListener('offline', sync)
    }
  }, [])

  const scheduleChapterCheckAutoHide = useCallback(() => {
    if (chapterCheckTimerRef.current !== null) {
      window.clearTimeout(chapterCheckTimerRef.current)
    }
    chapterCheckTimerRef.current = window.setTimeout(() => {
      chapterCheckTimerRef.current = null
      setChapterCheckUi(null)
    }, CHAPTER_CHECK_AUTO_HIDE_MS)
  }, [])

  useEffect(
    () => () => {
      if (chapterCheckTimerRef.current !== null) {
        window.clearTimeout(chapterCheckTimerRef.current)
        chapterCheckTimerRef.current = null
      }
    },
    [],
  )

  // 章末关卡只覆盖 EPUB/TXT：PDF 的 section 是页码，不构成「读完一章」。
  useEffect(() => {
    if (!platform.learning || format === 'pdf') return
    let disposed = false
    const subscription = events.subscribe('reading.chapterFinished', (event) => {
      const payload = event.payload as { section?: number; chapter?: string | null }
      if (typeof payload.section !== 'number') return
      void (async () => {
        try {
          const chapters = await listChapters(book.id)
          const chapter =
            chapters.find((item) => item.idx === payload.section) ??
            (payload.chapter ? chapters.find((item) => item.label === payload.chapter) : undefined)
          if (!chapter || chapterCheckDismissedRef.current.has(chapter.id)) return
          const existing = await getChapterCheck(book.id, chapter.id)
          if (existing && existing.status !== 'pending') return
          if (!existing) {
            await saveChapterCheck({ bookId: book.id, chapterId: chapter.id, status: 'pending' })
          }
          // 关掉提示只影响弹与不弹，待检验记录照写，复习页仍能列出这一章。
          if (disposed || chapterPromptDisablePendingRef.current) return
          const { quiz } = await loadLearningSettings()
          if (
            disposed ||
            !quiz.chapterPrompt ||
            chapterPromptDisablePendingRef.current ||
            chapterCheckDismissedRef.current.has(chapter.id)
          ) {
            return
          }
          setChapterCheckUi((current) =>
            current?.chapterId === chapter.id
              ? current
              : {
                  chapterIndex: chapter.idx,
                  chapterId: chapter.id,
                  label: chapter.label || payload.chapter || '',
                  status: 'offer',
                  busy: false,
                  error: null,
                },
          )
          scheduleChapterCheckAutoHide()
        } catch {
          // 章末关卡失败不影响阅读
        }
      })()
    })
    return () => {
      disposed = true
      subscription.dispose()
    }
  }, [book.id, format, platform.learning, scheduleChapterCheckAutoHide])

  const flush = useCallback((): Promise<void> => {
    if (progressWrites.current) return progressWrites.current
    if (!pendingRef.current) return Promise.resolve()
    const write = async () => {
      while (pendingRef.current) {
        const pending = pendingRef.current
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
          timerRef.current = null
        }
        for (let attempt = 1; pendingRef.current === pending; attempt += 1) {
          try {
            await saveProgress(book.id, pending.cfi, pending.fraction, pending.stablePage)
            if (pendingRef.current === pending) pendingRef.current = null
            break
          } catch {
            // 有更新的位置时停止重试旧位置，由同一个 flush 接着保存新位置。
            if (pendingRef.current !== pending) break
            if (attempt === 3) {
              showToast(t('保存阅读进度失败'), { label: t('重试'), run: () => void flush() })
              return
            }
            await new Promise<void>((resolve) => window.setTimeout(resolve, attempt * 250))
          }
        }
      }
    }
    progressWrites.current = write().finally(() => {
      progressWrites.current = null
    })
    return progressWrites.current
  }, [book.id, showToast, t])

  const leaveAfterProgressFlush = useCallback(
    async (leave: () => void) => {
      if (leavingReaderRef.current) return
      leavingReaderRef.current = true
      try {
        await flush()
        if (pendingRef.current) setLeaveWithUnsavedProgress(() => leave)
        else leave()
      } finally {
        leavingReaderRef.current = false
      }
    },
    [flush],
  )

  const closeReader = useCallback(() => {
    void leaveAfterProgressFlush(onClose)
  }, [leaveAfterProgressFlush, onClose])

  const handleConvertToEpub = async () => {
    if (convertBusy) return
    setConvertBusy(true)
    try {
      const converted = await convertBookToEpub(book.id)
      showToast(
        t('已生成 EPUB 版本'),
        onOpenConverted
          ? {
              label: t('去阅读'),
              run: () => void leaveAfterProgressFlush(() => onOpenConverted(converted)),
            }
          : undefined,
      )
    } catch (cause) {
      showToast(messageOf(cause))
    } finally {
      setConvertBusy(false)
    }
  }

  const openLookup = useCallback(
    (term: string, rect: SelectionInfo['rect'], providerId?: string, source?: SelectionInfo) => {
      if (!isLookupText(term)) return
      lookupSelectionRef.current = source
      // 双击查词后，紧随其后的选区防抖会把工具条重新弹出来盖住弹层。
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = null
      }
      const session = lookupSessionRef.current + 1
      lookupSessionRef.current = session
      setSelection(null)
      translationSessionRef.current += 1
      setTranslation(null)

      // 只解析启用中的来源；默认「全部」按 order 聚合，禁用项不进入候选。
      const providers = listLookupProviders()
      setLookupSources([
        { id: '', label: t('全部') },
        ...providers.map((provider) => ({ id: provider.id, label: provider.label })),
      ])
      const sourceId = providerId?.trim() || undefined
      const active = sourceId ? providers.find((provider) => provider.id === sourceId) : undefined
      if (providers.length === 0 || (sourceId && !active)) {
        setLookup({
          term,
          rect,
          response: null,
          loading: false,
          error: sourceId ? t('该查词来源已不可用') : t('没有可用的查词服务'),
          providerId: null,
        })
        return
      }

      setLookup({
        term,
        rect,
        response: null,
        loading: true,
        error: null,
        providerId: sourceId ?? null,
      })
      void requestLookup(term, { bookId: book.id, lang: book.language }, sourceId)
        .then((response) => {
          if (lookupSessionRef.current !== session) return
          setLookup({
            term,
            rect,
            response,
            loading: false,
            error: null,
            providerId: sourceId ?? null,
          })
          void listLookupHistory(6)
            .then((history) => {
              if (lookupSessionRef.current === session) setLookupHistory(history)
            })
            .catch(() => undefined)
        })
        .catch((cause) => {
          if (lookupSessionRef.current !== session) return
          const detail = cause instanceof Error ? cause.message.trim() : ''
          setLookup({
            term,
            rect,
            response: null,
            loading: false,
            error: active
              ? t('{name}查询失败：{detail}', {
                  name: active.label,
                  detail: detail || t('未知错误'),
                })
              : t('查词失败：{detail}', { detail: detail || t('未知错误') }),
            providerId: sourceId ?? null,
          })
        })
    },
    [book.id],
  )

  useEffect(() => {
    lookupRequestRef.current = openLookup
  }, [openLookup])

  const {
    closeTranslation,
    runTranslationJob,
    openTranslation,
    toggleTranslationInline,
    cancelTranslationJob,
    checkChapterTranslation,
  } = useReaderTranslation({
    translationMemoryRef,
    docsRef,
    selectionTimerRef,
    translationSessionRef,
    book,
    translationTarget,
    setSelection,
    setLookup,
    setTranslation,
    t,
    translation,
    showToast,
    onChapterTranslationSetup,
    translationJobRef,
    format,
    openedRef,
    readingSectionRef,
    setTranslationJob,
  })

  const stablePageFor = useCallback(
    (sectionIndex: number | undefined): number | undefined => {
      if (typeof sectionIndex !== 'number') return undefined
      // PDF 的稳定页码就是原 PDF 页码；重排书按章节累计字数换算。
      if (format === 'pdf') return sectionIndex + 1
      return chapterStartPageRef.current.get(sectionIndex)
    },
    [format],
  )

  const syncStablePage = useCallback(
    (sectionIndex: number | undefined) => {
      const page = stablePageFor(sectionIndex)
      if (typeof page === 'number') setStablePage(page)
    },
    [stablePageFor],
  )

  const resolveStablePage = useCallback(
    (chapterIndex: number): number | undefined => {
      if (format === 'pdf') return chapterIndex + 1
      return chapterStartPageRef.current.get(chapterIndex)
    },
    [format],
  )

  // 排版轴由 paginator 在节加载后判定，宿主只读取结果用于翻页方向与标注绘制。
  const readLayoutAxis = useCallback(() => {
    const renderer = openedRef.current?.view.renderer
    if (!renderer) return
    const vertical = Boolean(renderer.vertical)
    const rtl = Boolean(renderer.rtl)
    setLayoutAxis((current) =>
      current && current.vertical === vertical && current.rtl === rtl ? current : { vertical, rtl },
    )
  }, [])

  useEffect(() => {
    const host = hostRef.current
    let disposed = false
    let view: OpenedBook['view'] | null = null

    const onRelocate = (event: Event) => {
      const detail = (event as CustomEvent<RelocateDetail>).detail
      if (!detail) return
      const next = toLocation(detail)
      const previousSection = readingSectionRef.current
      if (detail.section) {
        readingSectionRef.current = {
          index: detail.section.current,
          chapter: next.chapter ?? null,
        }
        syncStablePage(detail.section.current)
        // PDF 的 section 是页码，翻页不等于读完一章；只有 EPUB/TXT 的相邻前进才算。
        if (
          format !== 'pdf' &&
          previousSection &&
          detail.section.current === previousSection.index + 1
        ) {
          events.emit(
            'reading.chapterFinished',
            {
              bookId: book.id,
              section: previousSection.index,
              chapter: previousSection.chapter,
            },
            { bookId: book.id },
          )
        }
      }
      // 读完一本书只提示一次：生成走手动确认，不静默写文件。
      if (next.fraction >= 0.999 && !mapPromptedRef.current) {
        mapPromptedRef.current = true
        events.emit(
          'reading.bookFinished',
          { bookId: book.id, title: book.title, format, fraction: next.fraction },
          { bookId: book.id },
        )
        if (platform.learning) {
          try {
            if (!window.localStorage.getItem(`glossa.learning.map.${book.id}`)) {
              setMapPrompt('offer')
            }
          } catch {
            setMapPrompt('offer')
          }
        }
      }
      locationRef.current = next
      resumeCfiRef.current = detail.cfi ?? resumeCfiRef.current
      setLocation(next)
      setPercent(Math.round(next.fraction * 100))
      if (next.chapter) setLabel(next.chapter)
      if (format === 'pdf' && detail.section) {
        setPdfPage(detail.section.current + 1)
        setPdfTotal(detail.section.total)
      }
      pendingRef.current = {
        cfi: detail.cfi,
        fraction: next.fraction,
        stablePage: detail.section ? stablePageFor(detail.section.current) : undefined,
      }
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(flush, 700)
    }

    const detachSelection = () => {
      selectionCleanupRef.current?.()
      selectionCleanupRef.current = null
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = null
      }
    }

    const attachSelection = (doc: Document, index: number) => {
      detachSelection()
      docsRef.current.set(index, doc)
      const capture = (trigger: 'selection' | 'dblclick') => {
        selectionTimerRef.current = null
        const active = openedRef.current?.view
        if (!active) return
        const info = readEpubSelection({
          doc,
          index,
          view: active,
          fraction: locationRef.current?.fraction ?? 0,
          chapter: locationRef.current?.chapter ?? null,
        })
        if (!info) return
        if (trigger === 'dblclick' && isLookupText(info.quote)) {
          lookupRequestRef.current?.(info.quote, info.rect, undefined, info)
          return
        }
        setSelection(info)
      }
      const refresh = () => {
        if (Date.now() < suppressSelectionUntilRef.current) return
        if (selectionTimerRef.current !== null) window.clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = window.setTimeout(() => capture('selection'), 120)
      }
      const onDoubleClick = () => {
        suppressSelectionUntilRef.current = Date.now() + 400
        if (selectionTimerRef.current !== null) window.clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = window.setTimeout(() => capture('dblclick'), 0)
      }
      // 插图查看：只在折叠选区、无修饰键、且不在链接内时拦截，避免吃掉标注与跳转。
      const onImageClick = (event: MouseEvent) => {
        if (event.defaultPrevented || event.button !== 0) return
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        // 事件来自 iframe 的 realm，instanceof Element 跨 realm 恒为 false，改用 nodeType 判元素
        const target = event.target as Node | null
        const element = target && target.nodeType === 1 ? (target as Element) : null
        const img = element?.closest('img') as HTMLImageElement | null
        if (!img || img.closest('a')) return
        const selected = doc.getSelection()
        if (selected && !selected.isCollapsed && selected.toString().trim()) return
        const src = img.currentSrc || img.src
        if (!src) return
        event.preventDefault()
        setImageView({ src, alt: img.alt || undefined })
      }
      // 焦点在正文 iframe 内时，宿主窗口收不到键盘事件，Esc 与翻页键在这里转一次
      const onFrameKey = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          return
        }
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        const key = event.key
        if (
          key !== 'ArrowLeft' &&
          key !== 'ArrowRight' &&
          key !== 'PageUp' &&
          key !== 'PageDown' &&
          key !== ' '
        ) {
          return
        }
        // 事件来自 iframe 的 realm，instanceof 不可靠，按 nodeType / 属性判断
        const target = event.target as Node & { tagName?: string; isContentEditable?: boolean }
        if (target?.nodeType === 1) {
          const tag = target.tagName
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable)
            return
        }
        event.preventDefault()
        window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      }
      // 触控板双指滑动在 iframe 里派发 wheel，宿主窗口收不到，转给宿主手势处理器
      const onFrameWheel = (event: WheelEvent) => frameWheelRef.current?.(event)
      doc.addEventListener('selectionchange', refresh)
      doc.addEventListener('mouseup', refresh)
      doc.addEventListener('dblclick', onDoubleClick, true)
      doc.addEventListener('click', onImageClick)
      doc.addEventListener('keydown', onFrameKey)
      doc.addEventListener('wheel', onFrameWheel, { passive: false })
      selectionCleanupRef.current = () => {
        doc.removeEventListener('selectionchange', refresh)
        doc.removeEventListener('mouseup', refresh)
        doc.removeEventListener('dblclick', onDoubleClick, true)
        doc.removeEventListener('click', onImageClick)
        doc.removeEventListener('keydown', onFrameKey)
        doc.removeEventListener('wheel', onFrameWheel)
      }
    }

    const onTextSelection = (event: Event) => {
      const detail = (event as CustomEvent<TextSelectionDetail>).detail
      if (!detail) return
      const { trigger, ...info } = detail
      if (trigger === 'region') {
        setSelection({ ...info, selectionKind: 'region' })
        return
      }
      if (trigger === 'dblclick') {
        suppressSelectionUntilRef.current = Date.now() + 400
      } else if (Date.now() < suppressSelectionUntilRef.current) {
        return
      }
      if (trigger === 'dblclick' && isLookupText(info.quote)) {
        lookupRequestRef.current?.(info.quote, info.rect, undefined, info)
        return
      }
      setSelection({ ...info, selectionKind: 'text' })
    }

    const onAnnotationActivate = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id
      if (!id) return
      const annotation = annotationsRef.current.find((item) => item.id === id)
      if (!annotation) return
      setSelection(null)
      setEditorAnnotation(annotation)
    }

    const checkScanned = (detail: LoadDetail) => {
      // 图片书每一页本来就没有文字层，不能按扫描件提示
      if (originRef.current === 'image-book') return
      const layer = detail.doc.querySelector('.textLayer')
      const text = (layer?.textContent ?? '').replace(/\s+/g, '')
      if (text.length > 0) {
        scanStreakRef.current = 0
        return
      }
      scanStreakRef.current += 1
      if (scanStreakRef.current >= 3) setPdfScanned(true)
    }

    const replayCachedTranslations = async (index: number) => {
      const doc = docsRef.current.get(index)
      if (!doc || !isFoliateTextFormat(format)) return
      const settings = await loadTranslationSettings(book.id).catch(() => null)
      if (!settings) return
      // 来源用来匹配保存的译文。断网或凭证失效只影响新请求。
      const resolution = await resolveTranslationEngine(settings)
      if (!resolution.ok || !resolution.engine) return
      // 只有执行过整章 / 全文翻译的章节才自动回放，划词译文仍按需展示
      const status = await getChapterTranslationStatus({
        bookId: book.id,
        sectionIndex: index,
        engine: resolution.engine,
        glossary: settings.glossary,
      })
      if (!status) return
      const entries = await loadSectionTranslations({
        bookId: book.id,
        sectionIndex: index,
        engine: resolution.engine,
        glossary: settings.glossary,
      })
      if (entries.length === 0 || docsRef.current.get(index) !== doc) return
      const findCached = indexSectionTranslations(entries)
      const memory = translationMemoryRef.current.get(index) ?? new Map<string, InlineTranslation>()
      for (const paragraph of translationParagraphs(doc)) {
        const id = `${index}:${paragraph.ordinal}`
        if (memory.has(id)) continue
        const hit = findCached(id, hashText(paragraph.text))
        if (!hit) continue
        const entry: InlineTranslation = {
          key: hashText(id),
          blockText: paragraph.text,
          ordinal: paragraph.ordinal,
          text: hit.translatedText,
          lang: resolution.engine.targetLang,
          label: t('本机缓存'),
        }
        if (injectTranslation(doc, entry)) memory.set(id, entry)
      }
      translationMemoryRef.current.set(index, memory)
    }

    const replaySection = (active: OpenedBook['view'], index: number) => {
      for (const annotation of annotationsRef.current) {
        if (
          annotation.section === index &&
          annotation.kind === 'highlight' &&
          !isAnchored(annotation)
        ) {
          void replayAnnotation(active, annotation, cfiOverrideRef.current)
        }
      }
      const doc = docsRef.current.get(index)
      const memory = translationMemoryRef.current.get(index)
      if (doc && memory) {
        for (const entry of memory.values()) injectTranslation(doc, entry)
      }
      void replayCachedTranslations(index)
    }

    const onLoad = (event: Event) => {
      const detail = (event as CustomEvent<LoadDetail>).detail
      if (!detail?.doc) return
      if (isFoliateTextFormat(format)) {
        attachSelection(detail.doc, detail.index)
        readLayoutAxis()
        const active = openedRef.current?.view
        if (!active) return
        const index = detail.index
        window.setTimeout(() => replaySection(active, index), 0)
      } else if (format === 'pdf') {
        window.setTimeout(() => checkScanned(detail), 1200)
      }
    }

    const onDrawAnnotation = (event: Event) => {
      const detail = (event as CustomEvent<{ annotation?: { value?: string }; draw?: unknown }>)
        .detail
      const value = detail?.annotation?.value
      if (!value || typeof detail.draw !== 'function') return
      const annotation = annotationsRef.current.find(
        (item) => effectiveCfi(item, cfiOverrideRef.current) === value,
      )
      if (!annotation) return
      drawAnnotationMark(annotation, detail.draw as Parameters<typeof drawAnnotationMark>[1], {
        writingMode: openedRef.current?.view.renderer?.vertical ? 'vertical-rl' : undefined,
      })
    }

    const onShowAnnotation = (event: Event) => {
      const value = (event as CustomEvent<{ value?: string }>).detail?.value
      if (!value) return
      const annotation = annotationsRef.current.find(
        (item) => effectiveCfi(item, cfiOverrideRef.current) === value,
      )
      if (!annotation) return
      setSelection(null)
      setEditorAnnotation(annotation)
    }

    const footnoteHandler = new FootnoteHandler()
    const onFootnoteRender = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: HTMLElement }>).detail
      if (!detail?.view) return
      setFootnote({ view: detail.view })
    }
    footnoteHandler.addEventListener('render', onFootnoteRender)
    const onFootnoteBeforeRender = (event: Event) => {
      const detail = (event as CustomEvent<{ view?: HTMLElement }>).detail
      const view = detail?.view
      if (!view) return
      // paginator 在未挂 DOM 时拿不到 contentDocument；宿主常驻屏外，打开时只改尺寸不搬节点，
      // 否则 iframe 重载会丢掉 FootnoteHandler 抽取出的片段
      footnoteHostRef.current?.replaceChildren(view)
    }
    footnoteHandler.addEventListener('before-render', onFootnoteBeforeRender)
    const onLink = (event: Event) => {
      const current = openedRef.current
      if (!current) return
      void footnoteHandler.handle(
        current.book,
        event as Event & { detail: { a: Element; href: string } },
      )
    }

    const load = async () => {
      readingSectionRef.current = null
      setAnnotationsLoadState('loading')
      setPdfSelecting(false)
      docsRef.current.clear()
      translationMemoryRef.current.clear()
      translationSessionRef.current += 1
      setTranslation(null)
      translationJobRef.current?.abort()
      translationJobRef.current = null
      setTranslationJob(null)
      setTranslateMenuOpen(false)
      setBookTranslateConfirm(false)
      try {
        const savedReadingSettings = readingSettingsWrites
        const [, bytes, progress, savedAnnotations, snapshot, originManifest] = await Promise.all([
          // 单书覆盖优先：先把槽位配置灌回注册表，再按解析结果注入首屏样式
          savedReadingSettings.then(() => applyPluginSlotConfig(book.id)),
          getBookFile(book.id),
          getProgress(book.id),
          listAnnotations(book.id).catch(() => null),
          savedReadingSettings.then(() => loadSettings(book.id)).catch(() => null),
          getBookOrigin(book.id).catch(() => null),
        ])
        if (disposed) return

        const bookOrigin = originFor(format, originManifest?.origin)
        originRef.current = bookOrigin
        setOrigin(bookOrigin)
        setTextAvailability(profileFor(bookOrigin).text)

        if (savedAnnotations) {
          annotationsRef.current = savedAnnotations
          setAnnotations(savedAnnotations)
        }
        setAnnotationsLoadState(savedAnnotations ? 'ready' : 'error')
        cfiOverrideRef.current.clear()
        // 章节累计字数要等抽取完成才能算；先用上次保存的页码占位。
        if (typeof progress?.stablePage === 'number') {
          setStablePage(progress.stablePage)
        }

        if (snapshot) {
          settingsScopeRef.current = snapshot.hasReadingOverrides ? 'book' : 'global'
          setSettingsScope(settingsScopeRef.current)
          setReaderSettings(snapshot)
        }

        const initialFlow = currentTextFlow()
        // 首屏样式已带上方向，后续 applyReading 视为「已生效」，避免多一次重载
        appliedFlowRef.current = snapshot ? initialFlow.id : null
        setPanelTextFlowId(initialFlow.id)

        const openStarted = performance.now()
        setStage('正在解析与排版…')
        // 原版 Markdown/HTML 的清洗与图片内联在后端完成；Word 由前端 docx-preview 渲染。
        const rendered = format === 'md' || format === 'html' ? await renderDocument(book.id) : null
        const file = new File([bytes], `${book.title || 'book'}.${format}`, {
          type: FORMAT_MIME[format] ?? 'application/octet-stream',
        })
        const opened = await openBook(file, {
          lastLocation:
            initialTargetRef.current?.cfi ?? resumeCfiRef.current ?? progress?.cfi ?? undefined,
          onStage: setStage,
          mount: (element) => host?.replaceChildren(element),
          pdfSpread:
            format === 'pdf'
              ? toSpreadAttr((snapshot?.pdf.spread ?? 'double') as 'single' | 'double')
              : undefined,
          flow: isFoliateTextFormat(format) ? snapshot?.mode : undefined,
          // 排版参数必须在首屏定位前写入，否则恢复按默认版式算页、随后重排就错位
          epub:
            isFoliateTextFormat(format) && snapshot
              ? {
                  margin: snapshot.typography.margin,
                  columns: snapshot.typography.columns,
                  styles: epubContentStyles(snapshot.typography, initialFlow),
                }
              : undefined,
          txt:
            format === 'txt' ? { ...snapshot?.txt, chapterLabels: txtChapterLabels() } : undefined,
          document: rendered
            ? {
                html: rendered.html,
                css: rendered.css,
                title: rendered.title ?? book.title,
              }
            : format === 'docx'
              ? { title: book.title }
              : undefined,
        })
        if (disposed) {
          opened.view.close()
          return
        }

        logPerf(
          'open',
          performance.now() - openStarted,
          `format=${format} bytes=${bytes.byteLength}`,
        )
        view = opened.view
        openedRef.current = opened
        opened.view.addEventListener('relocate', onRelocate)
        opened.view.addEventListener('load', onLoad)
        opened.view.addEventListener('link', onLink)
        opened.view.addEventListener('draw-annotation', onDrawAnnotation)
        opened.view.addEventListener('show-annotation', onShowAnnotation)
        opened.view.addEventListener('glossa-text-selection', onTextSelection)
        opened.view.addEventListener('glossa-annotation-click', onAnnotationActivate)
        // 首节的 load 在 openBook 内部排版时已触发，监听来不及挂上；
        // 这里补挂当前节，否则首屏选区与标注重放都会失效。
        for (const entry of opened.view.renderer?.getContents?.() ?? []) {
          if (!entry.doc) continue
          const index = typeof entry.index === 'number' ? entry.index : 0
          if (isFoliateTextFormat(format)) {
            attachSelection(entry.doc, index)
            window.setTimeout(() => replaySection(opened.view, index), 0)
          } else if (format === 'pdf') {
            window.setTimeout(() => checkScanned({ doc: entry.doc, index }), 1200)
          }
        }
        opened.view.renderTextAnnotations?.(textAnnotationItems(annotationsRef.current))
        setToc(opened.toc)

        const bookProfile = mergeProfile(opened.profile, bookOrigin)
        profileRef.current = bookProfile
        setCaps(deriveCapabilities(bookProfile, bookOrigin, { format }))
        setTextAvailability(bookProfile.text)

        if (opened.probeText && bookOrigin !== 'image-book') {
          void opened
            .probeText()
            .then((availability) => {
              if (disposed) return
              const next = applyTextProbe(profileRef.current, bookOrigin, availability)
              profileRef.current = next
              setTextAvailability(next.text)
              setCaps(
                deriveCapabilities(next, bookOrigin, {
                  textChars: textCharsRef.current,
                  format,
                }),
              )
              if (availability === 'none') setPdfScanned(true)
            })
            .catch(() => undefined)
        }

        // 章节抽取是派生数据：失败不影响阅读，下次打开会重试
        if (bookProfile.text !== 'none') {
          void opened
            .extractChapters?.()
            .then(async (chapters) => {
              if (disposed || chapters.length === 0) return
              const textChars = chapters.reduce(
                (sum, chapter) => sum + Array.from(chapter.text).length,
                0,
              )
              textCharsRef.current = textChars
              setCaps(deriveCapabilities(profileRef.current, bookOrigin, { textChars, format }))
              const spans = chapterPageSpans(
                chapters.map((chapter) => ({
                  chapterId: String(chapter.idx),
                  charCount: Array.from(chapter.text).length,
                  hiddenFlow: chapter.hiddenFlow,
                })),
              )
              chapterStartPageRef.current = new Map(
                spans.map((span, index) => [chapters[index]?.idx ?? index, span.startPage]),
              )
              syncStablePage(readingSectionRef.current?.index)
              await replaceChapters(book.id, CHAPTER_EXTRACT_VERSION, chapters)
              if (disposed) return
              await indexBookChunks(book.id, chapters, opened.anchorAt)
            })
            .catch((error) => console.warn('章节抽取失败', error))
        }

        if (format === 'pdf') {
          const sections = opened.book?.sections?.length
          if (typeof sections === 'number') setPdfTotal(sections)
          const current = opened.view.lastLocation?.section?.current
          if (typeof current === 'number') setPdfPage(current + 1)
        }

        historyRef.current = (opened.view as BookView).history ?? null

        const initial = opened.view.lastLocation
        if (initial) {
          const next = toLocation(initial)
          locationRef.current = next
          resumeCfiRef.current = initial.cfi ?? resumeCfiRef.current
          setLocation(next)
          setPercent(Math.round(next.fraction * 100))
          if (next.chapter) setLabel(next.chapter)
          if (initial.section) {
            readingSectionRef.current = {
              index: initial.section.current,
              chapter: next.chapter ?? null,
            }
            syncStablePage(initial.section.current)
          }
        }

        const openTarget = initialTargetRef.current
        const passage = openTarget?.savedPassage
        if (passage) {
          let located = false
          try {
            if (passage.anchor && passage.anchorKind && opened.view.scrollToTextAnnotation) {
              await opened.view.scrollToTextAnnotation({
                anchor: passage.anchor,
                anchorKind: passage.anchorKind,
                section: passage.section,
                fraction: passage.fraction,
              })
              located = true
            } else {
              const result: unknown = await opened.view.goTo(passage.cfi)
              located = opened.view.resolveNavigation ? result != null : !!opened.view.lastLocation
            }
          } catch {
            // The source file may have changed since the passage was saved.
          }
          if (!located && !disposed) setUnlocatedPassage(passage.quote)
          if (disposed) return
        }
        if (openTarget?.chapterId && !openTarget.cfi) {
          try {
            const chapters = await listChapters(book.id)
            const match = chapters.find((chapter) => chapter.id === openTarget.chapterId)
            if (match) await opened.view.goTo(match.idx)
          } catch {
            // 章节定位失败不阻塞阅读，用户仍可手动翻到目标章
          }
        }
        if (openTarget?.wikiPath) {
          setKnowledgeInitialPath(openTarget.wikiPath)
          setKnowledgeOpen(true)
        } else if (openTarget?.knowledge) {
          setKnowledgeFocus(openTarget.compile ? 'compile' : null)
          setKnowledgeOpen(true)
        }
        events.emit(
          'reading.opened',
          { bookId: book.id, title: book.title, format },
          { bookId: book.id },
        )
        initialLoadSucceeded.current = true
        setStatus('ready')
      } catch (cause) {
        if (disposed) return
        if (!initialLoadSucceeded.current && onInitialOpenError) {
          onInitialOpenError()
          return
        }
        setError(cause instanceof Error ? cause.message : String(cause))
        setStatus('error')
      }
    }

    void load()

    window.addEventListener('beforeunload', flush)
    // WebView 关窗时 beforeunload 不保证触发，pagehide 兜住最后一笔进度
    window.addEventListener('pagehide', flush)
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') void flush()
    }
    document.addEventListener('visibilitychange', flushWhenHidden)

    return () => {
      disposed = true
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', flushWhenHidden)
      flush()
      detachSelection()
      footnoteHandler.removeEventListener('render', onFootnoteRender)
      footnoteHandler.removeEventListener('before-render', onFootnoteBeforeRender)
      historyRef.current = null
      if (view) {
        view.removeEventListener('relocate', onRelocate)
        view.removeEventListener('load', onLoad)
        view.removeEventListener('link', onLink)
        view.removeEventListener('draw-annotation', onDrawAnnotation)
        view.removeEventListener('show-annotation', onShowAnnotation)
        view.removeEventListener('glossa-text-selection', onTextSelection)
        view.removeEventListener('glossa-annotation-click', onAnnotationActivate)
        view.close()
        view.remove()
      }
      openedRef.current = null
      locationRef.current = null
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [
    book.id,
    book.title,
    format,
    flush,
    stablePageFor,
    platform.learning,
    syncStablePage,
    showToast,
    reloadKey,
    onInitialOpenError,
  ])

  useEffect(() => {
    if (format !== 'pdf') {
      setPdfSelecting(false)
      return
    }
    openedRef.current?.view.setRegionSelecting?.(pdfSelecting)
  }, [format, pdfSelecting, status, reloadKey])

  useEffect(() => {
    if (format !== 'pdf' || status !== 'ready') return
    const view = openedRef.current?.view
    if (!view?.addEventListener) return
    const onRegionEnd = () => setPdfSelecting(false)
    view.addEventListener('glossa-region-select-end', onRegionEnd)
    return () => view.removeEventListener('glossa-region-select-end', onRegionEnd)
  }, [format, status, reloadKey])

  const applyReading = useCallback(
    (next: TypographySettings, flow: TextFlowPreset) => {
      const view = openedRef.current?.view as
        (OpenedBook['view'] & { renderer?: ReaderRenderer }) | null
      if (!view) return
      // 固定版式（PDF）由版面尺寸决定排版，只保留主题外壳
      if (format === 'pdf') return
      // 原版 HTML/Word 保留作者样式，不再覆盖字体与版式
      if (!caps.typography) return
      if (format === 'txt' || format === 'md') {
        for (const [key, value] of Object.entries(txtContentVars(next))) {
          view.style.setProperty(key, value)
        }
        // 纯文本没有书籍元数据；先看语言标签，缺失时按正文首个强字符判断。
        // 滚动视图只支持横排，竖排预设在这里按解析出的行进方向降级。
        const detected =
          bookDirectionHint() ?? detectTextDirection(view.shadowRoot?.textContent ?? '')
        view.setAttribute('dir', resolveTextFlow(flow, detected).direction)
        window.requestAnimationFrame(() => view.refreshTextAnnotations?.())
        return
      }
      const renderer = view.renderer
      if (!renderer) return
      renderer.setAttribute('margin', `${next.margin}px`)
      renderer.setAttribute('max-column-count', next.columns === 2 ? '2' : '1')
      renderer.setStyles?.(epubContentStyles(next, flow))
      const previous = appliedFlowRef.current
      appliedFlowRef.current = flow.id
      // 首次注入时若首屏没带样式（无设置快照），只有声明了排版轴才需要重建
      const rebuild = previous === null ? textFlowDeclaresAxis(flow) : previous !== flow.id
      // 排版轴只在节加载时读取；切换预设后要重建当前节，再按 CFI 找回位置
      if (rebuild && renderer.reload) {
        const cfi = view.lastLocation?.cfi
        void renderer
          .reload()
          .then(() => {
            readLayoutAxis()
            return cfi ? view.goTo(cfi) : undefined
          })
          .catch(() => undefined)
        return
      }
      window.requestAnimationFrame(() => renderer.render?.())
    },
    [bookDirectionHint, caps.typography, format, readLayoutAxis],
  )

  useEffect(() => {
    if (status !== 'ready' || !readerSettings) return
    applyReading(readerSettings.typography, textFlow)
  }, [status, readerSettings?.typography, textFlow, applyReading])

  // 翻页动画方案：none 关缓动直切；fade/cover/curl 交给 paginator 快照图层；
  // 滚动模式保持原生平滑滚动。设置变化热切换，无需重新开书。
  useEffect(() => {
    if (status !== 'ready' || !isFoliateTextFormat(format)) return
    const renderer = openedRef.current?.view.renderer
    if (!renderer) return
    const turn = readerSettings?.typography.pageTurn ?? 'slide'
    const paginated = mode === 'paginated'
    if (!paginated || turn !== 'none') renderer.setAttribute('animated', '')
    else renderer.removeAttribute('animated')
    if (paginated && (turn === 'fade' || turn === 'cover' || turn === 'curl'))
      renderer.setAttribute('page-turn', turn)
    else renderer.removeAttribute('page-turn')
  }, [status, format, mode, readerSettings?.typography.pageTurn, reloadKey])

  // 插件启停或槽位配置变化后重算预设；真正换轴时清空实际轴，翻页先按新预设计划走。
  useEffect(() => {
    const sync = () => {
      const changed = appliedFlowRef.current !== currentTextFlow().id
      setFlowRevision((value) => value + 1)
      if (changed) setLayoutAxis(null)
    }
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, sync)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, sync)
  }, [])

  // 设置面板按所选作用域展示方向：单书未覆盖时沿用全局，与注册表解析一致。
  useEffect(() => {
    if (!settingsOpen) return
    let cancelled = false
    void textFlowSelectionFor(settingsScope, book.id).then((preset) => {
      if (!cancelled) setPanelTextFlowId(preset.id)
    })
    return () => {
      cancelled = true
    }
  }, [settingsOpen, settingsScope, book.id, flowRevision])

  const applyReadingMode = useCallback(
    async (next: ReadingMode) => {
      if (!isFoliateTextFormat(format)) return
      try {
        await openedRef.current?.view.setFlow?.(next)
      } catch {
        showToast(t('切换阅读模式失败'))
      }
    },
    [format, showToast, t],
  )

  const changeMode = useCallback(
    async (next: ReadingMode) => {
      if (settingsScopePending.current) return
      const scope = scopeKey(settingsScopeRef.current)
      setReaderSettings((current) => (current ? { ...current, mode: next } : current))
      await queueReadingSettingsWrite(async () => {
        await saveSetting('reader.mode', scope, next).catch(() => showToast(t('无法保存设置')))
        await applyReadingMode(next)
      })
    },
    [applyReadingMode, scopeKey, showToast, t],
  )

  const changeTextFlow = useCallback(
    async (presetId: string) => {
      if (settingsScopePending.current) return
      const previous = panelTextFlowId
      const scope = settingsScopeRef.current
      setPanelTextFlowId(presetId)
      try {
        await queueReadingSettingsWrite(() => saveTextFlowSelection(scope, book.id, presetId))
      } catch {
        setPanelTextFlowId((active) => (active === presetId ? previous : active))
        showToast(t('方向设置保存失败'))
      }
    },
    [book.id, panelTextFlowId, showToast, t],
  )

  const changeScope = useCallback(
    async (next: SettingsScope) => {
      const current = readerSettings
      if (!current || settingsScopePending.current || next === settingsScopeRef.current) return
      const typography = pendingTypography.current?.typography ?? current.typography
      settingsScopePending.current = true
      setSwitchingSettingsScope(true)
      try {
        const typographySaved = flushTypography()
        const snapshot = await queueReadingSettingsWrite(async () => {
          await typographySaved
          const textFlow = next === 'book' ? await textFlowSelectionFor('global', book.id) : null
          return setReaderSettingsScope(
            book.id,
            textFlow ? { typography, mode: current.mode, textFlowId: textFlow.id } : null,
          )
        })
        settingsScopeRef.current = next
        setSettingsScope(next)
        setReaderSettings(snapshot)
        await applyPluginSlotConfig()
        showToast(next === 'book' ? t('已改为本书单独设置') : t('已恢复全局设置'))
        if (snapshot.mode !== current.mode) await applyReadingMode(snapshot.mode)
      } catch {
        showToast(t('设置作用域切换失败'))
      } finally {
        settingsScopePending.current = false
        setSwitchingSettingsScope(false)
      }
    },
    [applyReadingMode, book.id, flushTypography, readerSettings, showToast, t],
  )

  const changeTxtImport = useCallback(
    async (next: TxtImportSettings) => {
      setReaderSettings((current) => (current ? { ...current, txt: next } : current))
      try {
        await saveSetting('txt.import', book.id, next)
        // 分章/编码变化必须重新解析排版，位置由 resumeCfiRef 带过去
        setReloadKey((value) => value + 1)
        showToast(t('已重新排版，阅读位置会尽量保留'))
      } catch {
        showToast(t('文本解析设置保存失败'))
      }
    },
    [book.id, showToast, t],
  )

  const closeBookmarks = useCallback(() => {
    setBookmarksOpen(false)
    bookmarkButtonRef.current?.focus()
  }, [])

  const closeSettings = useCallback(() => {
    setSettingsOpen(false)
    settingsButtonRef.current?.focus()
  }, [])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    searchButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const closeNotes = useCallback(() => {
    setNotesOpen(false)
    notesButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const hideAssistant = useCallback(() => {
    setAssistantState((state) => (state === 'open' ? (android ? 'closed' : 'collapsed') : state))
    if (android) setAssistantDraft(null)
  }, [android])

  const closeAssistant = useCallback(() => {
    hideAssistant()
    assistantButtonRef.current?.focus({ preventScroll: true })
  }, [hideAssistant])

  useEffect(() => {
    if (android) return
    const query = window.matchMedia(READER_ASSISTANT_DOCK_QUERY)
    const sync = () => setWideReader(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [android])

  useEffect(() => {
    if (!assistantAvailable) {
      setAssistantState('closed')
      setAssistantDraft(null)
    }
  }, [assistantAvailable])

  const openAssistant = useCallback(
    (
      draft: {
        prompt: string
        quote?: string
        cfi?: string
        scope?: 'paragraph' | 'chapter' | 'book'
        task?: 'summary'
      } | null,
    ) => {
      if (!assistantDocked || draft) {
        setTocOpen(false)
        setBookmarksOpen(false)
        setSettingsOpen(false)
        setSearchOpen(false)
        setNotesOpen(false)
        setShortcutsOpen(false)
        setDictionaryOpen(false)
        setKnowledgeOpen(false)
        setKnowledgeInitialPath(null)
        setSelection(null)
        setLookup(null)
        translationSessionRef.current += 1
        setTranslation(null)
        setEditorAnnotation(null)
      }
      setPaletteOpen(false)
      if (draft) setAssistantDraft({ ...draft, chapterIndex: readingSectionRef.current?.index })
      setAssistantState('open')
    },
    [assistantDocked],
  )

  const closePalette = useCallback(() => {
    setPaletteOpen(false)
    paletteButtonRef.current?.focus({ preventScroll: true })
  }, [])

  const openPanel = useCallback(
    (panel: ReaderPanel) => {
      // 图片书 / 无文字层：文字类面板不应被命令面板或快捷键打开
      if (
        profileRef.current.text === 'none' &&
        (panel === 'search' || panel === 'knowledge' || panel === 'assistant')
      ) {
        return
      }
      if (panel === 'assistant') {
        openAssistant(null)
        return
      }
      if (!assistantDocked) hideAssistant()
      setTocOpen(panel === 'toc')
      setBookmarksOpen(panel === 'bookmarks')
      setSettingsOpen(panel === 'settings')
      setSearchOpen(panel === 'search')
      setNotesOpen(panel === 'notes')
      setShortcutsOpen(panel === 'shortcuts')
      setDictionaryOpen(panel === 'dictionary')
      setKnowledgeOpen(panel === 'knowledge')
      if (panel === 'knowledge') setKnowledgeFocus(null)
      setSelection(null)
      setLookup(null)
      translationSessionRef.current += 1
      setTranslation(null)
      setEditorAnnotation(null)
    },
    [assistantDocked, hideAssistant, openAssistant],
  )

  const openPalette = useCallback(() => {
    setTocOpen(false)
    setBookmarksOpen(false)
    setSettingsOpen(false)
    setSearchOpen(false)
    setNotesOpen(false)
    setShortcutsOpen(false)
    setDictionaryOpen(false)
    if (!assistantDocked) hideAssistant()
    setKnowledgeOpen(false)
    setSelection(null)
    setLookup(null)
    translationSessionRef.current += 1
    setTranslation(null)
    setEditorAnnotation(null)
    setPaletteOpen(true)
  }, [assistantDocked, hideAssistant])

  const turnPage = useCallback(
    async (direction: 1 | -1) => {
      const view = openedRef.current?.view
      if (!view) return
      const started = performance.now()
      try {
        await (direction > 0 ? view.next() : view.prev())
      } catch (cause) {
        // 翻页由渲染器执行；失败时别静默，否则用户只会觉得按键没反应。
        showToast(cause instanceof Error ? cause.message : String(cause))
      } finally {
        logPerf('page-turn', performance.now() - started, `format=${format}`)
      }
    },
    [format, showToast],
  )

  const dismissReaderLayer = useCallback(() => {
    if (pdfSelecting) setPdfSelecting(false)
    else if (settingsDialogOpen) setSettingsDialogOpen(false)
    else if (paletteOpen) closePalette()
    else if (shortcutsOpen) setShortcutsOpen(false)
    else if (dictionaryOpen) setDictionaryOpen(false)
    else if (lookup) setLookup(null)
    else if (translation) closeTranslation()
    else if (searchOpen) closeSearch()
    else if (notesOpen) closeNotes()
    else if (knowledgeOpen) setKnowledgeOpen(false)
    else if (assistantOpen && !assistantDocked) closeAssistant()
    else if (selection) {
      if (!annotationBusy) setSelection(null)
    } else if (settingsOpen) closeSettings()
    else if (bookmarksOpen) closeBookmarks()
    else if (tocOpen) setTocOpen(false)
    else if (assistantOpen) closeAssistant()
    else return false
    return true
  }, [
    pdfSelecting,
    settingsDialogOpen,
    paletteOpen,
    shortcutsOpen,
    dictionaryOpen,
    lookup,
    translation,
    searchOpen,
    notesOpen,
    knowledgeOpen,
    assistantOpen,
    assistantDocked,
    selection,
    annotationBusy,
    settingsOpen,
    bookmarksOpen,
    tocOpen,
    closePalette,
    closeTranslation,
    closeSearch,
    closeNotes,
    closeAssistant,
    closeSettings,
    closeBookmarks,
  ])

  useAndroidBack('reader', () => {
    if (settingsDialogOpen) {
      setSettingsInitialSection(undefined)
      setSettingsDialogOpen(false)
    } else if (footnote) setFootnote(null)
    else if (imageView) setImageView(null)
    else if (speechRequest) setSpeechRequest(null)
    else if (!dismissReaderLayer()) closeReader()
    return true
  })

  useEffect(() => {
    if (status !== 'ready' || readerTool || settingsDialogOpen) return
    const onKey = (event: KeyboardEvent) => {
      // 命令面板是全局入口，输入框里也要能开合
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (paletteOpen) closePalette()
        else openPalette()
        return
      }
      if (
        isEditableTarget(event.target) ||
        (event.target instanceof Element && event.target.closest('#assistant-panel'))
      ) {
        return
      }
      // 脚注与插图弹层自己处理按键，避免空格/方向键把正文翻页
      if (footnote || imageView) return

      if (event.key === 'Escape') {
        // 翻译弹层自己处理过按键（preventDefault），不要再关书
        if (event.defaultPrevented) return
        if (!dismissReaderLayer()) closeReader()
        return
      }

      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        if (profileRef.current.text === 'none') return
        setTocOpen(false)
        setBookmarksOpen(false)
        setSettingsOpen(false)
        setNotesOpen(false)
        setSelection(null)
        setShortcutsOpen(false)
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
        return
      }

      if (shortcutsOpen) return
      if (
        searchOpen ||
        notesOpen ||
        settingsOpen ||
        bookmarksOpen ||
        tocOpen ||
        paletteOpen ||
        (assistantOpen && !assistantDocked) ||
        knowledgeOpen
      ) {
        return
      }

      const target = event.target instanceof HTMLElement ? event.target : null
      if (
        event.key === ' ' &&
        target?.closest('.annotation-toolbar, .pdf-toolbar, .reader-toast, .reader-scan-banner')
      ) {
        return
      }

      // Alt+← / Alt+→：书内前进后退，与普通方向键翻页互不干扰
      if (event.altKey && !event.metaKey && !event.ctrlKey) {
        const history = historyRef.current
        if (!history) return
        if (event.key === 'ArrowLeft' && history.canGoBack) {
          event.preventDefault()
          history.back()
        } else if (event.key === 'ArrowRight' && history.canGoForward) {
          event.preventDefault()
          history.forward()
        }
        return
      }

      if (event.metaKey || event.ctrlKey || event.altKey) return
      const view = openedRef.current?.view
      if (!view) return
      const turn = pageTurnForKey(event.key, rtlReading, Boolean(layoutAxis?.vertical))
      if (turn !== 0) {
        event.preventDefault()
        void turnPage(turn)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    status,
    readerTool,
    tocOpen,
    bookmarksOpen,
    settingsOpen,
    settingsDialogOpen,
    searchOpen,
    notesOpen,
    assistantOpen,
    assistantDocked,
    knowledgeOpen,
    shortcutsOpen,
    paletteOpen,
    footnote,
    imageView,
    format,
    rtlReading,
    layoutAxis,
    turnPage,
    closePalette,
    openPalette,
    closeReader,
    dismissReaderLayer,
  ])

  // 触控板双指滑动翻页：foliate-js 只注册 touch，macOS 滑动只派发 wheel，由宿主消费。
  // 仅分页模式生效，滚动模式留给原生滚动；不挂整个 stage，避免滚动朗读/笔记等面板时误翻页。
  useEffect(() => {
    const host = hostRef.current
    if (
      !host ||
      status !== 'ready' ||
      readerTool ||
      mode !== 'paginated' ||
      !isFoliateTextFormat(format)
    ) {
      frameWheelRef.current = null
      return
    }
    const gesture = createWheelPageTurn((direction) => void turnPage(direction))
    const onWheel = (event: WheelEvent) => {
      // ctrl+wheel 是捏合缩放手势，放行
      if (event.ctrlKey) return
      event.preventDefault()
      const scale = event.deltaMode === 1 ? 50 : event.deltaMode === 2 ? 500 : 1
      gesture(event.deltaX * scale, event.deltaY * scale, rtlReading)
    }
    frameWheelRef.current = onWheel
    const targets: HTMLElement[] = [
      host,
      ...(host.parentElement?.querySelectorAll<HTMLElement>('.reader-turn') ?? []),
    ]
    for (const el of targets) el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      frameWheelRef.current = null
      for (const el of targets) el.removeEventListener('wheel', onWheel)
    }
  }, [status, readerTool, mode, format, rtlReading, turnPage])

  // 触屏手势仲裁（手机/pad）：
  // 1) 左侧亮度手势在 capture 阶段认领纵向滑动并 preventDefault，paginator 见
  //    defaultPrevented 即让位；横向滑动不认领，照常翻页。
  // 2) 从两侧翻页热区/舞台边缘起手的滑动落在 paginator 的兄弟覆盖层上，
  //    这里补一份跟手+吸附，直接驱动 renderer 公开方法，消除边缘 swipe 死区。
  const swipeBrightnessOn = Boolean(isAndroidShell() && readingWindow?.value.swipeBrightness)
  const readingWindowRef = useRef(readingWindow)
  readingWindowRef.current = readingWindow
  useEffect(() => {
    const host = hostRef.current
    const stage = host?.parentElement
    if (!host || !stage || status !== 'ready' || !isFoliateTextFormat(format)) return
    const paginated = mode === 'paginated' && !readerTool

    interface EdgeGesture {
      id: number
      x: number
      y: number
      x0: number
      y0: number
      samples: FlickSample[]
      moved: boolean
    }
    let edge: EdgeGesture | null = null
    const renderer = () => openedRef.current?.view.renderer
    const onPageTurnSurface = (target: EventTarget | null) =>
      target === stage ||
      (target instanceof Element && target.closest('.reader-turn')?.parentElement === stage)

    const brightness = {
      id: -1,
      x: 0,
      y: 0,
      start: null as number | null,
      last: null as number | null,
      active: false,
      abandoned: false,
    }
    const onBrightnessStart = (event: TouchEvent) => {
      if (!swipeBrightnessOn || event.touches.length !== 1) return
      const target = event.target
      if (!(target instanceof Node && host.contains(target)) && !onPageTurnSurface(target)) return
      const touch = event.changedTouches[0]
      const rect = stage.getBoundingClientRect()
      // 只有左侧竖带区域起手才可能认领亮度，其余区域直接交给翻页
      if (touch.clientX - rect.left > 48) return
      brightness.id = touch.identifier
      brightness.x = touch.clientX
      brightness.y = touch.clientY
      brightness.start = readingWindowRef.current?.value.brightness ?? null
      brightness.last = brightness.start
      brightness.active = false
      brightness.abandoned = false
    }
    const onBrightnessMove = (event: TouchEvent) => {
      if (!swipeBrightnessOn || brightness.abandoned) return
      const touch = Array.from(event.changedTouches).find(
        (item) => item.identifier === brightness.id,
      )
      if (!touch) return
      const dx = Math.abs(touch.clientX - brightness.x)
      const dy = brightness.y - touch.clientY
      if (!brightness.active) {
        if (dx > 10 && dx > Math.abs(dy)) {
          brightness.abandoned = true
          return
        }
        if (Math.abs(dy) < 10 || Math.abs(dy) <= dx) return
        brightness.active = true
        setBrightnessActive(true)
      }
      // 认领后全程 preventDefault：paginator 与原生滚动都让位
      event.preventDefault()
      const distance = Math.max(220, stage.clientHeight * 0.72)
      const next = (brightness.start ?? 0.5) + dy / distance
      const rounded = Math.min(1, Math.max(0.05, Math.round(next * 20) / 20))
      if (brightness.last !== rounded) {
        brightness.last = rounded
        readingWindowRef.current?.previewBrightness(rounded)
      }
    }
    const onBrightnessEnd = (event: TouchEvent) => {
      if (!swipeBrightnessOn) return
      const touch = Array.from(event.changedTouches).find(
        (item) => item.identifier === brightness.id,
      )
      if (!touch) return
      const wasActive = brightness.active
      const cancelled = event.type === 'touchcancel'
      const last = brightness.last
      const start = brightness.start
      brightness.id = -1
      brightness.active = false
      brightness.abandoned = false
      if (!wasActive) return
      setBrightnessActive(false)
      const rw = readingWindowRef.current
      if (!rw) return
      if (cancelled) rw.previewBrightness(start)
      else if (last !== null) rw.update({ ...rw.value, brightness: last })
    }

    const onEdgeStart = (event: TouchEvent) => {
      if (!paginated || !onPageTurnSurface(event.target) || event.touches.length !== 1) return
      const touch = event.changedTouches[0]
      edge = {
        id: touch.identifier,
        x: touch.screenX,
        y: touch.screenY,
        x0: touch.screenX,
        y0: touch.screenY,
        samples: [],
        moved: false,
      }
    }
    const onEdgeMove = (event: TouchEvent) => {
      if (!edge || event.defaultPrevented || event.touches.length !== 1) return
      const gesture = edge
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id)
      if (!touch) return
      const view = openedRef.current?.view
      if (!view || view.renderer?.scrolled) return
      const sel = document.getSelection()
      if (sel && !sel.isCollapsed) return
      event.preventDefault()
      const dx = gesture.x - touch.screenX
      const dy = gesture.y - touch.screenY
      gesture.x = touch.screenX
      gesture.y = touch.screenY
      gesture.samples.push({ x: touch.screenX, y: touch.screenY, t: event.timeStamp })
      while (gesture.samples.length && event.timeStamp - gesture.samples[0].t > FLICK_WINDOW_MS * 2)
        gesture.samples.shift()
      gesture.moved = true
      renderer()?.scrollBy(dx, dy)
    }
    const onEdgeEnd = (event: TouchEvent) => {
      if (!edge) return
      const gesture = edge
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id)
      if (!touch) return
      edge = null
      if (!gesture.moved || event.touches.length > 0) return
      if (event.type === 'touchcancel') {
        renderer()?.snap?.(0, 0)
        return
      }
      const vertical = Boolean(openedRef.current?.view.renderer?.vertical)
      const vx = flickVelocity(gesture.samples, event.timeStamp, false)
      const vy = flickVelocity(gesture.samples, event.timeStamp, true)
      const distance = vertical ? gesture.y0 - gesture.y : gesture.x0 - gesture.x
      const turn = shouldSnapTurn(distance, vertical ? vy : vx)
      renderer()?.snap?.(turn ? vx : 0, turn ? vy : 0)
    }

    stage.addEventListener('touchstart', onBrightnessStart, { capture: true, passive: true })
    stage.addEventListener('touchmove', onBrightnessMove, { capture: true, passive: false })
    stage.addEventListener('touchend', onBrightnessEnd, { capture: true })
    stage.addEventListener('touchcancel', onBrightnessEnd, { capture: true })
    stage.addEventListener('touchstart', onEdgeStart, { passive: true })
    stage.addEventListener('touchmove', onEdgeMove, { passive: false })
    stage.addEventListener('touchend', onEdgeEnd)
    stage.addEventListener('touchcancel', onEdgeEnd)
    return () => {
      stage.removeEventListener('touchstart', onBrightnessStart, { capture: true })
      stage.removeEventListener('touchmove', onBrightnessMove, { capture: true })
      stage.removeEventListener('touchend', onBrightnessEnd, { capture: true })
      stage.removeEventListener('touchcancel', onBrightnessEnd, { capture: true })
      stage.removeEventListener('touchstart', onEdgeStart)
      stage.removeEventListener('touchmove', onEdgeMove)
      stage.removeEventListener('touchend', onEdgeEnd)
      stage.removeEventListener('touchcancel', onEdgeEnd)
      setBrightnessActive(false)
    }
  }, [status, format, mode, readerTool, swipeBrightnessOn])

  const goTo = async (href: string) => {
    setTocOpen(false)
    try {
      await openedRef.current?.view.goTo(href)
    } catch {
      setError(t('无法跳转到该章节'))
    }
  }

  const toggleTocGroup = (key: string) =>
    setTocCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const goToBookmark = useCallback(async (cfi: string) => {
    const view = openedRef.current?.view
    if (!view) throw new Error(t('阅读器尚未就绪'))
    await view.goTo(cfi)
  }, [])

  const jumpToCfi = useCallback(
    async (cfi: string): Promise<boolean> => {
      const view = openedRef.current?.view
      if (!view) return false
      if (!isFoliateTextFormat(format)) {
        await view.goTo(cfi)
        return true
      }
      // 引用跳转会选中目标段落，挡住随后触发的划词工具条。
      suppressSelectionUntilRef.current = Date.now() + 600
      return jumpToEpubCfi(view, cfi, { highlight: true })
    },
    [format],
  )

  const openKnowledgeEntry = useCallback(
    (result: LookupResult) => {
      const knowledge = result.knowledge
      if (!knowledge) return
      setLookup(null)
      if (knowledge.bookId !== book.id) {
        const target: ReaderOpenTarget = knowledge.wikiPath
          ? { wikiPath: knowledge.wikiPath, knowledge: true }
          : knowledge.sourceCfis[0]
            ? { cfi: knowledge.sourceCfis[0] }
            : { knowledge: true }
        void leaveAfterProgressFlush(() => {
          if (!onOpenBook?.(knowledge.bookId, target)) {
            showToast(t('这本书已不在书库中'))
          }
        })
        return
      }
      if (knowledge.wikiPath) {
        setKnowledgeFocus(null)
        setKnowledgeInitialPath(knowledge.wikiPath)
        setKnowledgeOpen(true)
        return
      }
      const cfi = knowledge.sourceCfis[0]
      if (!cfi) {
        showToast(t('无法定位这条释义的原文'))
        return
      }
      void jumpToCfi(cfi).then((ok) => {
        if (!ok) showToast(t('原文位置可能已变化，无法定位'))
      })
    },
    [book.id, jumpToCfi, leaveAfterProgressFlush, onOpenBook, showToast],
  )

  const toggleBookmarks = () => {
    if (bookmarksOpen) {
      closeBookmarks()
      return
    }
    setTocOpen(false)
    setSettingsOpen(false)
    setSearchOpen(false)
    setNotesOpen(false)
    setSelection(null)
    setLookup(null)
    setBookmarksOpen(true)
  }

  const toggleSettings = () => {
    if (settingsOpen) {
      closeSettings()
      return
    }
    setTocOpen(false)
    setBookmarksOpen(false)
    setSearchOpen(false)
    setNotesOpen(false)
    setSelection(null)
    setLookup(null)
    setSettingsOpen(true)
  }

  const toggleSearch = () => {
    if (searchOpen) {
      closeSearch()
      return
    }
    if (!caps.search) {
      showToast(
        origin === 'image-book' ? t('图片书没有文字层，无法搜索') : t('本书没有文字层，无法搜索'),
      )
      return
    }
    setTocOpen(false)
    setBookmarksOpen(false)
    setSettingsOpen(false)
    setNotesOpen(false)
    setSelection(null)
    setLookup(null)
    setEditorAnnotation(null)
    setSearchOpen(true)
  }

  const toggleNotes = () => {
    if (notesOpen) {
      closeNotes()
      return
    }
    setTocOpen(false)
    setBookmarksOpen(false)
    setSettingsOpen(false)
    setSearchOpen(false)
    setSelection(null)
    setLookup(null)
    setEditorAnnotation(null)
    setNotesOpen(true)
  }

  const createFromSelection = async (draft: AnnotationDraft): Promise<boolean> => {
    const current = selection
    if (!current || annotationBusy) return false
    const duplicate = annotationsRef.current.find(
      (item) =>
        item.cfi === current.cfi || effectiveCfi(item, cfiOverrideRef.current) === current.cfi,
    )
    if (duplicate) {
      showToast('该位置已有标注')
      return false
    }

    let created: Annotation
    setAnnotationBusy(true)
    try {
      created = await createAnnotationTool({
        bookId: book.id,
        cfi: current.cfi,
        section: current.section,
        fraction: current.fraction,
        chapter: current.chapter,
        quote: current.quote,
        quotePrefix: current.quotePrefix || null,
        quoteSuffix: current.quoteSuffix || null,
        kind: draft.kind,
        style: draft.style,
        color: draft.color,
        note: draft.note,
        anchor: current.anchor,
        anchorKind: current.anchorKind,
      })
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.trim() : ''
      showToast(detail || t('保存标注失败'))
      return false
    } finally {
      setAnnotationBusy(false)
    }

    annotationsRef.current = [...annotationsRef.current, created]
    setAnnotations(annotationsRef.current)
    setSelection(null)
    const view = openedRef.current?.view
    if (created.kind === 'highlight' && view) {
      try {
        if (isAnchored(created)) {
          view.renderTextAnnotations?.(textAnnotationItems(annotationsRef.current))
        } else {
          void replayAnnotation(view, created, cfiOverrideRef.current)
        }
      } catch (cause) {
        showToast(messageOf(cause))
      }
    }
    return true
  }

  const createPageNote = async () => {
    const pageIndex = pdfPage - 1
    if (pageIndex < 0) {
      showToast(t('无法确定当前页'))
      return
    }
    const cfi = `pdf::${pageIndex}::page-note`
    const existing = annotationsRef.current.find((item) => isPageNote(item) && item.cfi === cfi)
    if (existing) {
      setEditorAnnotation(existing)
      return
    }

    setAnnotationBusy(true)
    try {
      const created = await createAnnotationTool({
        bookId: book.id,
        cfi,
        section: pageIndex,
        fraction: pdfTotal > 0 ? Math.min(1, pageIndex / pdfTotal) : 0,
        chapter: t('第 {page} 页', { page: pdfPage }),
        quote: t('第 {page} 页', { page: pdfPage }),
        quotePrefix: null,
        quoteSuffix: null,
        kind: 'excerpt',
        style: 'highlight',
        color: 'yellow',
        note: null,
        anchor: JSON.stringify({
          kind: 'pdf-region',
          page: pageIndex,
          rects: [[0, 0, 1, 1]],
        }),
        anchorKind: 'pdf-region',
      })
      annotationsRef.current = [...annotationsRef.current, created]
      setAnnotations(annotationsRef.current)
      setEditorAnnotation(created)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.trim() : ''
      showToast(detail || t('创建页笔记失败'))
    } finally {
      setAnnotationBusy(false)
    }
  }

  const toggleRegionSelecting = () => {
    const next = !pdfSelecting
    setPdfSelecting(next)
    if (next) setSelection(null)
  }

  const copySelection = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast(t('已复制原文'))
    } catch {
      showToast(t('复制失败，请手动选择后复制'))
    }
  }

  const changeAnnotation = async (id: string, patch: AnnotationPatch): Promise<boolean> => {
    const previous = annotationsRef.current.find((item) => item.id === id)
    if (!previous) return false
    const next: Annotation = {
      ...previous,
      style: patch.style,
      color: patch.color,
      note: patch.note,
      updatedAt: Date.now(),
    }
    annotationsRef.current = annotationsRef.current.map((item) => (item.id === id ? next : item))
    setAnnotations(annotationsRef.current)
    setEditorAnnotation((current) => (current?.id === id ? next : current))

    try {
      await updateAnnotationTool(id, patch, book.id)
    } catch {
      annotationsRef.current = annotationsRef.current.map((item) =>
        item.id === id ? previous : item,
      )
      setAnnotations(annotationsRef.current)
      setEditorAnnotation((current) => (current?.id === id ? previous : current))
      showToast(t('批注保存失败'))
      return false
    }

    if (previous.style !== patch.style || previous.color !== patch.color) {
      const view = openedRef.current?.view
      if (view) {
        if (isAnchored(next)) {
          try {
            view.renderTextAnnotations?.(textAnnotationItems(annotationsRef.current))
          } catch (cause) {
            showToast(messageOf(cause))
          }
        } else {
          await removeAnnotationMark(view, previous, cfiOverrideRef.current)
          void replayAnnotation(view, next, cfiOverrideRef.current)
        }
      }
    }
    return true
  }

  const restoreAnnotation = async (annotation: Annotation) => {
    try {
      const created = await createAnnotationTool({
        bookId: book.id,
        cfi: annotation.cfi,
        section: annotation.section,
        fraction: annotation.fraction,
        chapter: annotation.chapter,
        quote: annotation.quote,
        quotePrefix: annotation.quotePrefix,
        quoteSuffix: annotation.quoteSuffix,
        kind: annotation.kind,
        style: annotation.style,
        color: annotation.color,
        note: annotation.note,
        anchor: annotation.anchor,
        anchorKind: annotation.anchorKind,
      })
      annotationsRef.current = [...annotationsRef.current, created]
      setAnnotations(annotationsRef.current)
      const view = openedRef.current?.view
      if (created.kind === 'highlight') {
        if (isAnchored(created)) {
          view?.renderTextAnnotations?.(textAnnotationItems(annotationsRef.current))
        } else if (view) {
          void replayAnnotation(view, created, cfiOverrideRef.current)
        }
      }
    } catch {
      showToast(t('撤销失败，请重新添加标注'))
    }
  }

  const removeAnnotation = async (annotation: Annotation) => {
    try {
      await deleteAnnotationTool(annotation.id, book.id)
    } catch {
      showToast(t('删除标注失败'))
      return
    }

    annotationsRef.current = annotationsRef.current.filter((item) => item.id !== annotation.id)
    setAnnotations(annotationsRef.current)
    setEditorAnnotation((current) => (current?.id === annotation.id ? null : current))

    const view = openedRef.current?.view
    if (view) {
      if (isAnchored(annotation)) {
        view.renderTextAnnotations?.(textAnnotationItems(annotationsRef.current))
      } else {
        void removeAnnotationMark(view, annotation, cfiOverrideRef.current)
      }
    }

    showToast(t('已删除标注'), {
      label: t('撤销'),
      run: () => {
        void restoreAnnotation(annotation)
      },
    })
  }

  const goToAnnotation = async (annotation: Annotation) => {
    const view = openedRef.current?.view
    if (!view) return
    if (annotation.anchor && annotation.anchorKind && view.scrollToTextAnnotation) {
      try {
        await view.scrollToTextAnnotation({
          anchor: annotation.anchor,
          anchorKind: annotation.anchorKind,
          section: annotation.section,
          fraction: annotation.fraction,
        })
      } catch {
        showToast(t('无法定位该标注'))
      }
      return
    }
    const known = effectiveCfi(annotation, cfiOverrideRef.current)
    try {
      await view.goTo(known)
      return
    } catch {
      // CFI 可能已失效，尝试文本回退
    }
    const resolved = await resolveAnnotationTarget(view, annotation, true)
    if (!resolved) {
      showToast(t('无法定位该标注'))
      return
    }
    cfiOverrideRef.current.set(annotation.id, resolved)
    try {
      await view.goTo(resolved)
    } catch {
      showToast(t('无法定位该标注'))
    }
  }

  const exportBookAnnotations = (targetId: string) => {
    setExportTargetId(targetId)
  }

  const reloadAnnotations = async () => {
    const list = await listAnnotations(book.id)
    annotationsRef.current = list
    setAnnotations(list)
    setAnnotationsLoadState('ready')

    const view = openedRef.current?.view
    if (view) {
      for (const entry of view.renderer?.getContents?.() ?? []) {
        const index = typeof entry.index === 'number' ? entry.index : 0
        for (const annotation of list) {
          if (
            annotation.section === index &&
            annotation.kind === 'highlight' &&
            !isAnchored(annotation)
          ) {
            void replayAnnotation(view, annotation, cfiOverrideRef.current)
          }
        }
      }
      view.renderTextAnnotations?.(textAnnotationItems(list))
    }
  }

  const retryAnnotations = async () => {
    if (annotationsLoadState !== 'error' || transferBusy) return
    setAnnotationsLoadState('loading')
    try {
      await reloadAnnotations()
    } catch {
      setAnnotationsLoadState('error')
    }
  }

  const importBookAnnotations = async () => {
    if (transferBusy) return
    setTransferBusy(true)
    try {
      const summary = await importAnnotations()
      if (!summary) return

      await reloadAnnotations()

      const missing =
        summary.missingBooks > 0
          ? t('，{count} 条缺少对应书籍', { count: summary.missingBooks })
          : ''
      showToast(
        t('已导入 {imported} 条，跳过 {skipped} 条{missing}', {
          imported: summary.imported,
          skipped: summary.skipped,
          missing,
        }),
      )
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.trim() : ''
      showToast(detail || t('导入标注失败'))
    } finally {
      setTransferBusy(false)
    }
  }

  const importExternalBookAnnotations = async () => {
    if (transferBusy) return
    setTransferBusy(true)
    try {
      const report = await importExternalAnnotations()
      if (!report) return
      setExternalReport(report)
      if (report.imported > 0) await reloadAnnotations()
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message.trim() : ''
      showToast(detail || t('导入外部标注失败'))
    } finally {
      setTransferBusy(false)
    }
  }

  const resolveExternal = async (id: string, action: 'dismiss' | 'import') => {
    const added = await resolveExternalConflict(id, action)
    setExternalReport((current) =>
      current
        ? {
            ...current,
            imported: current.imported + (added ? 1 : 0),
            rematched: current.rematched + (added ? 1 : 0),
            conflicts: Math.max(0, current.conflicts - 1),
            conflictsDetail: current.conflictsDetail.filter((item) => item.id !== id),
          }
        : current,
    )
    if (added) await reloadAnnotations()
  }

  const goToPdfPage = async (page: number) => {
    try {
      await openedRef.current?.view.goTo(page - 1)
    } catch {
      showToast(t('页码跳转失败'))
    }
  }

  // 普通提问跟随阅读位置。由选区或章节带来的问题保留发起时的检索范围。
  const assistantChapterIndex = assistantDraft
    ? assistantDraft.chapterIndex
    : readingSectionRef.current?.index
  const assistantBound: ReadingBound | undefined =
    assistantChapterIndex === undefined ? undefined : { chapterIndex: assistantChapterIndex }

  const readingChapterLabel = () => readingSectionRef.current?.chapter ?? location?.chapter ?? ''

  const openQuizSource = (cfi: string) => {
    void jumpToCfi(cfi).then((ok) => {
      if (!ok) showToast(t('原文位置可能已变化，无法定位'))
    })
  }

  const startSelectionQuiz = (
    text: string,
    cfi?: string | null,
    report: (message: string) => void = showToast,
  ) => {
    if (quizRun || quizStartingRef.current) {
      report(t('请先结束当前的测验。'))
      return
    }
    if (!online) {
      report(t('离线状态下不能出题，联网后再试'))
      return
    }
    const target = cfi ?? selection?.cfi ?? ''
    quizStartingRef.current = true
    void (async () => {
      try {
        const material = await buildSelectionQuizMaterial({
          book,
          quote: text,
          cfi: target,
          chapterLabel: readingChapterLabel(),
        })
        const run = await startQuizRun(material, { mode: 'quiz' })
        setSelection(null)
        setQuizRun(run)
        if (run.discarded > 0) {
          showToast(t('已丢弃 {count} 道来源无法核对的题', { count: run.discarded }))
        }
      } catch (cause) {
        report(messageOf(cause))
      } finally {
        quizStartingRef.current = false
      }
    })()
  }

  const startSelectionExplain = (
    text: string,
    cfi?: string | null,
    reportUnavailable?: (message: string) => void,
  ) => {
    const report = reportUnavailable ?? showToast
    if (!online) {
      report(t('离线状态下不能进入费曼讲解，联网后再试'))
      return
    }
    const target = cfi ?? selection?.cfi ?? ''
    void (async () => {
      try {
        const material = await buildSelectionQuizMaterial({
          book,
          quote: text,
          cfi: target,
          chapterLabel: readingChapterLabel(),
        })
        if (!material.concept) {
          report(t('这段原文还对应不到概念；先编译知识库或换一段有概念卡的原文'))
          return
        }
        if (reportUnavailable) {
          const gate = await checkAiGate()
          if (!gate.allowed) {
            report(gate.message ?? t('AI 服务不可用'))
            return
          }
        }
        setSelection(null)
        setWorkbench({ concept: material.concept, mode: 'feynman' })
      } catch (cause) {
        report(messageOf(cause))
      }
    })()
  }

  const runSelectionPractice = (
    start: typeof startSelectionQuiz,
    text: string,
    cfi?: string | null,
  ) => {
    if (!selection) return
    const request = { selection }
    setSelectionLearning(request)
    start(text, cfi, (message) => {
      setSelectionLearning((current) =>
        current === request ? { selection, feedback: { message } } : current,
      )
    })
  }

  const runSelectionRemember = async (
    source: SelectionInfo,
    run: () => Promise<SelectionLearningFeedback>,
  ) => {
    if (rememberPending.current) return
    rememberPending.current = true
    const request = { selection: source, feedback: { message: t('处理中…'), pending: true } }
    setSelectionLearning(request)
    let feedback: SelectionLearningFeedback
    try {
      feedback = await run()
    } catch (cause) {
      const reason = selectionReviewRejection(messageOf(cause))
      feedback = {
        message:
          reason === 'evidence'
            ? t('回顾所需的证据不足。请先做一次检验，或先存为摘录。')
            : reason === 'entity'
              ? t('未能确认选区对应本书的唯一概念。请选中概念全名，或先存为摘录。')
              : t('未能加入回顾，请稍后重试。'),
      }
    } finally {
      rememberPending.current = false
    }
    setSelectionLearning((current) =>
      current === request ? { selection: source, feedback } : current,
    )
  }

  const startSelectionRemember = (text: string, cfi?: string | null) => {
    const source = selection
    if (!source) return
    void runSelectionRemember(source, async () => {
      if (!cfi?.trim()) return { message: t('原文位置可能已变化，无法定位') }
      const entity = resolveSelectionReviewEntity(text, await listEntities(book.id))
      if (!entity) {
        return {
          message: t('未能确认选区对应本书的唯一概念。请选中概念全名，或先存为摘录。'),
        }
      }
      return {
        message: t('将「{name}」纳入回顾。已有卡片可能会提前到现在，暂停或移除的卡片会恢复。', {
          name: entity.canonicalName,
        }),
        confirm: () => {
          void runSelectionRemember(source, async () => {
            const result = await enqueueReview({ bookId: book.id, entityId: entity.id })
            return {
              message: result.alreadyActive ? t('已纳入回顾，已更新现有卡片。') : t('已纳入回顾'),
            }
          })
        },
      }
    })
  }

  const startSelectionSocratic = (text: string, cfi?: string | null) => {
    if (!online) {
      showToast(t('离线状态下不能进入苏格拉底追问，联网后再试'))
      return
    }
    const target = cfi ?? selection?.cfi ?? ''
    void (async () => {
      try {
        const material = await buildSelectionQuizMaterial({
          book,
          quote: text,
          cfi: target,
          chapterLabel: readingChapterLabel(),
        })
        if (!material.concept) {
          showToast(t('这段原文还对应不到概念；先编译知识库或换一段有概念卡的原文'))
          return
        }
        setSelection(null)
        setWorkbench({ concept: material.concept, mode: 'socratic' })
      } catch (cause) {
        showToast(messageOf(cause))
      }
    })()
  }

  /** 助手「练」入口：选段优先，没有选区时退回本章关卡。 */
  const startAssistantPractice = (action: 'quiz' | 'explain' | 'socratic') => {
    const text = selection?.quote?.trim() ?? ''
    if (text) {
      if (!assistantDocked) hideAssistant()
      if (action === 'quiz') startSelectionQuiz(text, selection?.cfi)
      else if (action === 'explain') startSelectionExplain(text, selection?.cfi)
      else startSelectionSocratic(text, selection?.cfi)
      return
    }
    if (action === 'quiz' && chapterCheckUi && !chapterCheckUi.busy) {
      if (!assistantDocked) hideAssistant()
      startChapterCheck()
      return
    }
    showToast(
      action === 'quiz'
        ? t('先选中一段原文，或读到一个章节结束再试')
        : t('先选中一段原文，助手才能进入讲述工作台'),
    )
  }

  const runChapterCheck = async (
    resolveChapter: () =>
      | Parameters<typeof startChapterPractice>[1]
      | Promise<Parameters<typeof startChapterPractice>[1]>,
  ) => {
    if (quizRun || quizStartingRef.current) throw new Error(t('请先结束当前的测验。'))
    quizStartingRef.current = true
    try {
      const chapter = await resolveChapter()
      const run = await startChapterPractice(book, chapter)
      setChapterCheckUi((current) =>
        current?.chapterId === run.chapterCheckId
          ? { ...current, status: 'collapsed', busy: false, error: null }
          : current,
      )
      setQuizRun(run)
    } finally {
      quizStartingRef.current = false
    }
  }

  const onPracticeChapter = async (chapterId: string) => {
    if (!isDesktopShell()) throw new Error(t('知识库需要在桌面应用中使用'))
    try {
      await runChapterCheck(async () => {
        const chapter = (await listChapters(book.id)).find(
          (item) => item.id === chapterId && !item.hiddenFlow,
        )
        if (!chapter) throw new ChapterQuizSourceUnavailable()
        return { chapterId, chapterIndex: chapter.idx, label: chapter.label }
      })
      setKnowledgeOpen(false)
      setKnowledgeInitialPath(null)
      setKnowledgeFocus(null)
      return 'started' as const
    } catch (cause) {
      if (cause instanceof ChapterQuizSourceUnavailable) return 'no-source' as const
      throw cause
    }
  }

  const startChapterCheck = () => {
    const current = chapterCheckUi
    if (!current || current.busy || quizRun || quizStartingRef.current) return
    if (!online) {
      setChapterCheckUi({ ...current, error: t('离线状态下不能出题，联网后再试') })
      scheduleChapterCheckAutoHide()
      return
    }
    if (chapterCheckTimerRef.current !== null) {
      window.clearTimeout(chapterCheckTimerRef.current)
      chapterCheckTimerRef.current = null
    }
    setChapterCheckUi({ ...current, busy: true, error: null })
    void runChapterCheck(() => current).catch((cause) => {
      setChapterCheckUi((latest) =>
        latest?.chapterId === current.chapterId
          ? { ...latest, busy: false, error: messageOf(cause) }
          : latest,
      )
      scheduleChapterCheckAutoHide()
    })
  }

  const makeFinishedMap = () => {
    if (mapPrompt === 'busy') return
    if (!online) {
      showToast(t('离线状态下不能生成理解地图，联网后再试'))
      return
    }
    setMapPrompt('busy')
    void (async () => {
      try {
        const result = await generateUnderstandingMap({ id: book.id, title: book.title })
        try {
          window.localStorage.setItem(`glossa.learning.map.${book.id}`, String(Date.now()))
        } catch {
          // 存储不可用时下次进入仍可再次生成
        }
        setMapPrompt('hidden')
        showToast(t('理解地图已保存：{path}', { path: result.path }))
      } catch (cause) {
        setMapPrompt('hidden')
        showToast(messageOf(cause))
      }
    })()
  }

  const finishChapterCheck = (attemptId: string) => {
    const run = quizRun
    if (!run?.chapterCheckId || run.attemptId !== attemptId) return
    setChapterCheckUi((current) => (current?.chapterId === run.chapterCheckId ? null : current))
    void completeChapterPractice(book.id, run.chapterCheckId, attemptId).catch(() => undefined)
  }

  /** 关掉整个章末提示（不只是本章）：写回全局设置，设置页「学习」分区可重新打开。 */
  const disableChapterCheckPrompt = () => {
    const current = chapterCheckUi
    chapterPromptDisablePendingRef.current = true
    if (chapterCheckTimerRef.current !== null) {
      window.clearTimeout(chapterCheckTimerRef.current)
      chapterCheckTimerRef.current = null
    }
    setChapterCheckUi(null)
    if (current) {
      void saveChapterCheck({
        bookId: book.id,
        chapterId: current.chapterId,
        status: 'skipped',
      }).catch(() => undefined)
    }
    void (async () => {
      try {
        const { quiz } = await loadLearningSettings()
        await saveSetting('learning.quiz', 'global', { ...quiz, chapterPrompt: false })
        showToast(t('已关闭章末检验提示，可在「设置 → 学习」里重新开启'))
      } catch (cause) {
        showToast(messageOf(cause))
      } finally {
        chapterPromptDisablePendingRef.current = false
      }
    })()
  }

  const readingModeAction = t(
    mode === 'scrolled' ? '切换为分页（左右翻页）' : '切换为滚动（上下连续）',
  )
  const androidReaderActions: HeaderMenuItem[] = android
    ? [
        { label: t('笔记'), icon: <NotesIcon />, onSelect: toggleNotes },
        { label: t('书签'), icon: <BookmarkIcon />, onSelect: toggleBookmarks },
        {
          label: t('快速添加书签'),
          icon: <BookmarkPlusIcon />,
          disabled: !location?.cfi || bookmarksOpen,
          onSelect: () => void addCurrentBookmark(),
        },
        ...(status === 'ready' && isFoliateTextFormat(format) && caps.search
          ? [
              {
                label: t('翻译本章'),
                icon: <LanguagesIcon />,
                disabled: translationJob?.status === 'running',
                onSelect: () => void runTranslationJob('section'),
              },
            ]
          : []),
        ...((format === 'md' || format === 'html' || format === 'docx') && status === 'ready'
          ? [
              {
                label: t('转成 EPUB'),
                icon: <PagesIcon />,
                disabled: convertBusy,
                onSelect: () => void handleConvertToEpub(),
              },
            ]
          : []),
        ...(status === 'ready'
          ? [
              {
                label: t('系统朗读'),
                icon: <Headphones size={18} />,
                onSelect: () => openSpeech(),
              },
              {
                label: t(typography.theme === 'dark' ? '切换到日间主题' : '切换到夜间主题'),
                icon: typography.theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />,
                disabled: switchingSettingsScope,
                onSelect: toggleDayNight,
              },
              ...(isFoliateTextFormat(format)
                ? [
                    {
                      label: readingModeAction,
                      icon: mode === 'scrolled' ? <PagesIcon /> : <ScrollIcon />,
                      disabled: switchingSettingsScope,
                      onSelect: () =>
                        void changeMode(mode === 'scrolled' ? 'paginated' : 'scrolled'),
                    },
                  ]
                : []),
            ]
          : []),
        { label: t('AI 与模型'), icon: <AssistantIcon />, onSelect: openAiSettings },
      ]
    : []
  const translationJobTitle = translationJob
    ? translationJob.scope === 'book'
      ? t('全文翻译')
      : t('本章翻译')
    : ''
  const translationJobDetail = translationJob
    ? (() => {
        if (translationJob.status === 'running') {
          const failedPart =
            translationJob.failed > 0
              ? t(' · {count} 段失败', { count: translationJob.failed })
              : ''
          const progress = {
            done: translationJob.paragraphsDone,
            totalParagraphs: translationJob.paragraphsTotal,
            failed: failedPart,
          }
          return translationJob.sectionsTotal > 1
            ? t('第 {current}/{total} 节 · {done}/{totalParagraphs} 段{failed}', {
                current: Math.min(translationJob.sectionsDone + 1, translationJob.sectionsTotal),
                total: translationJob.sectionsTotal,
                ...progress,
              })
            : t('{done}/{totalParagraphs} 段{failed}', progress)
        }
        if (translationJob.status === 'cancelled') return t('已取消，已译部分留在缓存')
        if (translationJob.status === 'error') {
          return translationJob.error ?? t('完成，{count} 段失败', { count: translationJob.failed })
        }
        return t('已完成')
      })()
    : ''
  const translationJobPercent = translationJob
    ? (() => {
        if (translationJob.status === 'done') return 100
        const cap = translationJob.status === 'running' ? 99 : 100
        if (translationJob.scope === 'book' && translationJob.sectionsTotal > 0) {
          return Math.min(
            cap,
            Math.round(
              ((translationJob.sectionsDone +
                (translationJob.paragraphsTotal > 0
                  ? translationJob.paragraphsDone / translationJob.paragraphsTotal
                  : 0)) /
                translationJob.sectionsTotal) *
                100,
            ),
          )
        }
        return Math.min(
          cap,
          Math.round(
            (translationJob.paragraphsDone / Math.max(1, translationJob.paragraphsTotal)) * 100,
          ),
        )
      })()
    : 0
  const readerNotice = toast && (
    <div className="reader-toast" role="status" aria-live="polite">
      <span>{toast.message}</span>
      {toast.actionLabel && (
        <button className="reader-toast-action" onClick={runToastAction}>
          {toast.actionLabel}
        </button>
      )}
    </div>
  )

  const assistantButtonLabel = android
    ? t('问助手')
    : assistantState === 'closed'
      ? t('问助手')
      : t(assistantOpen ? '收起助手' : '展开助手')

  return (
    <div className="reader" style={paletteVars}>
      <header className={android ? 'reader-bar reader-bar-android' : 'reader-bar'}>
        <div className="reader-bar-left">
          <FeatureHint
            as="button"
            className="ghost-button"
            onClick={closeReader}
            message={t('返回书库（Esc）')}
          >
            <ChevronLeftIcon />
            {t('书库')}
          </FeatureHint>
          <div className="reader-title">
            <strong title={book.title}>{book.title}</strong>
            <span>{label || book.author || ' '}</span>
          </div>
          {nativeReaderTools && !android && status === 'ready' && (
            <FeatureHint
              as="button"
              type="button"
              className="icon-button"
              onClick={toggleDayNight}
              disabled={switchingSettingsScope}
              aria-label={t(typography.theme === 'dark' ? '切换到日间主题' : '切换到夜间主题')}
              message={t(typography.theme === 'dark' ? '切换到日间主题' : '切换到夜间主题')}
            >
              {typography.theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </FeatureHint>
          )}
        </div>
        <div className="reader-bar-right">
          {nativeReaderTools && !android && status === 'ready' && (
            <FeatureHint
              as="button"
              type="button"
              className="icon-button"
              aria-label={t('系统朗读')}
              aria-expanded={speechRequest !== null}
              message={t('系统朗读')}
              onClick={() => (speechRequest ? setSpeechRequest(null) : openSpeech())}
            >
              <Headphones size={18} />
            </FeatureHint>
          )}
          {!android && status === 'ready' && (
            <div className="reader-pager">
              <FeatureHint
                as="button"
                className="icon-button reader-pager-button"
                onClick={() => void turnPage(pageTurnForSide('left', rtlReading))}
                aria-label={t(rtlReading ? '下一页' : '上一页')}
                message={rtlReading ? t('下一页') : t('上一页（← / PageUp）')}
              >
                <ArrowLeftIcon />
              </FeatureHint>
              <FeatureHint
                as="button"
                className="icon-button reader-pager-button"
                onClick={() => void turnPage(pageTurnForSide('right', rtlReading))}
                aria-label={t(rtlReading ? '上一页' : '下一页')}
                message={rtlReading ? t('上一页') : t('下一页（→ / PageDown / 空格）')}
              >
                <ArrowRightIcon />
              </FeatureHint>
            </div>
          )}
          {!android &&
            status === 'ready' &&
            (format === 'md' || format === 'html' || format === 'docx') && (
              <FeatureHint
                as="button"
                className="ghost-button reader-convert-button"
                onClick={() => void handleConvertToEpub()}
                disabled={convertBusy}
                message={t('生成可切换字体与版式的 EPUB 版本')}
              >
                {convertBusy ? t('转换中…') : t('转成 EPUB')}
              </FeatureHint>
            )}
          {!android && isFoliateTextFormat(format) && status === 'ready' && (
            <FeatureHint
              as="button"
              className="icon-button"
              onClick={() => void changeMode(mode === 'scrolled' ? 'paginated' : 'scrolled')}
              disabled={switchingSettingsScope}
              aria-label={readingModeAction}
              message={readingModeAction}
            >
              {mode === 'scrolled' ? <PagesIcon /> : <ScrollIcon />}
            </FeatureHint>
          )}
          {(showProgress || (showPage && stablePage !== null)) && (
            <div className="reader-indicators">
              {showProgress && (
                <span className="reader-percent">
                  <bdi>{percentNumber.format(percent / 100)}</bdi>
                </span>
              )}
              {showPage && stablePage !== null && (
                <span
                  className="reader-stable-page"
                  title={
                    format === 'pdf'
                      ? undefined
                      : `${t('稳定页 {page}', { page: pageNumber.format(stablePage) })}\n${t('按正文累计字符计算，切换字号不影响')}`
                  }
                >
                  {t('第 {page} 页', { page: pageNumber.format(stablePage) })}
                </span>
              )}
            </div>
          )}
          {!android && (
            <FeatureHint
              as="button"
              ref={paletteButtonRef}
              className="icon-button reader-desktop-action"
              onClick={openPalette}
              aria-label={t('命令面板')}
              aria-haspopup="dialog"
              aria-expanded={paletteOpen}
              message={t('命令面板（⌘/Ctrl+K）')}
            >
              <CommandIcon />
            </FeatureHint>
          )}
          <FeatureHint
            as="button"
            ref={searchButtonRef}
            className="icon-button"
            onClick={toggleSearch}
            aria-label={t('书内搜索')}
            aria-expanded={searchOpen}
            aria-controls="search-panel"
            disabled={!caps.search}
            message={
              caps.search
                ? `${t('书内搜索')} \u2066(⌘/Ctrl+F)\u2069`
                : t('本书没有文字层，无法搜索')
            }
          >
            <SearchIcon />
          </FeatureHint>
          {!android && status === 'ready' && isFoliateTextFormat(format) && caps.search && (
            <span className="reader-translate-anchor">
              <FeatureHint
                as="button"
                className="icon-button"
                onClick={() => {
                  if (translateMenuOpen) setTranslateMenuOpen(false)
                  else {
                    void checkChapterTranslation().then((ready) => {
                      if (ready) setTranslateMenuOpen(true)
                    })
                  }
                }}
                aria-label={t('整章翻译')}
                aria-haspopup={bookIsTargetLanguage ? 'dialog' : 'menu'}
                aria-expanded={translateMenuOpen}
                disabled={translationJob?.status === 'running'}
                message={
                  bookIsTargetLanguage
                    ? t('原文已是目标语言，无需翻译；划词可查看含义')
                    : translationJob?.status === 'running'
                      ? t('正在翻译…')
                      : platform.fullBookTranslation
                        ? t('整章 / 全文翻译')
                        : t('整章翻译')
                }
              >
                <LanguagesIcon />
              </FeatureHint>
              {translateMenuOpen && (
                <div className="reader-translate-menu" role="menu" aria-label={t('翻译范围')}>
                  <button
                    type="button"
                    role="menuitem"
                    className="reader-translate-item"
                    onClick={() => {
                      setTranslateMenuOpen(false)
                      void runTranslationJob('section')
                    }}
                  >
                    {t('翻译本章')}
                  </button>
                  {platform.fullBookTranslation && (
                    <button
                      type="button"
                      role="menuitem"
                      className="reader-translate-item"
                      onClick={() => {
                        setTranslateMenuOpen(false)
                        setBookTranslateConfirm(true)
                      }}
                    >
                      {t('翻译全书…')}
                    </button>
                  )}
                </div>
              )}
            </span>
          )}
          {!android && (
            <FeatureHint
              as="button"
              ref={notesButtonRef}
              className="icon-button"
              onClick={toggleNotes}
              aria-label={t('笔记')}
              aria-expanded={notesOpen}
              aria-controls="notes-panel"
              message={t('笔记')}
            >
              <NotesIcon />
            </FeatureHint>
          )}
          {android && status === 'ready' && (
            <FeatureHint
              as="button"
              type="button"
              className="icon-button reader-external-ask"
              aria-label={t('问外部 AI')}
              message={t('问外部 AI')}
              onClick={() => setReaderTool({ mode: 'ask', quote: '' })}
            >
              <span aria-hidden="true">AI</span>
              <ExternalLink size={12} aria-hidden="true" />
            </FeatureHint>
          )}
          {assistantAvailable && caps.assistantBookScope && (
            <FeatureHint
              as="button"
              ref={assistantButtonRef}
              className="icon-button"
              onClick={assistantOpen ? closeAssistant : () => openAssistant(null)}
              aria-label={assistantButtonLabel}
              aria-expanded={assistantOpen}
              aria-controls={assistantState === 'closed' ? undefined : 'assistant-panel'}
              message={assistantButtonLabel}
            >
              <AssistantIcon />
            </FeatureHint>
          )}
          {!android && (
            <FeatureHint
              as="button"
              message={t('打开本书的知识页、概念卡和图谱。')}
              className="icon-button reader-desktop-action"
              onClick={() => openPanel('knowledge')}
              aria-label={t('知识库')}
              aria-expanded={knowledgeOpen}
              aria-controls="knowledge-panel"
              aria-describedby={!caps.knowledge ? knowledgeUnavailableId : undefined}
              disabled={!caps.knowledge}
            >
              <KnowledgeIcon />
            </FeatureHint>
          )}
          {!android && !caps.knowledge && (
            <small
              id={knowledgeUnavailableId}
              className="reader-desktop-action reader-knowledge-reason"
            >
              {t('本书没有足够的正文，无法编译知识库')}
            </small>
          )}
          <FeatureHint
            as="button"
            ref={settingsButtonRef}
            className="icon-button"
            onClick={toggleSettings}
            aria-label={t('阅读设置')}
            aria-expanded={settingsOpen}
            message={t('阅读设置')}
          >
            <SettingsIcon />
          </FeatureHint>
          {!android && (
            <FeatureHint
              as="button"
              className="icon-button reader-desktop-action"
              onClick={() => setShortcutsOpen(true)}
              aria-label={t('键盘快捷键')}
              message={t('键盘快捷键（?）')}
            >
              <KeyboardIcon />
            </FeatureHint>
          )}
          {!android && (
            <FeatureHint
              as="button"
              type="button"
              className="icon-button"
              disabled={!location?.cfi || bookmarksOpen}
              onClick={() => void addCurrentBookmark()}
              aria-label={t('快速添加书签')}
              message={t('快速添加书签')}
            >
              <BookmarkPlusIcon />
            </FeatureHint>
          )}
          {!android && (
            <FeatureHint
              as="button"
              ref={bookmarkButtonRef}
              className="icon-button reader-bookmark-button"
              onClick={toggleBookmarks}
              aria-label={t('书签')}
              aria-expanded={bookmarksOpen}
              aria-controls="bookmarks-panel"
              message={t('书签')}
            >
              <BookmarkIcon />
            </FeatureHint>
          )}
          <FeatureHint
            as="button"
            className="icon-button"
            onClick={() => {
              setBookmarksOpen(false)
              setSettingsOpen(false)
              setSearchOpen(false)
              setNotesOpen(false)
              setSelection(null)
              setLookup(null)
              setTocOpen((value) => !value)
            }}
            aria-label={t('目录')}
            aria-expanded={tocOpen}
            message={t('目录')}
          >
            <ListIcon />
          </FeatureHint>
          {android && <HeaderMenu label={t('更多操作')} items={androidReaderActions} />}
        </div>
        {showProgress && (
          <div className="reader-progress" aria-hidden="true">
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
      </header>

      <main
        className={
          assistantOpen && assistantDocked
            ? 'reader-stage reader-stage--with-assistant'
            : 'reader-stage'
        }
      >
        <div
          ref={hostRef}
          className="reader-host"
          style={
            desktopBrightness == null ? undefined : { filter: `brightness(${desktopBrightness})` }
          }
        />
        {isAndroidShell() &&
          readingWindow?.value.swipeBrightness &&
          status === 'ready' &&
          !selection &&
          !settingsOpen &&
          !settingsDialogOpen &&
          !readerTool &&
          !bookmarksOpen &&
          !searchOpen &&
          !notesOpen &&
          !tocOpen &&
          !speechRequest && <AndroidBrightnessGesture active={brightnessActive} />}

        {status === 'ready' && (
          <>
            <button
              className="reader-turn prev"
              aria-label={t(rtlReading ? '下一页' : '上一页')}
              onClick={() => void turnPage(pageTurnForSide('left', rtlReading))}
            />
            <button
              className="reader-turn next"
              aria-label={t(rtlReading ? '上一页' : '下一页')}
              onClick={() => void turnPage(pageTurnForSide('right', rtlReading))}
            />
          </>
        )}

        {status === 'ready' &&
          format === 'pdf' &&
          origin !== 'image-book' &&
          textAvailability === 'none' &&
          pdfScanned &&
          !pdfScanDismissed && (
            <div className="reader-scan-banner" role="status">
              <span>{t('本书没有文字层，搜索与划词不可用')}</span>
              <button
                className="reader-scan-close"
                aria-label={t('关闭扫描件提示')}
                title={t('关闭提示')}
                onClick={() => {
                  scanDismissedRef.current = true
                  setPdfScanDismissed(true)
                }}
              >
                <CloseIcon />
              </button>
            </div>
          )}

        {status === 'ready' && unlocatedPassage && (
          <div className="reader-scan-banner reader-saved-passage" role="status">
            <div>
              <strong>{t('无法定位收藏词句')}</strong>
              <p dir="auto">{unlocatedPassage}</p>
            </div>
            <button
              className="icon-button"
              type="button"
              aria-label={t('关闭')}
              onClick={() => setUnlocatedPassage(null)}
            >
              <CloseIcon />
            </button>
          </div>
        )}
        {status === 'ready' && selection && !readerTool && (
          <AnnotationToolbar
            selection={selection}
            busy={annotationBusy}
            learningFeedback={
              selectionLearning?.selection === selection ? selectionLearning.feedback : undefined
            }
            onDismissLearningFeedback={() => setSelectionLearning(null)}
            copyable={selection.selectionKind !== 'region'}
            excerptable={selection.selectionKind !== 'region'}
            separateFromSystemSelection={android && selection.selectionKind !== 'region'}
            onCreate={createFromSelection}
            onCopy={copySelection}
            onReadAloud={
              nativeReaderTools && selection.selectionKind !== 'region' && selection.quote.trim()
                ? () => openSpeech(selection)
                : undefined
            }
            onSavePassage={
              selection.selectionKind !== 'region' && selection.quote.trim()
                ? () => void savePassage(selection)
                : undefined
            }
            onSearchWeb={
              (isAndroidShell() || isDesktopShell()) &&
              selection.selectionKind !== 'region' &&
              selection.quote.trim()
                ? () => setReaderTool({ mode: 'search', quote: selection.quote })
                : undefined
            }
            onAskExternal={
              nativeReaderTools && selection.selectionKind !== 'region' && selection.quote.trim()
                ? () => setReaderTool({ mode: 'ask', quote: selection.quote })
                : undefined
            }
            onLookupExternal={
              nativeReaderTools &&
              selection.selectionKind !== 'region' &&
              isLookupText(selection.quote)
                ? () => setReaderTool({ mode: 'lookup', quote: selection.quote })
                : undefined
            }
            actions={selectionActions({
              quote: selection.quote,
              bookId: book.id,
              cfi: selection.cfi,
              selectionKind: selection.selectionKind,
              online,
              assistantAvailable,
              lookup: (term) => openLookup(term, selection.rect, undefined, selection),
              ask: (text) =>
                openAssistant({
                  prompt: t('解释这段原文，并说明它在本书论证中的作用：\n「{text}」', {
                    text,
                  }),
                  quote: text,
                  cfi: selection.cfi,
                  scope: 'paragraph',
                }),
              translate: () => openTranslation(selection),
              summarize:
                assistantAvailable &&
                isDesktopShell() &&
                platformProfile().aiTasks.includes('summary')
                  ? (quote, cfi) =>
                      openAssistant({
                        prompt: t('总结这段原文的知识点，并附上出处。'),
                        quote,
                        cfi: cfi ?? undefined,
                        scope: 'paragraph',
                        task: 'summary',
                      })
                  : undefined,
              translateMode: resolveTranslationMode({
                text: blockSource(selection),
                bookLanguage: book.language,
                targetLang: translationTarget,
              }),
              quiz: platform.learning
                ? (text, cfi) => runSelectionPractice(startSelectionQuiz, text, cfi)
                : undefined,
              explain: platform.learning
                ? (text, cfi) => runSelectionPractice(startSelectionExplain, text, cfi)
                : undefined,
              remember: isDesktopShell() ? startSelectionRemember : undefined,
            })}
            onClose={() => setSelection(null)}
          />
        )}

        {readerTool && (
          <ReaderToolsDialog
            mode={readerTool.mode}
            quote={readerTool.quote}
            bookLanguage={book.language}
            beforeLeave={flush}
            onClose={() => setReaderTool(null)}
          />
        )}

        {status === 'ready' && speechRequest && openedRef.current && (
          <ReaderSpeechPanel
            key={speechRequest.id}
            opened={openedRef.current}
            format={format}
            bookLanguage={book.language}
            selection={speechRequest.selection}
            available={textAvailability !== 'none'}
            onClose={() => setSpeechRequest(null)}
          />
        )}

        {status === 'ready' && translation && (
          <TranslationPopover
            quote={translation.selection.quote}
            rect={translation.selection.rect}
            mode={translation.mode}
            loading={translation.loading}
            streamingText={translation.streamingText}
            targetLang={translation.engine?.targetLang ?? null}
            error={translation.error}
            errorCode={translation.errorCode}
            result={translation.result}
            engineLabel={
              translation.engine
                ? engineLabel(translation.engine)
                : translation.loading
                  ? t('正在选择引擎')
                  : t('未选择引擎')
            }
            inline={translation.inline}
            canInline={
              translation.mode === 'translate' &&
              format !== 'pdf' &&
              docsRef.current.has(translation.selection.section) &&
              translation.result !== null
            }
            source={translation.source}
            approval={translation.approval}
            onSourceChange={(source) =>
              openTranslation(translation.selection, { source: source ?? null })
            }
            onApprove={() =>
              openTranslation(translation.selection, {
                source: translation.source,
                approval: translation.approval?.snapshot,
              })
            }
            onRetry={() => openTranslation(translation.selection, { source: translation.source })}
            onToggleInline={toggleTranslationInline}
            onManage={openAiSettings}
            onClose={closeTranslation}
          />
        )}

        {status === 'ready' && lookup && (
          <LookupPopover
            term={lookup.term}
            rect={lookup.rect}
            response={lookup.response}
            loading={lookup.loading}
            error={lookup.error}
            history={lookupHistory}
            sources={lookupSources}
            activeSourceId={lookup.providerId ?? ''}
            currentBookId={book.id}
            onSelectSource={(id) =>
              openLookup(lookup.term, lookup.rect, id || undefined, lookupSelectionRef.current)
            }
            onRetry={() =>
              openLookup(
                lookup.term,
                lookup.rect,
                lookup.providerId ?? undefined,
                lookupSelectionRef.current,
              )
            }
            onSavePassage={
              lookupSelectionRef.current
                ? () => {
                    const source = lookupSelectionRef.current
                    if (source) void savePassage(source)
                  }
                : undefined
            }
            onPick={(term) => openLookup(term, lookup.rect)}
            onManage={() => {
              setLookup(null)
              setDictionaryOpen(true)
            }}
            onOpenKnowledge={openKnowledgeEntry}
            onAskAssistant={
              assistantAvailable
                ? (term) =>
                    openAssistant({
                      prompt: t('请解释「{term}」在这个语境下的含义。', { term }),
                      quote: term,
                      scope: 'book',
                    })
                : undefined
            }
            onLookupDictionary={() => {
              if (listLookupProviders().some((item) => item.id === BUILTIN_PROVIDER_ID)) {
                openLookup(
                  lookup.term,
                  lookup.rect,
                  BUILTIN_PROVIDER_ID,
                  lookupSelectionRef.current,
                )
                return
              }
              setLookup(null)
              setDictionaryOpen(true)
            }}
            onClose={() => setLookup(null)}
          />
        )}

        {dictionaryOpen && <DictionaryPanel onClose={() => setDictionaryOpen(false)} />}

        {paletteOpen && (
          <CommandPalette
            commands={commandPaletteItems({
              ready: status === 'ready',
              hasToc: toc.length > 0,
              assistantAvailable: assistantAvailable && caps.assistantBookScope,
              learningAvailable: caps.quiz,
              learningPageAvailable: platform.learning,
              searchAvailable: caps.search,
              knowledgeAvailable: caps.knowledge,
              openPanel,
              turnPage: (direction) => {
                void turnPage(direction)
              },
              closeBook: closeReader,
              openLearning: () => void leaveAfterProgressFlush(onOpenLearning),
              practice: (kind) => startAssistantPractice(kind === 'feynman' ? 'explain' : kind),
            })}
            onClose={closePalette}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsDialog context="reader" onClose={() => setShortcutsOpen(false)} />
        )}

        {status === 'ready' && format === 'pdf' && openedRef.current && (
          <PdfToolbar
            view={openedRef.current.view}
            page={pdfPage}
            total={pdfTotal}
            onGoToPage={(page) => void goToPdfPage(page)}
            onError={(message) => showToast(message)}
            regionSelecting={pdfSelecting}
            onToggleRegion={toggleRegionSelecting}
            onPageNote={() => void createPageNote()}
          />
        )}

        {status === 'ready' && searchOpen && openedRef.current && (
          <SearchPanel
            view={openedRef.current.view}
            format={format}
            textAvailability={textAvailability}
            onClose={closeSearch}
          />
        )}

        {status === 'ready' && notesOpen && (
          <NotesPanel
            annotations={annotations}
            loadState={annotationsLoadState}
            onRetry={retryAnnotations}
            transferBusy={transferBusy}
            onGoTo={goToAnnotation}
            onChange={(id, patch) => {
              void changeAnnotation(id, patch)
            }}
            onDelete={removeAnnotation}
            onExport={exportBookAnnotations}
            onImport={importBookAnnotations}
            onImportExternal={importExternalBookAnnotations}
            onClose={closeNotes}
          />
        )}

        {externalReport && (
          <ExternalImportDialog
            report={externalReport}
            onResolve={resolveExternal}
            onClose={() => setExternalReport(null)}
          />
        )}

        {exportTargetId ? (
          <ExportDialog
            bookId={book.id}
            title={book.title || t('标注')}
            initialTargetId={exportTargetId}
            onClose={() => setExportTargetId(null)}
          />
        ) : null}

        {mapPrompt !== 'hidden' && !chapterCheckUi && !quizRun && !workbench && (
          <section className="chapter-check" aria-label={t('读后理解地图')}>
            <h3>{t('这本书读完了')}</h3>
            <p>
              {online
                ? t('把已掌握、有漏洞和待复习的概念整理成一份理解地图，保存到 output/reports。')
                : t('离线状态下不能生成理解地图；联网后回来再点。')}
            </p>
            <div className="chapter-check-actions">
              <button
                type="button"
                className="quiz-secondary"
                disabled={mapPrompt === 'busy'}
                onClick={() => setMapPrompt('hidden')}
              >
                {t('稍后')}
              </button>
              <button
                type="button"
                className="quiz-primary"
                disabled={mapPrompt === 'busy' || !online}
                title={online ? undefined : t('离线状态下不能生成理解地图')}
                onClick={makeFinishedMap}
              >
                {mapPrompt === 'busy'
                  ? t('生成中…')
                  : online
                    ? t('生成理解地图')
                    : t('离线不可生成')}
              </button>
            </div>
          </section>
        )}

        {quizRun && (
          <div className="quiz-layer">
            <QuizPanel
              key={quizRun.attemptId}
              session={quizRun.session}
              reused={quizRun.reused}
              onGoToSource={openQuizSource}
              onFinish={() => finishChapterCheck(quizRun.attemptId)}
              onClose={() => {
                setQuizRun(null)
                // 中途关掉检验：收起章末提示，避免留下看不见的中间态挡住书末的理解地图提示。
                setChapterCheckUi((current) => (current?.status === 'collapsed' ? null : current))
              }}
            />
          </div>
        )}

        {workbench && (
          <LearningWorkbench
            bookId={book.id}
            bookTitle={book.title}
            concept={workbench.concept}
            initialMode={workbench.mode}
            onClose={() => setWorkbench(null)}
          />
        )}

        {assistantState !== 'closed' && (
          <AssistantPanel
            bookId={book.id}
            bookTitle={book.title}
            scope={assistantDraft?.scope ?? 'book'}
            bound={assistantBound}
            cfi={assistantDraft?.cfi ?? location?.cfi ?? undefined}
            draft={assistantDraft}
            docked={assistantDocked}
            collapsed={!assistantOpen}
            onGoTo={(cfi, quote) => {
              void (async () => {
                if (await jumpToCfi(cfi)) return
                const view = openedRef.current?.view
                if (quote && view && (await relocateByQuote(view, format, quote))) {
                  showToast(t('原文位置已变化，已按原文重新定位'))
                  return
                }
                showToast(t('原文位置可能已变化，无法定位'))
              })()
            }}
            onOpenWiki={(_bookId, path) => {
              if (!assistantDocked) hideAssistant()
              setKnowledgeInitialPath(path)
              setKnowledgeOpen(true)
            }}
            resolveStablePage={resolveStablePage}
            onPractice={startAssistantPractice}
            onOpenSettings={openAiSettings}
            onClose={closeAssistant}
          />
        )}

        {knowledgeOpen && (
          <KnowledgePanel
            bookId={book.id}
            bookTitle={book.title}
            initialPath={knowledgeInitialPath ?? undefined}
            focusSection={knowledgeFocus ?? undefined}
            currentChapterIndex={readingSectionRef.current?.index}
            onPracticeChapter={platform.learning ? onPracticeChapter : undefined}
            onGoTo={(cfi) => {
              void jumpToCfi(cfi).then((ok) => {
                if (!ok) showToast(t('原文位置可能已变化，无法定位'))
              })
            }}
            onGoToChapter={(index) => {
              void (async () => {
                const view = openedRef.current?.view
                if (!view) {
                  showToast(t('阅读器尚未就绪'))
                  return
                }
                const sections = isFoliateTextFormat(format)
                  ? (view as { book?: { sections?: unknown[] } }).book?.sections
                  : undefined
                if (sections && (index < 0 || index >= sections.length)) {
                  showToast(t('无法跳转到该章节'))
                  return
                }
                const target = await (view.goTo(index) as Promise<unknown>)
                if (isFoliateTextFormat(format) && !target) {
                  showToast(t('无法跳转到该章节'))
                }
              })()
            }}
            onAsk={assistantAvailable ? openAssistant : undefined}
            onClose={() => {
              setKnowledgeOpen(false)
              setKnowledgeInitialPath(null)
              setKnowledgeFocus(null)
            }}
          />
        )}

        {editorAnnotation && (
          <AnnotationEditor
            key={editorAnnotation.id}
            annotation={editorAnnotation}
            busy={annotationBusy}
            onSave={(patch) => changeAnnotation(editorAnnotation.id, patch)}
            onDelete={async (annotation) => {
              setEditorAnnotation(null)
              await removeAnnotation(annotation)
            }}
            onClose={() => {
              setEditorAnnotation((current) =>
                current?.id === editorAnnotation.id ? null : current,
              )
            }}
          />
        )}

        {status === 'loading' && (
          <div className="reader-overlay">
            <div className="spinner" />
            <p>{t(stage)}</p>
          </div>
        )}

        {status === 'error' && (
          <div className="reader-overlay">
            <h2>{t('这本书打开失败了')}</h2>
            <p>{error}</p>
            <button className="primary-button" onClick={closeReader}>
              {t('返回书库')}
            </button>
          </div>
        )}

        {bookmarksOpen && (
          <BookmarksPanel
            bookId={book.id}
            location={location}
            onGoTo={goToBookmark}
            onClose={closeBookmarks}
          />
        )}

        {settingsOpen && (
          <ReadingSettingsPanel
            settings={typography}
            mode={mode}
            scope={settingsScope}
            switchingScope={switchingSettingsScope}
            format={format}
            typographyAvailable={caps.typography}
            textFlowOptions={flowOptions}
            textFlowId={panelTextFlowId}
            txt={readerSettings?.txt ?? TXT_IMPORT_DEFAULT}
            notice={readerNotice}
            displayControls={
              readingWindow && (
                <section className="reading-settings-section">
                  <h3>{t('屏幕')}</h3>
                  <label className="reading-settings-select reading-settings-page-indicators">
                    <span>{t('阅读标识')}</span>
                    <select
                      value={pageIndicators}
                      onChange={(event) => changePageIndicators(event.target.value)}
                    >
                      {PAGE_INDICATORS.map(({ id, label }) => (
                        <option key={id} value={id}>
                          {t(label)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {isAndroidShell() && (
                    <button type="button" className="ghost-button" onClick={toggleBookmarks}>
                      {t('查看书签')}
                    </button>
                  )}
                  <label className="reading-settings-select">
                    <span>{t('全屏阅读')}</span>
                    <input
                      type="checkbox"
                      checked={readingWindow.value.immersive}
                      onChange={(event) =>
                        readingWindow.update({
                          ...readingWindow.value,
                          immersive: event.target.checked,
                        })
                      }
                    />
                  </label>
                  <label className="reading-settings-select">
                    <span>{t('亮度跟随系统')}</span>
                    <input
                      type="checkbox"
                      checked={readingWindow.value.brightness === null}
                      onChange={(event) =>
                        readingWindow.update({
                          ...readingWindow.value,
                          brightness: event.target.checked ? null : 0.5,
                        })
                      }
                    />
                  </label>
                  {isDesktopShell() && <p>{t('桌面亮度只调整阅读页面。')}</p>}
                  {isAndroidShell() && (
                    <>
                      <label className="reading-settings-select">
                        <span>{t('滑动调整亮度')}</span>
                        <input
                          type="checkbox"
                          checked={readingWindow.value.swipeBrightness === true}
                          onChange={(event) =>
                            readingWindow.update({
                              ...readingWindow.value,
                              swipeBrightness: event.target.checked,
                            })
                          }
                        />
                      </label>
                      {readingWindow.value.swipeBrightness && (
                        <p>{t('在阅读区起始侧边缘上下滑动。')}</p>
                      )}
                    </>
                  )}
                  {readingWindow.value.brightness !== null && (
                    <label className="reading-settings-select">
                      <span>{t('阅读亮度')}</span>
                      <input
                        type="range"
                        min={0.05}
                        max={1}
                        step={0.05}
                        value={readingWindow.value.brightness}
                        onChange={(event) =>
                          readingWindow.update({
                            ...readingWindow.value,
                            brightness: Number(event.target.value),
                          })
                        }
                      />
                    </label>
                  )}
                </section>
              )
            }
            onChange={changeTypography}
            onModeChange={(next) => void changeMode(next)}
            onTextFlowChange={(id) => void changeTextFlow(id)}
            onTxtChange={(next) => void changeTxtImport(next)}
            onScopeChange={(next) => void changeScope(next)}
            onShowShortcuts={() => {
              closeSettings()
              setShortcutsOpen(true)
            }}
            onClose={closeSettings}
          />
        )}

        {tocOpen && (
          <div className="toc-layer">
            <button
              className="toc-backdrop"
              aria-label={t('关闭目录')}
              onClick={() => setTocOpen(false)}
            />
            <aside className="toc-panel" aria-label={t('目录')}>
              <div className="toc-head">
                <h2>{t('目录')}</h2>
                <button
                  type="button"
                  className="toc-assistant"
                  onClick={() => {
                    const chapter =
                      readingSectionRef.current?.chapter ?? location?.chapter ?? t('当前章节')
                    setTocOpen(false)
                    openAssistant({
                      prompt: t('总结「{chapter}」的要点，并列出这一章的关键概念。', {
                        chapter,
                      }),
                      cfi: location?.cfi ?? undefined,
                      scope: 'chapter',
                    })
                  }}
                >
                  <AssistantIcon width={15} height={15} />
                  <span>{t('问这一章')}</span>
                </button>
                <button
                  className="icon-button"
                  onClick={() => setTocOpen(false)}
                  aria-label={t('关闭目录')}
                >
                  <CloseIcon />
                </button>
              </div>
              {toc.length > 0 ? (
                <div className="toc-scroll">
                  <TocList
                    items={toc}
                    depth={0}
                    path=""
                    collapsed={tocCollapsed}
                    onToggle={toggleTocGroup}
                    onGo={(href) => void goTo(href)}
                  />
                </div>
              ) : (
                <p className="toc-empty">{t('这本书没有可用的目录。')}</p>
              )}
            </aside>
          </div>
        )}
      </main>

      {chapterCheckUi && !quizRun && chapterCheckUi.status === 'offer' && (
        <ChapterCheckCard
          chapterTitle={chapterCheckUi.label}
          busy={chapterCheckUi.busy}
          error={chapterCheckUi.error}
          onStart={startChapterCheck}
          onLater={() => {
            chapterCheckDismissedRef.current.add(chapterCheckUi.chapterId)
            if (chapterCheckTimerRef.current !== null) {
              window.clearTimeout(chapterCheckTimerRef.current)
              chapterCheckTimerRef.current = null
            }
            setChapterCheckUi(null)
            void saveChapterCheck({
              bookId: book.id,
              chapterId: chapterCheckUi.chapterId,
              status: 'skipped',
            }).catch(() => undefined)
          }}
          onDisable={disableChapterCheckPrompt}
        />
      )}

      <div
        ref={footnoteHostRef}
        className={`footnote-host${footnote ? ' is-open' : ''}`}
        aria-hidden={!footnote}
      />

      {footnote && <FootnotePopover view={footnote.view} onClose={() => setFootnote(null)} />}

      {imageView && (
        <ImageViewer src={imageView.src} alt={imageView.alt} onClose={() => setImageView(null)} />
      )}

      {translationJob && (
        <div
          className={`reader-translation-banner is-${translationJob.status}`}
          role="status"
          aria-live="polite"
        >
          <div className="reader-translation-copy">
            <strong>{translationJobTitle}</strong>
            <span>{translationJobDetail}</span>
          </div>
          {translationJob.status === 'running' ? (
            <button
              type="button"
              className="ghost-button reader-translation-cancel"
              onClick={cancelTranslationJob}
            >
              {t('取消')}
            </button>
          ) : (
            <button
              type="button"
              className="icon-button"
              aria-label={t('关闭翻译进度')}
              onClick={() => setTranslationJob(null)}
            >
              <CloseIcon width={16} height={16} />
            </button>
          )}
          <div className="reader-translation-progress" aria-hidden="true">
            <span style={{ width: `${translationJobPercent}%` }} />
          </div>
        </div>
      )}

      {!settingsOpen && readerNotice}

      <ConfirmDialog
        open={leaveWithUnsavedProgress !== null}
        title={t('保存阅读进度失败')}
        description={t('离开后可能丢失最新的阅读位置。')}
        confirmLabel={t('继续')}
        cancelLabel={t('继续阅读')}
        onCancel={() => setLeaveWithUnsavedProgress(null)}
        onConfirm={() => {
          setLeaveWithUnsavedProgress(null)
          leaveWithUnsavedProgress?.()
        }}
      />

      <ConfirmDialog
        open={chapterTranslationSetup !== null}
        title={t('整章翻译')}
        description={chapterTranslationSetup?.message}
        confirmLabel={t(
          chapterTranslationSetup?.section === 'settings.language' ? '语言与翻译' : 'AI 与模型',
        )}
        onCancel={() => setChapterTranslationSetup(null)}
        onConfirm={() => {
          if (!chapterTranslationSetup) return
          setChapterTranslationSetup(null)
          setSettingsInitialSection(chapterTranslationSetup.section)
          setSettingsDialogOpen(true)
        }}
      />

      <ConfirmDialog
        open={bookTranslateConfirm}
        title={t('翻译全书')}
        description={t(
          '将使用「AI 服务」中配置的模型逐章翻译整本书，译文缓存到本机，可随时取消。章节较多时会产生较多模型调用。',
        )}
        confirmLabel={t('开始翻译')}
        onCancel={() => setBookTranslateConfirm(false)}
        onConfirm={() => {
          setBookTranslateConfirm(false)
          void runTranslationJob('book')
        }}
      />

      {settingsDialogOpen && (
        <SettingsPage
          bookId={settingsInitialSection === 'settings.ai' ? null : book.id}
          bookTitle={book.title}
          initialSection={settingsInitialSection}
          onClose={() => {
            setSettingsInitialSection(undefined)
            setSettingsDialogOpen(false)
          }}
        />
      )}
    </div>
  )
}

export type { ReaderOpenTarget } from './reader/contracts.ts'
