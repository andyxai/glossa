import { FeatureHint, FeatureHintInfo, FeatureHintLine } from './FeatureHint'
import {
  type KnowledgeAskDraft,
  TABS,
  type Tab,
  messageOf,
  gateText,
  extractProgressOf,
  reviewOf,
  discardedReasonsOf,
  latestCards,
  STATUS_LABELS,
  STAGE_LABELS,
  DEPTH_LABELS,
  DISCARD_REASON_LABELS,
  ENTITY_TYPE_LABELS,
  formatVersionTime,
  INCREMENTAL_MODE_LABELS,
  formatVersionSize,
  groupCrossCards,
  entityIdForWiki,
} from './knowledge/presentation.ts'
import { useI18n, uiListSeparator } from '../lib/i18n'
import { platformCapabilities } from '../lib/capabilities'
import {
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  type Chapter,
  type WikiPage,
  type ConceptCard,
  type Annotation,
  type EntitySummary,
  type MergedEntitySummary,
  type CrossBookConceptCard,
  type CompileJob,
  type WikiVersion,
} from '../lib/types'
import { type CompileDepth, loadCompileDepth, saveCompileDepth } from '../services/ai/settings.ts'
import {
  type CompilePreflight,
  type CompileResult,
  preflightCompile,
  runCompile,
  resumeCompile,
  cancelCompile,
} from '../services/compile/jobs.ts'
import {
  type IncrementalCheck,
  previewIncrementalCompile,
  type IncrementalCompileResult,
  type WikiConflict,
  type WikiConflictDetail,
  listWikiConflicts,
  collectIncrementalChanges,
  runIncrementalCompile,
  readWikiConflict,
  adoptWikiConflict,
  dismissWikiConflict,
  saveWikiMerge,
} from '../services/compile/incremental.ts'
import {
  renderWikiMarkdown,
  stripWikiFrontMatter,
  resolveWikiHref,
} from '../lib/knowledge-markdown'
import {
  type ChapterRecord,
  listChapterRecords,
  listCompileJobs,
  listWikiPages,
  listConceptCards,
  listEntities,
  listMergedEntities,
  listCrossBookConceptCards,
  listAnnotations,
  readWikiFile,
  listChapters,
  listWikiVersions,
  restoreWikiVersion,
  undoEntityMerge,
  revealDataFolder,
} from '../lib/api'
import { useFocusTrap } from '../lib/use-focus-trap'
import { buildKnowledgeGraph } from '../services/knowledge/graph.ts'
import type { ConceptAidCache } from '../services/knowledge/concept-aid.ts'
import { chapterConceptCards, chapterForWiki } from '../services/knowledge/chapter-wiki.ts'
import { currentFormattingLocale } from '../lib/language'
import { ConfirmDialog } from './ConfirmDialog'
import { ConceptGraph } from './learning/ConceptGraph'
import { AssistantIcon, CloseIcon } from './icons'
import { PanelHeader } from './ui'
import { tabNavigationIndex } from './ui/dialog.ts'
import './knowledge.css'
import { type Graph, GraphView } from './knowledge/GraphView.tsx'
import { ConceptLearningStatus, useConceptLearningStatus } from './knowledge/ConceptLearningStatus'
import { ChapterWikiPractice } from './knowledge/ChapterWikiPractice'
import { ConceptAid } from './knowledge/ConceptAid'

interface Props {
  bookId: string
  bookTitle: string
  initialPath?: string
  /** 从书库卡片「编译」进入时直接定位到编译卡。 */
  focusSection?: 'compile'
  currentChapterIndex?: number
  onGoTo(cfi: string): void
  onGoToChapter?(index: number): void
  onPracticeChapter?(chapterId: string): Promise<'started' | 'no-source'>
  onAsk?(draft: KnowledgeAskDraft): void
  onClose(): void
}

type CompileScope = 'all' | 'annotated'

interface CompilePreview {
  bookId: string
  scope: CompileScope
  depth: CompileDepth
  chapterIds?: string[]
  result: CompilePreflight
}

interface GraphRequest {
  bookId: string
  version: number
}

type GraphResult = GraphRequest & ({ graph: Graph } | { error: string })

const isRunningJob = (job: CompileJob) => job.status === 'running' || job.status === 'queued'

export const KnowledgePanel = (props: Props) => <BookKnowledgePanel key={props.bookId} {...props} />

