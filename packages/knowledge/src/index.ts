/**
 * 编译纯步骤的契约层。编排在 Rust，Worker 内只跑无网络、可取消的纯计算。
 * S3 落地前这里只冻结类型，避免 UI 与助手先行时各写一套。
 */

export {
  SPLIT_VERSION,
  CHUNK_TARGET_MIN,
  CHUNK_TARGET_MAX,
  CHUNK_OVERLAP_RATIO,
  splitChapter,
  chunkHash,
  type ChunkOptions,
  type TextChunk,
} from './chunk.ts'

export {
  STABLE_PAGE_CHARS,
  STABLE_PAGE_VERSION,
  stablePageOf,
  stablePageAt,
  chapterPageSpans,
  type StableChapter,
  type ChapterPageSpan,
} from './stable-page.ts'

export {
  rrfFuse,
  withinBound,
  filterByUpperBound,
  retrievalStatus,
  type ScoredHit,
  type RankedList,
  type FusedHit,
  type FuseOptions,
  type ReadingBound,
  type RetrievalState,
  type IndexHealth,
  type RetrievalStatus,
} from './retrieval.ts'

export {
  createKnowledgeRetrievalService,
  type KnowledgeRetrievalRequest,
  type KnowledgeRetrieverProvider,
  type KnowledgeEmbedderProvider,
  type KnowledgeRetrievalError,
  type KnowledgeRetrievalStatus,
  type KnowledgeRetrievalResult,
  type KnowledgeRetrievalServiceOptions,
  type KnowledgeRetrievalService,
  type KnowledgeSourceVerifier,
  type VerifiedCandidateSource,
} from './retrieval-service.ts'
export {
  RERANK_DOC_MAX_CHARS,
  RERANK_MAX_CANDIDATES,
  orderByScores,
  type KnowledgeRerankerProvider,
} from './rerank.ts'
export {
  RECORD_SCHEMA_VERSION,
  RECORD_EXTRACT_VERSION,
  RECORD_PROMPT_VERSION,
  RECORD_KEY_POINT_MIN,
  RECORD_KEY_POINT_MAX,
  buildL0Record,
  buildL0Records,
  extractAuthoredKeyPoints,
  extractCoreDefinition,
  extractFirstDefinitions,
  extractGlossary,
  parseHeadings,
  prescreenChapter,
  recordNeedsRefresh,
  sharedHeadingNames,
  titleHead,
  withContentHash,
  type BuildRecordInput,
  type BuildBookRecordsInput,
  type ChapterRecordDraft,
  type RecordConceptLink,
  type RecordCoverage,
  type RecordKeyPoint,
  type RecordPrescreen,
  type RecordRelatedEntry,
  type RecordStatus,
  type RecordStructureNode,
} from './record.ts'
export {
  evaluateRetrievalCase,
  summarizeRetrievalEval,
  type RetrievalEvalCase,
  type RetrievalEvalMetrics,
  type RetrievalEvalSummary,
} from './eval.ts'

export {
  KEYPOINT_PROMPT_VERSION,
  SPAN_RELATION_PROMPT_VERSION,
  KEYPOINT_MIN,
  KEYPOINT_MAX,
  KEYPOINT_TEXT_MAX_CHARS,
  KEYPOINT_LEAD_MAX_CHARS,
  THESIS_MAX_CHARS,
  L1_SPAN_MAX_CHARS,
  L1_RELATION_MIN_CORE,
  L1_RELATION_CHAR_BUDGET,
  L1_RELATION_MAX_WINDOWS,
  KEY_POINT_KINDS,
  L1_BOILERPLATE_SECTIONS,
  REASONING_BUDGETS,
  DEFAULT_STAGE_BUDGETS,
  AB_BUDGET_VARIANTS,
  promptVersionFor,
  chapterWindows,
  spanCfiOf,
  buildKeyPointPrompt,
  parseKeyPointOutput,
  relationWindows,
  buildSpanRelationPrompt,
  parseSpanRelationOutput,
  relationStageDecision,
  VERIFY_PROMPT_VERSION,
  L1_VERIFY_MAX_CHARS,
  L1_VERIFY_SAMPLE_RATE,
  L1_VERIFY_SAMPLE_CONFIDENCE,
  buildVerifyPrompt,
  parseVerifyOutput,
  verifySample,
  type ReasoningBudget,
  type StageBudgets,
  type L1Span,
  type L1Window,
  type L1KeyPoint,
  type L1KeyPointProblem,
  type L1KeyPointResult,
  type L1RelationWindow,
  type L1SpanRelation,
  type L1SpanRelationDrop,
  type L1SpanRelationResult,
  type L1VerifyItem,
  type L1VerifyResult,
  type L1VerifyVerdict,
} from './l1.ts'

