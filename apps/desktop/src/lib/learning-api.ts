/**
 * 学习域 IPC 包装：只做 invoke 类型收口，不拼 SQL、不算掌握度。
 * 所有写入经 Rust learning.rs 的单写入口与事务。
 */
import { invoke } from '@tauri-apps/api/core'
import { events } from '@glossa/core'
import type { QuestionForm } from '@glossa/learning'

export type EvidenceKind =
  | 'choice_correct'
  | 'choice_incorrect'
  | 'short_answer'
  | 'feynman'
  | 'socratic'
  | 'self_rating'
  | 'manual'

export type MasteryState = 'untested' | 'weak' | 'learning' | 'solid' | 'mastered'

export interface MasteryRow {
  entityId: string
  value: number | null
  confidence: number
  state: MasteryState
  evidenceCount: number
  lastEvidenceAt: number | null
  modelVersion: number
  lowConfidence: boolean
}

export interface MasteryListRow {
  entityId: string
  name: string
  entityType: string
  bookId: string | null
  value: number | null
  confidence: number
  state: MasteryState
  evidenceCount: number
  lastEvidenceAt: number | null
  lowConfidence: boolean
}

export interface EvidenceInput {
  id?: string
  entityId: string
  bookId?: string
  kind: EvidenceKind
  polarity?: -1 | 0 | 1
  confidence: number
  sourceType: string
  sourceId: string
  sourceCfi?: string
  idempotencyKey?: string
  note?: string
  createdAt?: number
}

export interface EvidenceResult {
  id: string
  duplicate: boolean
  mastery: MasteryRow
}

export interface EvidenceRow {
  id: string
  entityId: string
  bookId: string | null
  kind: EvidenceKind
  polarity: number
  weight: number
  confidence: number
  sourceType: string
  sourceId: string
  sourceCfi: string | null
  note: string | null
  createdAt: number
  deletedAt: number | null
}

/** 掌握度变化统一从这里广播，读侧（图谱/队列/学习页）只订阅不改写。 */
function emitMasteryChanged(row: MasteryRow, bookId?: string | null): void {
  events.emit(
    'mastery.changed',
    {
      entityId: row.entityId,
      value: row.value,
      confidence: row.confidence,
      state: row.state,
      evidenceCount: row.evidenceCount,
      lowConfidence: row.lowConfidence,
    },
    { bookId: bookId ?? null },
  )
}

export interface ReviewItemRow {
  id: string
  entityId: string
  name: string
  bookId: string | null
  state: string
  dueAt: number
  intervalDays: number
  reps: number
  lapses: number
  paused: boolean
  fsrsJson: string
  mastery: number | null
  masteryState: MasteryState
  confidence: number
}

export interface ReviewApplyInput {
  entityId: string
  bookId?: string
  state: string
  dueAt: number
  intervalDays: number
  ease: number
  reps: number
  lapses: number
  fsrsJson: string
  paramsVersion: number
  rating: 'forgot' | 'hazy' | 'remembered'
  reviewedAt: number
  dueBefore: number
  elapsedDays: number
  scheduledDays: number
  stability: number
  difficulty: number
  logId?: string
  /** 证据来源：默认 review；回忆判定时为 recall_check。 */
  sourceType?: 'review' | 'recall_check'
  /** 判定摘要 JSON（verdict/similarity/self/final/chars），不落用户原文。 */
  note?: string
  /** 自评证据置信度；默认 0.7。 */
  confidence?: number
  /** 概念卡来源锚点，命中判定时取首个 CFI。 */
  sourceCfi?: string
  /** 翻答案前预测把握度（0–1）；只用于校准统计。 */
  predictedConfidence?: number
}

export interface ReviewApplyResult {
  itemId: string
  logId: string
  duplicate: boolean
  mastery: MasteryRow
}

export interface QuizSetInput {
  id: string
  bookId: string
  chapterId?: string
  kind: 'chapter' | 'selection' | 'concept' | 'review'
  status?: 'draft' | 'active' | 'archived'
  model: string
  promptVersion: number
}

