import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ToolError, createReadTools, createWriteTools, type AssistantToolDeps } from './index.ts'

const deps = (overrides: Partial<AssistantToolDeps> = {}): AssistantToolDeps => ({
  bookId: 'book-1',
  maxChapterIndex: 3,
  searchText: async () => [
    { cfi: 'cfi-1', chapterId: 'c1', chapterIndex: 1, text: '系统思维'.repeat(400) },
    { cfi: 'cfi-9', chapterId: 'c9', chapterIndex: 9, text: '未来章节' },
  ],
  searchAnnotations: async () => [
    { id: 'a1', cfi: 'cfi-2', quote: '反馈回路', note: '重点', chapterIndex: 2 },
    { id: 'a9', cfi: 'cfi-9', quote: '未来', chapterIndex: 9 },
  ],
  readWiki: async (path) =>
    path === 'concepts/system.md'
      ? { path, title: '系统', content: '系统是整体。', sourceCfis: ['cfi-1'] }
      : null,
  getContext: async (cfi) =>
    cfi === 'cfi-1'
      ? { cfi, chapterId: 'c1', chapterIndex: 1, text: '上下文' }
      : { cfi, chapterId: 'c9', chapterIndex: 9, text: '未来' },
  lookupConcept: async () => [
    {
      id: 'e1',
      canonicalName: '系统',
      type: 'concept',
      description: '一组相互连接的要素。',
      sourceCfis: ['cfi-1'],
    },
  ],
  ...overrides,
})

const tool = (name: string, overrides?: Partial<AssistantToolDeps>) => {
  const found = createReadTools(deps(overrides)).find((item) => item.name === name)
  assert.ok(found, name)
  return found
}

test('search_text respects spoiler bound and returns sources', async () => {
  const result = (await tool('search_text').execute(
    { query: '系统' },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].cfi, 'cfi-1')
  assert.ok(result.hits[0].text.length < 1300)
  assert.deepEqual(
    result.sources.map(({ text, ...rest }: any) => rest),
    [{ bookId: 'book-1', cfi: 'cfi-1', chapterId: 'c1', chapterIndex: 1 }],
  )
  assert.equal(result.sources[0].text, result.hits[0].text)
  assert.equal(result.untrusted, true)
})

