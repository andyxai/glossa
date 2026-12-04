import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createProjectWriteTools, type ProjectWriteDeps } from './project-write-tools.ts'
import type { ToolExecutor } from './events.ts'
import { ToolError } from './tools.ts'

const signal = () => ({ signal: new AbortController().signal })

const pick = (tools: ToolExecutor[], name: string): ToolExecutor => {
  const found = tools.find((tool) => tool.name === name)
  assert.ok(found, `未注册工具 ${name}`)
  return found
}

const projectRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'lp-1',
  title: '认知科学入门',
  goal: '建立基本框架',
  status: 'active',
  domainId: 'domain-1',
  bookCount: 1,
  ...overrides,
})

const stub = (
  responses: {
    project?: unknown
    books?: unknown
    projects?: unknown
    rejectGet?: boolean
  } = {},
) => {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = []
  const invoke = async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    if (command === 'learning_project_get') {
      if (responses.rejectGet) throw new Error('项目不存在')
      return responses.project ?? null
    }
    if (command === 'list_books') return responses.books ?? []
    if (command === 'learning_projects_list') return responses.projects ?? []
    return {
      project: projectRow({ id: 'lp-new', title: '新项目', status: 'active', bookCount: 2 }),
      auditId: 'audit-1',
    }
  }
  return { calls, invoke }
}

const build = (
  responses: Parameters<typeof stub>[0] = {},
  deps: Partial<ProjectWriteDeps> = {},
) => {
  const { calls, invoke } = stub(responses)
  return { calls, tools: createProjectWriteTools({ invoke, ...deps }) }
}

test('project_create 是写工具，规范化书单并带上会话来源', async () => {
  const { calls, tools } = build({}, { sourceId: 'assistant:library' })
  const tool = pick(tools, 'project_create')
  assert.equal(tool.permission, 'write')

  const result = (await tool.execute(
    {
      title: ' 认知科学入门 ',
      goal: ' 建立框架 ',
      books: [{ bookId: 'b1' }, { bookId: 'b2', role: 'reference' }],
    },
    signal(),
  )) as {
    projectId: string
    auditId: string
    bookCount: number
    untrusted: boolean
  }

  assert.equal(calls[0]?.command, 'learning_tool_project_create')
  assert.deepEqual(calls[0]?.args, {
    input: {
      title: '认知科学入门',
      goal: '建立框架',
      books: [
        { bookId: 'b1', role: 'core' },
        { bookId: 'b2', role: 'reference' },
      ],
    },
    sourceId: 'assistant:library',
    toolCallId: null,
  })
  assert.equal(result.projectId, 'lp-new')
  assert.equal(result.auditId, 'audit-1')
  assert.equal(result.bookCount, 2)
  assert.equal(result.untrusted, false)
})

test('project_create 透传 toolCallId 供宿主幂等', async () => {
  const { calls, tools } = build({}, { sourceId: 's1' })
  await pick(tools, 'project_create').execute(
    { title: '幂等项目', books: [{ bookId: 'b1' }] },
    { signal: new AbortController().signal, toolCallId: 'call-9' },
  )
  assert.equal(calls[0]?.args.toolCallId, 'call-9')
})

