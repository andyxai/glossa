import {
  RECALL_MIN_CHARS,
  countEffectiveChars,
  finalRating,
  judgeRecall,
  type RecallJudgement,
  type RecallSelfRating,
  type RecallVerdict,
  type ReviewRating,
} from '@glossa/learning'

/**
 * 回忆判定通过学习服务公开，组件不直接依赖领域包的运行时。
 * 依赖方向由 scripts/check-boundaries.mjs 校验。
 */
export { RECALL_MIN_CHARS, countEffectiveChars, finalRating, judgeRecall }

export type { RecallJudgement, RecallSelfRating, RecallVerdict, ReviewRating }

/**
 * 界面要用的纯函数与版本号统一从这里取，避免组件直接依赖 @glossa/learning。
 * 这里只是转出，不改变任何行为。
 */
export {
  answerQuestion,
  chapterCheckQuestions,
  createFeynmanSession,
  createQuizSession,
  createSocraticState,
  currentQuestion,
  dailyQueue,
  finishQuizSession,
  goToQuestion,
  itemStatus,
  neighborhoodIds,
  nextQuestion,
  shouldOfferChapterCheck,
  skipCurrent,
  socraticEvidence,
  socraticTurn,
  sourceAnchor,
  strongestEdgeIds,
  summarizeQuiz,
  CONFIDENCE_CHOICES,
  calibrationVerdict,
  summarizeCalibration,
  DIMENSION_LABELS,
  compareFeynmanRuns,
  snapshotFromReportStats,
  FEYNMAN_DIMENSIONS,
  FEYNMAN_RUBRIC_VERSION,
  FEYNMAN_PROMPT_VERSION,
  FEYNMAN_QUESTION_PROMPT_VERSION,
  SOCRATIC_MAX_ROUNDS,
  SOCRATIC_PROMPT_VERSION,
  SOCRATIC_EVIDENCE_MIN_CONFIDENCE,
  type ChapterCheckGate,
  type CalibrationSummary,
  type CalibrationVerdict,
  type FeynmanComparison,
  type FeynmanDimension,
  type FeynmanScore,
  type LearningGraph,
  type LearningGraphEdge,
  type LearningGraphNode,
  type LearningMasteryState,
  type LearningNodeKind,
  type QuizAnswerState,
  type QuizItemStatus,
  type QuizSession,
  type QuizSessionQuestion,
  type QuizSummary,
  type SocraticState,
} from '@glossa/learning'
