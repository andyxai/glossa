/**
 * 学习域纯逻辑：掌握度、复习、题库、费曼、苏格拉底。
 *
 * 这一层不碰数据库、DOM 与 Tauri；持久化只在 apps/desktop/src-tauri/src/learning.rs。
 * 掌握度只由证据聚合，任何入口读到的是同一份结果。
 */

export {
  EVIDENCE_WEIGHTS,
  MASTERY_MODEL_VERSION,
  LOW_CONFIDENCE,
  DEFAULT_DECAY_PARAMS,
  evidencePolarity,
  createEvidence,
  computeMastery,
  masteryState,
  decayFactor,
  type DecayParams,
  type EvidenceInput,
  type EvidenceKind,
  type EvidenceRecord,
  type MasteryResult,
  type MasteryState,
} from './mastery/model.ts'

export {
  QUESTION_STATUSES,
  QUESTION_TYPES,
  QUESTION_FORMS,
  QUIZ_PROMPT_VERSION,
  GENERATED_QUIZ_SCHEMA,
  buildQuizPrompt,
  parseQuizJson,
  stemHash,
  validateQuestion,
  validateGeneratedQuestions,
  approveQuestion,
  retireQuestion,
  type GeneratedQuestion,
  type QuizQuestion,
  type QuizSource,
  type QuestionStatus,
  type QuestionType,
  type QuestionForm,
  type VariantRequest,
  type ValidationIssue,
} from './quiz/contracts.ts'

export type { JsonSchema } from './quiz/schema.ts'

export {
  checkQuestionRecord,
  type ChapterRecordRef,
  type QuestionRecordLink,
  type RecordKeyPointRef,
  type RecordLinkCheck,
  type RecordLinkIssue,
} from './quiz/record-link.ts'

export {
  planMixedReview,
  type MixedPlan,
  type MixedReviewTier,
  type MixedReviewWarning,
  type MixedShortfallReason,
} from './quiz/mixed.ts'

export {
  GRADE_PROMPT_VERSION,
  SHORT_ANSWER_GRADE_SCHEMA,
  buildShortAnswerGradePrompt,
  validateShortAnswerGrade,
  parseShortAnswerGrade,
  gradeScore,
  type ShortAnswerGrade,
  type ShortAnswerGradePromptInput,
  type GradeValidationOptions,
} from './quiz/grade.ts'

export {
  FEYNMAN_DIMENSIONS,
  FEYNMAN_RUBRIC_VERSION,
  createFeynmanSession,
  startFeynman,
  pauseFeynman,
  resumeFeynman,
  appendFeynmanTurn,
  updateCoverage,
  completeFeynman,
  coveredDimensions,
  missingDimensions,
  type FeynmanDimension,
  type FeynmanSession,
  type FeynmanStatus,
  type FeynmanTurn,
} from './feynman/state.ts'

export {
  FEYNMAN_PROMPT_VERSION,
  FEYNMAN_EVIDENCE_MIN_CONFIDENCE,
  DIMENSION_LABELS,
  FEYNMAN_SCORE_SCHEMA,
  buildFeynmanScorePrompt,
  validateFeynmanScore,
  parseFeynmanScore,
  feynmanEvidence,
  feynmanOutputPath,
  renderFeynmanReport,
  slugify,
  type FeynmanEvidence,
  type FeynmanQuote,
  type FeynmanReportInput,
  type FeynmanScore,
  type FeynmanScoreInput,
} from './feynman/rubric.ts'

export {
  FEYNMAN_QUESTION_PROMPT_VERSION,
  buildFeynmanQuestionPrompt,
  type FeynmanQuestionPromptInput,
} from './feynman/prompt.ts'

export {
  SOCRATIC_PROMPT_VERSION,
  SOCRATIC_EVIDENCE_MIN_CONFIDENCE,
  buildSocraticPrompt,
  socraticEvidence,
  type SocraticEvidence,
  type SocraticPromptInput,
} from './socratic/prompt.ts'

export {
  SOCRATIC_MAX_ROUNDS,
  createSocraticState,
  socraticTurn,
  type SocraticAction,
  type SocraticMode,
  type SocraticState,
  type SocraticTurnInput,
  type SocraticTurnResult,
} from './socratic/machine.ts'

