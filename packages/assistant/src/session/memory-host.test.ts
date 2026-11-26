import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage, Gateway, GatewayChunk } from '../events.ts'
import { hashSource } from './memory.ts'
import {
  createMemoryHost,
  type MemoryHostMemory,
  type MemoryHostMessage,
  type MemoryHostPorts,
  type MemoryUpsert,
} from './memory-host.ts'

const NOW = 1_800_000_000_000
const IDLE = 11 * 60 * 1000

const message = (
  id: string,
  role: string,
  content: string,
  createdAt: number,
): MemoryHostMessage => ({
  id,
  role,
  contentJson: JSON.stringify({ role, content }),
  createdAt,
})

const memory = (
  id: string,
  content: string,
  overrides: Partial<MemoryHostMemory> = {},
): MemoryHostMemory => ({
  id,
  scope: 'book',
  bookId: 'book-1',
  kind: 'preference',
  content,
  status: 'active',
  createdAt: NOW - 86_400_000,
  lastUsedAt: null,
  useCount: 0,
  ...overrides,
})

const fakePorts = (initial: {
  messages?: MemoryHostMessage[]
  episode?: {
    coveredUntil: string
    summary: string
    coveredCount: number
    sourceHash: string
  } | null
  memories?: MemoryHostMemory[]
  memoriesByScope?: Partial<Record<'book' | 'library', MemoryHostMemory[]>>
  deleted?: Array<{ content: string; kind: 'fact' | 'preference' }>
}) => {
  const calls = {
    listMessages: 0,
    upsertEpisode: [] as unknown[],
    upsertMemory: [] as MemoryUpsert[],
    touched: [] as string[],
    archived: [] as Array<{ before: number; maxUse: number }>,
  }
  const ports: MemoryHostPorts = {
    async listMessages() {
      calls.listMessages += 1
      return initial.messages ?? []
    },
    async getEpisode() {
      return initial.episode ?? null
    },
    async upsertEpisode(input) {
      calls.upsertEpisode.push(input)
    },
    async listMemories(scope) {
      return initial.memoriesByScope?.[scope] ?? initial.memories ?? []
    },
    async upsertMemory(input) {
      calls.upsertMemory.push(input)
    },
    async touchMemories(ids) {
      calls.touched.push(...ids)
    },
    async archiveMemories(before, maxUse) {
      calls.archived.push({ before, maxUse })
    },
    async listDeletedMemories() {
      return initial.deleted ?? []
    },
  }
  return { ports, calls }
}

const scriptedGateway = (responses: string[]) => {
  const prompts: ChatMessage[][] = []
  let index = 0
  const gateway: Gateway = {
    async *stream(request): AsyncGenerator<GatewayChunk> {
      prompts.push(request.messages)
      const text = responses[Math.min(index, responses.length - 1)] ?? ''
      index += 1
      if (text === '__throw__') throw new Error('boom')
      yield { type: 'text', text }
      yield { type: 'done' }
    },
  }
  return { gateway, prompts }
}

const history = (count: number): MemoryHostMessage[] =>
  Array.from({ length: count }, (_, index) =>
    message(
      `m${index}`,
      index % 2 === 0 ? 'user' : 'assistant',
      index % 2 === 0 ? `用户第 ${index} 条消息内容` : `助手第 ${index} 条回答内容`,
      NOW - IDLE - (count - index) * 1000,
    ),
  )

test('load：拼摘要与长期记忆，注入后刷新使用记录', async () => {
  const { ports, calls } = fakePorts({
    episode: {
      coveredUntil: 'm3',
      summary: '在准备考试。',
      coveredCount: 4,
      sourceHash: 'h',
    },
    memories: [memory('mem:1', '偏好先看结论'), memory('mem:2', '目标是通过考试')],
  })
  const host = createMemoryHost({ ports, now: () => NOW })

  const result = await host.load({ sessionId: 's1', scope: 'book', bookId: 'book-1' })

  assert.match(result.block, /\[会话摘要\]/)
  assert.match(result.block, /偏好：偏好先看结论/)
  assert.deepEqual(calls.touched.sort(), ['mem:1', 'mem:2'])
  assert.deepEqual(result.memoryIds.sort(), ['mem:1', 'mem:2'])
})