const BookKnowledgePanel = ({
  bookId,
  bookTitle,
  initialPath,
  focusSection,
  currentChapterIndex,
  onGoTo,
  onGoToChapter,
  onPracticeChapter,
  onAsk,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const caps = platformCapabilities()
  const chapterPracticeAvailable = caps.learning && Boolean(onPracticeChapter)
  const tabs = TABS.filter((item) => item.id !== 'graph' || caps.conceptGraph)
  const [tab, setTab] = useState<Tab>('overview')
  const [graphMode, setGraphMode] = useState<'structure' | 'concept'>('structure')
  const [pages, setPages] = useState<WikiPage[]>([])
  const [cards, setCards] = useState<ConceptCard[]>([])
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [chapterRecords, setChapterRecords] = useState<ChapterRecord[]>([])
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [entities, setEntities] = useState<EntitySummary[]>([])
  const knownEntityIds = useMemo(() => new Set(entities.map((entity) => entity.id)), [entities])
  const conceptLearning = useConceptLearningStatus(caps.learning, bookId, knownEntityIds)
  const [merged, setMerged] = useState<MergedEntitySummary[]>([])
  const [crossCards, setCrossCards] = useState<CrossBookConceptCard[]>([])
  const [mergeBusy, setMergeBusy] = useState(false)
  const [pendingMerge, setPendingMerge] = useState<MergedEntitySummary | null>(null)
  const [jobs, setJobs] = useState<CompileJob[]>([])
  const [graphResult, setGraphResult] = useState<GraphResult | null>(null)
  const [graphVersion, setGraphVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshErrors, setRefreshErrors] = useState<{ section: string; message: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [depth, setDepth] = useState<CompileDepth>('standard')
  const [scope, setScope] = useState<CompileScope>('all')
  const [preflight, setPreflight] = useState<CompilePreview | null>(null)
  const [preflightBusy, setPreflightBusy] = useState(false)
  const [compileRequested, setCompileRequested] = useState(false)
  const [compiling, setCompiling] = useState(false)
  const [outcome, setOutcome] = useState<CompileResult | null>(null)
  const [incrementalCheck, setIncrementalCheck] = useState<IncrementalCheck | null>(null)
  const [incrementalPlan, setIncrementalPlan] = useState<Awaited<
    ReturnType<typeof previewIncrementalCompile>
  > | null>(null)
  const [incrementalOutcome, setIncrementalOutcome] = useState<IncrementalCompileResult | null>(
    null,
  )
  const [incrementalChecking, setIncrementalChecking] = useState(false)
  const [incrementalCompiling, setIncrementalCompiling] = useState(false)
  const incrementalBusy = incrementalChecking || incrementalCompiling
  const [selectedPage, setSelectedPage] = useState<{
    path: string
    content: string
  } | null>(null)
  const [pageBusy, setPageBusy] = useState(false)
  const [versions, setVersions] = useState<WikiVersion[] | null>(null)
  const [versionBusy, setVersionBusy] = useState(false)
  const [pendingVersion, setPendingVersion] = useState<WikiVersion | null>(null)
  const [conflicts, setConflicts] = useState<WikiConflict[]>([])
  const [conflictDetail, setConflictDetail] = useState<WikiConflictDetail | null>(null)
  const [mergeDraft, setMergeDraft] = useState('')
  const [conflictBusy, setConflictBusy] = useState(false)
  const [pendingAdopt, setPendingAdopt] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const refreshRequestRef = useRef(0)
  const jobsRequestRef = useRef(0)
  const hadRunningJobRef = useRef(false)
  const graphRequestRef = useRef<GraphRequest | null>(null)
  const preflightRequestRef = useRef(0)
  const depthChangedRef = useRef(false)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const compileRef = useRef<HTMLElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const aidCache = useRef<ConceptAidCache>(new Map())
  const markdownHtml = useMemo(
    () => (selectedPage ? renderWikiMarkdown(stripWikiFrontMatter(selectedPage.content)) : ''),
    [selectedPage],
  )

  const invalidateGraph = useCallback(() => {
    setGraphVersion((version) => version + 1)
  }, [])

  const refreshJobs = useCallback(async () => {
    const request = ++jobsRequestRef.current
    const next = await listCompileJobs(bookId)
    if (request !== jobsRequestRef.current) return false
    const running = next.some(isRunningJob)
    const finished = hadRunningJobRef.current && !running
    hadRunningJobRef.current = running
    setJobs(next)
    return finished
  }, [bookId])

  const refresh = useCallback(
    async (refreshGraph = false) => {
      if (!mountedRef.current) return
      const request = ++refreshRequestRef.current
      setRefreshing(true)
      const [
        nextPages,
        nextCards,
        nextEntities,
        nextJobs,
        nextMerged,
        nextCross,
        nextAnnotations,
        nextConflicts,
        nextChapters,
        nextChapterRecords,
      ] = await Promise.allSettled([
        listWikiPages(bookId),
        listConceptCards(bookId),
        listEntities(bookId),
        refreshJobs(),
        listMergedEntities(bookId),
        listCrossBookConceptCards(bookId),
        listAnnotations(bookId),
        listWikiConflicts(bookId),
        chapterPracticeAvailable ? listChapters(bookId) : Promise.resolve([]),
        chapterPracticeAvailable ? listChapterRecords(bookId) : Promise.resolve([]),
      ])
      if (request !== refreshRequestRef.current) return

      const failures: { section: string; message: string }[] = []
      const apply = <T,>(
        section: string,
        result: PromiseSettledResult<T>,
        store?: (value: T) => void,
      ) => {
        if (result.status === 'fulfilled') store?.(result.value)
        else failures.push({ section, message: messageOf(result.reason) })
      }
      apply('知识页', nextPages, setPages)
      apply('概念卡', nextCards, setCards)
      apply('概念', nextEntities, setEntities)
      apply('编译', nextJobs)
      apply('已合并的实体', nextMerged, setMerged)
      apply('跨书概念', nextCross, setCrossCards)
      apply('划线与笔记', nextAnnotations, setAnnotations)
      apply('手工修改冲突', nextConflicts, setConflicts)
      apply('章节', nextChapters, setChapters)
      apply('章节记录', nextChapterRecords, setChapterRecords)
      setRefreshErrors(failures)
      setRefreshing(false)
      setLoading(false)
      if (refreshGraph || (nextJobs.status === 'fulfilled' && nextJobs.value)) invalidateGraph()
    },
    [bookId, chapterPracticeAvailable, invalidateGraph, refreshJobs],
  )

  const invalidatePreflight = useCallback(() => {
    ++preflightRequestRef.current
    setPreflight(null)
    setPreflightBusy(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    mountedRef.current = true
    void loadCompileDepth().then((value) => {
      if (cancelled || depthChangedRef.current) return
      invalidatePreflight()
      setDepth(value)
    })
    void refresh()
    return () => {
      cancelled = true
      mountedRef.current = false
      ++refreshRequestRef.current
      ++jobsRequestRef.current
      ++preflightRequestRef.current
      hadRunningJobRef.current = false
      graphRequestRef.current = null
    }
  }, [invalidatePreflight, refresh])

  const runningJob = jobs.find(isRunningJob)
  const localCompilePending = compiling || incrementalCompiling
  // 面板发起的编译在任务落库前也需要轮询，重开时则跟踪已发现的后台任务。
  const shouldPoll = localCompilePending || Boolean(runningJob)

  useEffect(() => {
    if (!shouldPoll) return
    let checking = false
    const timer = window.setInterval(async () => {
      if (checking) return
      checking = true
      try {
        const finished = await refreshJobs()
        if (finished && !localCompilePending) {
          void refresh(true)
        }
      } catch {
        // 轮询失败不覆盖已有状态，下一次继续
      } finally {
        checking = false
      }
    }, 1500)
    return () => window.clearInterval(timer)
  }, [localCompilePending, refresh, refreshJobs, shouldPoll])

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
  }, [])

  useFocusTrap(panelRef, { initialFocus: closeRef, onEscape: onClose })

  // 从全库搜索进入时直接打开命中的知识页，不要求用户再点一次列表。
  useEffect(() => {
    if (!initialPath) return
    let cancelled = false
    setTab('wiki')
    setPageBusy(true)
    setVersions(null)
    void readWikiFile(bookId, initialPath)
      .then((content) => {
        if (!cancelled) {
          setSelectedPage({
            path: initialPath,
            content: content ?? t('这个知识页还没有内容。'),
          })
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause))
      })
      .finally(() => {
        if (!cancelled) setPageBusy(false)
      })
    return () => {
      cancelled = true
    }
  }, [bookId, initialPath])

  // 书库卡片「编译」入口：数据就绪后把编译卡滚进视野并聚焦。
  useEffect(() => {
    if (focusSection !== 'compile' || loading || initialPath) return
    setTab('overview')
    compileRef.current?.scrollIntoView({ block: 'start' })
    compileRef.current?.focus({ preventScroll: true })
  }, [focusSection, loading, initialPath])

  useEffect(() => {
    if (!compileRequested || loading) return
    compileRef.current?.scrollIntoView({ block: 'start' })
    compileRef.current?.focus({ preventScroll: true })
    setCompileRequested(false)
  }, [compileRequested, loading])

  useEffect(() => {
    if (tab !== 'graph' || graphMode !== 'structure') return
    const current = graphRequestRef.current
    if (current?.bookId === bookId && current.version === graphVersion) return
    const request = { bookId, version: graphVersion }
    graphRequestRef.current = request
    void buildKnowledgeGraph(bookId).then(
      (graph) => {
        if (graphRequestRef.current === request) setGraphResult({ ...request, graph })
      },
      (cause) => {
        if (graphRequestRef.current === request) {
          setGraphResult({ ...request, error: messageOf(cause) })
        }
      },
    )
  }, [bookId, graphMode, graphVersion, tab])

  const changeDepth = (next: CompileDepth) => {
    depthChangedRef.current = true
    if (next !== depth) invalidatePreflight()
    setDepth(next)
    void saveCompileDepth(next)
  }

  const changeScope = (next: CompileScope) => {
    if (next === scope) return
    invalidatePreflight()
    setScope(next)
  }

  /** 划线/笔记所在章节：标注意节序号与章节 idx 对齐；无法归属的标注忽略。 */
  const annotatedChapterIds = async (): Promise<string[]> => {
    const [chapters, annotations] = await Promise.all([
      listChapters(bookId),
      listAnnotations(bookId),
    ])
    const idByIndex = new Map<number, string>(
      chapters
        .filter((chapter) => !chapter.hiddenFlow)
        .map((chapter) => [chapter.idx, chapter.id] as const),
    )
    const ids = new Set<string>()
    for (const annotation of annotations) {
      const chapterId = idByIndex.get(annotation.section)
      if (chapterId) ids.add(chapterId)
    }
    return [...ids]
  }

  const runPreflight = async () => {
    const request = ++preflightRequestRef.current
    const selection = { bookId, scope, depth }
    setPreflightBusy(true)
    setError(null)
    try {
      let chapterIds: string[] | undefined
      if (selection.scope === 'annotated') {
        chapterIds = await annotatedChapterIds()
        if (request !== preflightRequestRef.current) return
        if (chapterIds.length === 0) {
          setError(t('还没有划线或笔记，无法按标注范围编译；可改为整本编译。'))
          return
        }
      }
      const result = await preflightCompile(selection.bookId, selection.depth, chapterIds)
      if (request === preflightRequestRef.current) {
        setPreflight({ ...selection, chapterIds, result })
      }
    } catch (cause) {
      if (request === preflightRequestRef.current) setError(messageOf(cause))
    } finally {
      if (request === preflightRequestRef.current) setPreflightBusy(false)
    }
  }

  const startCompile = async ({ bookId, depth, chapterIds }: CompilePreview) => {
    setCompiling(true)
    setError(null)
    setOutcome(null)
    try {
      const result = await runCompile({ bookId, depth, chapterIds })
      if (!mountedRef.current) return
      setOutcome(result)
      if (result.status === 'blocked') {
        const reason =
          result.error ?? (result.gate ? gateText(result.gate) : t('编译未能开始，请稍后再试。'))
        setError(reason)
      } else if (result.status === 'failed') {
        setError(result.error ?? t('编译失败，可从检查点重试。'))
      }
      await refresh(true)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setCompiling(false)
    }
  }

  const handleResumeCompile = async (jobId: string) => {
    setCompiling(true)
    setError(null)
    setOutcome(null)
    try {
      const result = await resumeCompile(jobId)
      if (!mountedRef.current) return
      setOutcome(result)
      if (result.status === 'blocked') {
        setError(result.error ?? (result.gate ? gateText(result.gate) : t('续编未能开始。')))
      } else if (result.status === 'failed') {
        setError(result.error ?? t('续编失败，可从检查点重试。'))
      }
      await refresh(true)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setCompiling(false)
    }
  }

  const handleCancelCompile = () => {
    if (!runningJob) return
    if (!cancelCompile(runningJob.id)) {
      setError(t('当前没有可取消的编译请求；任务可能已在收尾。'))
      return
    }
  }

  const checkIncremental = async () => {
    setIncrementalChecking(true)
    setError(null)
    setIncrementalOutcome(null)
    try {
      const check = await collectIncrementalChanges(bookId)
      const plan = await previewIncrementalCompile(bookId, check.changes)
      if (!mountedRef.current) return
      setIncrementalCheck(check)
      setIncrementalPlan(plan)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setIncrementalChecking(false)
    }
  }

  const runIncremental = async () => {
    if (!incrementalCheck) return
    setIncrementalCompiling(true)
    setError(null)
    setOutcome(null)
    try {
      const result = await runIncrementalCompile({
        bookId,
        depth,
        changedCfis: incrementalCheck.changes.changedCfis,
        textChanged: incrementalCheck.changes.textChanged,
        structureChanged: incrementalCheck.changes.structureChanged,
      })
      if (!mountedRef.current) return
      setIncrementalOutcome(result)
      setIncrementalPlan(result.plan)
      if (result.compile?.status === 'blocked') {
        const reason =
          result.compile.error ??
          (result.compile.gate
            ? gateText(result.compile.gate)
            : t('增量编译未能开始，请稍后再试。'))
        setError(reason)
      } else if (result.compile?.status === 'failed') {
        setError(result.compile.error ?? t('增量编译失败，可从检查点重试。'))
      } else if (!result.compile || result.compile.status === 'completed') {
        // 变更集已被本次执行消费，重新检查才会得到新结果；
        // 受阻或中断时保留变更集，便于调整配置或续编后重试。
        setIncrementalCheck(null)
      }
      await refresh(true)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setIncrementalCompiling(false)
    }
  }

  const openPage = async (path: string) => {
    setPageBusy(true)
    setError(null)
    setVersions(null)
    setPendingVersion(null)
    try {
      const content = await readWikiFile(bookId, path)
      setSelectedPage({ path, content: content ?? t('这个知识页还没有内容。') })
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setPageBusy(false)
    }
  }

  const onMarkdownClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a')
    if (!anchor) return
    event.preventDefault()
    if (anchor.dataset.external === 'true') return
    const target = resolveWikiHref(selectedPage?.path ?? '', anchor.dataset.wikiHref ?? '')
    if (target) void openPage(target)
  }

  const toggleVersions = async (path: string) => {
    if (versions !== null) {
      setVersions(null)
      return
    }
    setVersionBusy(true)
    setError(null)
    try {
      const next = await listWikiVersions(bookId, path)
      if (mountedRef.current) setVersions(next)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setVersionBusy(false)
    }
  }

  const restoreVersion = async (path: string, version: WikiVersion) => {
    setVersionBusy(true)
    setError(null)
    try {
      await restoreWikiVersion(bookId, path, version.id)
      const content = await readWikiFile(bookId, path)
      if (!mountedRef.current) return
      setSelectedPage({ path, content: content ?? t('这个知识页还没有内容。') })
      setVersions(await listWikiVersions(bookId, path))
      setPendingVersion(null)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setVersionBusy(false)
    }
  }

  /** 冲突处理会改写页面正文；已打开该页时同步刷新阅读区。 */
  const syncOpenPage = async (path: string) => {
    if (selectedPage?.path !== path) return
    const content = await readWikiFile(bookId, path)
    if (mountedRef.current) {
      setSelectedPage({ path, content: content ?? t('这个知识页还没有内容。') })
    }
  }

  const openConflict = async (path: string) => {
    setConflictBusy(true)
    setError(null)
    try {
      const detail = await readWikiConflict(bookId, path)
      if (!mountedRef.current) return
      setConflictDetail(detail)
      setMergeDraft(detail.compiled ?? detail.user ?? '')
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setConflictBusy(false)
    }
  }

  const adoptConflict = async (path: string) => {
    setConflictBusy(true)
    setError(null)
    try {
      await adoptWikiConflict(bookId, path)
      await syncOpenPage(path)
      setVersions(null)
      setConflictDetail(null)
      await refresh()
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) {
        setConflictBusy(false)
        setPendingAdopt(null)
      }
    }
  }

  const dismissConflict = async (path: string) => {
    setConflictBusy(true)
    setError(null)
    try {
      await dismissWikiConflict(bookId, path)
      if (mountedRef.current) {
        setConflicts((current) => current.filter((item) => item.path !== path))
        if (conflictDetail?.path === path) setConflictDetail(null)
      }
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setConflictBusy(false)
    }
  }

  const saveMerge = async (path: string) => {
    setConflictBusy(true)
    setError(null)
    try {
      await saveWikiMerge(bookId, path, mergeDraft)
      await syncOpenPage(path)
      setVersions(null)
      setConflictDetail(null)
      await refresh()
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setConflictBusy(false)
    }
  }

  const undoMerge = async (entity: MergedEntitySummary) => {
    setMergeBusy(true)
    setError(null)
    try {
      const undone = await undoEntityMerge(bookId, entity.id)
      if (!undone) throw new Error(t('这条合并记录已不存在'))
      const [nextEntities, nextMerged, nextCards, nextCross] = await Promise.all([
        listEntities(bookId),
        listMergedEntities(bookId),
        listConceptCards(bookId),
        listCrossBookConceptCards(bookId),
      ])
      if (!mountedRef.current) return
      setEntities(nextEntities)
      setMerged(nextMerged)
      setCards(nextCards)
      setCrossCards(nextCross)
      setPendingMerge(null)
    } catch (cause) {
      if (mountedRef.current) setError(messageOf(cause))
    } finally {
      if (mountedRef.current) setMergeBusy(false)
    }
  }

  const latestJob = jobs[0] ?? null
  const extractProgress = extractProgressOf(runningJob)
  const pausedJob = jobs.find((job) => job.status === 'paused')
  const failedJob = !pausedJob && latestJob?.status === 'failed' ? latestJob : null
  const reviewJob = jobs.find((job) => job.status === 'completed') ?? null
  const review = reviewOf(reviewJob)
  const reviewCount = review.concepts.length + review.merges.length
  const discardedBreakdown = discardedReasonsOf(outcome, reviewJob)
  const stalePages = pages.filter((page) => page.stale)
  const latest = useMemo(
    () =>
      latestCards(
        cards.filter((card) => card.bookId === bookId),
        entities,
      ),
    [bookId, cards, entities],
  )
  const annotationQuotes = useMemo(
    () =>
      new Map(
        annotations
          .filter((item) => item.bookId === bookId && item.quote.trim())
          .map((item) => [item.cfi, item.quote.trim().slice(0, 400)]),
      ),
    [annotations, bookId],
  )
  const pagesUnavailable =
    pages.length === 0 && refreshErrors.some(({ section }) => section === '知识页')
  const cardsUnavailable =
    latest.length === 0 && refreshErrors.some(({ section }) => section === '概念卡')

  const renderOverview = () => (
    <div className="knowledge-overview">
      {caps.knowledgeCompile && (
        <section ref={compileRef} className="knowledge-card" tabIndex={-1}>
          <div className="knowledge-card-head">
            <h3>{t('编译')}</h3>
            {latestJob && (
              <span className={`knowledge-status knowledge-status-${latestJob.status}`}>
                {t(STATUS_LABELS[latestJob.status] ?? latestJob.status)}
              </span>
            )}
          </div>
          <FeatureHintLine className="knowledge-note">
            {t('从本书内容整理章节知识页和概念卡。')}
          </FeatureHintLine>
          {runningJob ? (
            <div className="knowledge-progress">
              <div className="knowledge-progress-head">
                <span>{t(STAGE_LABELS[runningJob.stage] ?? runningJob.stage)}</span>
                <span>{Math.round(runningJob.progress * 100)}%</span>
              </div>
              <div
                className="knowledge-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(runningJob.progress * 100)}
              >
                <span style={{ width: `${Math.round(runningJob.progress * 100)}%` }} />
              </div>
              {extractProgress && (
                <p className="knowledge-note">
                  {t('已完成 {done}/{total} 章', {
                    done: extractProgress.done,
                    total: extractProgress.total,
                  })}
                  {extractProgress.chapterTitle
                    ? ` · ${t('正在抽取')}《${extractProgress.chapterTitle}》`
                    : ''}
                </p>
              )}
              <p className="knowledge-note">{t('编译在后台进行，可以继续阅读。')}</p>
              <FeatureHint
                as="button"
                message={t('停止这次整理，之后可从已完成处继续。')}
                type="button"
                className="dialog-button danger"
                onClick={handleCancelCompile}
              >
                {t('取消编译')}
              </FeatureHint>
            </div>
          ) : (
            <>
              {pausedJob && (
                <div className="knowledge-callout">
                  <strong>{t('有中断的编译任务')}</strong>
                  <p>{t('续编会沿用检查点，已完成步骤不重复计费。')}</p>
                  <FeatureHint
                    as="button"
                    message={t('从已经完成的步骤后继续整理。')}
                    type="button"
                    className="dialog-button"
                    disabled={localCompilePending}
                    onClick={() => void handleResumeCompile(pausedJob.id)}
                  >
                    {t('续编')}
                  </FeatureHint>
                </div>
              )}
              {failedJob && (
                <div className="knowledge-callout">
                  <strong>{t('上次编译失败')}</strong>
                  <p>
                    {t('失败于{stage}：{error} 已完成步骤的产物已保留，重试会从检查点继续。', {
                      stage: t(STAGE_LABELS[failedJob.stage] ?? failedJob.stage),
                      error: failedJob.error ?? t('失败原因未记录。'),
                    })}
                  </p>
                  <FeatureHint
                    as="button"
                    message={t('从已经完成的步骤后继续整理。')}
                    type="button"
                    className="dialog-button"
                    disabled={localCompilePending}
                    onClick={() => void handleResumeCompile(failedJob.id)}
                  >
                    {t('重试')}
                  </FeatureHint>
                </div>
              )}
              <div className="knowledge-depth" role="group" aria-label={t('编译范围')}>
                <FeatureHint
                  as="button"
                  message={t('按本书所有可见章节整理知识页。')}
                  type="button"
                  className="knowledge-chip"
                  aria-pressed={scope === 'all'}
                  onClick={() => changeScope('all')}
                >
                  {t('整本')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('只整理留下过划线或笔记的章节。')}
                  type="button"
                  className="knowledge-chip"
                  aria-pressed={scope === 'annotated'}
                  onClick={() => changeScope('annotated')}
                >
                  {t('只编划线/笔记所在章节')}
                </FeatureHint>
              </div>
              <div className="knowledge-depth" role="group" aria-label={t('编译深度')}>
                {(Object.keys(DEPTH_LABELS) as CompileDepth[]).map((option) => (
                  <FeatureHint
                    as="button"
                    message={t('选择整理细致程度，越深入通常用时越长。')}
                    key={option}
                    type="button"
                    className="knowledge-chip"
                    aria-pressed={depth === option}
                    onClick={() => changeDepth(option)}
                  >
                    {t(DEPTH_LABELS[option])}
                  </FeatureHint>
                ))}
              </div>
              {!preflight ? (
                <FeatureHint
                  as="button"
                  message={t('先查看会处理的内容、预计用时与可用条件。')}
                  type="button"
                  className="dialog-button primary"
                  disabled={preflightBusy || localCompilePending}
                  onClick={() => void runPreflight()}
                >
                  {preflightBusy ? t('正在预估…') : t('预检编译')}
                </FeatureHint>
              ) : (
                <div className="knowledge-preflight">
                  <dl className="knowledge-facts">
                    <div>
                      <dt>{t('章节')}</dt>
                      <dd>{t('{count} 章', { count: preflight.result.chapters })}</dd>
                    </div>
                    <div>
                      <dt>{t('字数')}</dt>
                      <dd>
                        {t('{count} 字', {
                          count: preflight.result.chars.toLocaleString(currentFormattingLocale()),
                        })}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('预计时长')}</dt>
                      <dd>
                        {t('约 {count} 分钟', {
                          count: Math.max(1, Math.round(preflight.result.estimate.etaSeconds / 60)),
                        })}
                      </dd>
                    </div>
                  </dl>
                  <p className="knowledge-note">
                    {preflight.scope === 'annotated'
                      ? t('上传范围：划线/笔记所在章节（{count} 章）。', {
                          count: preflight.result.chapters,
                        })
                      : t('上传范围：当前书籍的可见章节（不含隐藏流）。')}
                  </p>
                  {!preflight.result.gate.allowed && (
                    <p className="knowledge-warning" role="alert">
                      {gateText(preflight.result.gate)}
                    </p>
                  )}
                  <div className="knowledge-actions">
                    <FeatureHint
                      as="button"
                      message={t('收起本次预览，暂时不提交整理任务。')}
                      type="button"
                      className="dialog-button"
                      onClick={() => setPreflight(null)}
                    >
                      {t('取消')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('按预览确认的范围生成知识页与概念卡。')}
                      type="button"
                      className="dialog-button primary"
                      disabled={localCompilePending || !preflight.result.gate.allowed}
                      onClick={() => void startCompile(preflight)}
                    >
                      {compiling ? t('编译中…') : t('开始编译')}
                    </FeatureHint>
                  </div>
                </div>
              )}
            </>
          )}
          {outcome?.report && (
            <p className="knowledge-note" role="status">
              {t(
                '本次新增 {concepts} 个概念、{relations} 条关系；丢弃 {discarded} 条，待复核 {needsReview} 条。',
                {
                  concepts: outcome.report.concepts,
                  relations: outcome.report.relations,
                  discarded: outcome.report.discarded,
                  needsReview: outcome.report.needsReview,
                },
              )}
            </p>
          )}
          {discardedBreakdown.length > 0 && (
            <p className="knowledge-note">
              {t('丢弃明细：{items}。', {
                items: discardedBreakdown
                  .map((item) =>
                    t('{label} {count} 条', {
                      label: t(DISCARD_REASON_LABELS[item.reason] ?? item.reason),
                      count: item.count,
                    }),
                  )
                  .join(uiListSeparator()),
              })}
            </p>
          )}
          {latestJob?.status === 'completed' && !runningJob && (
            <p className="knowledge-note">
              {t('最近一次完成于 {time}。', {
                time: new Date(latestJob.updatedAt).toLocaleString(currentFormattingLocale()),
              })}
            </p>
          )}
          <p className="knowledge-note">
            {t('编译输入留档在 raw/，知识页在 wiki/。')}{' '}
            <FeatureHint
              as="button"
              message={t('打开保存知识材料的应用数据文件夹。')}
              type="button"
              className="knowledge-link"
              onClick={() => {
                revealDataFolder().catch((error: unknown) => {
                  setError(error instanceof Error ? error.message : String(error))
                })
              }}
            >
              {t('在文件夹中查看')}
            </FeatureHint>
          </p>
        </section>
      )}

      {reviewCount > 0 && (
        <section className="knowledge-card">
          <div className="knowledge-card-head">
            <h3>{t('待复核')}</h3>
            <span className="knowledge-status">{t('{count} 项', { count: reviewCount })}</span>
          </div>
          <p className="knowledge-note">
            {t(
              '这些概念未达到自动入库的可信度（置信度不足或部分出处无法回溯），疑似同一的实体也没有自动合并；可先跳回原文确认。',
            )}
          </p>
          <ul className="knowledge-version-list">
            {review.concepts.map((concept) => (
              <li
                key={`concept-${concept.entityId}-${concept.name}`}
                className="knowledge-version-item"
              >
                <span className="knowledge-version-copy">
                  <strong>{concept.name}</strong>
                  <small>
                    {t('{type} · 置信度 {percent}%', {
                      type: t(ENTITY_TYPE_LABELS[concept.type] ?? concept.type),
                      percent: Math.round(concept.confidence * 100),
                    })}
                  </small>
                </span>
                {concept.sourceCfis[0] && (
                  <div className="knowledge-actions">
                    <FeatureHint
                      as="button"
                      message={t('跳到这条内容对应的原文位置。')}
                      type="button"
                      className="knowledge-version-restore"
                      onClick={() => onGoTo(concept.sourceCfis[0])}
                    >
                      {t('跳回原文')}
                    </FeatureHint>
                  </div>
                )}
              </li>
            ))}
            {review.merges.map((merge, index) => (
              <li
                key={`merge-${merge.leftName}-${merge.rightName}-${index}`}
                className="knowledge-version-item"
              >
                <span className="knowledge-version-copy">
                  <strong>
                    {merge.leftName} ↔ {merge.rightName}
                  </strong>
                  <small>
                    {t('疑似同一{type} · 置信度 {percent}%', {
                      type: t(ENTITY_TYPE_LABELS[merge.type] ?? merge.type),
                      percent: Math.round(merge.confidence * 100),
                    })}
                  </small>
                </span>
                {(merge.leftCfis[0] || merge.rightCfis[0]) && (
                  <div className="knowledge-actions">
                    {merge.leftCfis[0] && (
                      <FeatureHint
                        as="button"
                        message={t('跳到这条内容对应的原文位置。')}
                        type="button"
                        className="knowledge-version-restore"
                        aria-label={t('跳回 {name} 的原文', { name: merge.leftName })}
                        onClick={() => onGoTo(merge.leftCfis[0])}
                      >
                        {t('左侧原文')}
                      </FeatureHint>
                    )}
                    {merge.rightCfis[0] && (
                      <FeatureHint
                        as="button"
                        message={t('跳到这条内容对应的原文位置。')}
                        type="button"
                        className="knowledge-version-restore"
                        aria-label={t('跳回 {name} 的原文', { name: merge.rightName })}
                        onClick={() => onGoTo(merge.rightCfis[0])}
                      >
                        {t('右侧原文')}
                      </FeatureHint>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {caps.knowledgeCompile && conflicts.length > 0 && (
        <section className="knowledge-card">
          <div className="knowledge-card-head">
            <h3>{t('手工修改冲突')}</h3>
            <span className="knowledge-status">
              {t('{count} 页待处理', { count: conflicts.length })}
            </span>
          </div>
          <FeatureHintLine className="knowledge-note">
            {t('比较你的修改与新整理的版本，再决定如何保留。')}
          </FeatureHintLine>
          <p className="knowledge-note">
            {t('这些页面在重新编译前被手动改过，编译保留了你的版本，新编译版暂存未覆盖。')}
          </p>
          <ul className="knowledge-version-list">
            {conflicts.map((item) => (
              <li key={item.path} className="knowledge-version-item knowledge-conflict-item">
                <span className="knowledge-version-copy">
                  <strong>{item.title ?? item.path}</strong>
                  <small>
                    {t('{path} · 暂存于 {time}', {
                      path: item.path,
                      time: formatVersionTime(item.savedAt),
                    })}
                  </small>
                </span>
                <div className="knowledge-actions">
                  <FeatureHint
                    as="button"
                    message={t('保留你的修改，关掉这条冲突提醒。')}
                    type="button"
                    className="knowledge-version-restore"
                    disabled={conflictBusy}
                    aria-label={t('保留 {path} 的我方版本', { path: item.path })}
                    onClick={() => void dismissConflict(item.path)}
                  >
                    {t('保留我的版本')}
                  </FeatureHint>
                  <FeatureHint
                    as="button"
                    message={t('并排看旧稿与新稿，编辑要保存的版本。')}
                    type="button"
                    className="knowledge-version-restore"
                    disabled={conflictBusy}
                    aria-label={t('查看并合并 {path}', { path: item.path })}
                    onClick={() => void openConflict(item.path)}
                  >
                    {t('查看并合并')}
                  </FeatureHint>
                  <FeatureHint
                    as="button"
                    message={t('用新整理的内容替换当前页面，旧稿可恢复。')}
                    type="button"
                    className="knowledge-version-restore"
                    disabled={conflictBusy}
                    aria-label={t('对 {path} 使用新编译版', { path: item.path })}
                    onClick={() => setPendingAdopt(item.path)}
                  >
                    {t('使用新编译版')}
                  </FeatureHint>
                </div>
              </li>
            ))}
          </ul>
          {conflictDetail && (
            <div className="knowledge-conflict-editor">
              <h4>{conflictDetail.path}</h4>
              <div className="knowledge-conflict-compare">
                <div>
                  <h5>{t('我的版本')}</h5>
                  <pre className="knowledge-page-content">
                    {conflictDetail.user ?? t('（文件不存在）')}
                  </pre>
                </div>
                <div>
                  <h5>{t('新编译版')}</h5>
                  <pre className="knowledge-page-content">
                    {conflictDetail.compiled ?? t('（暂存内容已不存在，请重新编译）')}
                  </pre>
                </div>
              </div>
              <label className="knowledge-merge-label" htmlFor="knowledge-merge-draft">
                {t('合并结果（可直接编辑，保存后覆盖当前页面）')}
              </label>
              <textarea
                id="knowledge-merge-draft"
                className="knowledge-merge-input"
                rows={12}
                value={mergeDraft}
                disabled={conflictBusy}
                onChange={(event) => setMergeDraft(event.target.value)}
              />
              <div className="knowledge-actions">
                <FeatureHint
                  as="button"
                  message={t('退出合并编辑，继续保留当前页面。')}
                  type="button"
                  className="dialog-button"
                  disabled={conflictBusy}
                  onClick={() => setConflictDetail(null)}
                >
                  {t('取消')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('将编辑后的合并稿保存为当前知识页。')}
                  type="button"
                  className="dialog-button primary"
                  disabled={conflictBusy || !mergeDraft.trim()}
                  onClick={() => void saveMerge(conflictDetail.path)}
                >
                  {t('保存合并结果')}
                </FeatureHint>
              </div>
            </div>
          )}
        </section>
      )}

      {caps.knowledgeCompile && (
        <section className="knowledge-card">
          <div className="knowledge-card-head">
            <h3>{t('增量编译')}</h3>
            {incrementalPlan && (
              <span className="knowledge-status">
                {t(INCREMENTAL_MODE_LABELS[incrementalPlan.mode] ?? incrementalPlan.mode)}
              </span>
            )}
          </div>
          <FeatureHintLine className="knowledge-note">
            {t('先查看哪些知识页受新标注或正文变化影响。')}
          </FeatureHintLine>
          {pages.length === 0 ? (
            !pagesUnavailable && (
              <p className="knowledge-note">{t('还没有知识页，先完成一次全量编译。')}</p>
            )
          ) : runningJob ? (
            <p className="knowledge-note">{t('编译进行中，结束后再检查增量。')}</p>
          ) : incrementalCheck === null ? (
            <FeatureHint
              as="button"
              message={t('查看新标注或正文变化会影响哪些知识页。')}
              type="button"
              className="dialog-button"
              disabled={incrementalBusy || compiling}
              onClick={() => void checkIncremental()}
            >
              {incrementalBusy ? t('正在检查…') : t('检查变更')}
            </FeatureHint>
          ) : (
            <div className="knowledge-preflight">
              {incrementalCheck.baselineAt === null ? (
                <p className="knowledge-note">
                  {t('还没有完成过编译，增量编译需要先做一次全量编译。')}
                </p>
              ) : (
                <>
                  <dl className="knowledge-facts">
                    <div>
                      <dt>{t('基线')}</dt>
                      <dd>{formatVersionTime(incrementalCheck.baselineAt)}</dd>
                    </div>
                    <div>
                      <dt>{t('新变更')}</dt>
                      <dd>
                        {t('{annotations} 条标注 · {chapters} 章正文', {
                          annotations: incrementalCheck.annotationCount,
                          chapters: incrementalCheck.changedChapterIds.length,
                        })}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('受影响页')}</dt>
                      <dd>
                        {t('{count} 页', {
                          count: incrementalPlan?.affectedPages.length ?? 0,
                        })}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('执行方式')}</dt>
                      <dd>
                        {incrementalPlan
                          ? t(INCREMENTAL_MODE_LABELS[incrementalPlan.mode] ?? incrementalPlan.mode)
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                  <p className="knowledge-note">{incrementalPlan?.reason}</p>
                  {incrementalPlan && incrementalPlan.affectedPages.length > 0 && (
                    <p className="knowledge-note">
                      {incrementalPlan.affectedPages.length > 6
                        ? t('命中：{pages} 等', {
                            pages: incrementalPlan.affectedPages
                              .slice(0, 6)
                              .join(uiListSeparator()),
                          })
                        : t('命中：{pages}', {
                            pages: incrementalPlan.affectedPages.join(uiListSeparator()),
                          })}
                    </p>
                  )}
                  {incrementalCheck.changes.structureChanged && (
                    <p className="knowledge-warning">
                      {t('章节有增删或重排，本次按全量重编以重建页面结构。')}
                    </p>
                  )}
                  {incrementalCheck.snapshotMissing && (
                    <p className="knowledge-warning">
                      {t('章节指纹基线缺失（旧版本编译），本次只按标注判定正文变化。')}
                    </p>
                  )}
                  {incrementalCheck.editedPages.length > 0 && (
                    <p className="knowledge-note">
                      {t(
                        '检测到 {count} 个手改知识页，编译会保留你的版本，新编译版随后可在「手工修改冲突」里采用或合并。',
                        { count: incrementalCheck.editedPages.length },
                      )}
                    </p>
                  )}
                  {incrementalOutcome?.compile?.status === 'blocked' &&
                    incrementalOutcome.compile.gate && (
                      <p className="knowledge-warning" role="alert">
                        {gateText(incrementalOutcome.compile.gate)}
                      </p>
                    )}
                </>
              )}
              <div className="knowledge-actions">
                <FeatureHint
                  as="button"
                  message={t('收起本次预览，暂时不提交整理任务。')}
                  type="button"
                  className="dialog-button"
                  onClick={() => {
                    setIncrementalCheck(null)
                    setIncrementalPlan(null)
                  }}
                >
                  {t('取消')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('按变更预览更新受影响的知识页。')}
                  type="button"
                  className="dialog-button primary"
                  disabled={
                    incrementalBusy ||
                    compiling ||
                    incrementalCheck.baselineAt === null ||
                    incrementalPlan?.mode === 'none'
                  }
                  onClick={() => void runIncremental()}
                >
                  {incrementalBusy ? t('处理中…') : t('执行增量编译')}
                </FeatureHint>
              </div>
            </div>
          )}
          {incrementalOutcome && (
            <p className="knowledge-note" role="status">
              {incrementalOutcome.plan.mode === 'none'
                ? t('没有需要重编的内容。')
                : incrementalOutcome.plan.mode === 'index_only'
                  ? t('已重建索引，没有页面需要重编。')
                  : incrementalOutcome.fullFallback
                    ? t('已标记 {pages} 页，重编 {chapters} 章（退回全量）。', {
                        pages: incrementalOutcome.staleMarked,
                        chapters: incrementalOutcome.chapterIds.length,
                      })
                    : t('已标记 {pages} 页，重编 {chapters} 章。', {
                        pages: incrementalOutcome.staleMarked,
                        chapters: incrementalOutcome.chapterIds.length,
                      })}
              {incrementalOutcome.compile?.report &&
                t('新增 {concepts} 个概念、{relations} 条关系。', {
                  concepts: incrementalOutcome.compile.report.concepts,
                  relations: incrementalOutcome.compile.report.relations,
                })}
            </p>
          )}
        </section>
      )}

      <section className="knowledge-card">
        <div className="knowledge-card-head">
          <h3>{t('知识状态')}</h3>
        </div>
        <dl className="knowledge-facts">
          <div>
            <dt>{t('知识页')}</dt>
            <dd>{pagesUnavailable ? '—' : pages.length}</dd>
          </div>
          <div>
            <dt>{t('概念卡')}</dt>
            <dd>{cardsUnavailable ? '—' : latest.length}</dd>
          </div>
          <div>
            <dt>{t('待更新')}</dt>
            <dd>{pagesUnavailable ? '—' : t('{count} 页', { count: stalePages.length })}</dd>
          </div>
        </dl>
        {stalePages.length > 0 && (
          <p className="knowledge-warning">
            {caps.knowledgeCompile
              ? t('有 {count} 个知识页的来源已变化，重新编译后更新。', {
                  count: stalePages.length,
                })
              : t('有 {count} 个知识页的来源已变化，需要在桌面端重新编译。', {
                  count: stalePages.length,
                })}
          </p>
        )}
        {pages.length === 0 && !pagesUnavailable && !runningJob && (
          <p className="knowledge-note">
            {caps.knowledgeCompile
              ? t('这本书还没有编译过。预览会给出章节、字数与预计时长，确认后才开始。')
              : t('这本书还没有知识页。请在桌面端编译后导入知识包。')}
          </p>
        )}
      </section>
      <ConfirmDialog
        confirmHint={t('用新整理的内容替换当前页面，旧稿可恢复。')}
        open={pendingAdopt !== null}
        title={t('使用新编译版')}
        description={
          pendingAdopt
            ? t(
                '将用暂存的新编译版覆盖 {path}；当前手改内容会先保存为历史版本，之后仍可在知识页里恢复。',
                { path: pendingAdopt },
              )
            : ''
        }
        confirmLabel={t('覆盖并采用')}
        tone="danger"
        busy={conflictBusy}
        onCancel={() => {
          if (!conflictBusy) setPendingAdopt(null)
        }}
        onConfirm={() => {
          if (pendingAdopt) void adoptConflict(pendingAdopt)
        }}
      />
    </div>
  )

  const renderConceptAid = (card: ConceptCard, previewSource = false) => {
    if (!caps.learning || (!card.definition.trim() && !card.points.some((point) => point.trim()))) {
      return null
    }
    const cfi = card.sourceCfis.find((source) => annotationQuotes.has(source))
    const quote = cfi && annotationQuotes.get(cfi)
    return (
      <ConceptAid
        key={`${card.id}:${card.version}`}
        card={card}
        cache={aidCache.current}
        annotatedPassage={cfi && quote ? { cfi, quote } : null}
        previewSource={previewSource}
      />
    )
  }

  const renderConceptCard = (card: (typeof latest)[number]) => (
    <article key={card.id} className="knowledge-concept">
      <div className="knowledge-concept-head">
        <strong>{card.name}</strong>
        {card.stale && <span className="knowledge-badge">{t('待更新')}</span>}
        {conceptLearning && knownEntityIds.has(card.entityId) && (
          <ConceptLearningStatus entityId={card.entityId} snapshot={conceptLearning} />
        )}
      </div>
      <p className="knowledge-concept-def">{card.definition}</p>
      {card.points.length > 0 && (
        <ul className="knowledge-points">
          {card.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      )}
      {renderSourceLinks(card.sourceCfis, '出处')}
      {renderConceptAid(card)}
    </article>
  )

  const renderSourceLinks = (sourceCfis: string[], label: string) =>
    sourceCfis.length > 0 && (
      <div className="knowledge-sources" aria-label={t(label)}>
        {sourceCfis.slice(0, 6).map((cfi) => (
          <FeatureHint
            as="button"
            message={t('跳到这条内容对应的原文位置。')}
            key={cfi}
            type="button"
            className="knowledge-chip"
            onClick={() => onGoTo(cfi)}
          >
            {t('跳回原文')}
          </FeatureHint>
        ))}
      </div>
    )

  const renderChapterPractice = (path: string, sourceCfis: string[]) => {
    if (!chapterPracticeAvailable || !path.startsWith('chapters/')) return null
    const { chapter, record } = chapterForWiki(path, chapters, chapterRecords)
    const chapterId = chapter?.id ?? record?.chapterId
    const concepts = chapterConceptCards(bookId, record, latest)
    const source = sourceCfis.find((cfi) => cfi.trim()) ?? record?.thesisCfi?.trim()
    const openSource = source
      ? () => onGoTo(source)
      : chapter && onGoToChapter
        ? () => onGoToChapter(chapter.idx)
        : undefined
    return (
      <ChapterWikiPractice
        key={path}
        concepts={
          concepts.length > 0 ? (
            <div className="knowledge-concepts">{concepts.map(renderConceptCard)}</div>
          ) : null
        }
        onPractice={chapterId && onPracticeChapter ? () => onPracticeChapter(chapterId) : undefined}
        onOpenSource={
          openSource &&
          (() => {
            onClose()
            openSource()
          })
        }
        onOpenCompile={
          caps.knowledgeCompile
            ? () => {
                setTab('overview')
                setCompileRequested(true)
              }
            : undefined
        }
      />
    )
  }

  const renderWiki = () => {
    if (selectedPage) {
      const entityId = caps.learning
        ? entityIdForWiki(selectedPage.path, knownEntityIds)
        : undefined
      const card = entityId ? latest.find((item) => item.entityId === entityId) : undefined
      const sourceCfis = pages.find((page) => page.path === selectedPage.path)?.sourceCfis ?? []
      return (
        <div className="knowledge-page-view">
          <div className="knowledge-page-tools">
            <FeatureHint
              as="button"
              message={t('回到本书的知识页列表。')}
              type="button"
              className="knowledge-back"
              onClick={() => {
                setSelectedPage(null)
                setVersions(null)
                setPendingVersion(null)
              }}
            >
              {t('返回列表')}
            </FeatureHint>
            <FeatureHint
              as="button"
              message={t('展开或收起知识页之前保存的版本。')}
              type="button"
              className="knowledge-back"
              disabled={versionBusy && versions === null}
              onClick={() => void toggleVersions(selectedPage.path)}
            >
              {versions === null ? t('历史版本') : t('收起历史')}
            </FeatureHint>
          </div>
          <h3>
            {selectedPage.path}
            <FeatureHintInfo
              feature={t('知识页')}
              message={t('从整理后的知识回到原文，也可以查看旧版本。')}
            />
            {entityId && conceptLearning && (
              <ConceptLearningStatus entityId={entityId} snapshot={conceptLearning} />
            )}
          </h3>
          {renderChapterPractice(selectedPage.path, sourceCfis)}
          <div
            className="knowledge-page-content knowledge-markdown"
            onClick={onMarkdownClick}
            dangerouslySetInnerHTML={{ __html: markdownHtml }}
          />
          {renderSourceLinks(
            sourceCfis.length > 0 ? sourceCfis : (card?.sourceCfis ?? []),
            '原文出处',
          )}
          {card && (
            <>
              {card.definition.trim() && !selectedPage.content.includes(card.definition.trim()) && (
                <p className="knowledge-concept-def">{card.definition}</p>
              )}
              {renderConceptAid(card, true)}
            </>
          )}
          {versions !== null && (
            <section className="knowledge-versions" aria-label={t('历史版本')}>
              <h4>{t('历史版本')}</h4>
              {versions.length === 0 ? (
                <p className="knowledge-note">
                  {t('还没有历史版本。之后每次重新编译覆盖时都会保留上一版。')}
                </p>
              ) : (
                <ul className="knowledge-version-list">
                  {versions.map((version) => (
                    <li key={version.id} className="knowledge-version-item">
                      <span className="knowledge-version-copy">
                        <strong>{formatVersionTime(version.savedAt)}</strong>
                        <small>{formatVersionSize(version.size)}</small>
                      </span>
                      {caps.knowledgeWrite ? (
                        <FeatureHint
                          as="button"
                          message={t('将这个旧版本恢复为当前知识页。')}
                          type="button"
                          className="knowledge-version-restore"
                          disabled={versionBusy}
                          onClick={() => setPendingVersion(version)}
                        >
                          {t('恢复')}
                        </FeatureHint>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <ConfirmDialog
            confirmHint={t('将这个旧版本恢复为当前知识页。')}
            open={pendingVersion !== null}
            title={t('恢复历史版本')}
            description={
              pendingVersion
                ? t(
                    '将 {path} 恢复为 {time} 的版本；当前内容会先保存为历史版本，之后仍可再恢复。',
                    {
                      path: selectedPage.path,
                      time: formatVersionTime(pendingVersion.savedAt),
                    },
                  )
                : ''
            }
            confirmLabel={t('恢复')}
            busy={versionBusy}
            onCancel={() => {
              if (!versionBusy) setPendingVersion(null)
            }}
            onConfirm={() => {
              if (pendingVersion) {
                void restoreVersion(selectedPage.path, pendingVersion)
              }
            }}
          />
        </div>
      )
    }
    if (pages.length === 0) {
      if (pagesUnavailable) return null
      return (
        <p className="knowledge-empty">
          {t('还没有知识页。先完成一次编译，或继续阅读等待增量更新。')}
        </p>
      )
    }
    return (
      <ul className="knowledge-list">
        {pages.map((page) => (
          <li key={page.id} className="knowledge-list-item">
            <FeatureHint
              as="button"
              message={t('打开这条知识页，查看整理结果和出处。')}
              type="button"
              className="knowledge-page-link"
              disabled={pageBusy}
              onClick={() => void openPage(page.path)}
            >
              <span>{page.title ?? page.path}</span>
              <small>{page.path}</small>
            </FeatureHint>
            {page.stale && <span className="knowledge-badge">{t('待更新')}</span>}
          </li>
        ))}
      </ul>
    )
  }

  const renderConcepts = () => {
    if (latest.length === 0 && merged.length === 0 && crossCards.length === 0) {
      const incomplete = refreshErrors.some(({ section }) =>
        ['概念卡', '已合并的实体', '跨书概念', '划线与笔记'].includes(section),
      )
      const hits = annotations
        .filter((annotation) => annotation.quote.trim() || annotation.note?.trim())
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, 20)
      if (hits.length === 0) {
        if (incomplete) return null
        return (
          <div className="knowledge-empty">
            <p>{t('还没有概念卡，也没有划线或笔记。')}</p>
            <p className="knowledge-note">
              {t('编译后可获得完整概念页；在此之前，划线或记笔记会在这里列出本地命中内容。')}
            </p>
          </div>
        )
      }
      return (
        <div className="knowledge-concepts">
          <h3 className="knowledge-group-title">{t('划线与笔记')}</h3>
          {!incomplete && (
            <p className="knowledge-note">
              {t('这本书尚未编译，概念页只显示本地命中内容；编译后可获得完整概念页。')}
            </p>
          )}
          {hits.map((hit) => (
            <article key={hit.id} className="knowledge-concept">
              {hit.quote.trim() && <p className="knowledge-concept-def">“{hit.quote}”</p>}
              {hit.note?.trim() && (
                <p className="knowledge-note">{t('笔记：{note}', { note: hit.note })}</p>
              )}
              <div className="knowledge-sources" aria-label={t('原文出处')}>
                <FeatureHint
                  as="button"
                  message={t('跳到这条内容对应的原文位置。')}
                  type="button"
                  className="knowledge-chip"
                  onClick={() => onGoTo(hit.cfi)}
                >
                  {t('跳回原文')}
                </FeatureHint>
              </div>
            </article>
          ))}
        </div>
      )
    }
    return (
      <div className="knowledge-concepts">
        {latest.length > 0 && (
          <>
            <h3 className="knowledge-group-title">{bookTitle}</h3>
            {latest.map(renderConceptCard)}
          </>
        )}
        {merged.length > 0 && (
          <section className="knowledge-merged">
            <h3 className="knowledge-group-title">{t('已合并的实体')}</h3>
            <p className="knowledge-note">
              {t('撤销后恢复原实体、来源与概念卡；再次编译仍可能按别名合并。')}
            </p>
            <p className="knowledge-note">
              {t(
                '本地向量模型未启用：本版归并仅按别名、名称相似度与在线 LLM 裁定，能力受限，请人工复核。',
              )}
            </p>
            <ul className="knowledge-list">
              {merged.map((entity) => (
                <li key={entity.id} className="knowledge-list-item">
                  <div className="knowledge-merged-item">
                    <strong>{entity.canonicalName}</strong>
                    <small>{t('并入「{name}」', { name: entity.mergedIntoName })}</small>
                  </div>
                  {caps.knowledgeWrite ? (
                    <button
                      type="button"
                      className="knowledge-chip"
                      disabled={mergeBusy}
                      onClick={() => setPendingMerge(entity)}
                    >
                      {t('撤销合并')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        )}
        {crossCards.length > 0 && (
          <section className="knowledge-cross">
            <h3 className="knowledge-group-title">{t('跨书概念')}</h3>
            <p className="knowledge-note">
              {t(
                '这本书里出现的概念，在其他书中的最新解释。未启用向量相似度，跨书匹配按名称与别名聚合，可能漏合并同义译名。',
              )}
            </p>
            {groupCrossCards(crossCards).map((group) => (
              <article key={group.name} className="knowledge-concept">
                <div className="knowledge-concept-head">
                  <strong>{group.name}</strong>
                </div>
                <ul className="knowledge-cross-list">
                  {group.items.map((card) => (
                    <li key={card.id} className="knowledge-cross-item">
                      <span className="knowledge-cross-book">{card.bookTitle}</span>
                      <p className="knowledge-concept-def">{card.definition}</p>
                      {card.points.length > 0 && (
                        <ul className="knowledge-points">
                          {card.points.map((point) => (
                            <li key={point}>{point}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </section>
        )}
        <ConfirmDialog
          open={pendingMerge !== null}
          title={t('撤销实体合并')}
          description={
            pendingMerge
              ? t('将「{name}」从「{target}」拆回独立实体；原有来源与概念卡会保留。', {
                  name: pendingMerge.canonicalName,
                  target: pendingMerge.mergedIntoName,
                })
              : ''
          }
          confirmLabel={t('撤销合并')}
          busy={mergeBusy}
          onCancel={() => {
            if (!mergeBusy) setPendingMerge(null)
          }}
          onConfirm={() => {
            if (pendingMerge) void undoMerge(pendingMerge)
          }}
        />
      </div>
    )
  }

  const renderGraph = () => {
    const modes = (
      <div className="knowledge-graph-modes" role="group" aria-label={t('图谱类型')}>
        <FeatureHint
          as="button"
          message={t('看章节、标注和笔记在书中的位置。')}
          type="button"
          className={`knowledge-chip ${graphMode === 'structure' ? 'is-active' : ''}`}
          aria-pressed={graphMode === 'structure'}
          onClick={() => setGraphMode('structure')}
        >
          {t('结构图')}
        </FeatureHint>
        <FeatureHint
          as="button"
          message={t('看本书概念之间的联系和掌握状态。')}
          type="button"
          className={`knowledge-chip ${graphMode === 'concept' ? 'is-active' : ''}`}
          aria-pressed={graphMode === 'concept'}
          onClick={() => setGraphMode('concept')}
        >
          {t('概念图（实体关系）')}
        </FeatureHint>
      </div>
    )
    if (graphMode === 'concept') {
      return (
        <>
          {modes}
          <ConceptGraph
            bookId={bookId}
            bookTitle={bookTitle}
            onGoTo={(cfi) => onGoTo(cfi)}
            onOpenWiki={(path) => {
              setTab('wiki')
              void openPage(path)
            }}
          />
        </>
      )
    }
    if (graphResult?.bookId !== bookId || graphResult.version !== graphVersion) {
      return (
        <>
          {modes}
          <p className="knowledge-empty">{t('正在生成结构图…')}</p>
        </>
      )
    }
    if ('error' in graphResult) {
      return (
        <>
          {modes}
          <div className="knowledge-warning knowledge-retry">
            <div className="knowledge-retry-details" role="alert">
              {t('结构图暂不可用。')} {graphResult.error}
            </div>
            <button type="button" className="dialog-button" onClick={invalidateGraph}>
              {t('重试')}
            </button>
          </div>
        </>
      )
    }
    const { graph } = graphResult
    if (graph.nodes.length === 0) {
      return (
        <>
          {modes}
          <p className="knowledge-empty">{t('这本书还没有可绘制的结构节点。')}</p>
        </>
      )
    }
    const hasMarks = graph.nodes.some((node) => node.kind === 'annotation' || node.kind === 'note')
    if (!hasMarks) {
      return (
        <>
          {modes}
          <div className="knowledge-empty">
            <p>{t('划线或记笔记后出现结构图。')}</p>
            <p className="knowledge-note">
              {t('结构图由书、章节与你的标注/笔记组成，不依赖编译。')}
            </p>
          </div>
        </>
      )
    }
    return (
      <>
        {modes}
        <GraphView
          graph={graph}
          currentChapterIndex={currentChapterIndex}
          onGoTo={onGoTo}
          onGoToChapter={onGoToChapter}
          onAsk={onAsk}
        />
      </>
    )
  }

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    )
    const current = buttons.findIndex((button) => button === event.target)
    const next = tabNavigationIndex(event.key, buttons.length, current)
    if (next === null) return
    event.preventDefault()
    setTab(tabs[next].id)
    buttons[next].focus()
  }

  return (
    <div className="knowledge-layer">
      <button
        type="button"
        className="knowledge-backdrop"
        aria-label={t('关闭知识库')}
        tabIndex={-1}
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        className="knowledge-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('知识库')}
      >
        <PanelHeader
          title={
            <>
              {t('知识库')}
              <span className="knowledge-subtitle">{bookTitle}</span>
            </>
          }
          actions={
            <>
              {onAsk && (
                <FeatureHint
                  as="button"
                  message={t('请助手整理本书要点与关键概念。')}
                  type="button"
                  className="knowledge-ask"
                  onClick={() =>
                    onAsk({
                      prompt: `总结《${bookTitle}》的核心内容，并列出知识库中的关键概念。`,
                      scope: 'book',
                    })
                  }
                >
                  <AssistantIcon width={14} height={14} />
                  <span>{t('问这本书')}</span>
                </FeatureHint>
              )}
              <FeatureHint
                as="button"
                message={t('收起知识库，返回书中继续阅读。')}
                ref={closeRef}
                type="button"
                className="ui-icon-button"
                aria-label={t('关闭知识库')}
                onClick={onClose}
              >
                <CloseIcon />
              </FeatureHint>
            </>
          }
        />

        <div
          className="knowledge-tabs"
          role="tablist"
          aria-label={t('知识库分区')}
          onKeyDown={handleTabKeyDown}
        >
          {tabs.map((item) => (
            <FeatureHint
              as="button"
              message={t(
                {
                  overview: '看生成进度、页面数量和待更新内容。',
                  wiki: '浏览本书的章节页、概念页和历史版本。',
                  concepts: '看本书概念卡，也可对照其他书的解释。',
                  graph: '切换查看书籍结构或概念关系。',
                }[item.id],
              )}
              key={item.id}
              type="button"
              role="tab"
              id={`knowledge-tab-${item.id}`}
              aria-selected={tab === item.id}
              tabIndex={tab === item.id ? 0 : -1}
              aria-controls="knowledge-tabpanel"
              className="knowledge-tab"
              onClick={() => setTab(item.id)}
            >
              {t(item.label)}
            </FeatureHint>
          ))}
        </div>

        {error && (
          <div className="knowledge-error" role="alert">
            {error}
          </div>
        )}
        {refreshErrors.length > 0 && (
          <div className="knowledge-error knowledge-retry">
            <div className="knowledge-retry-details" role="alert">
              {refreshErrors.map(({ section, message }) => (
                <div key={section}>
                  {t('{kind}：{label}', { kind: t(section), label: message })}
                </div>
              ))}
            </div>
            <button
              type="button"
              className="dialog-button"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              {t('重试')}
            </button>
          </div>
        )}
        {loading ? (
          <p className="knowledge-empty">{t('正在读取知识库…')}</p>
        ) : (
          <div
            className="knowledge-body"
            id="knowledge-tabpanel"
            role="tabpanel"
            aria-labelledby={`knowledge-tab-${tab}`}
          >
            {tab === 'overview' && renderOverview()}
            {tab === 'wiki' && (
              <>
                {!selectedPage && (
                  <h3 className="knowledge-group-title">
                    {t('知识页')}
                    <FeatureHintInfo
                      feature={t('知识页')}
                      message={t('从整理后的知识回到原文，也可以查看旧版本。')}
                    />
                  </h3>
                )}
                {renderWiki()}
              </>
            )}
            {tab === 'concepts' && (
              <>
                <FeatureHintLine className="knowledge-note">
                  {t('查看概念定义、要点和原文出处。')}
                </FeatureHintLine>
                {renderConcepts()}
              </>
            )}
            {tab === 'graph' && renderGraph()}
          </div>
        )}
      </aside>
    </div>
  )
}

export type { KnowledgeAskDraft } from './knowledge/presentation.ts'
