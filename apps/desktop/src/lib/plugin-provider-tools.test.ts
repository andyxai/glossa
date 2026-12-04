import assert from 'node:assert/strict'
import test from 'node:test'
import { registry } from '@glossa/core'
import { registeredProviderTools } from './plugin-provider-tools.ts'
import type { LookupProvider } from './lookup-results'

const lookupProvider = (
  id: string,
  lookup: LookupProvider['lookup'],
  enabled = true,
): { dispose(): void } =>
  registry.register<LookupProvider>({
    slot: 'action.lookup',
    id,
    contract: 1,
    value: { id, label: id, lookup },
    enabled,
  })

const signal = (): AbortSignal => new AbortController().signal

test('只对已接入的槽位声明支持', () => {
  assert.equal(registeredProviderTools.supports('action.lookup'), true)
  assert.equal(registeredProviderTools.supports('export.target'), false)
  assert.equal(registeredProviderTools.supports('review.scheduler'), false)
})

test('可用性跟随槽位注册表的资源开关', () => {
  const disposable = lookupProvider(
    'test.tools.available',
    async (term) => ({
      term,
      results: [],
      missing: true,
    }),
    false,
  )
  try {
    assert.equal(
      registeredProviderTools.available?.('action.lookup', 'test.tools.available'),
      false,
    )
    assert.equal(registeredProviderTools.available?.('action.lookup', 'test.tools.absent'), false)
  } finally {
    disposable.dispose()
  }
})

test('结果压缩后回给模型，条目与正文都有上限', async () => {
  const disposable = lookupProvider('test.tools.compact', async (term) => ({
    term,
    missing: false,
    results: Array.from({ length: 12 }, (_, index) => ({
      headword: `word-${index}`,
      body: 'x'.repeat(1_000),
      source: 'test',
      dictId: 'test',
      dictName: '测试词典',
    })),
  }))
  try {
    const result = (await registeredProviderTools.call({
      slot: 'action.lookup',
      providerId: 'test.tools.compact',
      input: { term: '熵' },
      timeoutMs: 5_000,
      signal: signal(),
    })) as { term: string; results: Array<{ headword: string; body: string }> }
    assert.equal(result.term, '熵')
    assert.equal(result.results.length, 8)
    assert.equal(result.results[0].headword, 'word-0')
    assert.equal(result.results[0].body.length, 600)
  } finally {
    disposable.dispose()
  }
})

test('提供方关闭或未注册时拒绝执行', async () => {
  const disabled = lookupProvider(
    'test.tools.disabled',
    async () => ({
      term: 'x',
      results: [],
      missing: true,
    }),
    false,
  )
  try {
    await assert.rejects(
      registeredProviderTools.call({
        slot: 'action.lookup',
        providerId: 'test.tools.disabled',
        input: { term: '熵' },
        timeoutMs: 5_000,
        signal: signal(),
      }),
      /功能已关闭/,
    )
  } finally {
    disabled.dispose()
  }
  await assert.rejects(
    registeredProviderTools.call({
      slot: 'action.lookup',
      providerId: 'test.tools.absent',
      input: { term: '熵' },
      timeoutMs: 5_000,
      signal: signal(),
    }),
    /功能已关闭/,
  )
})

test('缺 term 或已取消时不发起查询', async () => {
  let count = 0
  const disposable = lookupProvider('test.tools.input', async (term) => {
    count += 1
    return { term, results: [], missing: true }
  })
  try {
    await assert.rejects(
      registeredProviderTools.call({
        slot: 'action.lookup',
        providerId: 'test.tools.input',
        input: {},
        timeoutMs: 5_000,
        signal: signal(),
      }),
      /term/,
    )
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(
      registeredProviderTools.call({
        slot: 'action.lookup',
        providerId: 'test.tools.input',
        input: { term: '熵' },
        timeoutMs: 5_000,
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    )
    assert.equal(count, 0)
  } finally {
    disposable.dispose()
  }
})
