import test from 'node:test'
import assert from 'node:assert/strict'
import { MemorySaver } from '@langchain/langgraph'
import { createMockGateway } from '../../gateway.ts'
import type { ApprovalOutcome, AssistantEvent, ToolExecutor } from '../../events.ts'
import { AgentBudgetError, createAgentGraph, type AgentGraphOptions } from './graph.ts'
import { runAgent } from './run.ts'

const readTool = (executed: string[]): ToolExecutor => ({
  name: 'search',
  description: '检索片段',
  permission: 'read',
  execute: async () => {
    executed.push('search')
    return { sources: [{ cfi: 'cfi:1' }] }
  },
})

const writeTool = (executed: string[]): ToolExecutor => ({
  name: 'remember',
  description: '记住内容',
  permission: 'write',
  execute: async () => {
    executed.push('remember')
    return { ok: true }
  },
})

const build = (
  gateway: ReturnType<typeof createMockGateway>,
  tools: ToolExecutor[],
  options: AgentGraphOptions = { checkpointer: new MemorySaver() },
) =>
  createAgentGraph(
    {
      stream: (request) => gateway.stream(request),
      tools,
      signal: new AbortController().signal,
      runId: 'run:test',
    },
    options,
  )

const collect = async (events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> => {
  const out: AssistantEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

const ask = (
  agent: ReturnType<typeof build>,
  threadId: string,
  text: string,
  approval?: () => Promise<ApprovalOutcome>,
  stepBudget = 4,
) =>
  collect(
    runAgent(
      agent,
      { messages: [{ role: 'user', content: text }] },
      {
        threadId,
        runId: 'run:test',
        stepBudget,
        ...(approval ? { approval } : {}),
      },
    ),
  )

test('读工具：model → tools → model 结束', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [
      { text: '我先查一下。' },
      { toolCall: { id: 'c1', name: 'search', arguments: { query: 'x' } } },
    ],
    [{ text: '答案在这里。' }],
  ])
  const events = await ask(build(gateway, [readTool(executed)]), 't-read', '解释这段')

  assert.deepEqual(executed, ['search'])
  assert.equal(gateway.calls.length, 2)
  assert.equal(gateway.calls[0]?.tools.length, 1)
  assert.ok(events.some((event) => event.type === 'run.finished' && event.reason === 'completed'))
})

test('框架原生流事件：text.delta 与工具生命周期都能收到', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [{ text: '查一下。' }, { toolCall: { id: 'c1', name: 'search', arguments: {} } }],
    [{ text: '好了。' }],
  ])
  const events = await ask(build(gateway, [readTool(executed)]), 't-events', '解释')

  assert.ok(events.some((event) => event.type === 'text.delta'))
  assert.ok(events.some((event) => event.type === 'tool.started' && event.name === 'search'))
  assert.ok(
    events.some(
      (event) => event.type === 'tool.finished' && event.name === 'search' && event.ok === true,
    ),
  )
})

test('写工具：审批允许后执行，再继续回答', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [
      { text: '我先记下来。' },
      { toolCall: { id: 'w1', name: 'remember', arguments: { text: '重点' } } },
    ],
    [{ text: '已记录。' }],
  ])
  const events = await ask(
    build(gateway, [readTool(executed), writeTool(executed)]),
    't-write',
    '记下来：重点',
    async () => 'allowed-once',
  )

  assert.deepEqual(executed, ['remember'])
  assert.ok(events.some((event) => event.type === 'confirmation.required'))
  assert.ok(
    events.some(
      (event) => event.type === 'tool.finished' && event.name === 'remember' && event.ok === true,
    ),
  )
  assert.ok(events.some((event) => event.type === 'run.finished' && event.reason === 'completed'))
})

