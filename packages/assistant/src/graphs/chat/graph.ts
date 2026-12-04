/**
 * 问答图：ingest →（recall）→ agent → verify → commit。
 *
 * - 检索与落库经端口注入，图不直接访问 Tauri/SQLite；
 * - agent 节点调用 `createAgent` 装配的 agent，循环、工具路由与写工具审批都在框架里；
 * - 检索碎片随最后一条用户消息下发，system prompt 保持稳定以命中前缀缓存；
 * - 引用校验用本地词面重叠，不让模型自己确认引用。
 */
import { AIMessage, HumanMessage, type BaseMessage } from '@langchain/core/messages'
import { END, START, StateGraph, type BaseCheckpointSaver } from '@langchain/langgraph'
import { numberPassages, verifyCitations, type CitationPassage } from '../../context/citations.ts'
import { textOfContent, toChatMessage } from '../agent/messages.ts'
import { buildModeBlock, resolveModeTurn } from './modes.ts'
import type { ChatAgentFactory, ChatPorts } from './ports.ts'
import { buildRecallBlock, shouldRecall } from './prompt.ts'
import { ChatState } from './state.ts'

export interface ChatGraphDeps {
  ports: ChatPorts
  createAgent: ChatAgentFactory
  checkpointer?: BaseCheckpointSaver
  /** 单次检索片段上限，缺省 6。 */
  recallLimit?: number
}

const RECALL_LIMIT = 6
export const MAX_PASSAGES = 24

const lastUserText = (messages: readonly BaseMessage[]): string => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message && HumanMessage.isInstance(message)) {
      return textOfContent(message.content).trim()
    }
  }
  return ''
}

const lastAssistant = (messages: readonly BaseMessage[]): AIMessage | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message && AIMessage.isInstance(message)) return message
  }
  return undefined
}

/**
 * 检索块与记忆块放进最后一条用户消息而不是 system prompt：
 * 片段每轮都变，拼进 system 会让服务商前缀缓存从 system 之后就失效，
 * 整段历史都要重新 prefill。放在最后一条用户消息里，前缀保持稳定。
 * 没有用户消息时（如恢复运行）退回 system 拼接，避免造出会被落库的假消息。
 */
const injectContextBlock = (
  messages: readonly BaseMessage[],
  contextBlock: string,
): { messages: BaseMessage[]; systemSuffix?: string } => {
  if (!contextBlock.trim()) return { messages: [...messages] }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message && HumanMessage.isInstance(message)) {
      const next = [...messages]
      next[index] = new HumanMessage({
        content: `${contextBlock}\n\n---\n\n${textOfContent(message.content)}`,
        id: message.id,
      })
      return { messages: next }
    }
  }
  return { messages: [...messages], systemSuffix: contextBlock }
}

export function createChatGraph(deps: ChatGraphDeps) {
  const graph = new StateGraph(ChatState)
    .addNode('ingest', async (state) => {
      const query = state.query.trim() || lastUserText(state.messages)
      // 模式进度以会话表为准：检查点只负责本次运行，不承担跨轮状态。
      const prior =
        state.mode !== 'direct' && state.sessionId && deps.ports.loadModeState
          ? await deps.ports.loadModeState(state.sessionId)
          : undefined
      const turn = resolveModeTurn({ mode: state.mode, prior, query })
      return {
        query,
        mode: turn.mode,
        modeState: turn.current,
        nextModeState: turn.next,
        round:
          turn.current?.kind === 'socratic'
            ? turn.current.round
            : turn.current?.kind === 'feynman'
              ? turn.current.completed.length
              : state.round,
        needsRecall: shouldRecall(query, state.scope, state.bookId),
        // 用户消息在进入图之前已经落库；检查点里的消息前缀到此为止。
        persistedCount: Math.max(state.persistedCount, state.messages.length),
      }
    })
    .addNode('recall', async (state) => {
      if (!state.needsRecall || (!state.bookId && state.scope !== 'library')) {
        return { passages: [], retrievalMode: undefined }
      }
      const result = await deps.ports.recall({
        query: state.query,
        ...(state.bookId ? { bookId: state.bookId } : {}),
        scope: state.scope,
        limit: deps.recallLimit ?? RECALL_LIMIT,
      })
      return {
        passages: numberPassages(result.passages).slice(0, MAX_PASSAGES),
        retrievalMode: result.retrievalMode,
      }
    })
    .addNode('agent', async (state, config) => {
      const block =
        state.needsRecall || state.passages.length > 0
          ? buildRecallBlock({
              passages: state.passages,
              retrievalMode: state.retrievalMode,
            })
          : ''
      // 记忆块与召回同层：都随最后一条用户消息下发，system prompt 保持稳定。
      const memoryBlock =
        state.sessionId && deps.ports.loadMemory
          ? ((
              await deps.ports.loadMemory({
                sessionId: state.sessionId,
                query: state.query,
                ...(state.bookId ? { bookId: state.bookId } : {}),
                scope: state.scope,
              })
            )?.block ?? '')
          : ''
      const contextBlock = [memoryBlock.trim(), block.trim()].filter(Boolean).join('\n\n')
      const modeBlock = buildModeBlock(state.modeState, state.mode)
      const injected = injectContextBlock(state.messages, contextBlock)
      const systemPrompt = [state.systemPrompt, modeBlock, injected.systemSuffix]
        .filter((part) => part?.trim())
        .join('\n\n')
      const agent = deps.createAgent(systemPrompt)
      const result = (await agent.invoke(
        { messages: injected.messages },
        {
          ...config,
          configurable: { ...config.configurable },
        },
      )) as { messages?: BaseMessage[] }
      return { messages: result.messages ?? state.messages }
    })
    .addNode('verify', (state) => {
      const answer = textOfContent(lastAssistant(state.messages)?.content ?? '')
      if (!answer.trim()) {
        return {
          citations: verifyCitations('', state.passages),
        }
      }
      return { citations: verifyCitations(answer, state.passages) }
    })
    .addNode('commit', async (state) => {
      if (!state.sessionId) {
        return { persistedCount: state.messages.length }
      }
      const fresh = state.messages.slice(state.persistedCount).map(toChatMessage)
      const result = await deps.ports.commit({
        sessionId: state.sessionId,
        ...(state.branchId ? { branchId: state.branchId } : {}),
        messages: fresh,
        ...(state.citations ? { citations: state.citations } : {}),
        passages: state.passages,
        mode: state.mode,
        ...(state.nextModeState ? { modeState: state.nextModeState } : {}),
        round: state.round,
      })
      return {
        persistedCount: state.messages.length,
        sessionVersion: result.sessionVersion,
      }
    })
    .addEdge(START, 'ingest')
    .addConditionalEdges('ingest', (state) => (state.needsRecall ? 'recall' : 'agent'), {
      recall: 'recall',
      agent: 'agent',
    })
    .addEdge('recall', 'agent')
    .addEdge('agent', 'verify')
    .addEdge('verify', 'commit')
    .addEdge('commit', END)

  return graph.compile(deps.checkpointer ? { checkpointer: deps.checkpointer } : undefined)
}

export type ChatGraph = ReturnType<typeof createChatGraph>

export type { CitationPassage }