export {
  answerQuestion,
  chapterCheckQuestions,
  createQuizSession,
  currentQuestion,
  finishQuizSession,
  goToQuestion,
  itemStatus,
  nextQuestion,
  shouldOfferChapterCheck,
  skipCurrent,
  sourceAnchor,
  summarizeQuiz,
  type ChapterCheckGate,
  type ChapterCheckSelection,
  type CreateQuizSessionInput,
  type QuizAnswerState,
  type QuizItemStatus,
  type QuizMode,
  type QuizSession,
  type QuizSessionQuestion,
  type QuizSessionStatus,
  type QuizSummary,
} from './quiz/session.ts'

export {
  DEFAULT_REVIEW_PARAMS,
  REVIEW_PARAMS_VERSION,
  createReviewCard,
  scheduleReview,
  type ReviewCardState,
  type ReviewCardStateName,
  type ReviewLogEntry,
  type ReviewParams,
  type ReviewRating,
  type ScheduleResult,
} from './review/fsrs.ts'

export {
  DEFAULT_DAILY_CAP,
  MAX_DAILY_CAP,
  dailyQueue,
  type QueueCandidate,
} from './review/queue.ts'

export {
  RECALL_MAX_MISSING_POINTS,
  RECALL_MIN_CHARS,
  RECALL_THRESHOLDS,
  RECALL_VERDICT_CONFIDENCE,
  countEffectiveChars,
  finalRating,
  judgeRecall,
  normalizeRecallText,
  type RecallJudgement,
  type RecallSelfRating,
  type RecallVerdict,
} from './review/recall.ts'

export {
  ATTRIBUTIONS,
  ATTRIBUTION_LABELS,
  ATTRIBUTION_NOTE_MAX,
  answerIsWrong,
  attributionAllowed,
  checkAttributionNote,
  isAttribution,
  normalizeAttribution,
  ratingIsWrong,
  type AnswerOutcome,
  type Attribution,
  type AttributionNoteCheck,
} from './attribution.ts'

export {
  DAY_MS,
  RETEST_CLOSE_STREAK,
  RETEST_DAILY_CAP,
  RETEST_INTERVAL_MS,
  RETEST_STALE_MS,
  isRetestStale,
  nextRetestState,
  retestClosedAfter,
  retestRemainingToday,
  selectDailyRetests,
  type RetestCandidate,
  type RetestState,
  type RetestStatus,
} from './retest.ts'

export {
  CONFIDENCE_CHOICES,
  CONFIDENCE_MIN_SAMPLES,
  bucketOf,
  calibrationVerdict,
  summarizeCalibration,
  type CalibrationBucketRow,
  type CalibrationSample,
  type CalibrationSummary,
  type CalibrationVerdict,
  type ConfidenceBucket,
} from './calibration.ts'

export {
  renderUnderstandingMap,
  type UnderstandingConcept,
  type UnderstandingDue,
  type UnderstandingMapInput,
} from './stats/map.ts'

export {
  SKILL_INDEX,
  isLearningSkillId,
  loadSkill,
  renderSkillPrompt,
  skillById,
  type LearningSkill,
  type LearningSkillId,
  type LearningSkillKind,
  type SkillIndexEntry,
  type SkillVars,
} from './skills/catalog.ts'

export {
  COMPARISON_DELTA,
  compareFeynmanRuns,
  snapshotFromReportStats,
  type FeynmanComparison,
  type FeynmanDimensionDelta,
  type FeynmanRunSnapshot,
} from './stats/compare.ts'

export {
  buildLearningGraph,
  clusterIds,
  neighborhoodIds,
  strongestEdgeIds,
  type LearningEdgeKind,
  type LearningGraph,
  type LearningGraphBookInput,
  type LearningGraphEdge,
  type LearningGraphEntityInput,
  type LearningGraphInput,
  type LearningGraphNode,
  type LearningGraphOptions,
  type LearningGraphRelationInput,
  type LearningMasteryState,
  type LearningNodeKind,
} from './graph/graph.ts'

export {
  relaxForce,
  stepForce,
  type ForceLink,
  type ForceNode,
  type ForceOptions,
} from './graph/force.ts'

export {
  clusterCenters,
  createDefaultGraphLayoutProvider,
  type ClusterCenter,
  type GraphLayoutPlan,
  type GraphLayoutProvider,
  type LayoutStep,
} from './graph/layout.ts'

export {
  BUILTIN_QUIZ_ID,
  BUILTIN_FSRS_ID,
  createBuiltinQuizProvider,
  createBuiltinReviewScheduler,
  type QuizGeneratePort,
  type QuizGenerateRequest,
  type QuizProvider,
  type QuizProviderResult,
  type ReviewScheduleInput,
  type ReviewSchedulerProvider,
} from './providers.ts'
