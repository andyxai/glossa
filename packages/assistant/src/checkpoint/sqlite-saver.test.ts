import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Annotation, Command, START, StateGraph, interrupt } from '@langchain/langgraph'
import { createMemoryCheckpointStore } from './store.ts'
import { SqliteCheckpointSaver } from './sqlite-saver.ts'

const makeSaver = () => {
  const store = createMemoryCheckpointStore()
  return { store, saver: new SqliteCheckpointSaver(store) }
}

test('检查点写入后可按 id 与最新两条路径读回，状态与元数据一致', async () => {
  const { saver } = makeSaver()
  const config = { configurable: { thread_id: 't1', checkpoint_ns: '' } }
  const returned = await saver.put(
    config,
    {
      v: 1,
      id: 'ck-1',
      ts: new Date().toISOString(),
      channel_values: { messages: [{ role: 'user', content: '你好' }] },
      channel_versions: { messages: 1 },
      versions_seen: {},
    },
    { step: 3, source: 'loop', parents: {} },
    { messages: 1 },
  )
  assert.equal(returned.configurable.checkpoint_id, 'ck-1')

  const byId = await saver.getTuple({
    configurable: { thread_id: 't1', checkpoint_ns: '', checkpoint_id: 'ck-1' },
  })
  assert.ok(byId)
  assert.deepEqual(byId.checkpoint.channel_values.messages, [{ role: 'user', content: '你好' }])
  assert.equal(byId.metadata?.step, 3)

  const latest = await saver.getTuple(config)
  assert.ok(latest)
  assert.equal(latest.checkpoint.id, 'ck-1')
})

test('检查点列表按 id 倒序，limit 与 before 生效', async () => {
  const { saver } = makeSaver()
  const config = { configurable: { thread_id: 't2', checkpoint_ns: '' } }
  for (const id of ['ck-1', 'ck-2', 'ck-3']) {
    await saver.put(
      config,
      {
        v: 1,
        id,
        ts: new Date().toISOString(),
        channel_values: { value: id },
        channel_versions: { value: 1 },
        versions_seen: {},
      },
      { step: 1, source: 'loop', parents: {} },
      { value: 1 },
    )
  }

  const all: string[] = []
  for await (const tuple of saver.list(config, { limit: 10 })) {
    all.push(tuple.checkpoint.id)
  }
  assert.deepEqual(all, ['ck-3', 'ck-2', 'ck-1'])

  const limited: string[] = []
  for await (const tuple of saver.list(config, { limit: 2 })) {
    limited.push(tuple.checkpoint.id)
  }
  assert.deepEqual(limited, ['ck-3', 'ck-2'])

  const before: string[] = []
  for await (const tuple of saver.list(config, {
    limit: 10,
    before: { configurable: { thread_id: 't2', checkpoint_ns: '', checkpoint_id: 'ck-3' } },
  })) {
    before.push(tuple.checkpoint.id)
  }
  assert.deepEqual(before, ['ck-2', 'ck-1'])
})

test('图跑完后检查点记录了最终状态，换一个图实例也能从同一 thread 续跑', async () => {
  const { saver } = makeSaver()
  const State = Annotation.Root({
    count: Annotation<number>({ reducer: (_a, b) => b, default: () => 0 }),
    note: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
  })
  const build = () =>
    new StateGraph({ state: State })
      .addNode('step', () => ({ count: 1, note: 'first' }))
      .addEdge(START, 'step')
      .compile({ checkpointer: saver })

  const config = { configurable: { thread_id: 't3' } }
  const first = await build().invoke({ count: 0 }, config)
  assert.equal(first.count, 1)
  assert.equal(first.note, 'first')

  const tuples: unknown[] = []
  for await (const tuple of saver.list({ configurable: { thread_id: 't3' } })) tuples.push(tuple)
  assert.ok(tuples.length >= 1)

  const state = await build().getState(config)
  assert.equal(state.values.count, 1)

  const replay = await build().invoke(null, config)
  assert.equal(replay.count, 1)
})

test('interrupt 后检查点保留待审批状态，新实例用 Command 恢复并继续', async () => {
  const { saver } = makeSaver()
  const State = Annotation.Root({
    approved: Annotation<string>({ reducer: (_a, b) => b, default: () => 'none' }),
    result: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
  })
  let executed = 0
  const build = () =>
    new StateGraph({ state: State })
      .addNode('approve', () => {
        const decision = interrupt<{ kind: string; name: string }, 'allow' | 'deny'>({
          kind: 'tool',
          name: 'save_note',
        })
        return { approved: decision }
      })
      .addNode('execute', () => {
        executed += 1
        return { result: 'saved' }
      })
      .addEdge(START, 'approve')
      .addEdge('approve', 'execute')
      .compile({ checkpointer: saver })

  const config = { configurable: { thread_id: 't4' } }
  await build().invoke({}, config)
  assert.equal(executed, 0)
  const paused = await build().getState(config)
  assert.equal(paused.values.result, '')
  assert.deepEqual(paused.next, ['approve'])

  const pending = await saver.getTuple(config)
  assert.ok(pending, '中断后应留下检查点')

  const resumed = await build().invoke(new Command({ resume: 'allow' }), config)
  assert.equal(resumed.approved, 'allow')
  assert.equal(resumed.result, 'saved')
  assert.equal(executed, 1)
})

test('deleteThread 清掉指定线程的全部检查点与增量', async () => {
  const { saver, store } = makeSaver()
  const config = { configurable: { thread_id: 't5', checkpoint_ns: '' } }
  await saver.put(
    config,
    {
      v: 1,
      id: 'ck-9',
      ts: new Date().toISOString(),
      channel_values: {},
      channel_versions: {},
      versions_seen: {},
    },
    { step: 1, source: 'loop', parents: {} },
    {},
  )
  await saver.putWrites(
    { configurable: { thread_id: 't5', checkpoint_ns: '', checkpoint_id: 'ck-9' } },
    [['messages', ['x']]],
    'task-1',
    '',
  )
  assert.ok(await store.get('t5', '', 'ck-9'))
  assert.equal((await store.listWrites('t5', '', 'ck-9')).length, 1)

  await saver.deleteThread('t5')
  assert.equal(await store.get('t5', '', 'ck-9'), null)
  assert.deepEqual(await store.listWrites('t5', '', 'ck-9'), [])
})