test('project_create 拒绝空书单、重复书目与非法角色', async () => {
  const { tools } = build()
  const create = pick(tools, 'project_create')

  await assert.rejects(
    () => create.execute({ title: '项目', books: [] }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
  await assert.rejects(
    () => create.execute({ title: '项目', books: [{ bookId: 'b1' }, { bookId: 'b1' }] }, signal()),
    (error: unknown) => error instanceof ToolError && /重复/.test(error.message),
  )
  await assert.rejects(
    () => create.execute({ title: '项目', books: [{ bookId: 'b1', role: 'main' }] }, signal()),
    (error: unknown) => error instanceof ToolError && /core/.test(error.message),
  )
  await assert.rejects(
    () => create.execute({ books: [{ bookId: 'b1' }] }, signal()),
    (error: unknown) => error instanceof ToolError && /title/.test(error.message),
  )
})

test('project_update 先读现值再合并，保留领域与未修改字段', async () => {
  const { calls, tools } = build(
    {
      project: projectRow({
        title: '旧名称',
        goal: '旧目标',
        status: 'active',
        domainId: 'domain-1',
      }),
    },
    { projectId: 'lp-1' },
  )
  await pick(tools, 'project_update').execute({ title: '新名称' }, signal())

  assert.equal(calls[0]?.command, 'learning_project_get')
  assert.deepEqual(calls[0]?.args, { projectId: 'lp-1' })
  assert.equal(calls[1]?.command, 'learning_tool_project_update')
  assert.deepEqual(calls[1]?.args, {
    input: {
      id: 'lp-1',
      title: '新名称',
      goal: '旧目标',
      domainId: 'domain-1',
      status: 'active',
    },
    sourceId: undefined,
    toolCallId: null,
  })
})

test('project_update 支持归档，没给字段或没项目时报错', async () => {
  const { calls, tools } = build({ project: projectRow() }, { projectId: 'lp-1' })
  await pick(tools, 'project_update').execute({ status: 'archived' }, signal())
  const input = calls[1]?.args.input as { status: string; title: string }
  assert.equal(input.status, 'archived')
  assert.equal(input.title, '认知科学入门')

  const { tools: bare } = build({ project: projectRow() })
  await assert.rejects(
    () => pick(bare, 'project_update').execute({}, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )

  const missing = build({ project: null }, { projectId: 'lp-gone' })
  await assert.rejects(
    () => pick(missing.tools, 'project_update').execute({ goal: '新目标' }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'not_found',
  )
})

test('project_books_set 整体替换并缺省用当前项目', async () => {
  const { calls, tools } = build({}, { projectId: 'lp-current', sourceId: 'assistant:library' })
  await pick(tools, 'project_books_set').execute(
    { books: [{ bookId: 'b3', role: 'reference' }] },
    signal(),
  )
  assert.equal(calls[0]?.command, 'learning_tool_project_books_set')
  assert.deepEqual(calls[0]?.args, {
    input: {
      projectId: 'lp-current',
      books: [{ bookId: 'b3', role: 'reference' }],
    },
    sourceId: 'assistant:library',
    toolCallId: null,
  })

  const { tools: bare } = build()
  await assert.rejects(
    () => pick(bare, 'project_books_set').execute({ books: [{ bookId: 'b1' }] }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})

const bookRow = (id: string, title: string) => ({
  id,
  title,
  author: '',
  format: 'epub',
  fraction: 0,
})

test('project_books_set 允许用书名定位书籍，工具自己解析成 id', async () => {
  const { calls, tools } = build(
    {
      books: [bookRow('b-moby', 'Moby-Dick'), bookRow('b-kusamakura', '草枕（IDPF 竖排样例）')],
    },
    { projectId: 'lp-1' },
  )
  const result = (await pick(tools, 'project_books_set').execute(
    { books: [{ title: '《Moby-Dick》' }] },
    signal(),
  )) as { projectId: string }

  assert.equal(calls[0]?.command, 'list_books')
  assert.deepEqual(calls[1]?.args, {
    input: { projectId: 'lp-1', books: [{ bookId: 'b-moby', role: 'core' }] },
    sourceId: undefined,
    toolCallId: null,
  })
  assert.equal(result.projectId, 'lp-new')
})

test('书名解析不到时列出候选，而不是让模型继续猜', async () => {
  const { tools } = build({ books: [bookRow('b-moby', 'Moby-Dick')] }, { projectId: 'lp-1' })
  await assert.rejects(
    () => pick(tools, 'project_books_set').execute({ books: [{ title: '白鲸' }] }, signal()),
    (error: unknown) =>
      error instanceof ToolError &&
      error.code === 'not_found' &&
      /现有书籍/.test(error.message) &&
      /Moby-Dick/.test(error.message),
  )
})

test('project_update 可以用项目名定位，且无需页面上下文', async () => {
  const { calls, tools } = build({
    projects: [projectRow({ id: 'lp-2', title: '双书走查' })],
  })
  await pick(tools, 'project_update').execute(
    { projectTitle: '双书走查', status: 'archived' },
    signal(),
  )

  assert.equal(calls[0]?.command, 'learning_project_get')
  assert.equal(calls[1]?.command, 'learning_projects_list')
  assert.equal((calls[2]?.args.input as { id: string }).id, 'lp-2')
  assert.equal((calls[2]?.args.input as { status: string }).status, 'archived')
})

test('项目名解析在 Rust 报“项目不存在”时仍能继续按名字找', async () => {
  const { calls, tools } = build({
    rejectGet: true,
    projects: [projectRow({ id: 'lp-9', title: '双书走查' })],
  })
  await pick(tools, 'project_update').execute(
    { projectTitle: '双书走查', status: 'archived' },
    signal(),
  )
  assert.equal((calls.at(-1)?.args.input as { id: string }).id, 'lp-9')
})
