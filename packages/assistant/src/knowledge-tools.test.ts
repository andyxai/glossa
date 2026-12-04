import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_KNOWLEDGE_PAGE_CHARS,
  UNREAD_FOLD_MARKER,
  createKnowledgeReadTools,
  type KnowledgeInvoke,
  type KnowledgeToolDeps,
} from './knowledge-tools.ts'
import { ToolError, createReadTools, type AssistantToolDeps } from './tools.ts'

const signal = () => ({ signal: new AbortController().signal })

interface InvokeCall {
  command: string
  args: Record<string, unknown>
}

/** 注入式 invoke stub：按命令返回固定载荷，不启动 Tauri。 */
const stubInvoke = (responses: {
  search?: unknown
  page?: unknown
}): KnowledgeInvoke & { calls: InvokeCall[] } => {
  const calls: InvokeCall[] = []
  const invoke = (async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    if (command === 'knowledge_search') return responses.search ?? []
    if (command === 'knowledge_read_page') return responses.page ?? null
    throw new Error(`未预期的命令：${command}`)
  }) as KnowledgeInvoke & { calls: InvokeCall[] }
  invoke.calls = calls
  return invoke
}

const tools = (deps: KnowledgeToolDeps) => {
  const list = createKnowledgeReadTools(deps)
  const find = (name: string) => {
    const found = list.find((item) => item.name === name)
    assert.ok(found, name)
    return found
  }
  return { list, find }
}

const pageOf = (overrides: Record<string, unknown> = {}) => ({
  path: 'concepts/system.md',
  title: '系统',
  content: '# 系统\n\n系统是整体。',
  anchors: ['epubcfi(/6/4!/4/2)'],
  stale: false,
  folded: false,
  truncated: false,
  originalChars: 18,
  ...overrides,
})

test('knowledge tools are registered alongside the existing read tools', () => {
  const deps: AssistantToolDeps = {
    bookId: 'book-1',
    searchText: async () => [],
    searchAnnotations: async () => [],
    readWiki: async () => null,
    getContext: async () => null,
    lookupConcept: async () => [],
    knowledge: { invoke: stubInvoke({}) },
  }
  const names = createReadTools(deps).map((item) => item.name)
  assert.deepEqual(names.slice(-2), ['knowledge_search', 'knowledge_read_page'])
  // 未注入知识索引时不注册，旧宿主行为不变。
  const legacy = createReadTools({ ...deps, knowledge: undefined }).map((item) => item.name)
  assert.equal(legacy.includes('knowledge_search'), false)
})