export interface QuizQuestionInput {
  id: string
  type: 'single_choice' | 'short_answer' | 'summary'
  stem: string
  options?: string[]
  answer?: { answerIndex: number }
  explanation?: string
  rubric?: string[]
  sourceCfis: string[]
  entityId?: string
  wikiPageId?: string
  wikiVersion?: number
  /** 骨架溯源：挂到哪条记录/关键点；无骨架章留空。 */
  recordId?: string
  recordVersion?: number
  keyPointId?: string
  form?: QuestionForm
  variantOf?: string
  status?: 'draft' | 'approved' | 'retired'
}

export interface QuizQuestionRow {
  id: string
  setId: string
  bookId: string
  chapterId: string | null
  entityId: string | null
  type: 'single_choice' | 'short_answer' | 'summary'
  stem: string
  options: string[] | null
  answer: { answerIndex: number } | null
  explanation: string | null
  rubric: string[] | null
  sourceCfis: string[]
  wikiPageId: string | null
  wikiVersion: number | null
  status: string
  createdAt: number
  recordId: string | null
  recordVersion: number | null
  keyPointId: string | null
  form?: QuestionForm | null
  variantOf?: string | null
}

export interface AnswerInput {
  attemptId: string
  questionId: string
  response: unknown
  correct?: boolean
  score?: number
  confidence?: number
  rubric?: unknown
  /** 作答前预测把握度（0–1）；不参与调度。 */
  predictedConfidence?: number
  /** 错因；答错时可选，答对只接受 guessed。 */
  attribution?: Attribution
  /** 错因备注，最多 200 字。 */
  attributionNote?: string
}

export interface AnswerResult {
  answerId: string
  duplicate: boolean
  mastery: MasteryRow | null
}

export type LearningSessionKind = 'feynman' | 'socratic'
export type LearningSessionStatus = 'draft' | 'active' | 'paused' | 'completed'

export interface LearningTurn {
  id: string
  role: 'user' | 'assistant'
  content: string
  dimension: string | null
  confidence: number | null
  createdAt: number
}

export interface LearningSession {
  id: string
  kind: LearningSessionKind
  bookId: string | null
  entityId: string | null
  status: LearningSessionStatus
  draft: string
  rubricVersion: number
  promptVersion: number
  model: string | null
  outputPath: string | null
  coverage: Record<string, unknown>
  createdAt: number
  updatedAt: number
  completedAt: number | null
  turns: LearningTurn[]
}

export interface ChapterCheckRow {
  id: string
  bookId: string
  chapterId: string
  attemptId: string | null
  status: 'pending' | 'shown' | 'skipped' | 'completed'
  createdAt: number
  shownAt: number | null
  skippedAt: number | null
  completedAt: number | null
}

export interface LearningReportRow {
  id: string
  bookId: string
  kind: 'understanding_map' | 'feynman' | 'comparison' | 'talk' | 'outline' | 'reading_group'
  path: string
  version: number
  stats: Record<string, unknown>
  createdAt: number
}

export const recordEvidence = async (input: EvidenceInput): Promise<EvidenceResult> => {
  const result = await invoke<EvidenceResult>('learning_evidence_record', { input })
  if (!result.duplicate) emitMasteryChanged(result.mastery, input.bookId)
  return result
}

export const listEvidence = (options: {
  entityId: string
  limit?: number
  includeDeleted?: boolean
}): Promise<EvidenceRow[]> =>
  invoke('learning_evidence_list', {
    entityId: options.entityId,
    limit: options.limit ?? null,
    includeDeleted: options.includeDeleted ?? null,
  })

export const overrideMastery = async (input: {
  entityId: string
  bookId?: string
  polarity: -1 | 0 | 1
  note: string
  confidence?: number
  idempotencyKey?: string
}): Promise<EvidenceResult> => {
  const result = await invoke<EvidenceResult>('learning_mastery_override', { input })
  if (!result.duplicate) emitMasteryChanged(result.mastery, input.bookId)
  return result
}

export const resetMastery = async (entityId: string): Promise<MasteryRow> => {
  const row = await invoke<MasteryRow>('learning_mastery_reset', { entityId })
  emitMasteryChanged(row)
  return row
}

export const getMastery = (entityId: string): Promise<MasteryRow> =>
  invoke('learning_mastery_get', { entityId })

export const listMastery = (
  options: {
    bookId?: string | null
    states?: MasteryState[]
    limit?: number
    offset?: number
  } = {},
): Promise<MasteryListRow[]> =>
  invoke('learning_mastery_list', {
    bookId: options.bookId ?? null,
    states: options.states ?? null,
    limit: options.limit ?? null,
    offset: options.offset ?? null,
  })

