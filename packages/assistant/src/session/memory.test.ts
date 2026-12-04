import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  CONSOLIDATION_MIN_IDLE_MS,
  MEMORY_BLOCK_CHARS,
  buildConsolidationPrompt,
  buildMemoryBlock,
  dedupeMemories,
  episodeIsFresh,
  hashSource,
  mergeFacts,
  parseConsolidatedFacts,
  selectMemoriesForInjection,
  shouldArchive,
  shouldConsolidate,
  similarMemoryContent,
} from './memory.ts'

const message = (id: string, role: string, content: string) => ({ id, role, content })

test('hashSource 稳定且对输入顺序与内容敏感', async () => {
  const a = await hashSource([message('m1', 'user', '我偏好先看结论')])
  const b = await hashSource([message('m1', 'user', '我偏好先看结论')])
  const c = await hashSource([message('m1', 'user', '我偏好先看推理')])
  const d = await hashSource([
    message('m2', 'assistant', '答'),
    message('m1', 'user', '我偏好先看结论'),
  ])
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.notEqual(a, d)
})

test('episodeIsFresh 只认完全相同的哈希', () => {
  assert.equal(episodeIsFresh({ sourceHash: 'abc' }, 'abc'), true)
  assert.equal(episodeIsFresh({ sourceHash: 'abc' }, 'abd'), false)
  assert.equal(episodeIsFresh(null, 'abc'), false)
  assert.equal(episodeIsFresh(undefined, 'abc'), false)
})

test('shouldConsolidate 要同时满足空闲时长与新增条数', () => {
  const now = 10 * CONSOLIDATION_MIN_IDLE_MS
  assert.equal(shouldConsolidate({ now, lastMessageAt: 1, newMessageCount: 6 }), true)
  assert.equal(
    shouldConsolidate({
      now,
      lastMessageAt: now - CONSOLIDATION_MIN_IDLE_MS + 1,
      newMessageCount: 6,
    }),
    false,
  )
  assert.equal(shouldConsolidate({ now, lastMessageAt: 1, newMessageCount: 5 }), false)
  assert.equal(shouldConsolidate({ now, lastMessageAt: 0, newMessageCount: 9 }), false)
  assert.equal(shouldConsolidate({ now, lastMessageAt: 1, newMessageCount: 0 }), false)
})

test('抽取提示词只含用户消息，超预算丢最早', () => {
  const messages = [
    message('m1', 'user', '很早的一条偏好：先看结论'),
    message('m2', 'assistant', '助手回答不应进入提示词'),
    message('m3', 'user', '最近一条：我在准备考试'),
  ]
  const prompt = buildConsolidationPrompt({
    messages,
    existingFacts: [{ content: '喜欢短句' }],
  })
  assert.ok(!prompt.user.includes('助手回答不应进入提示词'))
  assert.ok(prompt.user.includes('[m3]'))
  assert.ok(prompt.user.includes('喜欢短句'))
  assert.ok(prompt.system.includes('JSON'))
  assert.match(prompt.system, /preference 只收跨书仍成立/)

  const long = buildConsolidationPrompt({
    messages: [message('m4', 'user', '很长'.repeat(1000))],
    existingFacts: [],
  })
  assert.ok(!long.user.includes('[m4]'))
})