test('load：本书会话合并 book 与 library，同正文只注入一条', async () => {
  const { ports, calls } = fakePorts({
    memoriesByScope: {
      book: [
        memory('mem:book', '本书结论是海马体参与巩固', { kind: 'fact' }),
        memory('mem:dup-book', '偏好先看结论'),
      ],
      library: [
        memory('mem:lib', '偏好先看结论', {
          scope: 'library',
          bookId: null,
          lastUsedAt: NOW - 1000,
        }),
        memory('mem:goal', '目标是通过资格考试', { scope: 'library', bookId: null }),
      ],
    },
  })
  const host = createMemoryHost({ ports, now: () => NOW })

  const result = await host.load({ sessionId: 's1', scope: 'book', bookId: 'book-1' })

  // 重复正文保留最近使用的一条（library 的那条）。
  assert.deepEqual(result.memoryIds.sort(), ['mem:book', 'mem:goal', 'mem:lib'])
  assert.deepEqual(calls.touched.sort(), ['mem:book', 'mem:goal', 'mem:lib'])
  assert.match(result.block, /本书结论是海马体参与巩固/)
  assert.match(result.block, /目标是通过资格考试/)
})

test('load：库范围会话不读 book scope', async () => {
  const { ports } = fakePorts({
    memoriesByScope: {
      book: [memory('mem:book', '本书结论是海马体参与巩固', { kind: 'fact' })],
      library: [memory('mem:lib', '目标是通过资格考试', { scope: 'library', bookId: null })],
    },
  })
  const host = createMemoryHost({ ports, now: () => NOW })
  const result = await host.load({ sessionId: 's1', scope: 'library' })
  assert.deepEqual(result.memoryIds, ['mem:lib'])
})

test('load：端口失败时安静返回空块', async () => {
  const ports = fakePorts({}).ports
  ports.getEpisode = async () => {
    throw new Error('db down')
  }
  const host = createMemoryHost({ ports, now: () => NOW })
  assert.deepEqual(await host.load({ sessionId: 's1', scope: 'book' }), {
    block: '',
    memoryIds: [],
  })
})