test('写工具：拒绝后不执行，模型收到拒绝并继续', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [{ toolCall: { id: 'w2', name: 'remember', arguments: { text: '不该写' } } }],
    [{ text: '好的，不写。' }],
  ])
  const events = await ask(
    build(gateway, [writeTool(executed)]),
    't-reject',
    '记下来：不该写',
    async () => 'rejected',
  )

  assert.deepEqual(executed, [])
  assert.equal(gateway.calls.length, 2)
  assert.ok(
    events.some(
      (event) => event.type === 'tool.finished' && event.name === 'remember' && event.ok === false,
    ),
  )
  assert.ok(events.some((event) => event.type === 'run.finished' && event.reason === 'completed'))
})

test('跨进程恢复：审批中断后用 resume 续跑', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [
      { text: '我先记下来。' },
      { toolCall: { id: 'w3', name: 'remember', arguments: { text: '重点' } } },
    ],
    [{ text: '已记录。' }],
  ])
  const checkpointer = new MemorySaver()
  const agent = build(gateway, [writeTool(executed)], { checkpointer })

  // 第一阶段：审批界面没有返回 → cancelled，检查点留在中断处。
  const first = await ask(agent, 't-resume', '记下来：重点', async () => 'cancelled')
  assert.deepEqual(executed, [])
  assert.ok(first.some((event) => event.type === 'run.aborted'))

  // 第二阶段：这里换一次调用，直接用 resume 从同一 thread 继续。
  const second = await collect(
    runAgent(
      agent,
      { messages: [] },
      {
        threadId: 't-resume',
        runId: 'run:test',
        resume: { decision: 'allowed-once' },
      },
    ),
  )
  assert.deepEqual(executed, ['remember'])
  assert.ok(second.some((event) => event.type === 'run.finished' && event.reason === 'completed'))
})

test('跨进程拒绝：恢复后补发未执行的工具事件', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [
      { text: '我先记下来。' },
      { toolCall: { id: 'w4', name: 'remember', arguments: { text: '重点' } } },
    ],
    [{ text: '好的，不写。' }],
  ])
  const checkpointer = new MemorySaver()
  const agent = build(gateway, [writeTool(executed)], { checkpointer })

  await ask(agent, 't-resume-reject', '记下来：重点', async () => 'cancelled')
  const second = await collect(
    runAgent(
      agent,
      { messages: [] },
      {
        threadId: 't-resume-reject',
        runId: 'run:test',
        resume: { decision: 'rejected' },
      },
    ),
  )

  assert.deepEqual(executed, [])
  assert.ok(
    second.some(
      (event) => event.type === 'tool.finished' && event.name === 'remember' && event.ok === false,
    ),
  )
  assert.ok(second.some((event) => event.type === 'run.finished' && event.reason === 'completed'))
})

test('预算拒绝：模型流抛出后映射成 run.finished(budget)', async () => {
  let called = false
  const agent = createAgentGraph({
    stream: () => {
      called = true
      throw new AgentBudgetError('daily_limit')
    },
    tools: [],
    signal: new AbortController().signal,
    runId: 'run:test',
  })

  const events = await ask(agent, 't-budget-gate', '问')
  assert.equal(called, true)
  assert.ok(events.some((event) => event.type === 'run.finished' && event.reason === 'budget'))
  assert.ok(!events.some((event) => event.type === 'run.failed'))
})

test('步数上限：达到预算后不再调模型', async () => {
  const executed: string[] = []
  const gateway = createMockGateway([
    [{ toolCall: { id: 'c1', name: 'search', arguments: {} } }],
    [{ toolCall: { id: 'c2', name: 'search', arguments: {} } }],
    [{ text: '不会再调用' }],
  ])
  const events = await ask(
    build(gateway, [readTool(executed)], {
      checkpointer: new MemorySaver(),
      stepBudget: 2,
    }),
    't-budget',
    '查',
    undefined,
    2,
  )

  assert.equal(gateway.calls.length, 2)
  assert.deepEqual(executed, ['search', 'search'])
  assert.ok(events.some((event) => event.type === 'run.finished' && event.reason === 'max_steps'))
})
