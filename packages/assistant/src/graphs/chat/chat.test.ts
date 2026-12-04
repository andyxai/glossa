import test from 'node:test'
import assert from 'node:assert/strict'
import { MemorySaver } from '@langchain/langgraph'
import { createMockGateway } from '../../gateway.ts'
import type { ApprovalOutcome, AssistantEvent, ChatMessage, ToolExecutor } from '../../events.ts'
import { AgentBudgetError, createAgentGraph } from '../agent/graph.ts'
import { createChatGraph, type ChatGraphDeps } from './graph.ts'
import type { ChatCommitInput } from './ports.ts'
import { pendingToolApprovals, runChat } from './run.ts'
import { GlossaRunCollector, type TraceEvent, type TraceStore } from '../../trace.ts'

const user = (content: string): ChatMessage => ({ role: 'user', content })

const recallPassage = {
  id: 'p1',
  text: '海马体在记忆形成中负责把短期记忆转化为长期记忆。',
  cfi: 'cfi:1',
  bookId: 'book-1',
}

const writeTool = (executed: string[]): ToolExecutor => ({
  name: 'remember',
  description: '记住内容',
  permission: 'write',
  execute: async () => {
    executed.push('remember')
    return { ok: true }
  },
})

const readTool = (): ToolExecutor => ({
  name: 'search',
  description: '检索片段',
  permission: 'read',
  execute: async () => ({ sources: [{ cfi: 'cfi:1' }] }),
})

interface HarnessOptions {
  script: Parameters<typeof createMockGateway>[0]
  tools?: ToolExecutor[]
  saver?: MemorySaver
  recall?: ChatGraphDeps['ports']['recall']
  loadModeState?: ChatGraphDeps['ports']['loadModeState']
  loadMemory?: ChatGraphDeps['ports']['loadMemory']
  commit?: (input: ChatCommitInput) => void
}

const harness = (options: HarnessOptions) => {
  const saver = options.saver ?? new MemorySaver()
  const gateway = createMockGateway(options.script)
  const commitCalls: ChatCommitInput[] = []
  const prompts: string[] = []
  const tools = options.tools ?? []
  const graph = createChatGraph({
    ports: {
      recall: options.recall ?? (async () => ({ passages: [], retrievalMode: 'hybrid' })),
      ...(options.loadModeState ? { loadModeState: options.loadModeState } : {}),
      ...(options.loadMemory ? { loadMemory: options.loadMemory } : {}),
      commit: async (input) => {
        commitCalls.push(input)
        if (options.commit) options.commit(input)
        return { sessionVersion: 1 }
      },
    },
    createAgent: (systemPrompt) => {
      prompts.push(systemPrompt)
      return createAgentGraph(
        {
          stream: (request) => gateway.stream(request),
          tools,
          signal: new AbortController().signal,
          runId: 'run:test',
          systemPrompt,
        },
        { checkpointer: saver, stepBudget: 4 },
      )
    },
    checkpointer: saver,
  })
  return { graph, gateway, commitCalls, prompts, saver }
}

