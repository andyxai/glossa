export {
  type AssistantEvent,
  type AssistantRun,
  type AssistantRunScope,
  type ApprovalGate,
  type ApprovalOutcome,
  type BudgetDecision,
  type BudgetGuard,
  type ChatMessage,
  type CitationAssessment,
  type Gateway,
  type GatewayChunk,
  type GatewayRequest,
  type ToolCall,
  type ToolDescriptor,
  type ToolExecutor,
  type ToolPermission,
} from './events.ts'

// 图运行时（LangGraph、检查点 saver）不在根入口导出：
// 需要跑图的调用方从 `@glossa/assistant/graph` 按需引入，避免首屏包被动加载。

export {
  SessionTree,
  trimHistory,
  type SessionMessage,
  type CompressionOptions,
  type HistoryTrimOptions,
} from './session.ts'

export {
  COMPACT_KEEP_RECENT,
  COMPACT_MAX_CHARS,
  COMPACT_MIN_OLDER,
  COMPACT_SUMMARY_CHARS,
  applyCompaction,
  buildCompactionPrompt,
  planCompaction,
  reuseEpisodeSummary,
  summarizeHistory,
  type CompactionOptions,
  type CompactionPlan,
  type CompactionPromptOptions,
  type SummarizeHistoryInput,
  type SummarizeHistoryResult,
} from './session/compaction.ts'

export {
  ASSISTANT_PROMPT_VERSION,
  buildLibraryScopePrompt,
  buildPageContextPrompt,
  buildReadingScopePrompt,
  buildSystemPrompt,
  requiresApproval,
  untrustedContext,
  wrapUntrusted,
  type PageContext,
  type PageScan,
  type PageView,
  type ReadingScope,
} from './injection.ts'

export {
  CONSOLIDATION_MIN_IDLE_MS,
  CONSOLIDATION_MIN_MESSAGES,
  CONSOLIDATION_PROMPT_CHARS,
  EPISODE_SUMMARY_CHARS,
  FACT_MAX,
  FACT_MAX_CHARS,
  FACT_MIN_CHARS,
  MEMORY_BLOCK_CHARS,
  MEMORY_BLOCK_LIMIT,
  MEMORY_CONTENT_CHARS,
  SIMILARITY_THRESHOLD,
  STALE_DAYS,
  buildConsolidationPrompt,
  buildMemoryBlock,
  episodeIsFresh,
  hashSource,
  mergeFacts,
  parseConsolidatedFacts,
  selectMemoriesForInjection,
  shouldArchive,
  shouldConsolidate,
  similarMemoryContent,
  type ConsolidatedFact,
  type ConsolidationMessage,
  type MemoryLike,
} from './session/memory.ts'

export { createMemoryHost } from './session/memory-host.ts'
export type {
  ConsolidateInput,
  MemoryEpisodeUpsert,
  MemoryHost,
  MemoryHostEpisode,
  MemoryHostMemory,
  MemoryHostMessage,
  MemoryHostOptions,
  MemoryHostPorts,
  MemoryLoadInput,
  MemoryLoadResult,
  MemoryScope,
  MemoryUpsert,
} from './session/memory-host.ts'

export { BUILTIN_SKILLS, builtinSkills } from './skills/builtin.ts'

export type { BuiltinSkill, SkillRuntime } from './skills/types.ts'

export {
  SKILL_LINE_CHARS,
  SKILL_STEP_RESERVE,
  builtinSkillSection,
  fitSkillBudgets,
} from './skills/catalog.ts'

export { SKILL_BODY_CHARS, SKILL_LOAD_TOOL, createSkillTools } from './skills/loader.ts'

export { applySkillPolicy } from './skills/policy.ts'

export { matchScore, queryTokens } from './match.ts'

export {
  CITATION_OVERLAP_THRESHOLD,
  numberPassages,
  overlapScore,
  verifyCitations,
  type CitationPassage,
  type CitationRef,
  type CitationReport,
  type CitationSeed,
  type UnsupportedClaim,
} from './context/citations.ts'

export {
  rankWikiCandidates,
  selectWikiPassages,
  stripWikiFrontMatter,
  wikiExcerpt,
  type WikiRecallOptions,
  type WikiRecallPage,
} from './context/wiki.ts'

export {
  BUDGET_WARNING_RATIO,
  evaluateBudget,
  ledgerEntry,
  redactSecrets,
  type BudgetLimits,
  type BudgetUsage,
  type LedgerEntry,
  type LedgerEntryInput,
  type LedgerTask,
} from './budget.ts'

