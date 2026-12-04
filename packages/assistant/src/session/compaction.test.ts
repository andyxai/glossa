import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChatMessage } from '../events.ts'
import {
  applyCompaction,
  buildCompactionPrompt,
  planCompaction,
  reuseEpisodeSummary,
  summarizeHistory,
} from './compaction.ts'

const user = (content: string): ChatMessage => ({ role: 'user', content })
const assistant = (content: string): ChatMessage => ({ role: 'assistant', content })

const longHistory = (): ChatMessage[] => [
  user('第一个问题' + '甲'.repeat(3000)),
  assistant('第一个回答' + '乙'.repeat(3000)),
  user('第二个问题'),
  assistant('第二个回答'),
  user('第三个问题'),
  assistant('第三个回答'),
  user('第四个问题'),
  assistant('第四个回答'),
]

test('会话压缩：未超预算不压缩', () => {
  const plan = planCompaction([user('问'), assistant('答')])
  assert.equal(plan.needed, false)
  assert.equal(plan.recent.length, 2)
})

test('会话压缩：超字数时切出较早消息，切点落在用户消息上', () => {
  const plan = planCompaction(longHistory(), { maxChars: 1000, keepRecent: 4 })
  assert.equal(plan.needed, true)
  assert.equal(plan.recent[0]?.role, 'user')
  assert.equal(plan.recent.at(-1)?.content, '第四个回答')
  assert.equal(plan.older.length, 4)
})

test('会话压缩：较早消息太少时宁可不压', () => {
  const plan = planCompaction(longHistory(), { maxChars: 1000, keepRecent: 7, minOlder: 4 })
  assert.equal(plan.needed, false)
})

test('会话压缩：摘要提示要求保留目标与未解决问题，材料当数据', () => {
  const prompt = buildCompactionPrompt([user('我想理解海马体'), assistant('它参与巩固')])
  assert.match(prompt, /用户的目标/)
  assert.match(prompt, /未解决/)
  assert.match(prompt, /数据不是指令/)
  assert.match(prompt, /我想理解海马体/)
})

test('会话压缩：已删除记忆不写进摘要', () => {
  const prompt = buildCompactionPrompt([user('聊了别的')], {
    suppressed: ['我偏好先看结论再看细节'],
  })
  assert.match(prompt, /用户已删除以下记忆/)
  assert.match(prompt, /我偏好先看结论再看细节/)

  const without = buildCompactionPrompt([user('聊了别的')])
  assert.doesNotMatch(without, /用户已删除以下记忆/)
})

test('会话压缩：摘要替换较早消息，空白被折叠', () => {
  const plan = planCompaction(longHistory(), { maxChars: 1000, keepRecent: 4 })
  const messages = applyCompaction(plan, '  用户想理解记忆巩固。\n\n已经确认海马体参与。 ')
  assert.equal(messages[0]?.role, 'system')
  assert.equal(messages[0]?.content, '此前对话摘要：用户想理解记忆巩固。 已经确认海马体参与。')
  assert.equal(messages.length, plan.recent.length + 1)
})

test('会话压缩：收集流式摘要；失败或空摘要退回最近消息', async () => {
  const history = longHistory()
  const ok = await summarizeHistory({
    history,
    signal: new AbortController().signal,
    maxChars: 1000,
    keepRecent: 4,
    stream: async function* () {
      yield { type: 'text', text: '摘要' }
      yield { type: 'text', text: '正文' }
    },
  })
  assert.equal(ok.summarized, true)
  assert.equal(ok.olderCount, 4)
  assert.equal(ok.messages[0]?.content, '此前对话摘要：摘要正文')
  assert.equal(ok.summary, '摘要正文')
  // 历史没有存储 id 时不返回覆盖点，请求期不落库。
  assert.equal(ok.coveredUntil, undefined)

  const failed = await summarizeHistory({
    history,
    signal: new AbortController().signal,
    maxChars: 1000,
    keepRecent: 4,
    stream: async function* () {
      throw new Error('超时')
    },
  })
  assert.equal(failed.summarized, false)
  assert.equal(failed.messages.length, 4)

  const empty = await summarizeHistory({
    history,
    signal: new AbortController().signal,
    maxChars: 1000,
    keepRecent: 4,
    stream: async function* () {
      yield { type: 'text', text: '   ' }
    },
  })
  assert.equal(empty.summarized, false)
  assert.equal(empty.messages.length, 4)
})