export {
  chapterPageFromRecord,
  type RecordChapterIdentity,
  type RecordChapterPage,
  type RecordPageOptions,
} from './record-projection.ts'

export {
  conceptPagesFromRecords,
  recordEntityIds,
  type ConceptPageTier,
  type RecordConceptPage,
  type RecordConceptSource,
} from './record-concepts.ts'

export {
  runChapterL1,
  type L1ExtractPort,
  type L1ExtractRequest,
  type L1RunInput,
  type L1RunPorts,
  type L1RunResult,
} from './l1-run.ts'
export {
  evaluateConceptExtraction,
  evaluateRelationExtraction,
  normalizeConceptKey,
  type ConceptEvalMetrics,
  type ExtractionEvalOptions,
  type GoldConcept,
  type GoldRelation,
  type PredictedRelation,
  type RelationDirection,
  type RelationEvalMetrics,
  type RelationLabelMetrics,
} from './extraction-eval.ts'

import type { CompileDepth } from './compile-job.ts'

export {
  COMPILE_STAGES,
  createJob,
  canStart,
  startJob,
  advanceStage,
  pauseJob,
  resumeJob,
  cancelJob,
  failJob,
  progressOf,
  type CompileStage,
  type CompileState,
  type CompileDepth,
  type CompileJob,
  type CompileJobInput,
} from './compile-job.ts'

export {
  wikiPath,
  anchorsHash,
  buildFrontMatter,
  assembleWikiPage,
  parseFrontMatter,
  nextVersion,
  mergeUserEdits,
  BOOK_INDEX_SECTIONS,
  CHAPTER_SECTIONS,
  CONCEPT_SECTIONS,
  PAGE_SECTIONS,
  BOOK_INDEX_CONCEPT_LIMIT,
  GENERATED_PAGE_MARKER,
  requiredPageSections,
  missingPageSections,
  hasFrontMatter,
  checkPageContract,
  ensurePageSections,
  renderBookIndexPage,
  renderChapterPage,
  renderConceptPage,
  checkMachineViewConsistency,
  isGeneratedPage,
  attachGeneratedMarker,
  shouldWriteGeneratedPage,
  type WikiPageKind,
  type WikiMeta,
  type VersionInput,
  type MergeInput,
  type ContractPageKind,
  type PageContractCheck,
  type BookIndexPageInput,
  type ChapterPageInput,
  type ConceptPageInput,
  type MachineViewConsistency,
  type GeneratedPageWriteDecision,
} from './wiki.ts'

export {
  TOPIC_DEFAULT_MAX,
  TOPIC_DEFAULT_MIN_ENTITIES,
  TOPIC_MAX_LIMIT,
  TOPIC_MIN_LIMIT,
  TOPIC_PIN_BOOST,
  TOPIC_PREFERRED_EDGE_BOOST,
  TOPIC_STABILITY_THRESHOLD,
  topicJaccard,
  topicStability,
  buildTopicPlan,
  planTopics,
  type Topic,
  type TopicEntity,
  type TopicRelation,
  type TopicRules,
  type TopicPlan,
  type TopicPlanInput,
} from './topics.ts'

export {
  evidenceId,
  validateClaims,
  degradeToEvidenceList,
  citationOf,
  renderTopicPage,
  EVIDENCE_MISSING_THRESHOLD,
  SYNTHESIS_DEGRADED_MARKER,
  TOPIC_SECTIONS,
  type EvidenceItem,
  type EvidenceIndex,
  type SynthesisClaim,
  type ValidatedClaim,
  type DroppedClaim,
  type ClaimValidationResult,
  type ClaimDropReason,
  type TopicIdentity,
  type EvidenceListPage,
  type TopicSection,
  type TopicPageClaim,
} from './synthesis.ts'

