import test from 'node:test'
import assert from 'node:assert/strict'
import { MemorySaver } from '@langchain/langgraph'
import type {
  ChapterExtraction,
  CompileChapter,
  ConceptCandidate,
  ExtractionRequest,
} from '@glossa/knowledge'
import { createCompileGraph } from './graph.ts'
import type { CompileEvent } from './run.ts'
import { pendingCompileApproval, runCompile } from './run.ts'
import type { CompilePorts, CompilePublishInput } from './ports.ts'

const chapters: CompileChapter[] = [
  { id: 'c1', index: 0, title: '第一章', text: '系统思维强调整体。', anchors: ['cfi-1'] },
  { id: 'c2', index: 1, title: '第二章', text: '反馈回路描述因果。', anchors: ['cfi-2'] },
]

const anchors = new Set(['cfi-1', 'cfi-2'])

const conceptOf = (name: string, cfi: string): ConceptCandidate => ({
  localId: 'a',
  name,
  type: 'concept',
  aliases: [],
  definition: `${name}的定义`,
  points: [],
  sourceCfis: [cfi],
  confidence: 0.9,
})

const defaultExtract = (request: ExtractionRequest): unknown => {
  if (request.stage === 'relations') return { relations: [] }
  const name = request.chapter.id === 'c1' ? '系统思维' : '反馈回路'
  const cfi = request.chapter.anchors?.[0] ?? 'cfi-1'
  return { concepts: [conceptOf(name, cfi)] }
}

interface HarnessOptions {
  extract?: (request: ExtractionRequest) => Promise<unknown>
  preStaged?: ChapterExtraction[]
  writeFails?: string[]
}

const harness = (options: HarnessOptions = {}) => {
  const staged = new Map<string, ChapterExtraction>()
  for (const artifact of options.preStaged ?? []) staged.set(artifact.chapterId, artifact)
  const publishCalls: CompilePublishInput[] = []
  const extractCalls: string[] = []
  let clears = 0

  const ports: CompilePorts = {
    async plan(input) {
      const selected = input.chapterIndexes?.length
        ? chapters.filter((chapter) => input.chapterIndexes?.includes(chapter.index))
        : chapters
      return {
        chapters: selected,
        units: selected.map((chapter) => ({
          chapterId: chapter.id,
          chapterIndex: chapter.index,
          title: chapter.title,
          hash: `h-${chapter.id}`,
        })),
        skipped: [],
        estimate: {
          calls: selected.length * 2,
          inputTokens: 1000,
          outputTokens: 300,
          amountCny: 0.01,
          model: 'mock',
        },
        version: 2,
      }
    },
    staging: {
      async read(unit) {
        return staged.get(unit.chapterId) ?? null
      },
      async write(unit, artifact) {
        if (options.writeFails?.includes(unit.chapterId)) {
          throw new Error(`写 staging 失败：${unit.chapterId}`)
        }
        staged.set(unit.chapterId, artifact)
      },
      async clear(bookId) {
        clears += 1
        staged.clear()
        void bookId
      },
    },
    async publish(input) {
      publishCalls.push(input)
      return { version: input.version }
    },
    pipeline: {
      extract: async (request) => {
        extractCalls.push(`${request.chapter.id}:${request.stage}`)
        return options.extract ? options.extract(request) : defaultExtract(request)
      },
      resolveAnchor: (cfi) => anchors.has(cfi),
    },
  }

  const graph = createCompileGraph({ ports, checkpointer: new MemorySaver() })
  return { graph, publishCalls, extractCalls, staged, clears: () => clears }
}

const collect = async (events: AsyncGenerator<CompileEvent>): Promise<CompileEvent[]> => {
  const out: CompileEvent[] = []
  for await (const event of events) out.push(event)
  return out
}

const compile = (
  graph: ReturnType<typeof harness>['graph'],
  config: Partial<Parameters<typeof runCompile>[2]> = {},
  input: Partial<Parameters<typeof runCompile>[1]> = {},
) =>
  collect(
    runCompile(
      graph,
      { runId: 'run-1', bookId: 'book-1', depth: 'standard', ...input },
      { threadId: `thread:${Math.random()}`, runId: 'run-1', ...config },
    ),
  )

const progressOf = (events: CompileEvent[]) =>
  events.filter(
    (event): event is Extract<CompileEvent, { type: 'compile.progress' }> =>
      event.type === 'compile.progress',
  )

test('审批通过后按章分发、发布并清理 staging', async () => {
  const { graph, publishCalls, extractCalls, clears } = harness()
  const events = await compile(graph, { approval: async () => ({ approved: true }) })

  const confirmation = events.find((event) => event.type === 'confirmation.required')
  assert.equal(confirmation?.type, 'confirmation.required')
  if (confirmation?.type === 'confirmation.required') {
    assert.equal(confirmation.kind, 'compile')
    assert.equal(confirmation.request.units.length, 2)
  }

  assert.deepEqual(
    progressOf(events).map((event) => [event.done, event.total]),
    [
      [1, 2],
      [2, 2],
    ],
  )
  assert.deepEqual(extractCalls, ['c1:concepts', 'c2:concepts', 'c1:relations', 'c2:relations'])

  const verify = events.find((event) => event.type === 'compile.verify')
  assert.equal(verify?.type, 'compile.verify')
  if (verify?.type === 'compile.verify') {
    assert.equal(verify.report.ok, true)
    assert.equal(verify.report.concepts, 4)
  }

  assert.equal(publishCalls.length, 1)
  assert.deepEqual(publishCalls[0]?.chapterIds, ['c1', 'c2'])
  assert.equal(publishCalls[0]?.result.concepts.length, 4)
  assert.equal(clears(), 1)

  const finished = events.at(-1)
  assert.deepEqual(finished, { type: 'run.finished', reason: 'completed' })
})