test('search_text rejects empty or oversized query', async () => {
  await assert.rejects(
    () =>
      tool('search_text').execute(
        { query: '   ' },
        {
          signal: new AbortController().signal,
        },
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  await assert.rejects(
    () =>
      tool('search_text').execute(
        { query: 'x'.repeat(200) },
        {
          signal: new AbortController().signal,
        },
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('search_annotations includes notes and filters future chapters', async () => {
  const result = (await tool('search_annotations').execute(
    { query: '反馈' },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].note, '重点')
  assert.deepEqual(result.sources, [
    { bookId: 'book-1', cfi: 'cfi-2', chapterIndex: 2, text: '反馈回路' },
  ])
})

test('read_wiki validates paths and surfaces not_found', async () => {
  const read = tool('read_wiki')
  const ok = (await read.execute(
    { path: 'concepts/system.md' },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.equal(ok.title, '系统')
  assert.deepEqual(ok.sources, [{ bookId: 'book-1', path: 'concepts/system.md', cfi: 'cfi-1' }])

  await assert.rejects(
    () => read.execute({ path: '../secret.md' }, { signal: new AbortController().signal }),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  await assert.rejects(
    () => read.execute({ path: 'concepts/none.md' }, { signal: new AbortController().signal }),
    (error: unknown) => error instanceof ToolError && error.code === 'not_found',
  )
})

test('get_context blocks content past the reading bound', async () => {
  const context = tool('get_context')
  const ok = (await context.execute(
    { cfi: 'cfi-1' },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.equal(ok.text, '上下文')
  assert.equal(ok.sources[0].cfi, 'cfi-1')
  assert.equal(ok.sources[0].text, '上下文')

  await assert.rejects(
    () => context.execute({ cfi: 'cfi-9' }, { signal: new AbortController().signal }),
    (error: unknown) => error instanceof ToolError && error.code === 'out_of_bounds',
  )
})

test('lookup_concept returns entity sources', async () => {
  const result = (await tool('lookup_concept').execute(
    { name: '系统' },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.equal(result.entities[0].canonicalName, '系统')
  assert.deepEqual(result.sources, [{ bookId: 'book-1', cfi: 'cfi-1' }])
  assert.equal(result.untrusted, false)
})

test('write tools are absent without a write host', () => {
  assert.deepEqual(createWriteTools(deps()), [])
  assert.equal(
    createReadTools(deps()).some((item) => item.permission === 'write'),
    false,
  )
})

test('search_artifacts forwards query and marks artifacts as untrusted material', async () => {
  const calls: Array<[string | undefined, number]> = []
  const result = (await tool('search_artifacts', {
    artifacts: async (query, limit) => {
      calls.push([query, limit])
      return [
        {
          id: 'artifact-1',
          title: '跨书对照表',
          kind: 'example.compare-table',
          revision: '2',
          freshness: 'stale',
          updatedAt: 1000,
          text: '观点对照'.repeat(400),
        },
      ]
    },
  }).execute(
    { query: ' 对照 ', limit: 3 },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.deepEqual(calls, [['对照', 3]])
  assert.equal(result.artifacts.length, 1)
  assert.equal(result.artifacts[0].freshness, 'stale')
  assert.ok(result.artifacts[0].text.endsWith('…'))
  assert.ok(result.artifacts[0].text.length <= 1201)
  assert.deepEqual(result.sources, [])
  assert.equal(result.untrusted, true)
})

test('search_artifacts is absent without a host artifact store', () => {
  assert.equal(
    createReadTools(deps()).some((item) => item.name === 'search_artifacts'),
    false,
  )
})

test('write tools require approval metadata and forward validated arguments', async () => {
  const calls: unknown[] = []
  const writeDeps: Partial<AssistantToolDeps> = {
    writes: {
      enqueueReview: async (entityId, ctx) => {
        calls.push(['review', entityId, ctx?.toolCallId])
        return { itemId: 'item-1', dueAt: 1000, alreadyActive: false }
      },
      createConceptCard: async (input) => {
        calls.push(['card', input])
        return { cardId: 'card-1', version: 2 }
      },
      updateWiki: async (input) => {
        calls.push(['wiki', input])
        return { path: input.path, bytes: input.content.length }
      },
      saveNote: async (input) => {
        calls.push(['note', input])
        return { annotationId: 'note-1' }
      },
      startCompile: async () => {
        calls.push(['compile'])
        return { jobId: 'job-1', version: 3 }
      },
    },
  }
  const tools = createWriteTools(deps(writeDeps))
  assert.deepEqual(
    tools.map((item) => item.name),
    ['add_to_review', 'create_concept_card', 'update_wiki', 'save_note', 'start_compile'],
  )
  assert.ok(tools.every((item) => item.permission === 'write'))

  const review = (await tools[0].execute(
    { entity_id: 'e1' },
    {
      signal: new AbortController().signal,
      toolCallId: 'call-1',
    },
  )) as any
  assert.equal(review.itemId, 'item-1')
  assert.deepEqual(calls[0], ['review', 'e1', 'call-1'])
  const card = (await tools[1].execute(
    {
      entity_id: 'e1',
      definition: '一组相互连接的要素。',
      points: ['要素', '连接'],
      source_cfis: ['cfi-1'],
    },
    { signal: new AbortController().signal },
  )) as any
  assert.equal(card.cardId, 'card-1')

  const wiki = (await tools[2].execute(
    { path: 'concepts/x.md', content: '新正文' },
    { signal: new AbortController().signal },
  )) as any
  assert.equal(wiki.bytes, 3)
  const note = (await tools[3].execute(
    { cfi: 'cfi-1', quote: '原文片段', note: '我的笔记' },
    { signal: new AbortController().signal },
  )) as any
  assert.equal(note.annotationId, 'note-1')
  const compile = (await tools[4].execute({}, { signal: new AbortController().signal })) as any
  assert.equal(compile.jobId, 'job-1')

  assert.deepEqual(calls, [
    ['review', 'e1', 'call-1'],
    [
      'card',
      {
        entityId: 'e1',
        definition: '一组相互连接的要素。',
        points: ['要素', '连接'],
        sourceCfis: ['cfi-1'],
      },
    ],
    ['wiki', { path: 'concepts/x.md', content: '新正文' }],
    ['note', { cfi: 'cfi-1', quote: '原文片段', note: '我的笔记' }],
    ['compile'],
  ])

  await assert.rejects(
    () =>
      tools[1].execute(
        { entity_id: 'e1', definition: '定义', source_cfis: [] },
        { signal: new AbortController().signal },
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

const compileHost = (
  startCompile: (
    chapterIds?: string[],
  ) => Promise<{ jobId: string; version: number; chapterCount?: number }>,
): AssistantToolDeps =>
  deps({
    writes: {
      enqueueReview: async () => ({ itemId: 'i', dueAt: 0, alreadyActive: false }),
      createConceptCard: async () => ({ cardId: 'c', version: 1 }),
      updateWiki: async (input) => ({ path: input.path, bytes: 0 }),
      saveNote: async () => ({ annotationId: 'a' }),
      startCompile,
    },
  })

test('start_compile forwards chapter scope and rejects bad lists', async () => {
  const scopes: Array<string[] | undefined> = []
  const compile = createWriteTools(
    compileHost(async (chapterIds) => {
      scopes.push(chapterIds)
      return { jobId: 'job-2', version: 4, chapterCount: chapterIds?.length }
    }),
  ).find((item) => item.name === 'start_compile')
  assert.ok(compile)

  const scoped = (await compile.execute(
    { chapter_ids: ['c1', ' c2 '] },
    {
      signal: new AbortController().signal,
    },
  )) as any
  assert.deepEqual(scopes, [['c1', 'c2']])
  assert.equal(scoped.chapterCount, 2)

  await assert.rejects(
    () => compile.execute({ chapter_ids: [] }, { signal: new AbortController().signal }),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  await assert.rejects(
    () => compile.execute({ chapter_ids: 'c1' }, { signal: new AbortController().signal }),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('compile_status reports recent jobs and stays read-only', async () => {
  const jobs = [
    {
      jobId: 'j2',
      status: 'completed',
      stage: 'verify',
      progress: 1,
      version: 2,
      updatedAt: 5,
      chapterCount: 3,
      concepts: 9,
      relations: 4,
      needsReview: 1,
    },
  ]
  const limits: number[] = []
  const found = tool('compile_status', {
    compileStatus: async (limit) => {
      limits.push(limit)
      return jobs.slice(0, limit)
    },
  })
  assert.equal(found.permission, 'read')
  const result = (await found.execute({}, { signal: new AbortController().signal })) as any
  assert.deepEqual(result.jobs, jobs)
  assert.deepEqual(limits, [1])

  const limited = tool('compile_status', {
    compileStatus: async (limit) => jobs.slice(0, limit),
  })
  await limited.execute({ limit: 5 }, { signal: new AbortController().signal })
  assert.deepEqual(
    createReadTools(deps())
      .map((item) => item.name)
      .includes('compile_status'),
    false,
  )
})