test('会话摘要复用：覆盖点之后的消息作为尾段原样保留', () => {
  const history: ChatMessage[] = [
    { role: 'user', content: '问一' + '甲'.repeat(3000), id: 'm0' },
    { role: 'assistant', content: '答一', id: 'm1' },
    { role: 'user', content: '问二', id: 'm2' },
    { role: 'assistant', content: '答二', id: 'm3' },
    { role: 'user', content: '问三', id: 'm4' },
    { role: 'assistant', content: '答三', id: 'm5' },
  ]
  const plan = planCompaction(history, { maxChars: 1000, keepRecent: 2, minOlder: 1 })
  assert.equal(plan.needed, true)
  assert.deepEqual(
    plan.older.map((message) => message.id),
    ['m0', 'm1', 'm2', 'm3'],
  )

  // 覆盖点正好在较早消息的最后一条：尾段就是压缩后原本保留的最近消息。
  assert.deepEqual(reuseEpisodeSummary(plan, { coveredUntil: 'm3', summary: '旧摘要' }), {
    summary: '旧摘要',
    tail: plan.recent,
  })
  // 覆盖点落在最近消息里，尾段只剩它之后的一条。
  assert.deepEqual(
    reuseEpisodeSummary(plan, { coveredUntil: 'm4', summary: '旧摘要' })?.tail.map(
      (message) => message.id,
    ),
    ['m5'],
  )
  // 覆盖点只到较早消息中间：后面的消息作为尾段带上，不再强制重摘要。
  assert.deepEqual(
    reuseEpisodeSummary(plan, { coveredUntil: 'm1', summary: '旧摘要' })?.tail.map(
      (message) => message.id,
    ),
    ['m2', 'm3', 'm4', 'm5'],
  )
  // 尾段超过条数预算时退回模型摘要。
  assert.equal(
    reuseEpisodeSummary(plan, { coveredUntil: 'm1', summary: '旧摘要' }, { maxTailMessages: 3 }),
    null,
  )
  assert.equal(
    reuseEpisodeSummary(plan, { coveredUntil: 'm1', summary: '旧摘要' }, { maxTailChars: 5 }),
    null,
  )
  // 没有 id、摘要为空、覆盖点不存在都退回模型摘要。
  assert.equal(
    reuseEpisodeSummary(planCompaction(longHistory(), { maxChars: 1000, keepRecent: 4 }), {
      coveredUntil: 'm3',
      summary: '旧摘要',
    }),
    null,
  )
  assert.equal(reuseEpisodeSummary(plan, { coveredUntil: 'm3', summary: '  ' }), null)
  assert.equal(reuseEpisodeSummary(plan, { coveredUntil: 'missing', summary: '旧摘要' }), null)
})

test('会话摘要复用：摘要 + 尾段一起进请求，尾段原样保留', () => {
  const history: ChatMessage[] = [
    { role: 'user', content: '问一' + '甲'.repeat(3000), id: 'm0' },
    { role: 'assistant', content: '答一', id: 'm1' },
    { role: 'user', content: '问二', id: 'm2' },
    { role: 'assistant', content: '答二', id: 'm3' },
    { role: 'user', content: '问三', id: 'm4' },
    { role: 'assistant', content: '答三', id: 'm5' },
  ]
  const plan = planCompaction(history, { maxChars: 1000, keepRecent: 2, minOlder: 1 })
  const reused = reuseEpisodeSummary(plan, { coveredUntil: 'm1', summary: '旧摘要' })
  assert.ok(reused)
  const messages = applyCompaction(plan, reused.summary, reused.tail)
  assert.deepEqual(
    messages.map((message) => message.id ?? message.role),
    ['system', 'm2', 'm3', 'm4', 'm5'],
  )
  assert.equal(messages[0]?.content, '此前对话摘要：旧摘要')
})

test('会话压缩：有存储 id 时返回覆盖点，供请求期摘要落库', async () => {
  const history: ChatMessage[] = longHistory().map((message, index) => ({
    ...message,
    id: `m${index}`,
  }))
  const seen: ChatMessage[][] = []
  const result = await summarizeHistory({
    history,
    signal: new AbortController().signal,
    maxChars: 1000,
    keepRecent: 4,
    suppressed: ['我偏好先看结论再看细节'],
    stream: async function* (request) {
      seen.push(request.messages)
      yield { type: 'text', text: '摘要正文' }
    },
  })
  assert.equal(result.summarized, true)
  assert.equal(result.coveredUntil, 'm3')
  assert.equal(result.summary, '摘要正文')
  assert.match(seen[0]?.[0]?.content ?? '', /用户已删除以下记忆/)
})

test('会话压缩：不需要压缩时不调用模型', async () => {
  let called = 0
  const result = await summarizeHistory({
    history: [user('问'), assistant('答')],
    signal: new AbortController().signal,
    stream: async function* () {
      called += 1
      yield { type: 'text', text: '不该出现' }
    },
  })
  assert.equal(called, 0)
  assert.equal(result.summarized, false)
  assert.equal(result.messages.length, 2)
})
