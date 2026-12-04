/**
 * 写工具审批的两种运行环境：
 * - Node：langgraph 入口注册了真正的 AsyncLocalStorage；
 * - WebView：浏览器构建只有 mock，`interrupt()` 靠 `withInterruptConfig` 补上下文。
 * 两条路径的中断值、恢复语义和工具执行结果必须一致。
 *
 * 第一段用「审批结果未返回」模拟关窗：进程结束时检查点保留中断；
 * 第二段用同一 thread 的 resume 续跑，验证允许/拒绝两条分支。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createMockGateway } from '../../gateway.ts'
import type { AssistantEvent, ToolExecutor } from '../../events.ts'
import { createMemoryCheckpointStore } from '../../checkpoint/store.ts'
import { SqliteCheckpointSaver } from '../../checkpoint/sqlite-saver.ts'
import { createAgentGraph } from './graph.ts'
import { runAgent } from './run.ts'

const alsSymbol = Symbol.for('ls:tracing_async_local_storage')

/** WebView 里 langgraph 走浏览器构建，从不注册真正的 ALS。 */
const useBrowserMockAls = () => {
  delete (globalThis as Record<symbol, unknown>)[alsSymbol]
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

const script = [
  [
    { text: '我先记下来。' },
    { toolCall: { id: 'w1', name: 'remember', arguments: { text: '门控内容' } } },
  ],
  [{ text: '已记录。' }],
]

const makeAgentWith = (tool: ToolExecutor) => {
  const gateway = createMockGateway(script)
  const agent = createAgentGraph(
    {
      stream: (request) => gateway.stream(request),
      tools: [tool],
      signal: new AbortController().signal,
      runId: 'approval-test',
      systemPrompt: 'test',
    },
    { checkpointer: new SqliteCheckpointSaver(createMemoryCheckpointStore()), stepBudget: 4 },
  )
  return { agent, gateway }
}

const makeAgent = (executed: string[]) => makeAgentWith(writeTool(executed)).agent

const collect = async (events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> => {
  const out: AssistantEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

const pause = async (
  agent: ReturnType<typeof createAgentGraph>,
  threadId: string,
  executed: string[],
) => {
  const events = await collect(
    runAgent(
      agent,
      { messages: [{ role: 'user', content: '记下来：门控内容' }] },
      {
        threadId,
        runId: 'approval-test',
        stepBudget: 4,
        // 审批界面没返回结果就关窗：停在 interrupt，检查点保留。
        approval: async () => 'cancelled',
      },
    ),
  )
  const confirmation = events.find((event) => event.type === 'confirmation.required')
  assert.ok(confirmation, `缺少确认事件：${JSON.stringify(events)}`)
  assert.equal(confirmation.name, 'remember')
  assert.equal(executed.length, 0, '中断期间写工具不能执行')
  assert.equal(
    events.some((event) => event.type === 'run.failed'),
    false,
  )
  assert.equal(events.at(-1)?.type, 'run.aborted')
}

const resume = async (
  agent: ReturnType<typeof createAgentGraph>,
  threadId: string,
  decision: 'allowed-once' | 'rejected',
) =>
  collect(
    runAgent(
      agent,
      { messages: [] },
      { threadId, runId: 'approval-test', stepBudget: 4, resume: { decision } },
    ),
  )

for (const mode of ['node', 'browser-mock'] as const) {
  test(`写工具审批：中断 → 允许（${mode}）`, async () => {
    if (mode === 'browser-mock') useBrowserMockAls()
    const executed: string[] = []
    const agent = makeAgent(executed)
    const threadId = `allow-${mode}`

    await pause(agent, threadId, executed)
    const events = await resume(agent, threadId, 'allowed-once')

    assert.deepEqual(executed, ['remember'])
    assert.equal(
      events.some((event) => event.type === 'run.failed'),
      false,
    )
    assert.equal(events.at(-1)?.type, 'run.finished')
  })

  test(`写工具审批：中断 → 拒绝（${mode}）`, async () => {
    if (mode === 'browser-mock') useBrowserMockAls()
    const executed: string[] = []
    const agent = makeAgent(executed)
    const threadId = `reject-${mode}`

    await pause(agent, threadId, executed)
    const events = await resume(agent, threadId, 'rejected')

    assert.deepEqual(executed, [])
    const rejected = events.find(
      (event) => event.type === 'tool.finished' && event.name === 'remember',
    )
    assert.ok(rejected && rejected.type === 'tool.finished' && rejected.ok === false)
    assert.equal(events.at(-1)?.type, 'run.finished')
  })

  test(`写工具执行报错：错误回填给模型，本轮继续（${mode}）`, async () => {
    if (mode === 'browser-mock') useBrowserMockAls()
    let executions = 0
    const failing: ToolExecutor = {
      name: 'remember',
      description: '记住内容',
      permission: 'write',
      execute: async () => {
        executions += 1
        throw new Error('项目不存在')
      },
    }
    const { agent, gateway } = makeAgentWith(failing)

    const events = await collect(
      runAgent(
        agent,
        { messages: [{ role: 'user', content: '记下来：门控内容' }] },
        {
          threadId: `recover-${mode}`,
          runId: 'approval-test',
          stepBudget: 4,
          approval: async () => 'allowed-once',
        },
      ),
    )

    assert.equal(executions, 1)
    const failedCall = events.find(
      (event) => event.type === 'tool.finished' && event.name === 'remember',
    )
    assert.ok(failedCall && failedCall.type === 'tool.finished')
    assert.equal(failedCall.ok, false)
    assert.equal(failedCall.error, '项目不存在')
    // 错误作为工具消息回填后，模型还要被再调一次来自我修正。
    assert.equal(gateway.calls.length, 2)
    assert.equal(
      events.some((event) => event.type === 'run.failed'),
      false,
    )
    assert.equal(
      events.some((event) => event.type === 'text.delta' && event.text === '已记录。'),
      true,
    )
    assert.equal(events.at(-1)?.type, 'run.finished')
  })
}
