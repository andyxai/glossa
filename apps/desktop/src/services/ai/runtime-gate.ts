import { translate } from '../../lib/i18n/catalog.ts'
/**
 * M0 运行时门控：在真实 WebView + SQLite 上验证 LangGraph 运行时。
 *
 * 只在开发构建里通过设置页入口触发，不进入正式 UI。
 * 分两段跑，第二段是新进程里的新 agent 实例，用来验证「杀进程后靠检查点恢复」：
 *   - 第一阶段：流式回答 → 写工具 interrupt，界面拿不到审批结果即视为关窗；
 *   - 第二阶段：重启后用同一 thread 的 resume 继续，写工具按允许/拒绝处理。
 *
 * 事件全部来自框架原生流（messages / tools / updates），不再有自定义 writer。
 */
import {
  createMockGateway,
  type ApprovalOutcome,
  type AssistantEvent,
  type ToolExecutor,
} from '@glossa/assistant'
import {
  SqliteCheckpointSaver,
  createAgentGraph,
  runAgent,
  type CheckpointStore,
} from '@glossa/assistant/graph'

export const GATE_THREAD = 'ai-runtime-gate'

export interface GateCheck {
  id: string
  label: string
  ok: boolean
  detail: () => string
  ms: number
}

export interface GateStageResult {
  threadId: string
  checks: GateCheck[]
  events: AssistantEvent[]
  pending: { toolCallId: string; name: string; summary: string } | null
}

const makeReadTool = (): ToolExecutor => ({
  name: 'search',
  description: 'gate read tool (fake data)',
  permission: 'read',
  execute: async () => ({ sources: [{ cfi: 'gate:1', text: '门控片段' }] }),
})

const makeWriteTool = (): ToolExecutor => ({
  name: 'remember',
  description: 'gate write tool (receipt only)',
  permission: 'write',
  execute: async (args) => ({ ok: true, echoed: args.text ?? null }),
})

const check = (
  id: string,
  label: string,
  ok: boolean,
  detail: () => string,
  ms: number,
): GateCheck => ({
  id,
  label,
  ok,
  detail,
  ms,
})

export async function runGateStageOne(store: CheckpointStore): Promise<GateStageResult> {
  // 先清掉上一轮门控留下的检查点，保证第一阶段从干净态开始。
  await store.deleteThread(GATE_THREAD)

  const started = performance.now()
  const checks: GateCheck[] = []
  const gateway = createMockGateway([
    [
      { text: '我先记下来。' },
      {
        toolCall: {
          id: 'gate-w1',
          name: 'remember',
          arguments: { text: '门控内容' },
        },
      },
    ],
  ])
  const agent = createAgentGraph(
    {
      stream: (request) => gateway.stream(request),
      tools: [makeReadTool(), makeWriteTool()],
      signal: new AbortController().signal,
      runId: 'gate:stage1',
      systemPrompt: '门控：只调用工具，不额外发挥。',
    },
    { checkpointer: new SqliteCheckpointSaver(store), stepBudget: 4 },
  )

  const events: AssistantEvent[] = []
  let pending: GateStageResult['pending'] = null
  for await (const event of runAgent(
    agent,
    { messages: [{ role: 'user', content: '记下来：门控内容' }] },
    {
      threadId: GATE_THREAD,
      runId: 'gate:stage1',
      stepBudget: 4,
      // 模拟审批界面未返回：停在 interrupt，检查点保留。
      approval: async () => 'cancelled',
    },
  )) {
    events.push(event)
    if (event.type === 'confirmation.required') {
      pending = {
        toolCallId: event.toolCallId,
        name: event.name,
        summary: '',
      }
    }
  }

  checks.push(
    check(
      'graph.load',
      'LangGraph agent 在 WebView 里完成加载与执行',
      events.length > 0,
      () => translate('原生事件 {count} 条', { count: events.length }),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'stream.native',
      '框架原生流可送达 token',
      events.some((event) => event.type === 'text.delta'),
      () => translate('收到 text.delta'),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'tool.interrupt',
      '写工具停在 humanInTheLoop 中断',
      pending !== null,
      () =>
        pending
          ? translate('待确认：{name}', { name: pending.name })
          : translate('未产生 interrupt'),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'tool.not_run',
      '中断期间写工具没有执行',
      !events.some((event) => event.type === 'tool.finished' && event.name === 'remember'),
      () => translate('没有 remember 执行事件'),
      performance.now() - started,
    ),
  )
  const checkpoint = await store.latest(GATE_THREAD, '')
  checks.push(
    check(
      'checkpoint.write',
      '检查点经 SQLite 落盘',
      checkpoint !== null,
      () =>
        checkpoint
          ? `checkpoint=…${checkpoint.checkpointId.slice(-8)} bytes=${checkpoint.bytes}`
          : translate('未读到检查点'),
      performance.now() - started,
    ),
  )

  return { threadId: GATE_THREAD, checks, events, pending }
}