test('scope is validated and only book/domain/library are accepted', async () => {
  const { find } = tools({ invoke: stubInvoke({}), bookId: 'book-1' })
  for (const scope of ['everything', '', 'Book', undefined]) {
    await assert.rejects(
      () => find('knowledge_search').execute({ scope, query: '系统' }, signal()),
      (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
    )
  }
  // 全库 scope 不需要 ownerId。
  const ok = (await find('knowledge_search').execute(
    { scope: 'library', query: '系统' },
    signal(),
  )) as any
  assert.equal(ok.scope, 'library')
  assert.equal(ok.ownerId, null)
})

test('book and domain scopes refuse to run without an ownerId', async () => {
  const { find } = tools({ invoke: stubInvoke({}) })
  await assert.rejects(
    () => find('knowledge_search').execute({ scope: 'book', query: '系统' }, signal()),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'invalid_arguments' &&
      /ownerId/.test(error.message),
  )
  await assert.rejects(
    () => find('knowledge_read_page').execute({ scope: 'domain', path: 'index.md' }, signal()),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'invalid_arguments' &&
      /ownerId/.test(error.message),
  )
  // 空白 ownerId 也不能当成“全库”。
  await assert.rejects(
    () =>
      find('knowledge_read_page').execute(
        { scope: 'domain', ownerId: '   ', path: 'index.md' },
        signal(),
      ),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('book scope hides domain pages and other books', async () => {
  const invoke = stubInvoke({
    search: [
      { path: 'concepts/a.md', title: 'A', snippet: '甲', bookId: 'book-1' },
      { path: 'domains/d/index.md', title: '领域页', domainId: 'dom-1' },
      { path: 'concepts/b.md', title: 'B', bookId: 'book-2' },
      { path: 'concepts/c.md', title: 'C', bookId: 'book-1', scope: 'library' },
      { path: 'concepts/d.md', title: 'D', bookId: 'book-1', scope: 'book', ownerId: 'book-2' },
    ],
  })
  const { find } = tools({ invoke, bookId: 'book-1' })
  const result = (await find('knowledge_search').execute(
    { scope: 'book', query: '系统' },
    signal(),
  )) as any
  assert.deepEqual(
    result.hits.map((hit: any) => hit.path),
    ['concepts/a.md'],
  )
  assert.equal(result.hits[0].stale, false)
  assert.equal(result.hits[0].not_indexed, false)
  assert.equal(invoke.calls[0].command, 'knowledge_search')
  assert.equal(invoke.calls[0].args.ownerId, 'book-1')
  assert.equal(invoke.calls[0].args.scope, 'book')
})

test('domain scope keeps own pages and member book pages only', async () => {
  const invoke = stubInvoke({
    search: [
      {
        path: 'domains/d/index.md',
        title: '领域',
        domainId: 'dom-1',
        scope: 'domain',
        ownerId: 'dom-1',
      },
      {
        path: 'domains/e/index.md',
        title: '别的领域',
        domainId: 'dom-2',
        scope: 'domain',
        ownerId: 'dom-2',
      },
      { path: 'concepts/m.md', title: '成员书页', bookId: 'book-9', scope: 'book' },
      { path: 'concepts/x.md', title: '越界书页', bookId: 'book-9', scope: 'library' },
    ],
  })
  const { find } = tools({ invoke })
  const result = (await find('knowledge_search').execute(
    { scope: 'domain', ownerId: 'dom-1', query: '系统' },
    signal(),
  )) as any
  assert.deepEqual(
    result.hits.map((hit: any) => hit.path),
    ['domains/d/index.md', 'concepts/m.md'],
  )
})

test('search defaults to six hits and truncates each snippet to 400 chars', async () => {
  const many = Array.from({ length: 9 }, (_, index) => ({
    path: `concepts/${index}.md`,
    title: `页 ${index}`,
    snippet: '甲'.repeat(900),
    bookId: 'book-1',
  }))
  const { find } = tools({ invoke: stubInvoke({ search: many }), bookId: 'book-1' })
  const result = (await find('knowledge_search').execute(
    { scope: 'book', query: '甲' },
    signal(),
  )) as any
  assert.equal(result.hits.length, 6)
  assert.equal(result.hits[0].snippet.length, 401) // 400 字 + 省略号
  assert.ok(result.hits[0].snippet.endsWith('…'))
  assert.equal(result.hits[0].anchors.length, 0)
  assert.equal(result.untrusted, true)
})

test('marks degraded search as not_indexed', async () => {
  const { find } = tools({
    invoke: stubInvoke({ search: [{ path: 'index.md', title: '首页', notIndexed: true }] }),
    bookId: 'book-1',
  })
  const result = (await find('knowledge_search').execute(
    { scope: 'book', query: '甲' },
    signal(),
  )) as any
  assert.equal(result.hits[0].not_indexed, true)
  assert.equal(result.not_indexed, true)
})

test('read page truncates at 40000 chars and reports the original length', async () => {
  const content = '字'.repeat(MAX_KNOWLEDGE_PAGE_CHARS + 5000)
  const { find } = tools({
    invoke: stubInvoke({ page: pageOf({ content, originalChars: content.length }) }),
    bookId: 'book-1',
  })
  const result = (await find('knowledge_read_page').execute(
    { scope: 'book', path: 'concepts/system.md' },
    signal(),
  )) as any
  assert.equal(result.truncated, true)
  assert.equal(result.content.length, MAX_KNOWLEDGE_PAGE_CHARS)
  assert.equal(result.originalChars, content.length)
  assert.equal(result.folded, false)
  assert.equal(result.path, 'concepts/system.md')
})

test('read page keeps short content intact and surfaces not_found', async () => {
  const { find } = tools({
    invoke: stubInvoke({ page: pageOf() }),
    bookId: 'book-1',
  })
  const result = (await find('knowledge_read_page').execute(
    { scope: 'book', path: 'concepts/system.md' },
    signal(),
  )) as any
  assert.equal(result.truncated, false)
  assert.equal(result.originalChars, 18)
  assert.deepEqual(result.anchors, ['epubcfi(/6/4!/4/2)'])

  const empty = tools({ invoke: stubInvoke({ page: null }), bookId: 'book-1' })
  await assert.rejects(
    () =>
      empty
        .find('knowledge_read_page')
        .execute({ scope: 'book', path: 'concepts/none.md' }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'not_found',
  )
  await assert.rejects(
    () =>
      empty.find('knowledge_read_page').execute({ scope: 'book', path: '../secret.md' }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

test('read page folds evidence past the reader CFI', async () => {
  const invoke = stubInvoke({
    page: pageOf({
      content: [
        '# 系统',
        '',
        '## 出处',
        '',
        '- epubcfi(/6/2!/4/2)',
        '- epubcfi(/6/14!/4/2)',
        '- epubcfi(/6/16!/4/8)',
        '',
      ].join('\n'),
      anchors: ['epubcfi(/6/2!/4/2)', 'epubcfi(/6/14!/4/2)', 'epubcfi(/6/16!/4/8)'],
    }),
  })
  const { find } = tools({ invoke, bookId: 'book-1' })
  const result = (await find('knowledge_read_page').execute(
    {
      scope: 'book',
      path: 'concepts/system.md',
      readerCfi: 'epubcfi(/6/6!/4/2)',
      readingProgress: 0.5,
    },
    signal(),
  )) as any
  assert.equal(result.folded, true)
  assert.match(result.foldedReason, /阅读位置/)
  assert.ok(result.content.includes('epubcfi(/6/2!/4/2)'))
  assert.equal(result.content.includes('epubcfi(/6/14!/4/2)'), false)
  assert.equal(result.content.split(UNREAD_FOLD_MARKER).length - 1, 1)
  assert.equal(invoke.calls[0].args.readerCfi, 'epubcfi(/6/6!/4/2)')
  assert.equal(invoke.calls[0].args.readingProgress, 0.5)
})

test('read page folds a whole unread chapter page', async () => {
  const { find } = tools({
    invoke: stubInvoke({
      page: pageOf({
        path: 'chapters/12.md',
        title: '第十二章',
        content: '# 第十二章\n\n## 本章概念\n\n- 结论\n\n## 锚点\n\n- epubcfi(/6/30!/4/2)\n',
        anchors: ['epubcfi(/6/30!/4/2)'],
      }),
    }),
    bookId: 'book-1',
  })
  const result = (await find('knowledge_read_page').execute(
    { scope: 'book', path: 'chapters/12.md', readerCfi: 'epubcfi(/6/6!/4/2)' },
    signal(),
  )) as any
  assert.equal(result.folded, true)
  assert.match(result.foldedReason, /尚未读到/)
  assert.ok(result.content.startsWith('# 第十二章'))
  assert.ok(result.content.includes(UNREAD_FOLD_MARKER))
  assert.equal(result.content.includes('结论'), false)
})

test('read page does not fold without a reading position', async () => {
  const content = '# 系统\n\n- epubcfi(/6/14!/4/2)\n'
  const { find } = tools({
    invoke: stubInvoke({
      page: pageOf({ path: 'chapters/12.md', content, anchors: ['epubcfi(/6/14!/4/2)'] }),
    }),
    bookId: 'book-1',
  })
  for (const args of [
    { scope: 'book', path: 'chapters/12.md' },
    { scope: 'book', path: 'chapters/12.md', readingProgress: 1 },
    { scope: 'library', path: 'chapters/12.md', readerCfi: 'epubcfi(/6/2!/4/2)' },
  ]) {
    const result = (await find('knowledge_read_page').execute(args, signal())) as any
    assert.equal(result.folded, false)
    assert.equal(result.content.includes(UNREAD_FOLD_MARKER), false)
  }
})

test('host-side folding is reported with a reason', async () => {
  const { find } = tools({
    invoke: stubInvoke({
      page: pageOf({
        content: `# 系统\n\n${UNREAD_FOLD_MARKER}\n`,
        folded: true,
      }),
    }),
    bookId: 'book-1',
  })
  const result = (await find('knowledge_read_page').execute(
    { scope: 'book', path: 'concepts/system.md', readingProgress: 0.2 },
    signal(),
  )) as any
  assert.equal(result.folded, true)
  assert.match(result.foldedReason, /宿主/)
  assert.ok(result.content.includes(UNREAD_FOLD_MARKER))
})

test('knowledge tools are read-only and expose no write parameters', () => {
  const { list } = tools({ invoke: stubInvoke({}), bookId: 'book-1' })
  assert.deepEqual(
    list.map((item) => item.name),
    ['knowledge_search', 'knowledge_read_page'],
  )
  assert.ok(list.every((item) => item.permission === 'read'))
  for (const item of list) {
    assert.doesNotMatch(item.name, /write|update|save|apply|delete|merge|create/)
    const properties = Object.keys(
      (item.parameters as { properties: Record<string, unknown> }).properties,
    )
    assert.deepEqual(properties.includes('ops'), false)
    assert.deepEqual(properties.includes('baseHash'), false)
  }
  const search = list[0].parameters as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(search.required, ['scope', 'query'])
  const read = list[1].parameters as { properties: Record<string, unknown>; required: string[] }
  assert.deepEqual(read.required, ['scope', 'path'])
  assert.equal((read.properties.readerCfi as { type: string }).type, 'string')
  assert.equal((read.properties.readingProgress as { type: string }).type, 'number')
})