export {
  buildDomainCompileInput,
  compileDomainTopics,
  synthesizeDomainOverview,
  buildDomainComparisonPages,
  buildOpenQuestionsPage,
  domainSafeSlug,
  domainTopicPath,
  domainComparisonPath,
  DOMAIN_INDEX_PATH,
  DOMAIN_OPEN_QUESTIONS_PATH,
  DOMAIN_INDEX_SECTIONS,
  DOMAIN_OPEN_QUESTION_SECTIONS,
  type DomainDescriptor,
  type DomainBook,
  type DomainEntity,
  type DomainRelation,
  type DomainScopeRules,
  type DomainTopicRules,
  type DomainComparisonRule,
  type DomainQuestionsRules,
  type DomainOutputRules,
  type DomainRules,
  type DomainCompileWarning,
  type DomainCompileWarningCode,
  type BuildDomainCompileInputParams,
  type DomainCompileInput,
  type DomainPageKind,
  type DomainPage,
  type DomainSynthesisRequest,
  type DomainSynthesisResult,
  type DomainSynthesisPort,
  type EvidenceByTopic,
  type DomainTopicReport,
  type DomainTopicsResult,
  type CompileDomainTopicsParams,
  type DomainConceptSummary,
  type DomainConflictSummary,
  type DomainOpenQuestionSummary,
  type DomainOverviewCounts,
  type DomainOverviewParams,
  type EvidenceByEntity,
  type BuildDomainComparisonParams,
  type DomainComparisonPagesResult,
  type DomainQuestionStatus,
  type DomainConflictInput,
  type DomainMissingEvidenceInput,
  type DomainOpenQuestionInput,
  type BuildOpenQuestionsParams,
} from './domain-compile.ts'

export {
  buildDomainSynthesisPrompt,
  parseDomainSynthesis,
  type DomainSynthesisPromptOptions,
} from './domain-synthesis.ts'

export {
  compileDomainPages,
  packEvidenceForTopics,
  MAX_TOPIC_EVIDENCE,
  MAX_TOPIC_EVIDENCE_CHARS,
  type DomainCompileSnapshot,
  type DomainCompileProgress,
  type DomainCompileStage,
  type CompileDomainPagesParams,
  type CompiledDomainPages,
} from './domain-run.ts'

export {
  MINDMAP_CONCEPT_LIMIT,
  MINDMAP_POINT_LIMIT,
  MINDMAP_DEPTH,
  buildBookMindmap,
  type MindmapConceptInput,
  type MindmapChapterInput,
  type MindmapInput,
} from './mindmap.ts'

export {
  DOMAIN_MINDMAP_ENTITY_LIMIT,
  DOMAIN_MINDMAP_BOOK_LIMIT,
  DOMAIN_MINDMAP_DEPTH,
  DOMAIN_MINDMAP_EMPTY_TOPIC,
  buildDomainMindmap,
  type DomainMindmapEntity,
  type DomainMindmapEntitySource,
  type DomainMindmapInput,
  type DomainMindmapTopicInput,
} from './domain-mindmap.ts'

export {
  planIncremental,
  markStale,
  type ChangeSet,
  type IncrementalMode,
  type IncrementalPlan,
  type WikiPageSource,
} from './incremental.ts'

export {
  MAX_GRAPH_NODES,
  buildBookGraph,
  limitGraph,
  neighborhood,
  filterByKinds,
  bookNodeId,
  chapterNodeId,
  annotationNodeId,
  conceptNodeId,
  type BookGraph,
  type GraphAnchor,
  type GraphAnnotationInput,
  type GraphChapterInput,
  type GraphConceptInput,
  type GraphEdge,
  type GraphEdgeKind,
  type GraphInput,
  type GraphNode,
  type GraphNodeKind,
} from './graph.ts'

export {
  REVIEW_CONFIDENCE,
  AUTO_MERGE_CONFIDENCE,
  PREFERRED_RELATION_TYPES,
  normalizeEntityName,
  normalizeRelationType,
  entityId,
  entityNameSimilarity,
  similarEntityPairs,
  applyEntityMergeDecisions,
  mergeEntities,
  mergeRelations,
  needsReview,
  type EntityType,
  type EntityDraft,
  type MergedEntity,
  type EntityMergeResult,
  type EntityMergeDecision,
  type EntityPairCandidate,
  type PreferredRelationType,
  type RelationTypeNormalization,
  type RelationDraftInput,
  type RelationRecord,
  type RelationMergeResult,
  type Reviewable,
} from './entities.ts'