export const recomputeMastery = (entityId: string): Promise<MasteryRow> =>
  invoke('learning_mastery_recompute', { entityId })

export const listReviewQueue = (
  bookId: string | null,
  options: { includeFuture?: boolean; limit?: number } = {},
): Promise<ReviewItemRow[]> =>
  invoke('learning_review_list', {
    bookId,
    includeFuture: options.includeFuture ?? false,
    limit: options.limit ?? null,
  })

export const pauseReview = (input: {
  itemId?: string
  bookId?: string
  paused: boolean
}): Promise<number> => invoke('learning_review_pause', input)

export const applyReview = async (input: ReviewApplyInput): Promise<ReviewApplyResult> => {
  const result = await invoke<ReviewApplyResult>('learning_review_apply', { input })
  if (result.duplicate) return result
  emitMasteryChanged(result.mastery, input.bookId)
  events.emit(
    'review.completed',
    {
      entityId: input.entityId,
      rating: input.rating,
      dueAt: input.dueAt,
      intervalDays: input.intervalDays,
      reps: input.reps,
      lapses: input.lapses,
    },
    { bookId: input.bookId ?? null },
  )
  return result
}

export interface ReviewEnqueueResult {
  itemId: string
  entityId: string
  dueAt: number
  alreadyActive: boolean
  auditId: string
}

export const enqueueReview = (input: {
  bookId: string
  entityId: string
  sessionId?: string | null
  toolCallId?: string | null
}): Promise<ReviewEnqueueResult> => invoke('learning_review_enqueue', input)

export interface ConceptCardCreateResult {
  cardId: string
  entityId: string
  version: number
  auditId: string
}

export const createConceptCard = (input: {
  bookId: string
  entityId: string
  definition: string
  points: string[]
  sourceCfis: string[]
  sessionId?: string | null
  toolCallId?: string | null
}): Promise<ConceptCardCreateResult> => invoke('learning_concept_card_create', input)

export interface ToolAuditRow {
  id: string
  toolId: string
  sourceType: string
  sourceId: string
  argsJson: string
  resultJson: string
  undoJson: string | null
  createdAt: number
  undoneAt: number | null
}

export const listToolAudit = (limit = 50): Promise<ToolAuditRow[]> =>
  invoke('learning_tool_audit_list', { limit })

export const undoToolAudit = (auditId: string): Promise<ToolAuditRow> =>
  invoke('learning_tool_audit_undo', { auditId })

export interface GraphBookRow {
  id: string
  title: string
}

export interface GraphEntityRow {
  id: string
  name: string
  entityType: string
  bookId: string | null
  mastery: number | null
  state: MasteryState
  confidence: number
  sourceCfi: string | null
}

export interface GraphRelationRow {
  id: string
  from: string
  to: string
  kind: string
  weight: number
}

export interface GraphDataRow {
  books: GraphBookRow[]
  entities: GraphEntityRow[]
  relations: GraphRelationRow[]
  truncated: boolean
}

export const learningGraphData = (
  bookId: string | null,
  maxNodes?: number,
): Promise<GraphDataRow> => invoke('learning_graph_data', { bookId, maxNodes: maxNodes ?? null })

export interface QuizGenerationInput {
  mode: 'quiz' | 'chapter_check' | 'review'
  accepted: number
  discarded: number
  reasons: string[]
}

export const saveQuiz = (
  set: QuizSetInput,
  questions: QuizQuestionInput[],
  quality?: QuizGenerationInput,
): Promise<{ setId: string; saved: number; rejected: string[] }> =>
  invoke('learning_quiz_save', { set, questions, quality: quality ?? null })

export const listQuiz = async (options: {
  bookId: string
  chapterId?: string | null
  entityId?: string
  status?: 'draft' | 'approved' | 'retired'
  limit?: number
}): Promise<QuizQuestionRow[]> => {
  const rows = await invoke<Array<QuizQuestionRow & { variant_of?: string | null }>>(
    'learning_quiz_list',
    {
      bookId: options.bookId,
      chapterId: options.chapterId ?? null,
      entityId: options.entityId ?? null,
      status: options.status ?? null,
      limit: options.limit ?? null,
    },
  )
  return rows.map(({ variant_of, ...row }) => ({
    ...row,
    form: row.form ?? null,
    variantOf: row.variantOf ?? variant_of ?? null,
  }))
}