test('schedule：不满足空闲条件时不算摘要', async () => {
  const messages = history(6).map((item) => ({ ...item, createdAt: NOW - 1000 }))
  const { ports, calls } = fakePorts({ messages })
  const { gateway, prompts } = scriptedGateway(['[]', '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(calls.listMessages, 1)
  assert.equal(prompts.length, 0)
  assert.equal(calls.upsertEpisode.length, 0)
})

test('schedule：摘要哈希一致时跳过模型调用', async () => {
  const messages = history(6)
  const sourceHash = await hashSource(
    messages.map((item) => ({
      id: item.id,
      role: item.role,
      content: (JSON.parse(item.contentJson) as { content: string }).content,
    })),
  )
  const { ports, calls } = fakePorts({
    messages,
    episode: { coveredUntil: 'm5', summary: '旧摘要', coveredCount: 6, sourceHash },
  })
  const { gateway, prompts } = scriptedGateway(['[]', '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(prompts.length, 0)
  assert.equal(calls.upsertEpisode.length, 0)
})

test('schedule：同一会话单飞，重复调度不重复读取', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  const { gateway } = scriptedGateway(['[]', '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })
  const input = {
    sessionId: 's1',
    scope: 'book' as const,
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  }

  host.schedule(input)
  host.schedule(input)
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(calls.listMessages, 1)
})

test('consolidateNow：未满足门槛返回 false 且不写', async () => {
  const messages = history(6).map((item) => ({ ...item, createdAt: NOW - 1000 }))
  const { ports, calls } = fakePorts({ messages })
  const { gateway, prompts } = scriptedGateway(['[]', '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  const written = await host.consolidateNow({
    sessionId: 's1',
    scope: 'book',
    gateway,
    checkBudget: () => true,
  })
  assert.equal(written, false)
  assert.equal(prompts.length, 0)
  assert.equal(calls.upsertEpisode.length, 0)
  assert.equal(calls.upsertMemory.length, 0)
})

test('consolidateNow：满足门槛写一次，第二次因摘要哈希一致跳过', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  let episode: Awaited<ReturnType<MemoryHostPorts['getEpisode']>> = null
  ports.getEpisode = async () => episode
  ports.upsertEpisode = async (input) => {
    calls.upsertEpisode.push(input)
    episode = input
  }
  const { gateway } = scriptedGateway(['[]', '用户在准备考试。'])
  const host = createMemoryHost({ ports, now: () => NOW })
  const input = {
    sessionId: 's1',
    scope: 'book' as const,
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  }

  assert.equal(await host.consolidateNow(input), true)
  assert.equal(calls.upsertEpisode.length, 1)

  assert.equal(await host.consolidateNow(input), false)
  assert.equal(calls.upsertEpisode.length, 1)
})

test('schedule：onSettled 报告是否实际写入', async () => {
  const written: boolean[] = []
  const { ports } = fakePorts({ messages: history(6) })
  const { gateway } = scriptedGateway(['[]', '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })
  host.schedule({
    sessionId: 's1',
    scope: 'book',
    gateway,
    checkBudget: () => true,
    onSettled: (value) => written.push(value),
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(written, [true])
})

test('schedule：抽取事实 + 摘要落库，预算拒绝时不调模型', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  const facts = JSON.stringify([
    {
      kind: 'preference',
      content: '我偏好先看结论再看细节',
      sourceMessageId: 'm4',
      confidence: 0.9,
    },
  ])
  const { gateway, prompts } = scriptedGateway([facts, '用户在准备考试，偏好先看结论。'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(prompts.length, 2)
  assert.equal(calls.upsertMemory.length, 1)
  assert.equal(calls.upsertMemory[0]?.content, '我偏好先看结论再看细节')
  // 偏好跨书生效：统一写 library，不挂到当前书。
  assert.equal(calls.upsertMemory[0]?.scope, 'library')
  assert.equal(calls.upsertMemory[0]?.bookId, null)
  assert.equal(calls.upsertEpisode.length, 1)
  assert.equal(
    (calls.upsertEpisode[0] as { summary: string }).summary,
    '用户在准备考试，偏好先看结论。',
  )

  const denied: unknown[] = []
  const budgetHost = createMemoryHost({
    ports: fakePorts({ messages: history(6) }).ports,
    now: () => NOW,
  })
  budgetHost.schedule({
    sessionId: 's2',
    scope: 'book',
    gateway,
    checkBudget: () => {
      denied.push(1)
      return false
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(denied.length > 0)
})

test('schedule：偏好写 library，本书事实写 book', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  const facts = JSON.stringify([
    {
      kind: 'preference',
      content: '我喜欢先看结论再看论证',
      sourceMessageId: 'm4',
      confidence: 0.9,
    },
    { kind: 'fact', content: '本书第三章讲工作记忆', sourceMessageId: 'm2', confidence: 0.8 },
  ])
  const { gateway } = scriptedGateway([facts, '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  const byContent = new Map(calls.upsertMemory.map((item) => [item.content, item]))
  assert.equal(byContent.get('我喜欢先看结论再看论证')?.scope, 'library')
  assert.equal(byContent.get('我喜欢先看结论再看论证')?.bookId, null)
  assert.equal(byContent.get('本书第三章讲工作记忆')?.scope, 'book')
  assert.equal(byContent.get('本书第三章讲工作记忆')?.bookId, 'book-1')
})

test('schedule：已删除的记忆不会被重新抽取写回，摘要也避开', async () => {
  const { ports, calls } = fakePorts({
    messages: history(6),
    deleted: [{ content: '我偏好先看结论再看细节', kind: 'preference' }],
  })
  const facts = JSON.stringify([
    {
      kind: 'preference',
      content: '我偏好先看结论再看细节',
      sourceMessageId: 'm4',
      confidence: 0.9,
    },
  ])
  const { gateway, prompts } = scriptedGateway([facts, '用户在准备考试。'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    bookId: 'book-1',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(calls.upsertMemory.length, 0)
  const summaryPrompt = prompts[1]?.map((message) => message.content).join('\n') ?? ''
  assert.match(summaryPrompt, /用户已删除以下记忆/)
})

test('saveEpisode：按覆盖点落库，找不到或已有更长覆盖时跳过', async () => {
  const messages = history(6)
  const first = await hashSource(
    messages.slice(0, 4).map((item) => ({
      id: item.id,
      role: item.role,
      content: (JSON.parse(item.contentJson) as { content: string }).content,
    })),
  )
  const { ports, calls } = fakePorts({ messages })
  const host = createMemoryHost({ ports, now: () => NOW })

  await host.saveEpisode({ sessionId: 's1', summary: ' 摘要  正文 ', coveredUntil: 'm3' })
  assert.equal(calls.upsertEpisode.length, 1)
  const saved = calls.upsertEpisode[0] as {
    sessionId: string
    coveredUntil: string
    coveredCount: number
    sourceHash: string
    summary: string
  }
  assert.equal(saved.coveredUntil, 'm3')
  assert.equal(saved.coveredCount, 4)
  assert.equal(saved.summary, '摘要 正文')
  assert.equal(saved.sourceHash, first)

  // 覆盖点不在已持久化消息里（或消息尚未写入）时直接返回。
  const missing = fakePorts({ messages })
  const missingHost = createMemoryHost({ ports: missing.ports, now: () => NOW })
  await missingHost.saveEpisode({ sessionId: 's1', summary: '摘要', coveredUntil: 'nope' })
  assert.equal(missing.calls.upsertEpisode.length, 0)

  // 已有摘要覆盖更多消息时不回退。
  const longer = fakePorts({
    messages,
    episode: { coveredUntil: 'm5', summary: '更长的摘要', coveredCount: 6, sourceHash: 'h' },
  })
  const longerHost = createMemoryHost({ ports: longer.ports, now: () => NOW })
  await longerHost.saveEpisode({ sessionId: 's1', summary: '摘要', coveredUntil: 'm3' })
  assert.equal(longer.calls.upsertEpisode.length, 0)
})

test('suppressed：汇总已删除的本书事实与全库偏好', async () => {
  const { ports } = fakePorts({
    deleted: [
      { content: '我偏好先看结论', kind: 'preference' },
      { content: '本书结论是海马体参与巩固', kind: 'fact' },
    ],
  })
  const host = createMemoryHost({ ports, now: () => NOW })
  assert.deepEqual((await host.suppressed({ scope: 'book', bookId: 'book-1' })).sort(), [
    '我偏好先看结论',
    '本书结论是海马体参与巩固',
  ])
})

test('schedule：只接受用户消息作为记忆来源', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  const facts = JSON.stringify([
    { kind: 'fact', content: '海马体负责记忆巩固这句话', sourceMessageId: 'm5', confidence: 0.9 },
  ])
  const { gateway } = scriptedGateway([facts, '摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  // m5 是助手回答：即使模型主动引用也要丢弃，避免「书/助手说什么」变成长期记忆。
  assert.equal(calls.upsertMemory.length, 0)
})

test('schedule：从上次覆盖点增量摘要，并带上旧摘要', async () => {
  const messages = history(9)
  const { ports, calls } = fakePorts({
    messages,
    episode: {
      coveredUntil: 'm2',
      summary: '更早的旧摘要',
      coveredCount: 3,
      sourceHash: 'old',
    },
  })
  const { gateway, prompts } = scriptedGateway(['[]', '合并后的摘要'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  const summaryPrompt = prompts[1]?.map((message) => message.content).join('\n') ?? ''
  assert.match(summaryPrompt, /<prior_summary>/)
  assert.match(summaryPrompt, /更早的旧摘要/)
  // m0/m1 已在旧摘要覆盖范围内，不应重复进入本次摘要请求。
  assert.doesNotMatch(summaryPrompt, /用户第 0 条消息内容/)
  assert.doesNotMatch(summaryPrompt, /助手第 1 条回答内容/)
  assert.match(summaryPrompt, /用户第 6 条消息内容/)
  assert.equal(calls.upsertEpisode.length, 1)
  assert.equal((calls.upsertEpisode[0] as { coveredCount: number }).coveredCount, 9)
})

test('schedule：摘要失败用抽取到的事实兜底', async () => {
  const { ports, calls } = fakePorts({ messages: history(6) })
  const facts = JSON.stringify([
    { kind: 'fact', content: '正在准备研究生入学考试', sourceMessageId: 'm4', confidence: 0.8 },
  ])
  const { gateway } = scriptedGateway([facts, '__throw__'])
  const host = createMemoryHost({ ports, now: () => NOW })

  host.schedule({
    sessionId: 's1',
    scope: 'book',
    gateway,
    checkBudget: () => true,
  })
  await new Promise((resolve) => setTimeout(resolve, 20))

  assert.equal(calls.upsertEpisode.length, 1)
  assert.match((calls.upsertEpisode[0] as { summary: string }).summary, /用户最近关注/)
})