export {
  resolveRecordRelations,
  type DraftRecordRelation,
  type ResolvedRecordRelation,
  type ResolvedRelationEndpoint,
  type RecordRelationDropCounts,
  type RecordRelationOrigin,
} from './record-relations.ts'

export {
  DEPTH_PROFILES,
  BASE_CNY_PER_1K_CHARS,
  estimateCost,
  estimateFromChapters,
  type CostEstimate,
  type EstimateInput,
} from './estimate.ts'

export {
  CONCEPT_OUTPUT_SCHEMA,
  RELATION_OUTPUT_SCHEMA,
  RELATION_VERIFY_SCHEMA,
  CompileCancelled,
  assembleCompilation,
  buildConceptPrompt,
  buildRelationPrompt,
  buildRelationVerifyPrompt,
  extractChapter,
  extractChapters,
  mergeExtraction,
  parseJsonText,
  runCompilePipeline,
  selectedChapters,
  validateSchema,
  type BookExtraction,
  type ChapterExtraction,
  type CompileChapter,
  type CompilePipelineInput,
  type AdjudicatePort,
  type AdjudicationStats,
  type ConceptCandidate,
  type DiscardedItem,
  type ExtractPort,
  type ExtractionFailure,
  type ExtractionRequest,
  type GeneratedWikiPage,
  type JsonSchema,
  type MergeAdjudicationRequest,
  type MergedMember,
  type PipelineCachePort,
  type PipelineConcept,
  type PipelinePorts,
  type PipelineResult,
  type ReviewMerge,
  type RelationCandidate,
  type RelationVerifyCandidate,
  type ResolveAnchor,
} from './pipeline.ts'

export type { KnowledgeProcessorProvider } from './processor.ts'

export interface CompileInput {
  bookId: string
  depth: CompileDepth
  chapters?: number[]
}

/** 编译告警：code 稳定，message 可直接展示给用户；不阻断任务完成。 */
export interface CompileWarning {
  code: 'relation_missing' | 'relation_yield_zero'
  message: string
  chapterId?: string
}

export interface CompileReport {
  jobId: string
  bookId: string
  version: number
  concepts: number
  relations: number
  merged: number
  needsReview: number
  discarded: number
  /** 按原因分组的丢弃计数；用于编译报告说明丢弃了什么。 */
  discardedReasons?: Record<string, number>
  /** 每 100 个入库概念对应的关系数，保留两位小数；概念为 0 时为 0。 */
  relationsPer100Concepts?: number
  /** 未命中偏好集合的关系类型及次数；这些关系保留入库，仅作质量信号。 */
  unknownRelationTypes?: Record<string, number>
  /** 需要界面提示的编译告警；`relation_yield_zero` 即“关系抽取待复核”。 */
  warnings?: CompileWarning[]
  /** 概念数达标但关系为 0，界面应显示复核标记。 */
  needsRelationReview?: boolean
}

export interface ConceptDraft {
  entityId: string
  definition: string
  points: string[]
  sourceCfis: string[]
  confidence: number
}

export interface RelationDraft {
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  provenanceCfis: string[]
}

export interface CompileArtifacts {
  concepts: ConceptDraft[]
  relations: RelationDraft[]
  needsReview: ConceptDraft[]
  discarded: Array<{ reason: string; sourceCfis: string[] }>
}

/** 无 provenance 的结论不得入库；调用方在写库前必须过这一层。 */
export function hasProvenance(item: { sourceCfis?: string[]; provenanceCfis?: string[] }): boolean {
  const cfis = item.sourceCfis ?? item.provenanceCfis ?? []
  return cfis.length > 0 && cfis.every((cfi) => cfi.trim() !== '')
}

export function countReport(
  jobId: string,
  bookId: string,
  version: number,
  artifacts: CompileArtifacts,
): CompileReport {
  return {
    jobId,
    bookId,
    version,
    concepts: artifacts.concepts.length,
    relations: artifacts.relations.length,
    merged: 0,
    needsReview: artifacts.needsReview.length,
    discarded: artifacts.discarded.length,
  }
}