export const retireQuiz = (questionId: string): Promise<void> =>
  invoke('learning_quiz_retire', { questionId })

export const startQuiz = (
  setId: string,
  mode: 'quiz' | 'chapter_check' | 'review',
): Promise<string> => invoke('learning_quiz_start', { setId, mode })

export const answerQuiz = async (input: AnswerInput): Promise<AnswerResult> => {
  const result = await invoke<AnswerResult>('learning_quiz_answer', { input })
  if (!result.duplicate && result.mastery) emitMasteryChanged(result.mastery)
  return result
}

export const finishQuiz = (attemptId: string): Promise<void> =>
  invoke('learning_quiz_finish', { attemptId })

export const createSession = (input: {
  kind: LearningSessionKind
  bookId?: string
  entityId?: string
  rubricVersion: number
  promptVersion: number
  model?: string
}): Promise<LearningSession> => invoke('learning_session_create', { input })

export const getSession = (sessionId: string): Promise<LearningSession | null> =>
  invoke('learning_session_get', { sessionId })

export const updateSession = (input: {
  sessionId: string
  status?: LearningSessionStatus
  draft?: string
  model?: string
  outputPath?: string
  coverage?: Record<string, unknown>
}): Promise<LearningSession> => invoke('learning_session_update', { input })

export const appendTurn = (input: {
  sessionId: string
  role: 'user' | 'assistant'
  content: string
  dimension?: string
  confidence?: number
}): Promise<LearningTurn> => invoke('learning_turn_append', { input })

export const getChapterCheck = (
  bookId: string,
  chapterId: string,
): Promise<ChapterCheckRow | null> => invoke('learning_chapter_check_get', { bookId, chapterId })

export const setChapterCheck = (input: {
  bookId: string
  chapterId: string
  attemptId?: string
  status: ChapterCheckRow['status']
}): Promise<ChapterCheckRow> => invoke('learning_chapter_check_set', { input })

export const saveReport = (input: {
  bookId: string
  kind: LearningReportRow['kind']
  path: string
  stats: Record<string, unknown>
}): Promise<LearningReportRow> => invoke('learning_report_save', { input })

export const listReports = (bookId: string): Promise<LearningReportRow[]> =>
  invoke('learning_report_list', { bookId })

/** 产物只允许 output/feynman 与 output/reports；同名自动加版本后缀。 */
export const writeLearningOutput = (relativePath: string, content: string): Promise<string> =>
  invoke('learning_output_write', { relativePath, content })

export interface WikiUpdateResult {
  path: string
  bytes: number
  auditId: string
}

export const updateWikiPage = (input: {
  bookId: string
  path: string
  content: string
  sessionId?: string | null
  toolCallId?: string | null
}): Promise<WikiUpdateResult> =>
  invoke('learning_wiki_update', {
    bookId: input.bookId,
    path: input.path,
    content: input.content,
    sessionId: input.sessionId ?? null,
    toolCallId: input.toolCallId ?? null,
  })

export interface NoteSaveResult {
  annotationId: string
  auditId: string
}

export const saveLearningNote = (input: {
  bookId: string
  cfi: string
  quote: string
  note: string
  chapter?: string | null
  section?: number | null
  fraction?: number | null
  sessionId?: string | null
  toolCallId?: string | null
}): Promise<NoteSaveResult> =>
  invoke('learning_note_save', {
    bookId: input.bookId,
    cfi: input.cfi,
    quote: input.quote,
    note: input.note,
    chapter: input.chapter ?? null,
    section: input.section ?? null,
    fraction: input.fraction ?? null,
    sessionId: input.sessionId ?? null,
    toolCallId: input.toolCallId ?? null,
  })

export interface CompileStartResult {
  jobId: string
  version: number
  auditId: string
}

export const startLearningCompile = (input: {
  bookId: string
  chapterIds?: string[] | null
  sessionId?: string | null
  toolCallId?: string | null
}): Promise<CompileStartResult> =>
  invoke('learning_compile_start', {
    bookId: input.bookId,
    chapterIds: input.chapterIds ?? null,
    sessionId: input.sessionId ?? null,
    toolCallId: input.toolCallId ?? null,
  })

