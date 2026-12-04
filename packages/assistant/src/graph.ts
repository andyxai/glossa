/**
 * 图运行时子入口：只有真正要跑图的调用方从这里引入。
 *
 * 从包根入口单独拆出的原因：`@langchain/langgraph` 及其序列化器体积不小，
 * 不能因为某个界面引了 `@glossa/assistant` 就被动打进首屏包。
 * 组合根与开发门控面板都按需 `import('@glossa/assistant/graph')`。
 */
export {
  AgentBudgetError,
  createAgentGraph,
  type AgentDeps,
  type AgentGraphOptions,
  type AssistantAgent,
  type ToolApprovalRequest,
} from './graphs/agent/graph.ts'

export {
  runAgent,
  type ApprovalHandler,
  type RunAgentConfig,
  type RunAgentInput,
} from './graphs/agent/run.ts'

export { createChatGraph, type ChatGraph, type ChatGraphDeps } from './graphs/chat/graph.ts'

export {
  pendingToolApprovals,
  runChat,
  type PendingToolApproval,
  type RunChatConfig,
  type RunChatInput,
} from './graphs/chat/run.ts'

export {
  ChatState,
  type ChatMode,
  type ChatScope,
  type ChatStateType,
} from './graphs/chat/state.ts'

export {
  FEYNMAN_DIMENSIONS,
  FEYNMAN_LABELS,
  SOCRATIC_MAX_ROUNDS,
  buildModeBlock,
  parseModeState,
  resolveModeTurn,
  type ChatModeState,
  type FeynmanDimension,
  type FeynmanModeState,
  type ModeTurn,
  type ModeTurnInput,
  type SocraticModeState,
} from './graphs/chat/modes.ts'

export type {
  ChatAgentFactory,
  ChatCommitInput,
  ChatCommitResult,
  ChatPorts,
  ChatRecallInput,
  ChatRecallResult,
} from './graphs/chat/ports.ts'

export {
  createCompileGraph,
  type CompileApprovalDecision,
  type CompileApprovalRequest,
  type CompileGraph,
  type CompileGraphDeps,
} from './graphs/compile/graph.ts'

export {
  pendingCompileApproval,
  runCompile,
  type CompileApprovalHandler,
  type CompileEvent,
  type RunCompileConfig,
  type RunCompileInput,
} from './graphs/compile/run.ts'

export {
  CompileState,
  type CompileError,
  type CompileStateType,
  type CompileStatus,
  type CompileVerifyIssue,
  type CompileVerifyReport,
} from './graphs/compile/state.ts'

export type {
  CompileEstimate,
  CompilePlanInput,
  CompilePlanResult,
  CompilePorts,
  CompilePublishInput,
  CompileUnit,
} from './graphs/compile/ports.ts'

export {
  CHECKPOINT_BYTE_LIMIT,
  CHECKPOINT_SCHEMA_VERSION,
  SqliteCheckpointSaver,
} from './checkpoint/sqlite-saver.ts'

export {
  createMemoryCheckpointStore,
  type CheckpointStore,
  type StoredCheckpoint,
  type StoredCheckpointWrite,
} from './checkpoint/store.ts'

export { GlossaRunCollector, type FrameworkRun, type TraceEvent, type TraceStore } from './trace.ts'