test('拒绝确认不抽取、不发布、保留 staging', async () => {
  const { graph, publishCalls, extractCalls, clears } = harness()
  const events = await compile(graph, { approval: async () => ({ approved: false }) })

  assert.deepEqual(extractCalls, [])
  assert.deepEqual(publishCalls, [])
  assert.equal(clears(), 0)
  assert.deepEqual(events.at(-1), { type: 'run.finished', reason: 'rejected' })
})

test('只批准部分章节时只抽取并发布这些章节', async () => {
  const { graph, publishCalls, extractCalls } = harness()
  const events = await compile(graph, {
    approval: async () => ({ approved: true, chapterIds: ['c2'] }),
  })

  assert.deepEqual(extractCalls, ['c2:concepts', 'c2:relations'])
  assert.equal(publishCalls.length, 1)
  assert.deepEqual(publishCalls[0]?.chapterIds, ['c2'])
  assert.deepEqual(events.at(-1), { type: 'run.finished', reason: 'completed' })
})

test('单章失败不影响其他章，verify 标记缺口但仍发布', async () => {
  const { graph, publishCalls, clears } = harness({ writeFails: ['c2'] })
  const events = await compile(graph, { approval: async () => ({ approved: true }) })

  const verify = events.find((event) => event.type === 'compile.verify')
  if (verify?.type !== 'compile.verify') throw new Error('缺少 verify 事件')
  assert.equal(verify.report.ok, true)
  assert.equal(verify.report.concepts, 2)
  assert.ok(
    verify.report.issues.some((issue) => issue.code === 'unit_failed' && issue.chapterId === 'c2'),
  )

  assert.equal(publishCalls.length, 1)
  assert.equal(clears(), 1)
  assert.deepEqual(events.at(-1), { type: 'run.finished', reason: 'completed' })
})

test('全部章节失败时 verify 阻断发布并保留 staging', async () => {
  const { graph, publishCalls, clears } = harness({
    extract: async () => {
      throw new Error('模型不可用')
    },
  })
  const events = await compile(graph, { approval: async () => ({ approved: true }) })

  const verify = events.find((event) => event.type === 'compile.verify')
  if (verify?.type !== 'compile.verify') throw new Error('缺少 verify 事件')
  assert.equal(verify.report.ok, false)
  assert.ok(verify.report.issues.some((issue) => issue.code === 'no_concepts'))

  assert.deepEqual(publishCalls, [])
  assert.equal(clears(), 0)
  const finished = events.at(-1)
  assert.equal(finished?.type, 'run.finished')
  if (finished?.type === 'run.finished') {
    assert.equal(finished.reason, 'failed')
    assert.ok(finished.issues?.some((issue) => issue.code === 'no_concepts'))
  }
})

test('续跑复用 staging 里已完成的单元，只抽取缺口章节', async () => {
  const { graph, extractCalls, publishCalls } = harness({
    preStaged: [
      {
        chapterId: 'c1',
        concepts: [conceptOf('系统思维', 'cfi-1')].map((concept) => ({
          ...concept,
          localId: 'ch0:a',
        })),
        relations: [],
        failures: [],
        discarded: [],
        warnings: [],
        unknownRelationTypes: {},
      },
    ],
  })
  const events = await compile(graph, { approval: async () => ({ approved: true }) })

  assert.deepEqual(extractCalls, ['c2:concepts', 'c2:relations'])
  assert.deepEqual(
    progressOf(events).map((event) => [event.done, event.total]),
    [[2, 2]],
  )
  assert.equal(publishCalls[0]?.result.concepts.length, 3)
  assert.deepEqual(events.at(-1), { type: 'run.finished', reason: 'completed' })
})

test('中断后可从检查点读回确认请求，再用 resume 跑完', async () => {
  const { graph, publishCalls } = harness()
  const threadId = 'thread:resume'

  const pendingRun = await collect(
    runCompile(
      graph,
      { runId: 'run-1', bookId: 'book-1', depth: 'standard' },
      { threadId, runId: 'run-1' },
    ),
  )
  assert.deepEqual(pendingRun.at(-1), { type: 'run.finished', reason: 'awaiting_approval' })
  assert.deepEqual(publishCalls, [])

  const pending = await pendingCompileApproval(graph, threadId)
  assert.equal(pending?.kind, 'compile.confirm')
  assert.equal(pending?.units.length, 2)

  const resumed = await collect(
    runCompile(
      graph,
      { runId: 'run-1', bookId: 'book-1', depth: 'standard' },
      { threadId, runId: 'run-1', resume: { approved: true } },
    ),
  )
  assert.equal(publishCalls.length, 1)
  assert.deepEqual(resumed.at(-1), { type: 'run.finished', reason: 'completed' })
})