export interface WeakConceptRow {
  entityId: string
  name: string
  value: number | null
  state: MasteryState
}

export interface LearningStatsRow {
  bookId: string
  total: number
  mastered: number
  learning: number
  weak: number
  untested: number
  due: number
  reviewed: number
  retention: number | null
  weakItems: WeakConceptRow[]
}

export const getLearningStats = (bookId: string | null): Promise<LearningStatsRow> =>
  invoke('learning_stats', { bookId })

export interface BookAttentionRow {
  bookId: string
  title: string
  due: number
  pendingChecks: number
  firstPendingChapterId: string | null
}

export const getLearningAttention = (bookId: string | null = null): Promise<BookAttentionRow[]> =>
  invoke('learning_attention_summary', { bookId })

export interface QuizQualityRow {
  total: number
  approved: number
  retired: number
  sourceless: number
  avgSources: number
  accepted: number
  discarded: number
  discardRate: number | null
  answered: number
  lowConfidence: number
  lowConfidenceRate: number | null
}

export const getQuizQuality = (bookId: string | null): Promise<QuizQualityRow> =>
  invoke('learning_quiz_quality', { bookId })

/* ---------- LQ-6 错因 / LQ-7 复测 / LQ-9 校准 ---------- */

export type Attribution =
  'concept_confusion' | 'detail_forgotten' | 'misread' | 'guessed' | 'unclear'

export interface QuizWrongRow {
  answerId: string
  questionId: string
  entityId: string | null
  bookId: string
  stem: string
  answeredAt: number
  attribution: Attribution | null
  attributionNote: string | null
  retestId: string | null
}

export interface AttributionSetResult {
  answerId: string
  attribution: Attribution
  retestId: string | null
}

export const listWrongAnswers = (bookId: string | null, limit = 10): Promise<QuizWrongRow[]> =>
  invoke('learning_quiz_wrong_list', { bookId, limit })

export const countPendingQuizWrongAnswers = (): Promise<number> =>
  invoke('learning_quiz_wrong_pending_count')

/** 归因可后补；答对只接受 guessed。 */
export const setAnswerAttribution = (input: {
  answerId: string
  attribution: Attribution
  attributionNote?: string | null
}): Promise<AttributionSetResult> =>
  invoke('learning_answer_attribution_set', {
    input: {
      answerId: input.answerId,
      attribution: input.attribution,
      attributionNote: input.attributionNote ?? null,
    },
  })

export interface RetestQuestionRow {
  id: string
  type: 'single_choice' | 'short_answer' | 'summary'
  stem: string
  options: string[] | null
  answerIndex: number | null
  explanation: string | null
  sourceCfis: string[]
}

export interface RetestItemRow {
  id: string
  entityId: string
  name: string
  bookId: string | null
  sourceQuestionId: string | null
  question: RetestQuestionRow | null
  dueAt: number
  streak: number
  status: 'open' | 'closed'
  stale: boolean
  lastAnsweredAt: number | null
}

export interface RetestListResult {
  items: RetestItemRow[]
  staleExcluded: number
  answeredToday: number
  dailyCap: number
}

export interface RetestApplyResult {
  itemId: string
  status: 'open' | 'closed'
  streak: number
  dueAt: number
  closed: boolean
  mastery: MasteryRow | null
}

export const listRetests = (bookId: string | null, limit = 2): Promise<RetestListResult> =>
  invoke('learning_retest_due_list', { bookId, limit })

export const applyRetest = async (input: {
  itemId: string
  correct: boolean
}): Promise<RetestApplyResult> => {
  const result = await invoke<RetestApplyResult>('learning_retest_apply', { input })
  if (result.mastery) emitMasteryChanged(result.mastery)
  return result
}

export interface CalibrationBucketRow {
  bucket: '0.9' | '0.6' | '0.3'
  predicted: number
  samples: number
  correct: number
  accuracy: number | null
  sufficient: boolean
}

export interface CalibrationResult {
  buckets: CalibrationBucketRow[]
  samples: number
  insufficient: boolean
  overconfident: number
  underconfident: number
  accurate: number
}

export const getCalibration = (bookId: string | null): Promise<CalibrationResult> =>
  invoke('learning_calibration_get', { bookId })

export const exportLearningData = (): Promise<unknown> => invoke('learning_export')