const collect = async (events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> => {
  const out: AssistantEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

const ask = (
  graph: ReturnType<typeof harness>['graph'],
  text: string,
  config: Partial<Parameters<typeof runChat>[2]> = {},
  input: Partial<Parameters<typeof runChat>[1]> = {},
) =>
  collect(
    runChat(
      graph,
      {
        messages: [user(text)],
        persistedCount: 1,
        sessionId: 'session-1',
        bookId: 'book-1',
        systemPrompt: '你是阅读助手。',
        ...input,
      },
      {
        threadId: `thread:${Math.random()}`,
        runId: 'run:test',
        ...config,
      },
    ),
  )

test('问答图：检索 → 回答 → 引用校验 → 落库', async () => {
  let recallCalls = 0
  const { graph, commitCalls } = harness({
    script: [[{ text: '海马体负责把短期记忆转化为长期记忆 [S1]。' }]],
    recall: async () => {
      recallCalls += 1
      return { passages: [recallPassage], retrievalMode: 'hybrid' }
    },
  })

  const events = await ask(graph, '海马体怎么形成记忆？')
  assert.equal(recallCalls, 1)
  assert.ok(events.some((event) => event.type === 'text.delta'))
  assert.ok(
    events.some((event) => event.type === 'citation' && event.label === 'S1'),
    '应发出有效引用事件',
  )
  assert.equal(events.at(-1)?.type, 'run.finished')

  const finish = events.find((event) => event.type === 'run.finished')
  assert.deepEqual(finish?.citationAssessment, {
    sourceStatus: 'resolved',
    support: 'checked-consistent',
  })

  const commit = commitCalls[0]
  assert.equal(commit?.sessionId, 'session-1')
  assert.deepEqual(
    commit?.messages.map((message) => message.role),
    ['assistant'],
  )
  assert.equal(commit?.citations?.verdict, 'ok')
  assert.equal(commit?.passages[0]?.label, 'S1')
})

test('问答图：检索块随用户消息下发，system prompt 保持稳定', async () => {
  // 前缀缓存要求 system prompt 逐字节稳定；片段随最后一条用户消息下发。
  const { graph, gateway, commitCalls, prompts } = harness({
    script: [[{ text: '海马体负责记忆巩固 [S1]。' }]],
    recall: async () => ({ passages: [recallPassage], retrievalMode: 'hybrid' }),
  })

  await ask(graph, '海马体怎么形成记忆？')

  assert.doesNotMatch(prompts[0] ?? '', /可用片段/)
  assert.doesNotMatch(prompts[0] ?? '', /海马体在记忆形成中负责/)
  const sent = gateway.calls[0]
  const last = sent?.messages.at(-1)
  assert.equal(last?.role, 'user')
  assert.match(last?.content ?? '', /\[S1\]/)
  assert.match(last?.content ?? '', /海马体在记忆形成中负责/)
  assert.match(last?.content ?? '', /海马体怎么形成记忆？/)
  assert.deepEqual(
    commitCalls[0]?.messages.map((message) => message.role),
    ['assistant'],
  )
})

test('问答图：记忆块与召回同层下发，system prompt 仍然稳定', async () => {
  const memoryCalls: Array<{ sessionId: string; scope: string; bookId?: string }> = []
  const { graph, gateway, prompts } = harness({
    script: [[{ text: '按你偏好先给结论。' }]],
    recall: async () => ({ passages: [recallPassage], retrievalMode: 'hybrid' }),
    loadMemory: async (input) => {
      memoryCalls.push(input)
      return {
        block:
          '[会话摘要]\n在准备考试。\n\n[长期记忆]\n- 偏好：先看结论\n\n以上记忆可能过时；与当轮原文冲突时，以原文为准。',
      }
    },
  })

  await ask(graph, '海马体怎么形成记忆？')

  assert.deepEqual(memoryCalls, [
    { sessionId: 'session-1', query: '海马体怎么形成记忆？', scope: 'book', bookId: 'book-1' },
  ])
  assert.doesNotMatch(prompts[0] ?? '', /会话摘要/)
  const last = gateway.calls[0]?.messages.at(-1)
  assert.equal(last?.role, 'user')
  // 记忆块在前、召回块在后，都与原问题一起进最后一条用户消息。
  const content = last?.content ?? ''
  assert.ok(content.indexOf('[会话摘要]') < content.indexOf('[S1]'))
  assert.match(content, /偏好：先看结论/)
  assert.match(content, /海马体怎么形成记忆？/)
})

test('问答图：寒暄不检索', async () => {
  let recallCalls = 0
  const { graph, commitCalls } = harness({
    script: [[{ text: '你好，我可以帮你理解这本书。' }]],
    recall: async () => {
      recallCalls += 1
      return { passages: [], retrievalMode: 'hybrid' }
    },
  })

  await ask(graph, '你好')
  assert.equal(recallCalls, 0)
  assert.equal(commitCalls[0]?.passages.length, 0)
})

test('问答图：编号不存在时不产生引用，提交标记 unsupported', async () => {
  const { graph, commitCalls } = harness({
    script: [[{ text: '海马体负责记忆巩固 [S9]。' }]],
    recall: async () => ({ passages: [recallPassage], retrievalMode: 'hybrid' }),
  })

  const events = await ask(graph, '记忆在哪里巩固？')
  assert.equal(
    events.some((event) => event.type === 'citation'),
    false,
  )
  assert.equal(commitCalls[0]?.citations?.verdict, 'unsupported')
  assert.deepEqual(commitCalls[0]?.citations?.invalidLabels, ['S9'])
  const finish = events.find((event) => event.type === 'run.finished')
  assert.deepEqual(finish?.citationAssessment, { sourceStatus: 'missing', support: 'unsupported' })
})

test('问答图：写工具需要审批，允许后执行', async () => {
  const executed: string[] = []
  const { graph } = harness({
    tools: [readTool(), writeTool(executed)],
    script: [
      [
        { text: '我记一下。' },
        { toolCall: { id: 'w1', name: 'remember', arguments: { text: 'x' } } },
      ],
      [{ text: '记好了。' }],
    ],
  })

  const approvals: string[] = []
  const events = await ask(graph, '记住这一段', {
    approval: async (request) => {
      approvals.push(request.name)
      return 'allowed-once' satisfies ApprovalOutcome
    },
  })

  assert.deepEqual(approvals, ['remember'])
  assert.deepEqual(executed, ['remember'])
  assert.ok(
    events.some((event) => event.type === 'tool.finished' && event.name === 'remember' && event.ok),
  )
  assert.equal(events.at(-1)?.type, 'run.finished')
})

test('问答图：拒绝后写工具不执行，模型收到拒绝并继续', async () => {
  const executed: string[] = []
  const { graph } = harness({
    tools: [readTool(), writeTool(executed)],
    script: [
      [
        { text: '我记一下。' },
        { toolCall: { id: 'w1', name: 'remember', arguments: { text: 'x' } } },
      ],
      [{ text: '好的，不写入。' }],
    ],
  })

  const events = await ask(graph, '记住这一段', {
    approval: async () => 'rejected' satisfies ApprovalOutcome,
  })

  assert.deepEqual(executed, [])
  assert.ok(
    events.some(
      (event) => event.type === 'tool.finished' && event.name === 'remember' && event.ok === false,
    ),
  )
})

test('问答图：预算拒绝映射为 run.finished(budget)', async () => {
  const saver = new MemorySaver()
  const graph = createChatGraph({
    ports: {
      recall: async () => ({ passages: [], retrievalMode: 'keyword' }),
      commit: async () => ({ sessionVersion: 0 }),
    },
    createAgent: () =>
      createAgentGraph(
        {
          stream: async function* () {
            throw new AgentBudgetError('daily_limit')
          },
          tools: [],
          signal: new AbortController().signal,
          runId: 'run:test',
        },
        { checkpointer: saver, stepBudget: 4 },
      ),
    checkpointer: saver,
  })
  const events = await ask(graph, '今天还能问吗？')
  const finished = events.at(-1)
  assert.equal(finished?.type, 'run.finished')
  assert.equal(finished?.type === 'run.finished' ? finished.reason : '', 'budget')
})

test('问答图：步数用尽映射为 run.finished(max_steps)', async () => {
  // stepBudget 为 4：前 4 次模型调用被允许，第 5 次进入 beforeModel 时抛错。
  const { graph } = harness({
    tools: [readTool()],
    script: [
      [{ toolCall: { id: 'r1', name: 'search', arguments: {} } }],
      [{ toolCall: { id: 'r2', name: 'search', arguments: {} } }],
      [{ toolCall: { id: 'r3', name: 'search', arguments: {} } }],
      [{ toolCall: { id: 'r4', name: 'search', arguments: {} } }],
    ],
  })
  const events = await ask(graph, '多轮检索')
  const finished = events.at(-1)
  assert.equal(finished?.type, 'run.finished')
  assert.equal(finished?.type === 'run.finished' ? finished.reason : '', 'max_steps')
})

test('问答图：苏格拉底模式读回轮次，提示带规则，提交写回下一轮', async () => {
  const { graph, commitCalls, prompts } = harness({
    script: [[{ text: '先想一步：短期记忆靠什么留下痕迹？' }]],
    loadModeState: async () => ({
      kind: 'socratic',
      round: 1,
      maxRounds: 3,
      hintLevel: 0,
      status: 'guiding',
    }),
  })

  await ask(graph, '记忆先进入哪里？', {}, { mode: 'socratic' })

  assert.match(prompts[0] ?? '', /当前第 2 轮/)
  assert.match(prompts[0] ?? '', /只提一个问题/)
  assert.deepEqual(commitCalls[0]?.modeState, {
    kind: 'socratic',
    round: 2,
    maxRounds: 3,
    hintLevel: 0,
    status: 'guiding',
  })
  assert.equal(commitCalls[0]?.round, 2)
})

test('问答图：直答模式不读模式状态，也不写回', async () => {
  let loaded = 0
  const { graph, commitCalls, prompts } = harness({
    script: [[{ text: '海马体负责巩固。' }]],
    loadModeState: async () => {
      loaded += 1
      return { kind: 'socratic', round: 2, maxRounds: 3, hintLevel: 0, status: 'guiding' }
    },
  })

  await ask(graph, '海马体做什么？')

  assert.equal(loaded, 0)
  assert.equal(commitCalls[0]?.modeState, undefined)
  assert.doesNotMatch(prompts[0] ?? '', /苏格拉底/)
})

test('问答图：苏格拉底里用户要直答，当轮退出引导且不改写轮次', async () => {
  const { graph, commitCalls, prompts } = harness({
    script: [[{ text: '直接说：海马体参与巩固。' }]],
    loadModeState: async () => ({
      kind: 'socratic',
      round: 1,
      maxRounds: 3,
      hintLevel: 0,
      status: 'guiding',
    }),
  })

  await ask(graph, '别问了，直接告诉我答案', {}, { mode: 'socratic' })

  assert.equal(commitCalls[0]?.mode, 'direct')
  assert.equal(commitCalls[0]?.modeState, undefined)
  assert.doesNotMatch(prompts[0] ?? '', /苏格拉底/)
})

test('问答图：费曼模式推进维度并写回', async () => {
  const { graph, commitCalls, prompts } = harness({
    script: [[{ text: '定义说清楚了。那它具体是怎么发生的？' }]],
    loadModeState: async () => ({ kind: 'feynman', dimension: 'definition', completed: [] }),
  })

  await ask(graph, '记忆巩固是把短期记忆转成长期记忆。', {}, { mode: 'feynman' })

  assert.match(prompts[0] ?? '', /「机制」/)
  assert.deepEqual(commitCalls[0]?.modeState, {
    kind: 'feynman',
    dimension: 'mechanism',
    completed: ['definition'],
  })
})

test('问答图：全库范围没有 bookId 也检索，引用带书名与章节来源', async () => {
  const recalls: Array<{ bookId?: string; scope: string }> = []
  const { graph, commitCalls } = harness({
    script: [[{ text: '两本书都强调刻意练习需要即时反馈 [S1]。' }]],
    recall: async (input) => {
      recalls.push({
        ...(input.bookId ? { bookId: input.bookId } : {}),
        scope: input.scope,
      })
      return {
        passages: [
          {
            id: 'wiki:book-2:concepts/deliberate-practice.md',
            text: '刻意练习需要即时反馈与逐步加难的重复训练。',
            path: 'concepts/deliberate-practice.md',
            bookId: 'book-2',
            chapterId: 'chapter-3',
            title: '《学会提问》刻意练习',
          },
        ],
        retrievalMode: 'wiki',
      }
    },
  })

  const events = await ask(
    graph,
    '两本书对刻意练习的定义差异',
    {},
    { scope: 'library', bookId: '' },
  )

  assert.deepEqual(recalls, [{ scope: 'library' }])
  const citation = events.find((event) => event.type === 'citation')
  assert.equal(citation?.type === 'citation' ? citation.bookId : '', 'book-2')
  assert.equal(citation?.type === 'citation' ? citation.chapterId : '', 'chapter-3')
  assert.equal(commitCalls[0]?.passages[0]?.bookId, 'book-2')
})

test('问答图：全库范围寒暄不检索', async () => {
  let recallCalls = 0
  const { graph } = harness({
    script: [[{ text: '你好，我可以按书回答。' }]],
    recall: async () => {
      recallCalls += 1
      return { passages: [], retrievalMode: 'wiki' }
    },
  })

  await ask(graph, '你好', {}, { scope: 'library', bookId: '' })
  assert.equal(recallCalls, 0)
})

test('问答图：新实例用同一 thread 恢复审批中断', async () => {
  const saver = new MemorySaver()
  const executed: string[] = []
  const script = [
    [
      { text: '我记一下。' },
      { toolCall: { id: 'w1', name: 'remember', arguments: { text: 'x' } } },
    ],
    [{ text: '记好了。' }],
  ] as Parameters<typeof createMockGateway>[0]

  const first = harness({ saver, script, tools: [writeTool(executed)] })
  const firstEvents = await ask(first.graph, '记住这一段', {
    threadId: 'thread:resume',
    // 界面没返回审批结果，视为关窗；中断检查点保留。
    approval: async () => 'cancelled' satisfies ApprovalOutcome,
  })
  assert.equal(firstEvents.at(-1)?.type, 'run.aborted')
  assert.deepEqual(executed, [])

  // 新进程只读检查点就能恢复同一张审批卡片，不必装配 agent。
  const pending = await pendingToolApprovals(first.graph, 'thread:resume')
  assert.deepEqual(
    pending.map((item) => ({ name: item.name, args: item.args })),
    [{ name: 'remember', args: { text: 'x' } }],
  )
  // 全新会话读不到检查点时应安静返回空，不抛错挡住面板。
  assert.deepEqual(await pendingToolApprovals(first.graph, 'thread:empty'), [])

  const second = harness({
    saver,
    script: [[{ text: '记好了。' }]],
    tools: [writeTool(executed)],
  })
  const secondEvents = await ask(second.graph, '', {
    threadId: 'thread:resume',
    resume: { decision: 'allowed-once' },
  })
  assert.deepEqual(executed, ['remember'])
  assert.equal(secondEvents.at(-1)?.type, 'run.finished')
})

test('问答图：框架回调采集 llm/tool span（persistRun 遍历 child_runs 树）', async () => {
  // 回归：BaseTracer 只对根 run 调 persistRun，llm/tool 子 span 嵌套在 child_runs，
  // 旧实现只映射根 run 导致 model_calls 恒为 0。这里走真实 graph.stream + callbacks。
  const events: TraceEvent[] = []
  const store: TraceStore = {
    async begin() {},
    async append(_runId, batch) {
      events.push(...batch)
    },
    async finish() {},
  }
  const collector = new GlossaRunCollector(store, 'run:test')
  const { graph } = harness({
    tools: [readTool()],
    script: [
      [{ text: '我查一下。' }, { toolCall: { id: 'r1', name: 'search', arguments: {} } }],
      [{ text: '查到了。' }],
    ],
  })

  await ask(graph, '检索一下', { callbacks: [collector] })
  await new Promise((resolve) => setTimeout(resolve, 20))

  const types = events.map((event) => event.eventType)
  assert.ok(types.includes('model.response'), '应采集 llm span')
  assert.ok(types.includes('tool.started'), '应采集 tool span')
  assert.ok(types.includes('tool.finished'))
  assert.ok(types.includes('run.finished'))
  const metrics = collector.metrics()
  assert.equal(metrics.modelCalls, 2)
  assert.equal(metrics.toolCalls, 1)
})