export {
  GatewayError,
  HttpClientGateway,
  createMockGateway,
  estimateTokens,
  isLocalBaseUrl,
  type AiProviderConfig,
  type AiProviderKind,
  type GatewayCallOutcome,
  type GatewayErrorCode,
  type GatewayRuntime,
  type MockScriptStep,
  type UsageRecord,
} from './gateway.ts'

export {
  AI_PRESETS,
  AI_PRESET_IDS,
  endpointOf,
  presetById,
  resolveAiPreset,
  thinkingOffBody,
  thinkingOffProviderOptions,
  transportKind,
  type AiPreset,
  type AiPresetHint,
  type AiPresetId,
} from './models/presets.ts'

export { normalizeModelId, supportsNativeJsonOutput } from './models/structured-output.ts'

export {
  ModelRouteError,
  resolveModelRole,
  type ModelRole,
  type ModelRoleConfig,
  type ModelRouteErrorCode,
  type ResolvedModel,
} from './models/router.ts'

export {
  CHANGE_APPLY_COMMAND,
  CHANGE_OP_NAMES,
  CHANGE_PREVIEW_COMMAND,
  CONFIRM_OP_THRESHOLD,
  DOMAIN_LIST_COMMAND,
  DOMAIN_PAGE_LIST_COMMAND,
  HIGH_RISK_CHANGE_OPS,
  MAX_CHANGE_OPS,
  changeOpsNeedConfirm,
  createDomainTools,
  parseChangeOp,
  parseChangeOps,
  resolveDomainOwner,
  type ChangeApplyView,
  type ChangeImpactView,
  type ChangeOpDraft,
  type ChangeOpName,
  type ChangePreviewView,
  type DomainPageSummaryView,
  type DomainSummaryView,
  type DomainToolDeps,
} from './domain-tools.ts'

export {
  ToolError,
  createReadTools,
  createWriteTools,
  type AnnotationHit,
  type AssistantToolDeps,
  type AssistantWriteDeps,
  type ConceptCardWriteInput,
  type ConceptCardWriteView,
  type CompileJobView,
  type CompileWriteView,
  type ReviewEnqueueView,
  type ContextView,
  type EntityView,
  type SearchTextHit,
  type ToolErrorCode,
  type ToolSourceRef,
  type WikiPageView,
} from './tools.ts'

export {
  BOOK_LIST_COMMAND,
  CHAPTER_LIST_COMMAND,
  MAX_BOOKS,
  MAX_CHAPTERS,
  MAX_PROJECTS,
  PROJECT_GET_COMMAND,
  PROJECT_LIST_COMMAND,
  createProjectReadTools,
  type ProjectToolDeps,
} from './project-tools.ts'

export {
  MAX_PROJECT_BOOKS,
  MAX_PROJECT_GOAL,
  MAX_PROJECT_TITLE,
  TOOL_PROJECT_BOOKS_COMMAND,
  TOOL_PROJECT_CREATE_COMMAND,
  TOOL_PROJECT_UPDATE_COMMAND,
  createProjectWriteTools,
  type ProjectWriteDeps,
} from './project-write-tools.ts'

export {
  FOLDER_SCAN_COMMAND,
  MAX_SCAN_DEPTH,
  MAX_SCAN_ENTRIES,
  PROJECT_IMPORT_COMMAND,
  createProjectImportTools,
  type ProjectImportDeps,
} from './project-import-tools.ts'

export {
  CONFIG_FACES,
  adjacentToolPairs,
  buildProposals,
  clusterFailures,
  computeTraceMetrics,
  diagnoseTrace,
  diagnosisMarkdown,
  diffMetrics,
  fallbackProposalHash,
  findCandidates,
  groupEventsByRun as groupTraceEventsByRun,
  parseTraceExport,
  rejectedHashes,
  summaryMarkdown,
  type DiagnosisResult,
  type MetricValue,
  type TraceEventRow,
  type TraceExport,
  type TraceFeedbackRow,
  type TraceMetrics,
  type TraceRunRow,
} from './observability/trace-analysis.ts'

// 采集器是运行时类（拉 @langchain/core tracer），从 graph 子入口按需引入；
// 根入口只留类型，避免首屏包被动加载。
export type { TraceStore, TraceEvent, FrameworkRun } from './trace.ts'

export {
  CAPABILITY_DESCRIPTORS,
  capabilityByName,
  gradeCapability,
  quizCapability,
  type CapabilityDescriptor,
  type CapabilityRole,
  type CapabilityTask,
} from './capabilities/index.ts'