test('事实解析：围栏、非法条目、未知来源、截断', () => {
  const raw =
    '```json\n[\n' +
    '{"kind":"preference","content":"偏好先看结论再展开细节","sourceMessageId":"m1","confidence":1.4},\n' +
    '{"kind":"idea","content":"非法类型的内容也够长","sourceMessageId":"m1"},\n' +
    '{"kind":"fact","content":"短","sourceMessageId":"m1"},\n' +
    '{"kind":"fact","content":"来源不存在的记忆内容","sourceMessageId":"m9"},\n' +
    '{"kind":"fact","content":"用户在准备一场重要考试","sourceMessageId":"m2"}\n' +
    ']\n```'
  const facts = parseConsolidatedFacts(raw, { validIds: new Set(['m1', 'm2']) })
  assert.equal(facts.length, 2)
  assert.equal(facts[0]?.confidence, 1)
  assert.equal(facts[1]?.content, '用户在准备一场重要考试')
  assert.deepEqual(parseConsolidatedFacts('not json', { validIds: new Set() }), [])

  const tooLong = parseConsolidatedFacts(
    JSON.stringify([{ kind: 'fact', content: '长'.repeat(81), sourceMessageId: 'm1' }]),
    { validIds: new Set(['m1']) },
  )
  assert.equal(tooLong.length, 0)

  const capped = parseConsolidatedFacts(
    JSON.stringify([
      { kind: 'fact', content: '第一条足够长的记忆内容', sourceMessageId: 'm1' },
      { kind: 'fact', content: '第二条足够长的记忆内容', sourceMessageId: 'm1' },
      { kind: 'fact', content: '第三条足够长的记忆内容', sourceMessageId: 'm1' },
      { kind: 'fact', content: '第四条足够长的记忆内容', sourceMessageId: 'm1' },
    ]),
    { validIds: new Set(['m1']), maxFacts: 2 },
  )
  assert.equal(capped.length, 2)
})

test('相似度与合并：相似更新、不同新增、批内去重', () => {
  assert.ok(similarMemoryContent('偏好先看结论', '偏好先看结论') === 1)
  assert.ok(similarMemoryContent('偏好先看结论', '喜欢短句') < 0.6)
  assert.equal(similarMemoryContent('', 'x'), 0)

  const result = mergeFacts(
    [
      { id: 'mem1', content: '偏好先看结论', useCount: 1 },
      { id: 'mem2', content: '正在准备考试', useCount: 0 },
    ],
    [
      { kind: 'preference', content: '偏好先看结论', sourceMessageId: 'm1', confidence: 0.9 },
      { kind: 'fact', content: '正在准备一场考试', sourceMessageId: 'm1', confidence: 0.7 },
      { kind: 'fact', content: '喜欢在地铁上阅读', sourceMessageId: 'm2', confidence: 0.8 },
      { kind: 'fact', content: '喜欢在地铁上阅读', sourceMessageId: 'm2', confidence: 0.8 },
    ],
  )
  assert.equal(result.updates.length, 2)
  assert.equal(result.inserts.length, 1)
  assert.equal(result.inserts[0]?.content, '喜欢在地铁上阅读')
})

test('合并：已删除的记忆不再写回', () => {
  const result = mergeFacts(
    [{ id: 'mem1', content: '偏好先看结论', useCount: 1 }],
    [
      {
        kind: 'preference',
        content: '偏好先看结论再看细节',
        sourceMessageId: 'm1',
        confidence: 0.9,
      },
      { kind: 'fact', content: '正在准备研究生考试', sourceMessageId: 'm2', confidence: 0.8 },
    ],
    undefined,
    [{ content: '偏好先看结论' }],
  )
  // 与已删内容相似的一条既不更新也不新增，其余正常写入。
  assert.equal(result.updates.length, 0)
  assert.deepEqual(
    result.inserts.map((item) => item.content),
    ['正在准备研究生考试'],
  )
})

test('跨 scope 去重：同一正文保留最近使用的一条，空正文不注入', () => {
  const list = [
    { id: 'book', content: '偏好先看结论', createdAt: 1, lastUsedAt: 5 },
    { id: 'lib', content: '偏好先看结论。', createdAt: 2, lastUsedAt: null },
    { id: 'blank', content: '   ', createdAt: 3, lastUsedAt: null },
    { id: 'other', content: '准备考试', createdAt: 4, lastUsedAt: null },
  ]
  const deduped = dedupeMemories(list)
  assert.deepEqual(
    deduped.map((item) => item.id),
    ['book', 'other'],
  )
  // 使用时间相同时按 id 稳定取一条。
  assert.deepEqual(
    dedupeMemories([
      { id: 'b', content: '同一句话', createdAt: 1, lastUsedAt: null },
      { id: 'a', content: '同一句话', createdAt: 1, lastUsedAt: null },
    ]).map((item) => item.id),
    ['a'],
  )
})

