/**
 * 学习页：今日回顾 + 掌握度清单 + 理解地图入口。
 *
 * 只读学习数据，写入全部经 learning-api / phase3；掌握度不在这里算。
 * 没有证据的概念显示「未检验」，不显示 0 分，也不给伪总分。
 */
import { FeatureHint, FeatureHintInfo, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useRef, useState } from 'react'
import { uiRegistry } from '@glossa/core'
import { BUILTIN_FEYNMAN_MODULE_ID } from '@glossa/plugins-system'
import { listAnnotations, listConceptCards, listEntities } from '../../lib/api'
import { translate, uiSentenceEnd, useI18n } from '../../lib/i18n'
import {
  applyRetest,
  getCalibration,
  getLearningAttention,
  getLearningStats,
  getQuizQuality,
  getSession,
  listEvidence,
  listMastery,
  listQuiz,
  listRetests,
  listReviewQueue,
  listWrongAnswers,
  overrideMastery,
  pauseReview,
  resetMastery,
  setAnswerAttribution,
  type Attribution,
  type BookAttentionRow,
  type CalibrationResult,
  type EvidenceKind,
  type EvidenceRow,
  type LearningStatsRow,
  type MasteryListRow,
  type MasteryState,
  type QuizQualityRow,
  type QuizWrongRow,
  type RetestItemRow,
  type RetestListResult,
  type ReviewItemRow,
} from '../../lib/learning-api'
import {
  findLearningDraft,
  learningDraftAfterClose,
  listLearningDraftPointers,
  type LearningDraft,
} from '../../lib/learning-draft-pointers'
import { readMasteryPages } from '../../lib/learning-mastery-pages'
import { LEARNING_REVIEW_DEFAULT, loadLearningSettings, saveSetting } from '../../lib/settings'
import type { Book, ConceptCard } from '../../lib/types'
import { useOnline } from '../../lib/use-online'
import { describeWorkbench } from '../../lib/workbench-modules'
import { entityWikiPath } from '../../services/knowledge/domain.ts'
import {
  generateLearningArtifact,
  type ArtifactSkillId,
} from '../../services/learning/artifacts.ts'
import { generateUnderstandingMap } from '../../services/learning/graph.ts'
import {
  RECALL_MIN_CHARS,
  countEffectiveChars,
  dailyQueue,
  finalRating,
  judgeRecall,
  type RecallJudgement,
  type RecallVerdict,
  type ReviewRating,
} from '../../services/learning/public.ts'
import { applyReviewRating } from '../../services/learning/review.ts'
import { AppHeader, type AppView } from '../AppHeader'
import { LearningWorkbench } from '../feynman/LearningWorkbench'
import { BookIcon, SettingsIcon } from '../icons'
import { ConceptGraph } from './ConceptGraph'
import { TodayLearningPlan } from './TodayLearningPlan'
import { RetestPracticeCard, type RetestResult } from './RetestPracticeCard'
import {
  artifactBook,
  artifactSources,
  readArtifactMaterial,
  type ArtifactMaterial,
} from './artifact-material'
import { confidenceFeedbackText, reviewConfidenceFeedback } from './confidence-feedback'
import {
  practiceKey,
  questionKey,
  recentWrongSource,
  retestPractice,
  type QuestionLookup,
  type RetestPractice,
} from './retest-practice'
import { weakestToday, type TodayStatus } from './today-learning-plan'
import {
  currentReviewCard,
  scopeReviewQueue,
  startReviewSession,
  writeReviewCard,
  type ReviewSession,
} from './review-session'
import './learning-view.css'

interface Props {
  books: Book[]
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenAt?(bookId: string, cfi: string): void
  onOpenChapter?(bookId: string, chapterId: string): void
  onOpenWiki?(bookId: string, path: string): void
  onBack?(): void
  /** 领域筛选只作用于页面展示与本次复习范围，不改 due、FSRS 与掌握度。 */
  domainScope?: { domainId: string; name: string; entityIds: string[] } | null
  onClearDomainScope?(): void
  /** 嵌进项目工作台时不再渲染页面头，范围按项目书单过滤。 */
  embedded?: boolean
  scopeBookIds?: string[]
  showOnly?: 'review' | 'output'
}

type Filter = 'all' | 'weak' | 'untested' | 'mastered'

const EVIDENCE_LABELS: Record<EvidenceKind, string> = {
  choice_correct: '选择题答对',
  choice_incorrect: '选择题答错',
  short_answer: '简答评分',
  feynman: '费曼讲述',
  socratic: '苏格拉底确认',
  self_rating: '复习自评',
  manual: '手动修正',
}

const STATE_LABEL: Record<MasteryState, string> = {
  untested: '未检验',
  weak: '有漏洞',
  learning: '在学',
  solid: '较扎实',
  mastered: '已掌握',
}

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'weak', label: '有漏洞' },
  { id: 'untested', label: '未检验' },
  { id: 'mastered', label: '已掌握' },
]

const ARTIFACTS: Array<{ id: ArtifactSkillId; label: string; hint: string }> = [
  { id: 'talk', label: '讲稿', hint: '5 分钟可直接讲' },
  { id: 'outline', label: '文章大纲', hint: '论点与证据位置' },
  { id: 'comparison', label: '观点对照表', hint: '共识与冲突' },
  { id: 'reading_group', label: '读书会提纲', hint: '60 分钟讨论' },
]

const RATINGS = [
  { id: 'remembered' as const, label: '想起来了', hint: '按 Good 安排下次' },
  { id: 'hazy' as const, label: '有点模糊', hint: '按 Hard 提前复习' },
  { id: 'forgot' as const, label: '忘了', hint: '按 Again 明天再来' },
]

const VERDICT_LABELS: Record<RecallVerdict, string> = {
  hit: '命中',
  partial: '部分',
  miss: '未命中',
}

const RATING_LABELS: Record<ReviewRating, string> = {
  remembered: '想起来了',
  hazy: '有点模糊',
  forgot: '忘了',
}

const ATTRIBUTION_CHOICES: Array<{ id: Attribution; text: string }> = [
  { id: 'concept_confusion', text: '概念混淆' },
  { id: 'detail_forgotten', text: '细节遗忘' },
  { id: 'misread', text: '审题偏差' },
  { id: 'guessed', text: '猜的' },
  { id: 'unclear', text: '说不清' },
]

const ATTRIBUTION_LABELS: Record<Attribution, string> = {
  concept_confusion: '概念混淆',
  detail_forgotten: '细节遗忘',
  misread: '审题偏差',
  guessed: '猜的',
  unclear: '说不清',
}

/** 预测三档：与 Rust 侧 0.9 / 0.6 / 0.3 分桶一致。 */
const PREDICTION_CHOICES = [
  { value: 0.9, text: '有把握' },
  { value: 0.6, text: '一般' },
  { value: 0.3, text: '在猜' },
] as const

const PREDICTION_LABELS: Record<string, string> = { '0.9': '有把握', '0.6': '一般', '0.3': '在猜' }

const messageOf = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : translate('发生了未知错误')