export async function runGateStageTwo(
  store: CheckpointStore,
  threadId: string,
  outcome: ApprovalOutcome,
): Promise<GateStageResult> {
  const started = performance.now()
  const checks: GateCheck[] = []
  // 新 agent 实例 + 新 gateway：进程重启后不会带着上一段的内存状态。
  const gateway = createMockGateway([[{ text: '已记录。' }]])
  const agent = createAgentGraph(
    {
      stream: (request) => gateway.stream(request),
      tools: [makeReadTool(), makeWriteTool()],
      signal: new AbortController().signal,
      runId: 'gate:stage2',
      systemPrompt: '门控：只调用工具，不额外发挥。',
    },
    { checkpointer: new SqliteCheckpointSaver(store), stepBudget: 4 },
  )

  const before = await store.latest(threadId, '')
  const events: AssistantEvent[] = []
  for await (const event of runAgent(
    agent,
    { messages: [] },
    {
      threadId,
      runId: 'gate:stage2',
      stepBudget: 4,
      resume: {
        decision: outcome === 'allowed-once' ? 'allowed-once' : 'rejected',
      },
    },
  )) {
    events.push(event)
  }
  const after = await store.latest(threadId, '')

  const toolFinished = events.find(
    (event): event is Extract<AssistantEvent, { type: 'tool.finished' }> =>
      event.type === 'tool.finished' && event.name === 'remember',
  )
  const finished = events.find(
    (event): event is Extract<AssistantEvent, { type: 'run.finished' }> =>
      event.type === 'run.finished',
  )

  checks.push(
    check(
      'checkpoint.restore',
      '新实例从 SQLite 读回中断检查点',
      before !== null,
      () =>
        before ? `checkpoint=…${before.checkpointId.slice(-8)}` : translate('没有可恢复检查点'),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'resume.command',
      'Command({ resume }) 让中断继续',
      finished !== undefined,
      () => (finished ? `run.finished=${finished.reason}` : translate('没有结束事件')),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'write.executed',
      outcome === 'allowed-once' ? '允许后写工具执行' : '拒绝后写工具未执行',
      outcome === 'allowed-once' ? toolFinished?.ok === true : toolFinished?.ok === false,
      () =>
        toolFinished
          ? `tool.finished ok=${String(toolFinished.ok)}`
          : translate('无写工具执行事件'),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'checkpoint.advance',
      '恢复后产生新的检查点',
      after !== null && after.checkpointId !== before?.checkpointId,
      () => (after ? `checkpoint=…${after.checkpointId.slice(-8)}` : translate('恢复后没有检查点')),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'run.finished',
      '本次运行以 completed 结束',
      finished?.reason === 'completed',
      () => `reason=${String(finished?.reason)}`,
      performance.now() - started,
    ),
  )

  return { threadId, checks, events, pending: null }
}

/** 纯内存自检：不依赖 SQLite，用于浏览器预览里判断 agent 本身是否正常。 */
export async function runGateSelfTest(): Promise<GateCheck[]> {
  const started = performance.now()
  const checks: GateCheck[] = []
  const gateway = createMockGateway([
    [{ text: '查一下。' }, { toolCall: { id: 'gate-r1', name: 'search', arguments: {} } }],
    [{ text: '查完了。' }],
  ])
  const agent = createAgentGraph({
    stream: (request) => gateway.stream(request),
    tools: [makeReadTool()],
    signal: new AbortController().signal,
    runId: 'gate:self',
  })
  const events: AssistantEvent[] = []
  for await (const event of runAgent(
    agent,
    { messages: [{ role: 'user', content: '解释这段' }] },
    { threadId: 'gate:self', runId: 'gate:self', stepBudget: 4 },
  )) {
    events.push(event)
  }
  const finished = events.find(
    (event): event is Extract<AssistantEvent, { type: 'run.finished' }> =>
      event.type === 'run.finished',
  )
  checks.push(
    check(
      'self.loop',
      '读工具循环：model → tools → model',
      gateway.calls.length === 2 && finished?.reason === 'completed',
      () =>
        translate('model 调用 {count} 次，reason={reason}', {
          count: gateway.calls.length,
          reason: String(finished?.reason),
        }),
      performance.now() - started,
    ),
  )
  checks.push(
    check(
      'self.events',
      '工具与文本事件齐全',
      events.some((event) => event.type === 'tool.started') &&
        events.some((event) => event.type === 'text.delta'),
      () => translate('{count} 条事件', { count: events.length }),
      performance.now() - started,
    ),
  )
  return checks
}