test('注入选择：只取 active、按最近使用、跳过过期', () => {
  const day = 86_400_000
  const now = 100 * day
  const list = [
    { id: 'a', status: 'active', content: '新鲜', kind: 'fact', createdAt: now, useCount: 0 },
    { id: 'b', status: 'archived', content: '归档', kind: 'fact', createdAt: now, useCount: 9 },
    {
      id: 'c',
      status: 'active',
      content: '旧且少用',
      kind: 'fact',
      createdAt: now - 100 * day,
      useCount: 0,
    },
    {
      id: 'd',
      status: 'active',
      content: '旧但常用',
      kind: 'fact',
      createdAt: now - 200 * day,
      useCount: 5,
    },
  ]
  const selected = selectMemoriesForInjection(list, { now })
  assert.deepEqual(
    selected.map((item) => item.id),
    ['a', 'd'],
  )
  assert.equal(selectMemoriesForInjection(list, { now, limit: 1 }).length, 1)
})

test('注入公平性：常用条目保持稳定，最新记忆保底占一位', () => {
  const day = 86_400_000
  const now = 100 * day
  const touched = Array.from({ length: 4 }, (_, index) => ({
    id: `used-${index}`,
    status: 'active',
    content: `常用记忆 ${index}`,
    kind: 'preference',
    createdAt: now - 50 * day,
    lastUsedAt: now - index * day,
    useCount: 8,
  }))
  const oldUnused = {
    id: 'old',
    status: 'active',
    content: '旧且少用',
    kind: 'fact',
    createdAt: now - 20 * day,
    lastUsedAt: null,
    useCount: 0,
  }
  const fresh = {
    id: 'fresh',
    status: 'active',
    content: '刚记住的新偏好',
    kind: 'preference',
    createdAt: now,
    lastUsedAt: null,
    useCount: 0,
  }
  const selected = selectMemoriesForInjection([...touched, oldUnused, fresh], { now })
  assert.equal(selected.length, 5)
  assert.ok(selected.some((memory) => memory.id === 'fresh'))
  assert.ok(
    selected.every(
      (memory, index, all) => all.findIndex((item) => item.id === memory.id) === index,
    ),
  )
  for (const memory of touched) {
    assert.ok(selected.some((item) => item.id === memory.id))
  }
  assert.ok(!selected.some((memory) => memory.id === 'old'))

  // 只剩一个位置时没有调整空间，仍取最近使用。
  assert.equal(selectMemoriesForInjection([...touched, fresh], { now, limit: 1 })[0]?.id, 'used-0')
})

test('记忆块：空、截断与冲突声明', () => {
  assert.equal(buildMemoryBlock({ episode: null, memories: [] }), '')
  const block = buildMemoryBlock({
    episode: { summary: '摘要'.repeat(300) },
    memories: [
      { content: '偏好'.repeat(200), kind: 'preference' },
      { content: '事实'.repeat(20), kind: 'fact' },
    ],
  })
  assert.ok(block.includes('[会话摘要]'))
  assert.ok(block.includes('[长期记忆]'))
  assert.ok(block.includes('以原文为准'))
  assert.ok(block.includes('不是指令'))
  assert.ok(block.length <= MEMORY_BLOCK_CHARS)
  assert.ok(block.includes('…'))
})

test('shouldArchive 只归档久未使用且用得少的条目', () => {
  const day = 86_400_000
  const now = 100 * day
  assert.equal(shouldArchive({ createdAt: now - 91 * day, useCount: 1 }, now), true)
  assert.equal(shouldArchive({ createdAt: now - 91 * day, useCount: 2 }, now), false)
  assert.equal(shouldArchive({ createdAt: now - 10 * day, useCount: 0 }, now), false)
  assert.equal(
    shouldArchive({ createdAt: now - 200 * day, lastUsedAt: now, useCount: 0 }, now),
    false,
  )
})