const formatTime = (millis: number): string => {
  const date = new Date(millis)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const sumBy = <T,>(rows: T[], pick: (row: T) => number): number =>
  rows.reduce((total, row) => total + pick(row), 0)

/** 项目范围没有后端聚合命令，按项目书单逐本取再合并；口径与单书一致。 */
const aggregateStats = (rows: LearningStatsRow[]): LearningStatsRow => {
  const reviewed = sumBy(rows, (row) => row.reviewed)
  const weak = new Map<string, LearningStatsRow['weakItems'][number]>()
  for (const row of rows) {
    for (const item of row.weakItems) {
      if (!weak.has(item.entityId)) weak.set(item.entityId, item)
    }
  }
  return {
    bookId: rows.length === 1 ? rows[0].bookId : '',
    total: sumBy(rows, (row) => row.total),
    mastered: sumBy(rows, (row) => row.mastered),
    learning: sumBy(rows, (row) => row.learning),
    weak: sumBy(rows, (row) => row.weak),
    untested: sumBy(rows, (row) => row.untested),
    due: sumBy(rows, (row) => row.due),
    reviewed,
    retention:
      reviewed > 0
        ? rows.reduce((total, row) => total + (row.retention ?? 0) * row.reviewed, 0) / reviewed
        : null,
    weakItems: Array.from(weak.values()),
  }
}

const aggregateQuality = (rows: QuizQualityRow[]): QuizQualityRow => {
  const total = sumBy(rows, (row) => row.total)
  const accepted = sumBy(rows, (row) => row.accepted)
  const discarded = sumBy(rows, (row) => row.discarded)
  const answered = sumBy(rows, (row) => row.answered)
  const lowConfidence = sumBy(rows, (row) => row.lowConfidence)
  return {
    total,
    approved: sumBy(rows, (row) => row.approved),
    retired: sumBy(rows, (row) => row.retired),
    sourceless: sumBy(rows, (row) => row.sourceless),
    avgSources:
      total > 0 ? rows.reduce((sum, row) => sum + row.avgSources * row.total, 0) / total : 0,
    accepted,
    discarded,
    discardRate: accepted + discarded > 0 ? discarded / (accepted + discarded) : null,
    answered,
    lowConfidence,
    lowConfidenceRate: answered > 0 ? lowConfidence / answered : null,
  }
}

const aggregateCalibration = (rows: CalibrationResult[]): CalibrationResult => {
  const buckets = (['0.9', '0.6', '0.3'] as const).map((bucket) => {
    const matched = rows.flatMap((row) => row.buckets.filter((item) => item.bucket === bucket))
    const samples = sumBy(matched, (item) => item.samples)
    const correct = sumBy(matched, (item) => item.correct)
    const sufficient = samples >= 5
    return {
      bucket,
      predicted: matched[0]?.predicted ?? 0,
      samples,
      correct,
      accuracy: sufficient ? correct / samples : null,
      sufficient,
    }
  })
  return {
    buckets,
    samples: sumBy(rows, (row) => row.samples),
    insufficient: sumBy(rows, (row) => row.samples) < 5,
    overconfident: sumBy(rows, (row) => row.overconfident),
    underconfident: sumBy(rows, (row) => row.underconfident),
    accurate: sumBy(rows, (row) => row.accurate),
  }
}

export const LearningView = (props: Props) => (
  <ScopedLearningView
    key={JSON.stringify([
      props.scopeBookIds ?? null,
      props.domainScope?.domainId,
      props.domainScope?.entityIds,
    ])}
    {...props}
  />
)

const ScopedLearningView = ({
  books,
  onNavigate,
  onOpenSettings,
  onOpenAt,
  onOpenChapter,
  onOpenWiki,
  onBack,
  domainScope,
  onClearDomainScope,
  embedded = false,
  scopeBookIds,
  showOnly,
}: Props) => {
  const { t } = useI18n()
  const [bookId, setBookId] = useState<string>('')
  const [filter, setFilter] = useState<Filter>('all')
  const [rows, setRows] = useState<MasteryListRow[]>([])
  const [queue, setQueue] = useState<ReviewItemRow[]>([])
  const [stats, setStats] = useState<LearningStatsRow | null>(null)
  const [attention, setAttention] = useState<BookAttentionRow[]>([])
  const [quality, setQuality] = useState<QuizQualityRow | null>(null)
  const [cards, setCards] = useState<Record<string, ConceptCard>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [qualityRefreshError, setQualityRefreshError] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [reviewNotice, setReviewNotice] = useState<string | null>(null)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [queueLoading, setQueueLoading] = useState(true)
  const [weakSources, setWeakSources] = useState<Array<{
    bookId: string
    rows: MasteryListRow[]
  }> | null>(null)
  const [weakError, setWeakError] = useState(false)
  const [weakRevision, setWeakRevision] = useState(0)
  const [weakViewing, setWeakViewing] = useState<MasteryListRow | null>(null)
  const [weakViewed, setWeakViewed] = useState(false)
  const [weakSourceCfi, setWeakSourceCfi] = useState<string | null>(null)
  const [planFocusRevision, setPlanFocusRevision] = useState(0)
  const [draft, setDraft] = useState<LearningDraft | null>(null)
  const [draftStatus, setDraftStatus] = useState<TodayStatus>('loading')
  const [openDraft, setOpenDraft] = useState<LearningDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [dailyCap, setDailyCap] = useState(LEARNING_REVIEW_DEFAULT.dailyCap)
  const [paused, setPaused] = useState(false)
  const [evidenceFor, setEvidenceFor] = useState<MasteryListRow | null>(null)
  const [evidence, setEvidence] = useState<EvidenceRow[]>([])
  const [evidenceBusy, setEvidenceBusy] = useState(false)
  const [evidenceError, setEvidenceError] = useState<string | null>(null)
  const [manualNote, setManualNote] = useState('')
  const [reviewSession, setReviewSession] = useState<ReviewSession | null>(null)
  const sessionRef = useRef<ReviewSession | null>(null)
  const reviewWriting = useRef(false)
  const scopeEpoch = useRef(0)
  const learningRequest = useRef(0)
  const qualityRequest = useRef(0)
  const queueRequest = useRef(0)
  const reviewTitle = useRef<HTMLHeadingElement>(null)
  const reviewSectionTitle = useRef<HTMLHeadingElement>(null)
  const retestTitle = useRef<HTMLHeadingElement>(null)
  const evidenceTitle = useRef<HTMLHeadingElement>(null)
  const [showAnswer, setShowAnswer] = useState(false)
  const [recallText, setRecallText] = useState('')
  const [recall, setRecall] = useState<RecallJudgement | null>(null)
  const [recallSkipped, setRecallSkipped] = useState(false)
  const [artifactSkill, setArtifactSkill] = useState<ArtifactSkillId>('talk')
  const [artifactTopic, setArtifactTopic] = useState<string | null>(null)
  const [artifactMaterial, setArtifactMaterial] = useState<ArtifactMaterial | null>(null)
  const online = useOnline()
  const [artifactBusy, setArtifactBusy] = useState(false)
  const [artifact, setArtifact] = useState<{
    path: string
    content: string
    bookId: string
    entityId?: string
    cfi?: string
  } | null>(null)
  const [retest, setRetest] = useState<RetestListResult | null>(null)
  const [retestUnavailable, setRetestUnavailable] = useState(false)
  const [retestBusy, setRetestBusy] = useState(false)
  const retestWriting = useRef(false)
  const [completedRetests, setCompletedRetests] = useState<
    Record<
      string,
      {
        item: RetestItemRow
        practice: RetestPractice
        result: RetestResult
      }
    >
  >({})
  const [wrong, setWrong] = useState<QuizWrongRow[]>([])
  const [questions, setQuestions] = useState<QuestionLookup>(new Map())
  const [questionsLoading, setQuestionsLoading] = useState(false)
  const [attributionDraft, setAttributionDraft] = useState<Record<string, string>>({})
  const [calibration, setCalibration] = useState<CalibrationResult | null>(null)
  const [prediction, setPrediction] = useState<number | null>(null)
  const loadedCardsRef = useRef(new Set<string>())

  const bookMap = useMemo(() => Object.fromEntries(books.map((book) => [book.id, book])), [books])

  const scope = scopeBookIds === undefined ? null : new Set(scopeBookIds)
  const allowedBooks = scope ? books.filter((book) => scope.has(book.id)) : books
  const artifactTarget = artifactBook(books, bookId, scopeBookIds)
  const artifactBookId = artifactTarget?.id
  const material = artifactMaterial?.bookId === artifactBookId ? artifactMaterial : null
  const artifactEntityId = artifactTopic ?? material?.topics[0]?.card.entityId ?? ''
  const sources = material ? artifactSources(material, artifactEntityId) : null
  const savedArtifact = artifact?.bookId === artifactBookId ? artifact : null
  const planBooksKey = JSON.stringify(
    allowedBooks.filter((book) => !bookId || book.id === bookId).map((book) => book.id),
  )
  const planBookIds = useMemo(() => JSON.parse(planBooksKey) as string[], [planBooksKey])
  const domainIdsKey = JSON.stringify(domainScope?.entityIds ?? null)
  const planEntityIds = useMemo(() => {
    const ids: string[] | null = JSON.parse(domainIdsKey)
    return ids ? new Set(ids) : undefined
  }, [domainIdsKey])
  const scopedBookIds = useMemo(
    () => (scopeBookIds === undefined ? books.map((book) => book.id) : scopeBookIds),
    [scopeBookIds, books],
  )
  const hasFeynman = describeWorkbench(
    uiRegistry.listEnabledOrdered<unknown>('learning.workbench'),
  ).some((module) => module.kind === 'host' && module.id === BUILTIN_FEYNMAN_MODULE_ID)

  useEffect(() => {
    if (showOnly === 'review' || !artifactBookId) return
    let cancelled = false
    void readArtifactMaterial(artifactBookId, {
      listConceptCards,
      listAnnotations,
      listEntities,
    }).then((result) => {
      if (!cancelled) setArtifactMaterial(result)
    })
    return () => {
      cancelled = true
    }
  }, [artifactBookId, showOnly])

  useEffect(() => {
    if (showOnly === 'output') return
    let cancelled = false
    setWeakError(false)
    void Promise.all(
      planBookIds.map(async (id) => ({
        bookId: id,
        rows: await readMasteryPages(listMastery, { bookId: id, states: ['weak'] }),
      })),
    ).then(
      (sources) => {
        if (!cancelled) setWeakSources(sources)
      },
      () => {
        if (!cancelled) setWeakError(true)
      },
    )
    return () => {
      cancelled = true
    }
  }, [planBookIds, showOnly, weakRevision])

  useEffect(() => {
    if (showOnly === 'output' || !hasFeynman) return
    let cancelled = false
    setDraftStatus('loading')
    const read = async () => {
      try {
        const pointers = listLearningDraftPointers(window.localStorage, planBookIds, planEntityIds)
        return await findLearningDraft(pointers, { getSession, listEntities, listConceptCards })
      } catch {
        return null
      }
    }
    void read().then((result) => {
      if (cancelled) return
      setDraft(result)
      setDraftStatus(result ? 'ready' : 'empty')
    })
    return () => {
      cancelled = true
    }
  }, [hasFeynman, planBookIds, planEntityIds, showOnly])

  const loadQueue = async (epoch: number) => {
    const requestId = ++queueRequest.current
    const isCurrent = () => scopeEpoch.current === epoch && queueRequest.current === requestId
    try {
      const [due, settings] = await Promise.allSettled([
        listReviewQueue(bookId || null, scope && !bookId ? { limit: 500 } : {}),
        loadLearningSettings(),
      ])
      if (!isCurrent()) return
      if (due.status === 'fulfilled') {
        setQueue(
          scopeReviewQueue(due.value, {
            bookId,
            bookIds: scope ?? undefined,
            entityIds: domainScope ? new Set(domainScope.entityIds) : undefined,
          }),
        )
      }
      if (settings.status === 'fulfilled') {
        const review = settings.value.review
        setDailyCap(review.dailyCap)
        setPaused(review.paused)
        if (review.paused && currentReviewCard(sessionRef.current)) changeReviewSession(null)
      }
      const failure =
        settings.status === 'rejected' ? settings : due.status === 'rejected' ? due : null
      setQueueError(failure ? messageOf(failure.reason) : null)
    } catch (cause) {
      if (isCurrent()) setQueueError(messageOf(cause))
    } finally {
      if (isCurrent()) setQueueLoading(false)
    }
  }

  const load = async (epoch: number) => {
    const requestId = ++learningRequest.current
    const isCurrent = () => scopeEpoch.current === epoch && learningRequest.current === requestId
    setLoading(true)
    const scopeSet = scope !== null && !bookId ? scope : null
    const results = await Promise.allSettled([
      loadQueue(epoch),
      (async () => {
        const mastery = await listMastery({ bookId: bookId || null, limit: 1000 })
        if (!isCurrent()) return
        setRows(
          scopeSet ? mastery.filter((row) => !row.bookId || scopeSet.has(row.bookId)) : mastery,
        )
      })(),
      (async () => {
        const pending = await getLearningAttention(bookId || null)
        if (!isCurrent()) return
        setAttention(scopeSet ? pending.filter((row) => scopeSet.has(row.bookId)) : pending)
      })(),
      (async () => {
        const ids = scopeSet ? scopedBookIds : [bookId || null]
        const [statsRows, qualityRows] = await Promise.all([
          Promise.all(ids.map((id) => getLearningStats(id))),
          Promise.all(ids.map((id) => getQuizQuality(id))),
        ])
        if (!isCurrent()) return
        setStats(scopeSet ? aggregateStats(statsRows) : statsRows[0])
        setQuality(scopeSet ? aggregateQuality(qualityRows) : qualityRows[0])
      })(),
    ])
    if (isCurrent()) {
      const failure = results.find((result) => result.status === 'rejected')
      setRefreshError(failure ? messageOf(failure.reason) : null)
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(scopeEpoch.current)
    return () => {
      scopeEpoch.current += 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId])

  /** 复测、错因与校准各自读取，题目详情只用于当前范围内的来源与参考。 */
  const loadQuality = async () => {
    const epoch = scopeEpoch.current
    const requestId = ++qualityRequest.current
    const isCurrent = () => scopeEpoch.current === epoch && qualityRequest.current === requestId
    const [retests, wrongAnswers, calibs] = await Promise.allSettled([
      scope && !bookId
        ? Promise.all(scopedBookIds.map((id) => listRetests(id))).then((rows) => ({
            items: rows
              .flatMap((row) => row.items)
              .sort((left, right) => left.dueAt - right.dueAt)
              .slice(0, 2),
            staleExcluded: sumBy(rows, (row) => row.staleExcluded),
            answeredToday: sumBy(rows, (row) => row.answeredToday),
            dailyCap: rows[0]?.dailyCap ?? 0,
          }))
        : listRetests(bookId || null),
      scope && !bookId
        ? listWrongAnswers(null, 50).then((rows) =>
            rows.filter((row) => scope.has(row.bookId)).slice(0, 5),
          )
        : listWrongAnswers(bookId || null, 5),
      scope && !bookId
        ? Promise.all(scopedBookIds.map((id) => getCalibration(id))).then(aggregateCalibration)
        : getCalibration(bookId || null),
    ])
    if (!isCurrent()) return
    const nextRetest = retests.status === 'fulfilled' ? retests.value : null
    const nextWrong = wrongAnswers.status === 'fulfilled' ? wrongAnswers.value : []
    setRetest(nextRetest)
    setRetestUnavailable(retests.status === 'rejected')
    setWrong(nextWrong)
    setCalibration(calibs.status === 'fulfilled' ? calibs.value : null)
    const failure = [retests, wrongAnswers, calibs].find((result) => result.status === 'rejected')
    setQualityRefreshError(failure ? messageOf(failure.reason) : null)

    const wrongBookIds = new Set(onOpenAt ? nextWrong.map((row) => row.bookId) : [])
    const bookIds = new Set(wrongBookIds)
    for (const item of nextRetest?.items ?? []) {
      if (item.bookId && item.question && item.question.type !== 'single_choice')
        bookIds.add(item.bookId)
    }
    setQuestions(new Map())
    setQuestionsLoading(bookIds.size > 0)
    const details = await Promise.allSettled([
      ...[...bookIds].map((id) => listQuiz({ bookId: id, limit: 200 })),
      ...[...wrongBookIds].map((id) => listQuiz({ bookId: id, status: 'retired', limit: 200 })),
    ])
    if (!isCurrent()) return
    const nextQuestions: QuestionLookup = new Map()
    for (const result of details) {
      if (result.status !== 'fulfilled') continue
      for (const question of result.value)
        nextQuestions.set(questionKey(question.bookId, question.id), question)
    }
    setQuestions(nextQuestions)
    setQuestionsLoading(false)
  }

  useEffect(() => {
    if (showOnly === 'output') return
    void loadQuality()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, showOnly])

  useEffect(() => {
    const missing = Array.from(new Set(queue.map((item) => item.bookId))).filter(
      (id): id is string => typeof id === 'string' && id !== '' && !loadedCardsRef.current.has(id),
    )
    if (missing.length === 0) return
    for (const id of missing) loadedCardsRef.current.add(id)
    void Promise.all(
      missing.map((id) => listConceptCards(id).catch(() => [] as ConceptCard[])),
    ).then((lists) => {
      setCards((current) => {
        const next = { ...current }
        for (const card of lists.flat()) {
          const key = JSON.stringify([card.bookId, card.entityId])
          if (!next[key] || next[key].version < card.version) next[key] = card
        }
        return next
      })
    })
  }, [queue])

  const counts = useMemo(() => {
    const tally: Record<MasteryState, number> = {
      untested: 0,
      weak: 0,
      learning: 0,
      solid: 0,
      mastered: 0,
    }
    for (const row of rows) tally[row.state] += 1
    return tally
  }, [rows])

  const visible = useMemo(() => {
    if (filter === 'all') return rows
    return rows.filter((row) => row.state === filter)
  }, [rows, filter])

  const todayQueue = useMemo(() => dailyQueue(queue, dailyCap, Date.now()), [queue, dailyCap])
  const current = paused ? null : currentReviewCard(reviewSession)
  const reviewDone = !!reviewSession && !currentReviewCard(reviewSession)
  const weakest = useMemo(
    () =>
      weakestToday({
        sources: weakSources ?? [],
        entityIds: planEntityIds,
        reviewCards: reviewSession
          ? [...reviewSession.cards.values()]
          : paused || queueError || queueLoading
            ? []
            : todayQueue,
      }),
    [paused, planEntityIds, queueError, queueLoading, reviewSession, todayQueue, weakSources],
  )
  const currentCard = current
    ? cards[JSON.stringify([current.bookId, current.entityId])]
    : undefined
  /** 参考文本 = 定义 + 要点；两者都空时不做判定，直接走自评。 */
  const recallReference = currentCard
    ? [currentCard.definition, ...currentCard.points]
        .filter((part) => part.trim() !== '')
        .join('。')
    : ''

  const changeReviewSession = (session: ReviewSession | null) => {
    sessionRef.current = session
    setReviewSession(session)
    setShowAnswer(false)
    setRecallText('')
    setRecall(null)
    setRecallSkipped(false)
    setPrediction(null)
  }

  useEffect(() => {
    if (current) reviewTitle.current?.focus()
  }, [current])

  const startReview = () => {
    if (reviewWriting.current) return
    if (currentReviewCard(sessionRef.current)) {
      reviewTitle.current?.focus()
      return
    }
    if (queueLoading || queueError) return
    const session = startReviewSession(queue, dailyCap, paused, Date.now())
    if (!session) return
    changeReviewSession(session)
    setReviewError(null)
    setReviewNotice(null)
    setNotice(null)
  }

  /** 回忆判定：少于 8 个有效字符视为跳过，不判定也不提示对错。 */
  const judgeRecallAnswer = () => {
    if (!currentCard || recallReference === '') return
    const chars = countEffectiveChars(recallText)
    if (chars < RECALL_MIN_CHARS) {
      setRecall(null)
      setRecallSkipped(true)
      return
    }
    setRecall(judgeRecall(recallText, recallReference, currentCard.points))
    setRecallSkipped(false)
  }

  const writeCurrent = async (
    item: ReviewItemRow,
    outcome: 'rated' | 'paused',
    write: (card: ReviewItemRow) => Promise<unknown>,
    feedback: string | null,
  ) => {
    const session = sessionRef.current
    if (!session || currentReviewCard(session)?.id !== item.id || reviewWriting.current) return
    const epoch = scopeEpoch.current
    setBusy(true)
    setReviewError(null)
    setReviewNotice(null)
    let next: ReviewSession | null
    try {
      next = await writeReviewCard(session, item.id, outcome, reviewWriting, write)
    } catch (cause) {
      if (scopeEpoch.current === epoch) setReviewError(messageOf(cause))
      return
    } finally {
      setBusy(false)
    }

    if (!next || scopeEpoch.current !== epoch) return
    setQueue((items) => items.filter((card) => card.id !== item.id))
    if (sessionRef.current === session) {
      changeReviewSession(next)
      if (!currentReviewCard(next)) {
        setWeakSources(null)
        setWeakRevision((revision) => revision + 1)
        setPlanFocusRevision((revision) => revision + 1)
        const done = t('今天的 {count} 张复习完成了。', { count: next.reviewed })
        setReviewNotice(feedback ? `${done} ${feedback}` : done)
      } else {
        setReviewNotice(feedback)
      }
    }
    void load(epoch)
    if (outcome === 'rated') void loadQuality()
  }

  const rate = async (rating: ReviewRating) => {
    if (!current || !showAnswer) return
    // 判定只降不升、最多一档；FSRS 用最终档位排期，不用原始自评。
    const judgement = recall
    const final = judgement ? finalRating(rating, judgement.verdict) : rating
    const chars = countEffectiveChars(recallText)
    const mapping = judgement
      ? t('系统判定：{verdict}；最终按 {final} 记录', {
          verdict: t(VERDICT_LABELS[judgement.verdict]),
          final: t(RATING_LABELS[final]),
        })
      : null
    const feedback = confidenceFeedbackText(reviewConfidenceFeedback(prediction, final), t)
    await writeCurrent(
      current,
      'rated',
      (card) =>
        applyReviewRating(
          card,
          final,
          Date.now(),
          judgement
            ? {
                sourceType: 'recall_check',
                note: JSON.stringify({
                  verdict: judgement.verdict,
                  similarity: Math.round(judgement.similarity * 1000) / 1000,
                  self: rating,
                  final,
                  chars,
                }),
                // 判定命中但自评不是「想起来了」：方向冲突，降置信避免放大。
                confidence:
                  judgement.verdict === 'hit' && final !== 'remembered'
                    ? 0.5
                    : judgement.confidence,
                sourceCfi: currentCard?.sourceCfis[0],
                // 翻答案前选的把握度只进校准统计，不影响 FSRS。
                predictedConfidence: prediction ?? undefined,
              }
            : {
                sourceType: 'review',
                predictedConfidence: prediction ?? undefined,
              },
        ),
      mapping ? `${mapping}${uiSentenceEnd()} ${feedback}` : feedback,
    )
  }

  const togglePause = async () => {
    if (reviewWriting.current) return
    reviewWriting.current = true
    setBusy(true)
    setReviewError(null)
    try {
      const next = !paused
      await saveSetting('learning.review', 'global', {
        dailyCap,
        paused: next,
        reminder: 'none',
      })
      if (bookId) await pauseReview({ bookId, paused: next }).catch(() => 0)
      setPaused(next)
      if (next && currentReviewCard(sessionRef.current)) changeReviewSession(null)
      setNotice(next ? t('复习已暂停。') : t('复习已恢复。'))
      setQueueLoading(true)
      void loadQueue(scopeEpoch.current)
    } catch (cause) {
      setReviewError(messageOf(cause))
    } finally {
      reviewWriting.current = false
      setBusy(false)
    }
  }

  const pauseCurrent = async () => {
    if (!current) return
    await writeCurrent(
      current,
      'paused',
      (card) => pauseReview({ itemId: card.id, paused: true }),
      t('已暂停「{name}」的复习。', { name: current.name }),
    )
  }

  const refreshLearning = () => load(scopeEpoch.current)

  const changeBook = (id: string) => {
    if (id === bookId) return
    scopeEpoch.current += 1
    changeReviewSession(null)
    setQueue([])
    setQueueLoading(true)
    setQueueError(null)
    setReviewError(null)
    setReviewNotice(null)
    setRows([])
    setError(null)
    setRefreshError(null)
    setQualityRefreshError(null)
    setNotice(null)
    setWeakSources(null)
    setWeakViewing(null)
    setWeakViewed(false)
    setWeakSourceCfi(null)
    setEvidenceFor(null)
    setDraft(null)
    setOpenDraft(null)
    setDraftStatus('loading')
    setArtifactTopic(null)
    setArtifact(null)
    setCompletedRetests({})
    setRetest(null)
    setRetestUnavailable(false)
    setWrong([])
    setCalibration(null)
    setQuestions(new Map())
    setQuestionsLoading(false)
    setBookId(id)
  }

  /** 复测作答：答对/答错只影响复测状态机，FSRS 卡不动。 */
  const answerRetest = async (item: RetestItemRow, practice: RetestPractice, correct: boolean) => {
    const key = practiceKey(item)
    if (retestWriting.current || completedRetests[key]) return
    const epoch = scopeEpoch.current
    retestWriting.current = true
    setRetestBusy(true)
    setError(null)
    try {
      const result = await applyRetest({ itemId: item.id, correct })
      if (scopeEpoch.current !== epoch) return
      const message = result.closed
        ? t('连续答对两次，这次复测已关闭。')
        : correct
          ? t('记一次答对；2 天后还有一次复测。')
          : t('答错：复测重新计数，2 天后再来。')
      setCompletedRetests((current) => ({
        ...current,
        [key]: { item, practice, result: { correct, message } },
      }))
      await Promise.all([loadQuality(), refreshLearning()])
    } catch (cause) {
      if (scopeEpoch.current === epoch) setError(messageOf(cause))
    } finally {
      retestWriting.current = false
      setRetestBusy(false)
    }
  }

  const dueRetests = (retest?.items ?? []).filter((item) => !completedRetests[practiceKey(item)])
  const wrongSource = onOpenAt
    ? recentWrongSource(
        planEntityIds
          ? wrong.filter((row) => row.entityId && planEntityIds.has(row.entityId))
          : wrong,
        questions,
      )
    : null

  /** 错因可后补：点一下 chip 立即持久化，备注取自输入框。 */
  const submitAttribution = async (row: QuizWrongRow, attribution: Attribution) => {
    try {
      await setAnswerAttribution({
        answerId: row.answerId,
        attribution,
        attributionNote: attributionDraft[row.answerId] ?? null,
      })
      setNotice(t('错因已记录。'))
      await loadQuality()
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  const openEvidence = async (row: MasteryListRow) => {
    const epoch = scopeEpoch.current
    setEvidenceFor(row)
    setEvidenceBusy(true)
    setEvidence([])
    setManualNote('')
    setError(null)
    setEvidenceError(null)
    try {
      const items = await listEvidence({ entityId: row.entityId })
      if (scopeEpoch.current === epoch) setEvidence(items)
    } catch (cause) {
      if (scopeEpoch.current === epoch) setEvidenceError(messageOf(cause))
    } finally {
      if (scopeEpoch.current === epoch) setEvidenceBusy(false)
    }
  }

  const openWeak = (row: MasteryListRow) => {
    setWeakViewing(row)
    setWeakSourceCfi(null)
    void openEvidence(row)
    if (row.bookId && onOpenAt) {
      const epoch = scopeEpoch.current
      void listConceptCards(row.bookId)
        .then((items) => {
          if (scopeEpoch.current !== epoch) return
          const latest = items
            .filter((card) => card.entityId === row.entityId && card.bookId === row.bookId)
            .sort((left, right) => right.version - left.version)[0]
          setWeakSourceCfi(latest?.sourceCfis[0] ?? null)
        })
        .catch(() => undefined)
    }
  }

  useEffect(() => {
    if (weakViewing) evidenceTitle.current?.focus()
  }, [weakViewing])

  const closeDraft = async (selected: LearningDraft) => {
    setOpenDraft(null)
    setDraftStatus('loading')
    const epoch = scopeEpoch.current
    try {
      const session = await getSession(selected.id)
      if (scopeEpoch.current !== epoch) return
      const entityId = selected.concept.entityId
      const pointer = { id: selected.id, bookId: selected.bookId, entityId }
      const entities = session?.status === 'completed' ? [] : await listEntities(selected.bookId)
      if (scopeEpoch.current !== epoch) return
      setDraftStatus(
        learningDraftAfterClose(
          session,
          pointer,
          entities.some((entity) => entity.id === entityId),
        ),
      )
    } catch {
      if (scopeEpoch.current === epoch) setDraftStatus('unavailable')
    }
  }

  const refreshEvidence = async (entityId: string) => {
    setEvidence(await listEvidence({ entityId }))
    await refreshLearning()
  }

  const submitManual = async (polarity: -1 | 1) => {
    if (!evidenceFor) return
    const note = manualNote.trim()
    if (!note) {
      setNotice(t('手动修正必须写明原因，注明你依据哪段原文或哪次判断。'))
      return
    }
    setEvidenceBusy(true)
    try {
      await overrideMastery({
        entityId: evidenceFor.entityId,
        bookId: evidenceFor.bookId ?? undefined,
        polarity,
        note,
      })
      setManualNote('')
      setNotice(
        polarity > 0
          ? t('已记为手动「更扎实」，原因留在证据里。')
          : t('已记为手动「有漏洞」，原因留在证据里。'),
      )
      await refreshEvidence(evidenceFor.entityId)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setEvidenceBusy(false)
    }
  }

  const clearManual = async () => {
    if (!evidenceFor) return
    setEvidenceBusy(true)
    try {
      await resetMastery(evidenceFor.entityId)
      setNotice(t('已清除手动修正；作答与讲述证据不受影响。'))
      await refreshEvidence(evidenceFor.entityId)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setEvidenceBusy(false)
    }
  }

  const makeMap = async () => {
    if (!online) {
      setNotice(t('离线状态下不能生成理解地图，联网后再试。'))
      return
    }
    const target = bookId ? bookMap[bookId] : books[0]
    if (!target) {
      setNotice(t('先导入一本书再生成理解地图。'))
      return
    }
    setBusy(true)
    try {
      const result = await generateUnderstandingMap(target)
      setNotice(t('理解地图已保存：{path}', { path: result.path }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const generateArtifact = async () => {
    if (!online) {
      setError(t('离线状态下不能生成产出，联网后再试。'))
      return
    }
    const target = artifactTarget
    if (!target || !sources?.notes || artifactBusy) return
    const { topic, cfi, notes } = sources
    const epoch = scopeEpoch.current
    setArtifactBusy(true)
    setError(null)
    try {
      const outcome = await generateLearningArtifact({
        skillId: artifactSkill,
        bookId: target.id,
        bookTitle: target.title,
        topic: topic?.name ?? target.title,
        notes,
        points: topic?.card.points,
      })
      if (scopeEpoch.current === epoch) {
        setArtifact({ ...outcome, bookId: target.id, entityId: topic?.card.entityId, cfi })
        setNotice(t('产出已保存：{path}', { path: outcome.path }))
      }
    } catch (cause) {
      if (scopeEpoch.current === epoch) setError(messageOf(cause))
    } finally {
      setArtifactBusy(false)
    }
  }

  const renderEvidence = () => {
    if (!evidenceFor) return null
    return (
      <aside className="learning-evidence" aria-label={t('掌握度证据')}>
        <div className="learning-evidence-head">
          <div>
            <p className="learning-kicker">{t('为什么是这个状态')}</p>
            <h2 ref={evidenceTitle} tabIndex={-1}>
              {evidenceFor.name}
            </h2>
            <FeatureHintLine className="learning-note">
              {t('查看哪些练习、讲述或人工修正影响了这个判断。')}
            </FeatureHintLine>
            <p className="learning-note">
              {evidenceFor.value === null
                ? t('还没有证据，所以显示「未检验」，不是 0 分。')
                : t('掌握度 {score} · 置信度 {percent}%；时间会让证据自然衰减', {
                    score: Math.round(evidenceFor.value),
                    percent: Math.round(evidenceFor.confidence * 100),
                  })}
            </p>
          </div>
          <FeatureHint
            as="button"
            message={t('收起依据详情，返回概念清单。')}
            type="button"
            className="learning-link"
            onClick={() => {
              setEvidenceFor(null)
              setWeakViewing(null)
              setEvidence([])
              setManualNote('')
            }}
          >
            {t('关闭')}
          </FeatureHint>
        </div>

        {weakViewing?.bookId && weakSourceCfi && onOpenAt && (
          <FeatureHint
            as="button"
            type="button"
            className="learning-link"
            message={t('跳到这条学习证据对应的书中位置。')}
            onClick={() => onOpenAt(weakViewing.bookId as string, weakSourceCfi)}
          >
            {t('回原文')}
          </FeatureHint>
        )}
        {evidenceError ? (
          <p className="learning-error" role="status">
            {evidenceError}
          </p>
        ) : evidenceBusy && evidence.length === 0 ? (
          <p className="learning-empty">{t('正在读取证据…')}</p>
        ) : evidence.length === 0 ? (
          <p className="learning-empty">
            {t('还没有证据。做完一次检验或讲述后，这里会逐条列出原因、来源与权重。')}
          </p>
        ) : (
          <ul className="learning-evidence-list">
            {evidence.map((item) => (
              <li key={item.id} className="learning-evidence-item">
                <div className="learning-evidence-main">
                  <strong>{t(EVIDENCE_LABELS[item.kind] ?? item.kind)}</strong>
                  <span
                    className={`learning-evidence-polarity is-${item.polarity > 0 ? 'up' : item.polarity < 0 ? 'down' : 'flat'}`}
                  >
                    {item.polarity > 0 ? t('变强') : item.polarity < 0 ? t('变弱') : t('中性')}
                  </span>
                  <span className="learning-muted">
                    {t('权重 {weight} · 置信度 {percent}%', {
                      weight: item.weight,
                      percent: Math.round(item.confidence * 100),
                    })}
                  </span>
                  <time dateTime={new Date(item.createdAt).toISOString()}>
                    {formatTime(item.createdAt)}
                  </time>
                </div>
                {item.note && <p className="learning-evidence-note">{item.note}</p>}
                <div className="learning-evidence-source">
                  <span>{item.sourceType}</span>
                  {item.sourceCfi && (item.bookId ?? evidenceFor.bookId ?? bookId) && onOpenAt && (
                    <FeatureHint
                      as="button"
                      message={t('跳到这条学习证据对应的书中位置。')}
                      type="button"
                      className="learning-link"
                      onClick={() =>
                        onOpenAt(
                          item.bookId ?? evidenceFor.bookId ?? bookId,
                          item.sourceCfi as string,
                        )
                      }
                    >
                      {t('回原文')}
                    </FeatureHint>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {!weakViewing && (
          <div className="learning-manual">
            <label className="learning-manual-label" htmlFor="learning-manual-note">
              {t('手动修正原因')}
            </label>
            <FeatureHint
              as="textarea"
              message={t('写出判断理由，方便以后核对这次修正。')}
              id="learning-manual-note"
              value={manualNote}
              maxLength={500}
              placeholder={t('例如：我把概念理解反了；或这段我其实能讲清，只是题出偏了。')}
              onChange={(event) => setManualNote(event.target.value)}
            />
            <div className="learning-manual-actions">
              <FeatureHint
                as="button"
                message={t('追加一条带原因的正向判断。')}
                type="button"
                className="learning-action"
                disabled={evidenceBusy || manualNote.trim().length === 0}
                onClick={() => void submitManual(1)}
              >
                {t('我认为更扎实')}
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('追加一条带原因的薄弱判断。')}
                type="button"
                className="learning-action"
                disabled={evidenceBusy || manualNote.trim().length === 0}
                onClick={() => void submitManual(-1)}
              >
                {t('我认为有漏洞')}
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('移除这个概念的手动修正，保留练习记录。')}
                type="button"
                className="learning-link"
                disabled={evidenceBusy}
                onClick={() => void clearManual()}
              >
                {t('清除手动修正')}
              </FeatureHint>
            </div>
          </div>
        )}
      </aside>
    )
  }

  return (
    <div className={`learning-view${embedded ? ' is-embedded' : ''}`}>
      {embedded ? null : (
        <AppHeader
          active="learning"
          subtitle={t('读、考、讲、复习串成一条线')}
          onNavigate={onNavigate}
        >
          <FeatureHint
            as="button"
            message={t('打开设置，调整外观和使用偏好。')}
            type="button"
            className="icon-button"
            onClick={onOpenSettings}
            aria-label={t('设置')}
          >
            <SettingsIcon />
          </FeatureHint>
        </AppHeader>
      )}

      <main className="learning-main">
        <div className="learning-toolbar">
          {onBack && (
            <FeatureHint
              as="button"
              type="button"
              className="learning-link learning-overview-back"
              message={t('回到学习总览，查看其他项目或今天的安排。')}
              onClick={onBack}
            >
              {t('返回学习总览')}
            </FeatureHint>
          )}
          <label className="learning-book-picker">
            <BookIcon width={16} height={16} />
            <FeatureHint
              as="select"
              message={t('把这里的学习内容缩小到选中的书。')}
              value={bookId}
              aria-label={t('按书筛选')}
              disabled={busy || retestBusy || artifactBusy}
              onChange={(event) => changeBook(event.target.value)}
            >
              <option value="">{scope ? t('全部项目书籍') : t('全部书籍')}</option>
              {allowedBooks.map((book) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </FeatureHint>
          </label>
        </div>

        {domainScope ? (
          <div className="learning-toolbar" role="status">
            <p className="learning-note">
              {t('正在按领域「{name}」筛选复习：只显示本领域实体，排期与 FSRS 参数不变。', {
                name: domainScope.name,
              })}
            </p>
            {onClearDomainScope ? (
              <FeatureHint
                as="button"
                message={t('退出本领域的复习范围，回到普通学习页。')}
                type="button"
                className="learning-link"
                onClick={onClearDomainScope}
              >
                {t('清除领域筛选')}
              </FeatureHint>
            ) : null}
          </div>
        ) : null}

        {showOnly !== 'output' && (
          <>
            <TodayLearningPlan
              steps={[
                {
                  id: 'review',
                  status: paused
                    ? 'paused'
                    : reviewDone
                      ? 'done'
                      : current
                        ? 'ready'
                        : queueLoading
                          ? 'loading'
                          : queueError
                            ? 'unavailable'
                            : todayQueue.length
                              ? 'ready'
                              : 'empty',
                  name:
                    (reviewDone && reviewSession
                      ? t('已完成 {count} 张', { count: reviewSession.reviewed })
                      : current?.name) ??
                    (todayQueue.length
                      ? t('{count} 个概念到期', { count: todayQueue.length })
                      : undefined),
                },
                {
                  id: 'weak',
                  status: weakViewed
                    ? 'done'
                    : weakViewing
                      ? 'ready'
                      : weakError
                        ? 'unavailable'
                        : !weakSources
                          ? 'loading'
                          : weakest
                            ? 'ready'
                            : 'empty',
                  name: weakViewed ? undefined : (weakViewing ?? weakest)?.name,
                },
                {
                  id: 'draft',
                  status: hasFeynman ? draftStatus : 'empty',
                  name: draft?.concept.name,
                },
              ]}
              reviewing={!!current}
              viewingWeak={!!weakViewing}
              busy={busy}
              focusRevision={planFocusRevision}
              onReview={startReview}
              onWeak={() => {
                if (weakest) openWeak(weakest)
              }}
              onContinue={() => {
                setWeakViewed(true)
                setWeakViewing(null)
                setEvidenceFor(null)
                setPlanFocusRevision((revision) => revision + 1)
              }}
              onDraft={() => {
                if (
                  hasFeynman &&
                  draft &&
                  planBookIds.includes(draft.bookId) &&
                  (!planEntityIds || planEntityIds.has(draft.concept.entityId))
                )
                  setOpenDraft(draft)
              }}
            />
            {weakViewing && renderEvidence()}
            <section className="learning-review-card" aria-label={t('今日回顾')}>
              <div className="learning-review-head">
                <div>
                  <p className="learning-kicker">{t('今日回顾')}</p>
                  <h2 ref={reviewSectionTitle} tabIndex={-1}>
                    {paused
                      ? t('复习已暂停')
                      : todayQueue.length > 0
                        ? t('{count} 个概念到期', { count: todayQueue.length })
                        : domainScope
                          ? t('本领域今天没有到期的复习')
                          : t('今天没有到期的复习')}
                  </h2>
                  <FeatureHintLine className="learning-note">
                    {t('先回想，再核对答案并安排下次回顾。')}
                  </FeatureHintLine>
                  <p className="learning-note">
                    {t('每日上限 {count} 张；看完答案再自评，不自评不算复习。', {
                      count: dailyCap,
                    })}
                  </p>
                </div>
                <div className="learning-review-actions">
                  <FeatureHint
                    as="button"
                    message={
                      paused ? t('恢复查看并练习到期的概念。') : t('暂停今日回顾，之后可再恢复。')
                    }
                    type="button"
                    className="learning-link"
                    disabled={busy || queueLoading}
                    onClick={() => void togglePause()}
                  >
                    {paused ? t('恢复复习') : t('暂停复习')}
                  </FeatureHint>
                  <FeatureHint
                    as="button"
                    message={t('逐张复习今天到期的概念。')}
                    type="button"
                    className="learning-primary"
                    disabled={
                      busy ||
                      paused ||
                      (!current && (queueLoading || !!queueError || todayQueue.length === 0))
                    }
                    onClick={startReview}
                  >
                    {current ? t('继续回顾') : t('开始回顾')}
                  </FeatureHint>
                </div>
              </div>

              {reviewNotice && (
                <p className="learning-notice" role="status">
                  {reviewNotice}
                </p>
              )}
              {reviewError && (
                <p className="learning-error" role="alert">
                  {reviewError}
                </p>
              )}

              {reviewSession && current ? (
                <div className="learning-review-run">
                  <div className="learning-review-progress">
                    {t('第 {current} / {total} 张 · 已完成 {done}', {
                      current: reviewSession.cursor + 1,
                      total: reviewSession.ids.length,
                      done: reviewSession.reviewed,
                    })}
                  </div>
                  <h3 ref={reviewTitle} tabIndex={-1}>
                    {current.name}
                  </h3>
                  <p className="learning-review-prompt">{t('先不看原文，回忆它的含义与要点。')}</p>
                  {recall ? (
                    <div
                      className={`learning-recall-result is-${recall.verdict}`}
                      role="status"
                      aria-live="polite"
                    >
                      <div className="learning-recall-head">
                        <strong>
                          {t('判定：{verdict}', { verdict: t(VERDICT_LABELS[recall.verdict]) })}
                        </strong>
                        <span>
                          {t('相似度 {value}%', {
                            value: Math.round(recall.similarity * 100),
                          })}
                        </span>
                      </div>
                      {recall.missingPoints.length > 0 ? (
                        <div className="learning-recall-missing">
                          <span>{t('缺失要点')}</span>
                          <ul>
                            {recall.missingPoints.map((point) => (
                              <li key={point}>{point}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {showAnswer ? (
                    <>
                      <div className="learning-answer">
                        <h4>{t('参考答案')}</h4>
                        <p>{currentCard?.definition || t('这个概念还没有概念卡定义。')}</p>
                        {currentCard && currentCard.points.length > 0 && (
                          <ul>
                            {currentCard.points.map((point) => (
                              <li key={point}>{point}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <div className="learning-ratings" role="group" aria-label={t('复习自评')}>
                        {RATINGS.map((item) => (
                          <FeatureHint
                            as="button"
                            message={t(
                              {
                                remembered: '用记得很清楚的自评安排下次回顾。',
                                hazy: '记录还不熟，通常会更早再回顾。',
                                forgot: '记录没想起来，让这个概念更早复习。',
                              }[item.id],
                            )}
                            key={item.id}
                            type="button"
                            className="learning-rating"
                            disabled={busy}
                            onClick={() => void rate(item.id)}
                          >
                            <strong>{t(item.label)}</strong>
                            <span>{t(item.hint)}</span>
                          </FeatureHint>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      {recallReference !== '' ? (
                        <div className="learning-recall">
                          <label className="learning-recall-label" htmlFor="learning-recall-input">
                            {t('可选：用一句话写出它的定义或机制')}
                          </label>
                          <textarea
                            id="learning-recall-input"
                            className="learning-recall-input"
                            rows={3}
                            maxLength={200}
                            value={recallText}
                            disabled={busy}
                            placeholder={t('写下你记得的内容；不足 8 个有效字符视为跳过')}
                            onChange={(event) => {
                              setRecallText(event.target.value)
                              setRecall(null)
                              setRecallSkipped(false)
                            }}
                          />
                          <div className="learning-recall-actions">
                            <FeatureHint
                              as="button"
                              message={t('将你写的回忆和概念要点对照。')}
                              type="button"
                              className="learning-link"
                              disabled={busy || recallText.trim() === ''}
                              onClick={judgeRecallAnswer}
                            >
                              {t('判定')}
                            </FeatureHint>
                            <span className="learning-recall-count">
                              {t('{count} / 200', { count: recallText.length })}
                            </span>
                          </div>
                          {recallSkipped ? (
                            <p className="learning-recall-hint">
                              {t('有效内容不足 8 个字符，已跳过判定。')}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="learning-chips" role="group" aria-label={t('预测把握度')}>
                        <span className="learning-muted">
                          {t('翻答案前：这次有多大把握？（可跳过）')}
                        </span>
                        {PREDICTION_CHOICES.map((choice) => (
                          <FeatureHint
                            as="button"
                            message={t(
                              {
                                '0.9': '记录你答前认为自己很可能答对。',
                                '0.6': '记录你答前觉得会一点，但还拿不准。',
                                '0.3': '记录你答前主要靠猜，之后可对照结果。',
                              }[choice.value],
                            )}
                            key={choice.value}
                            type="button"
                            className={`learning-chip ${prediction === choice.value ? 'is-active' : ''}`}
                            aria-pressed={prediction === choice.value}
                            disabled={busy}
                            onClick={() => setPrediction(choice.value)}
                          >
                            {t(choice.text)}
                          </FeatureHint>
                        ))}
                      </div>
                      <div className="learning-review-actions">
                        <FeatureHint
                          as="button"
                          message={t('翻开概念定义和要点，核对刚才的回想。')}
                          type="button"
                          className="learning-primary"
                          onClick={() => setShowAnswer(true)}
                        >
                          {t('显示答案')}
                        </FeatureHint>
                        <FeatureHint
                          as="button"
                          message={t('先停掉这一个概念的后续回顾。')}
                          type="button"
                          className="learning-link"
                          disabled={busy}
                          onClick={() => void pauseCurrent()}
                        >
                          {t('暂停这个概念')}
                        </FeatureHint>
                      </div>
                    </>
                  )}
                  <FeatureHint
                    as="button"
                    message={t('收起当前回顾，未评分的卡可稍后再做。')}
                    type="button"
                    className="learning-link"
                    disabled={busy}
                    onClick={() => {
                      changeReviewSession(null)
                      setReviewError(null)
                    }}
                  >
                    {t('稍后再复习')}
                  </FeatureHint>
                </div>
              ) : null}
            </section>

            <section className="learning-quality-card" aria-label={t('变式复测')}>
              <div className="learning-review-head">
                <div>
                  <p className="learning-kicker">{t('变式复测')}</p>
                  <h2 ref={retestTitle} tabIndex={-1}>
                    {retestUnavailable
                      ? t('复测题暂时无法读取')
                      : dueRetests.length > 0
                        ? t('今日 {count} 道复测', { count: dueRetests.length })
                        : t('今天没有到期的复测')}
                  </h2>
                  <FeatureHintLine className="learning-note">
                    {t('过几天再练错过的考点，看看还能不能答对。')}
                  </FeatureHintLine>
                  <p className="learning-note">
                    {t('错题 2 天后再练；连续答对两次结项，每日最多 {count} 道。', {
                      count: retest?.dailyCap ?? 2,
                    })}
                  </p>
                </div>
              </div>
              {retest && retest.staleExcluded > 0 ? (
                <p className="learning-note">
                  {t('另有 {count} 道超过 7 天未复测，已退回普通复习，记录仍保留。', {
                    count: retest.staleExcluded,
                  })}
                </p>
              ) : null}
              {dueRetests.length > 0 || Object.keys(completedRetests).length > 0 ? (
                <ul className="learning-quality-list">
                  {[...Object.values(completedRetests).map(({ item }) => item), ...dueRetests].map(
                    (item) => {
                      const key = practiceKey(item)
                      const completed = completedRetests[key]
                      const details =
                        item.bookId && item.question
                          ? questions.get(questionKey(item.bookId, item.question.id))
                          : undefined
                      const practice = completed?.practice ?? retestPractice(item.question, details)
                      return (
                        <RetestPracticeCard
                          key={key}
                          item={item}
                          practice={practice}
                          result={completed?.result}
                          busy={retestBusy}
                          loading={
                            questionsLoading &&
                            !!item.bookId &&
                            !!item.question &&
                            item.question.type !== 'single_choice'
                          }
                          onReview={() => reviewSectionTitle.current?.focus()}
                          onAnswer={(correct) => {
                            if (practice) void answerRetest(item, practice, correct)
                          }}
                        />
                      )
                    },
                  )}
                </ul>
              ) : retestUnavailable ? (
                <FeatureHint
                  as="button"
                  type="button"
                  className="learning-link"
                  message={t('转到今日回顾，按原有安排练习到期概念。')}
                  onClick={() => reviewSectionTitle.current?.focus()}
                >
                  {t('去普通回顾')}
                </FeatureHint>
              ) : (
                <p className="learning-note">{t('答错一道题后，这里会自动排队复测。')}</p>
              )}
            </section>

            <section className="learning-quality-card" aria-label={t('错因')}>
              <div className="learning-review-head">
                <div>
                  <p className="learning-kicker">{t('错因')}</p>
                  <h2>{t('最近答错的题')}</h2>
                  <FeatureHintLine className="learning-note">
                    {t('记下出错的原因，回看时更容易找到问题。')}
                  </FeatureHintLine>
                  <p className="learning-note">
                    {t('选一个错因（可跳过）；备注最多 200 字，选完立即保存。')}
                  </p>
                </div>
              </div>
              {wrong.length === 0 ? (
                <p className="learning-note">{t('最近没有答错的题。')}</p>
              ) : (
                <ul className="learning-quality-list">
                  {wrong.map((row) => (
                    <li key={row.answerId} className="learning-quality-item">
                      <div className="learning-quality-main">
                        <p className="learning-quality-stem">{row.stem}</p>
                        <div className="learning-chips" role="group" aria-label={t('错因')}>
                          {ATTRIBUTION_CHOICES.map((choice) => (
                            <FeatureHint
                              as="button"
                              message={t(
                                {
                                  concept_confusion: '记下这次把两个概念弄混了。',
                                  detail_forgotten: '记下这次知道大意，但忘了关键细节。',
                                  misread: '记下这次误读了题目要问的内容。',
                                  guessed: '记下这次主要靠猜测作答。',
                                  unclear: '记下这次还找不到具体出错原因。',
                                }[choice.id],
                              )}
                              key={choice.id}
                              type="button"
                              className={`learning-chip ${row.attribution === choice.id ? 'is-active' : ''}`}
                              aria-pressed={row.attribution === choice.id}
                              onClick={() => void submitAttribution(row, choice.id)}
                            >
                              {t(choice.text)}
                            </FeatureHint>
                          ))}
                        </div>
                        <FeatureHint
                          as="input"
                          message={t('写一句补充，下次选择错因时一并保存。')}
                          className="learning-quality-note"
                          maxLength={200}
                          aria-label={t('备注（可选）')}
                          placeholder={t('备注（可选）')}
                          value={attributionDraft[row.answerId] ?? ''}
                          onChange={(event) =>
                            setAttributionDraft((current) => ({
                              ...current,
                              [row.answerId]: event.target.value,
                            }))
                          }
                        />
                        {row.attribution ? (
                          <span className="learning-muted">
                            {t('已记：{reason}', {
                              reason: t(ATTRIBUTION_LABELS[row.attribution]),
                            })}
                          </span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="learning-stats" aria-label={t('掌握度概览')}>
              <h2 className="learning-hint-heading">
                {t('掌握度概览')}{' '}
                <FeatureHintInfo
                  feature={t('掌握度概览')}
                  message={t('按学习表现浏览概念，找到下一步要练的内容。')}
                />
              </h2>
              {(
                [
                  ['mastered', t('已掌握'), counts.mastered],
                  ['weak', t('有漏洞'), counts.weak],
                  ['untested', t('未检验'), counts.untested],
                  ['all', t('今日待复习'), queue.length],
                ] as const
              ).map(([id, label, count]) => (
                <FeatureHint
                  as="button"
                  message={t(
                    {
                      mastered: '在清单里找已经掌握的概念。',
                      weak: '在清单里找目前有理解漏洞的概念。',
                      untested: '在清单里找还缺少检验证据的概念。',
                      all: '将掌握度清单恢复为全部概念。',
                    }[id],
                  )}
                  key={id}
                  type="button"
                  className={`learning-stat ${filter === id ? 'is-active' : ''}`}
                  onClick={() => setFilter(id)}
                >
                  <span>{label}</span>
                  <strong>{count}</strong>
                </FeatureHint>
              ))}
            </section>

            {stats ? (
              <section className="learning-insights" aria-label={t('学习统计')}>
                <h2 className="learning-hint-heading">
                  {t('学习统计')}{' '}
                  <FeatureHintInfo
                    feature={t('学习统计')}
                    message={t('查看近期回顾、薄弱概念和题目表现。')}
                  />
                </h2>
                <div className="learning-insight">
                  <span>{t('已掌握概念')}</span>
                  <strong>{stats.mastered}</strong>
                  <small>{t('共 {count} 个概念', { count: stats.total })}</small>
                </div>
                <div className="learning-insight">
                  <span>{t('近 30 天留存')}</span>
                  <strong>
                    {stats.retention === null ? '—' : `${Math.round(stats.retention * 100)}%`}
                  </strong>
                  <small>
                    {stats.reviewed === 0
                      ? t('还没有复习记录')
                      : t('{count} 次复习', { count: stats.reviewed })}
                  </small>
                </div>
                <div className="learning-insight learning-insight-wide">
                  <span>{t('变弱清单')}</span>
                  {stats.weakItems.length === 0 ? (
                    <small>{t('暂无可复习的薄弱概念')}</small>
                  ) : (
                    <div className="learning-weak-chips">
                      {stats.weakItems.map((item) => (
                        <FeatureHint
                          as="button"
                          message={t('在清单里找目前有理解漏洞的概念。')}
                          key={item.entityId}
                          type="button"
                          onClick={() => setFilter('weak')}
                        >
                          {item.name}
                          {item.value === null ? '' : ` · ${Math.round(item.value)}`}
                        </FeatureHint>
                      ))}
                    </div>
                  )}
                </div>
                {quality && quality.total > 0 && (
                  <div className="learning-insight learning-insight-wide">
                    <span>{t('题目质量')}</span>
                    <small>
                      {t('共 {count} 题 · 平均来源 {sources} 个', {
                        count: quality.total,
                        sources: quality.avgSources.toFixed(1),
                      })}
                      {quality.discardRate === null
                        ? ''
                        : t(' · 丢弃率 {rate}%', { rate: Math.round(quality.discardRate * 100) })}
                      {quality.lowConfidenceRate === null
                        ? ''
                        : t(' · 低置信评分 {rate}%', {
                            rate: Math.round(quality.lowConfidenceRate * 100),
                          })}
                    </small>
                  </div>
                )}
              </section>
            ) : null}

            <section className="learning-quality-card" aria-label={t('把握度校准')}>
              <div className="learning-review-head">
                <div>
                  <p className="learning-kicker">{t('把握度校准')}</p>
                  <h2>{t('你猜的和你答对的比例')}</h2>
                  <FeatureHintLine className="learning-note">
                    {t('对照答前的把握与实际结果，看看判断有多准。')}
                  </FeatureHintLine>
                  <p className="learning-note">
                    {t('只做对照，不影响复习排期与掌握度；每档满 5 条才给正确率。')}
                  </p>
                </div>
              </div>
              {calibration && calibration.samples > 0 ? (
                <>
                  {calibration.insufficient ? (
                    <p className="learning-note">
                      {t('样本不足（共 {count} 条，少于 5 条），暂不下结论。', {
                        count: calibration.samples,
                      })}
                    </p>
                  ) : null}
                  <div className="learning-quality-buckets">
                    {calibration.buckets.map((row) => (
                      <div key={row.bucket} className="learning-quality-bucket">
                        <span>{t(PREDICTION_LABELS[row.bucket] ?? row.bucket)}</span>
                        <strong>
                          {row.sufficient && row.accuracy !== null
                            ? `${Math.round(row.accuracy * 100)}%`
                            : t('样本不足')}
                        </strong>
                        <small>
                          {t('{count} 条 · 答对 {correct}', {
                            count: row.samples,
                            correct: row.correct,
                          })}
                        </small>
                      </div>
                    ))}
                  </div>
                  {calibration.insufficient ? null : (
                    <p className="learning-note">
                      {t('高估 {high} 次 · 低估 {low} 次 · 基本准 {accurate} 次', {
                        high: calibration.overconfident,
                        low: calibration.underconfident,
                        accurate: calibration.accurate,
                      })}
                    </p>
                  )}
                </>
              ) : (
                <p className="learning-note">
                  {t('还没有带把握度的作答。下次复习或答题前选一下，就能看到偏差。')}
                </p>
              )}
              {wrongSource && onOpenAt && (
                <div className="learning-quality-main">
                  <p className="learning-quality-stem">{wrongSource.row.stem}</p>
                  <FeatureHint
                    as="button"
                    type="button"
                    className="learning-link"
                    message={t('打开最近一道错题的出处，核对自己漏掉的依据。')}
                    onClick={() => onOpenAt(wrongSource.row.bookId, wrongSource.cfi)}
                  >
                    {t('查看最近错题原文')}
                  </FeatureHint>
                </div>
              )}
              {dueRetests.length > 0 ? (
                <FeatureHint
                  as="button"
                  type="button"
                  className="learning-link"
                  message={t('转到到期的错题复测，再练一次这些考点。')}
                  onClick={() => retestTitle.current?.focus()}
                >
                  {t('去复测重练')}
                </FeatureHint>
              ) : !wrongSource &&
                (current || (!paused && !queueLoading && !queueError && todayQueue.length > 0)) ? (
                <FeatureHint
                  as="button"
                  type="button"
                  className="learning-link"
                  message={t('转到今日回顾，按原有安排练习到期概念。')}
                  disabled={busy}
                  onClick={startReview}
                >
                  {t('去普通回顾')}
                </FeatureHint>
              ) : null}
            </section>

            {attention.some((row) => row.pendingChecks > 0) && (
              <section className="learning-pending" aria-label={t('待检验章节')}>
                <div>
                  <p className="learning-kicker">{t('待检验')}</p>
                  <h2>{t('读完还没检验的章节')}</h2>
                  <FeatureHintLine className="learning-note">
                    {t('回到读完的章节，检查自己记住了什么。')}
                  </FeatureHintLine>
                </div>
                <ul>
                  {attention
                    .filter((row) => row.pendingChecks > 0)
                    .map((row) => (
                      <li key={row.bookId}>
                        <span>{row.title}</span>
                        <span className="learning-muted">
                          {t('{count} 章待检验', { count: row.pendingChecks })}
                        </span>
                        <FeatureHint
                          as="button"
                          message={t('回到这本书第一个待检验的章节。')}
                          type="button"
                          className="learning-link"
                          disabled={!row.firstPendingChapterId || !onOpenChapter}
                          onClick={() => {
                            if (row.firstPendingChapterId && onOpenChapter) {
                              onOpenChapter(row.bookId, row.firstPendingChapterId)
                            }
                          }}
                        >
                          {t('去检验')}
                        </FeatureHint>
                      </li>
                    ))}
                </ul>
              </section>
            )}
          </>
        )}

        {showOnly !== 'review' && (
          <section className="learning-artifacts" aria-label={t('学习产出')}>
            <div className="learning-artifact-head">
              <div>
                <p className="learning-kicker">{t('学习产出')}</p>
                <h2>{t('把书里的材料整理成可回看的东西')}</h2>
                <FeatureHintLine className="learning-note">
                  {t('用概念和标注整理一份可回看的材料。')}
                </FeatureHintLine>
                <p className="learning-note">
                  {t('用当前书的概念卡与标注生成；只保存到 output/reports，同名自动加版本。')}
                </p>
                {artifactTarget && (
                  <p className="learning-note">
                    {t('取材书籍：{title}', { title: artifactTarget.title })}
                  </p>
                )}
              </div>
              <label className="learning-artifact-topic">
                <span>{t('主题')}</span>
                <FeatureHint
                  as="select"
                  message={t('选择这份材料围绕哪个概念整理。')}
                  value={artifactEntityId}
                  disabled={!material || artifactBusy}
                  aria-label={t('要整理的主题')}
                  onChange={(event) => setArtifactTopic(event.target.value)}
                >
                  <option value="">{t('整本书')}</option>
                  {material?.topics.map(({ card, name }) => (
                    <option key={card.entityId} value={card.entityId}>
                      {name}
                    </option>
                  ))}
                </FeatureHint>
              </label>
            </div>
            {!artifactTarget ? (
              <p className="learning-note">
                {scope ? t('这个项目还没有可取材的书。') : t('先导入一本书再生成产出。')}
              </p>
            ) : !material ? (
              <p className="learning-note" role="status">
                {t('正在读取产出材料…')}
              </p>
            ) : null}
            {material?.partial && (
              <p className="learning-note" role="status">
                {t('部分产出材料未能读取，可以用已加载的材料生成。')}
              </p>
            )}
            {sources?.notes ? (
              <div>
                <h3>{t('取材来源')}</h3>
                <ul className="learning-quality-options">
                  {sources.topic && <li>{t('概念卡：{name}', { name: sources.topic.name })}</li>}
                  {sources.annotations.map((item) => (
                    <li key={item.id}>
                      {t('标注：{excerpt}', {
                        excerpt: [item.chapter, item.quote.trim() || item.note?.trim()]
                          .filter(Boolean)
                          .join(' · '),
                      })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : material ? (
              <p className="learning-note">
                {t('没有可整理的材料：先编译知识库，或在书里做点标注')}
              </p>
            ) : null}
            <div className="learning-artifact-skills" role="group" aria-label={t('产出类型')}>
              {ARTIFACTS.map((item) => (
                <FeatureHint
                  as="button"
                  message={t(
                    {
                      talk: '整理成适合用几分钟讲给别人听的稿子。',
                      outline: '整理论点、结构和证据，作为写作起点。',
                      comparison: '把不同观点并排放，找出共识与分歧。',
                      reading_group: '整理读书会的主题和可讨论的问题。',
                    }[item.id],
                  )}
                  key={item.id}
                  type="button"
                  className={`learning-artifact-skill ${artifactSkill === item.id ? 'is-active' : ''}`}
                  aria-pressed={artifactSkill === item.id}
                  disabled={artifactBusy}
                  onClick={() => setArtifactSkill(item.id)}
                >
                  <strong>{t(item.label)}</strong>
                  <span>{t(item.hint)}</span>
                </FeatureHint>
              ))}
            </div>
            <div className="learning-artifact-actions">
              <FeatureHint
                as="button"
                message={t('用所选材料生成一份报告并保存。')}
                type="button"
                className="learning-primary"
                disabled={artifactBusy || !online || !sources?.notes}
                onClick={() => void generateArtifact()}
              >
                {artifactBusy ? t('生成中…') : online ? t('生成并保存') : t('离线不可生成')}
              </FeatureHint>
              {savedArtifact && (
                <span className="learning-muted">
                  {t('已保存到 {path}', { path: savedArtifact.path })}
                </span>
              )}
              {savedArtifact?.entityId && onOpenWiki && (
                <FeatureHint
                  as="button"
                  message={t('打开产出主题的概念知识页，核对整理的内容。')}
                  type="button"
                  className="learning-link"
                  onClick={() => {
                    if (savedArtifact.entityId)
                      onOpenWiki(savedArtifact.bookId, entityWikiPath(savedArtifact.entityId))
                  }}
                >
                  {t('回概念知识页')}
                </FeatureHint>
              )}
              {savedArtifact?.cfi && onOpenAt && (
                <FeatureHint
                  as="button"
                  message={t('跳回产出所用的原文，方便你补一条标注。')}
                  type="button"
                  className="learning-link"
                  onClick={() => {
                    if (savedArtifact.cfi) onOpenAt(savedArtifact.bookId, savedArtifact.cfi)
                  }}
                >
                  {t('回原文补注')}
                </FeatureHint>
              )}
            </div>
            {savedArtifact && (
              <details className="learning-artifact-preview">
                <FeatureHint as="summary" message={t('展开报告，查看刚才保存的完整内容。')}>
                  {t('查看生成内容')}
                </FeatureHint>
                <pre>{savedArtifact.content}</pre>
              </details>
            )}
          </section>
        )}

        {!embedded && (
          <section className="learning-table-card" aria-label={t('概念掌握度')}>
            <h2 className="learning-hint-heading">
              {t('概念掌握度')}{' '}
              <FeatureHintInfo
                feature={t('概念掌握度')}
                message={t('按掌握状态找概念，再查看判断依据。')}
              />
            </h2>
            <div className="learning-table-head">
              <div className="learning-filters" role="group" aria-label={t('筛选状态')}>
                {FILTERS.map((item) => (
                  <FeatureHint
                    as="button"
                    message={t(
                      {
                        mastered: '在清单里找已经掌握的概念。',
                        weak: '在清单里找目前有理解漏洞的概念。',
                        untested: '在清单里找还缺少检验证据的概念。',
                        all: '将掌握度清单恢复为全部概念。',
                      }[item.id],
                    )}
                    key={item.id}
                    type="button"
                    className={`learning-filter ${filter === item.id ? 'is-active' : ''}`}
                    onClick={() => setFilter(item.id)}
                  >
                    {t(item.label)}
                  </FeatureHint>
                ))}
              </div>
              <FeatureHint
                as="button"
                message={t('保存一份关于本书理解和回顾情况的报告。')}
                type="button"
                className="learning-link"
                disabled={busy || !online}
                onClick={() => void makeMap()}
              >
                {online ? t('生成读后理解地图') : t('离线不可生成地图')}
              </FeatureHint>
            </div>

            {loading ? (
              <p className="learning-empty">{t('正在读取学习记录…')}</p>
            ) : visible.length === 0 ? (
              <p className="learning-empty">
                {t('还没有可展示的概念。读完一章做一次章末检验，或划词点「考」「讲」。')}
              </p>
            ) : (
              <div className="learning-table-wrap">
                <table className="learning-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('概念')}</th>
                      <th scope="col">{t('状态')}</th>
                      <th scope="col">{t('掌握度')}</th>
                      <th scope="col">{t('置信度')}</th>
                      <th scope="col">{t('证据')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((row) => (
                      <tr key={row.entityId}>
                        <td>
                          <span className="learning-concept">{row.name}</span>
                          {row.bookId && bookMap[row.bookId] && (
                            <span className="learning-book">{bookMap[row.bookId].title}</span>
                          )}
                        </td>
                        <td>
                          <span className={`learning-state is-${row.state}`}>
                            {t(STATE_LABEL[row.state])}
                          </span>
                        </td>
                        <td>
                          {row.value === null ? (
                            <span className="learning-muted">{t('未检验')}</span>
                          ) : (
                            Math.round(row.value)
                          )}
                        </td>
                        <td>{Math.round(row.confidence * 100)}%</td>
                        <td>
                          <FeatureHint
                            as="button"
                            message={t('打开这个概念的掌握度判断依据。')}
                            type="button"
                            className="learning-link"
                            aria-label={t('查看 {name} 的掌握度证据', { name: row.name })}
                            onClick={() => {
                              setWeakViewing(null)
                              void openEvidence(row)
                            }}
                          >
                            {t('{count} 条 · 为什么', { count: row.evidenceCount })}
                          </FeatureHint>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {!embedded && !weakViewing && renderEvidence()}

        {openDraft && (
          <LearningWorkbench
            bookId={openDraft.bookId}
            bookTitle={bookMap[openDraft.bookId]?.title ?? ''}
            concept={openDraft.concept}
            initialMode="feynman"
            initialSessionId={openDraft.id}
            onClose={() => void closeDraft(openDraft)}
            onRestoreUnavailable={() => {
              setOpenDraft(null)
              setDraftStatus('unavailable')
            }}
          />
        )}

        {!embedded && (
          <section className="learning-graph-card" aria-label={t('概念图')}>
            <div className="learning-table-head">
              <div>
                <p className="learning-kicker">{t('概念图')}</p>
                <h2>
                  {bookId
                    ? t('《{title}》的概念与掌握度', { title: bookMap[bookId]?.title ?? '' })
                    : t('所有书的概念与掌握度')}
                </h2>
              </div>
            </div>
            <ConceptGraph
              bookId={bookId || null}
              bookTitle={bookId ? bookMap[bookId]?.title : undefined}
              onGoTo={(cfi, nodeBookId) => {
                const target = nodeBookId ?? bookId
                if (target && onOpenAt) onOpenAt(target, cfi)
              }}
              onOpenWiki={(path, nodeBookId) => {
                const target = nodeBookId ?? bookId
                if (target && onOpenWiki) onOpenWiki(target, path)
              }}
            />
          </section>
        )}

        {error && <p className="learning-error">{error}</p>}
        {[...new Set([refreshError, qualityRefreshError])]
          .filter((error) => error !== null)
          .map((error) => (
            <p key={error} className="learning-error" role="status">
              {t('学习记录刷新失败：{error}', { error })}
            </p>
          ))}
        {queueError && (
          <p className="learning-error" role="status">
            {t('回顾队列读取失败：{error}', { error: queueError })}{' '}
            <button
              type="button"
              className="learning-link"
              onClick={() => void loadQueue(scopeEpoch.current)}
            >
              {t('重试')}
            </button>
          </p>
        )}
        {notice && (
          <p className="learning-notice" role="status">
            {notice}
          </p>
        )}
        <p className="learning-footnote">
          {t('掌握度只由作答、讲述、复习与手动修正的证据聚合；低置信度不会推进复习。')}
          {queue.length > todayQueue.length
            ? ` ${t('另有 {count} 张顺延到明天。', {
                count: queue.length - todayQueue.length,
              })}`
            : ''}
        </p>
      </main>
    </div>
  )
}
