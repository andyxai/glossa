import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CHAPTERS,
  MAX_PROJECTS,
  createProjectReadTools,
  type ProjectToolDeps,
} from './project-tools.ts'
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
  goal: '建立认知科学的基本框架',
  kind: 'multi',
  status: 'active',
  bookCount: 2,
  chapterCount: 18,
  readChapters: 7,
  solidPlus: 12,
  due: 3,
  pendingChecks: 1,
  books: [
    {
      bookId: 'book-1',
      title: '认知负荷与学习',
      author: '某人',
      role: 'core',
      fraction: 0.62,
      chapterCount: 9,
      readChapters: 6,
      due: 2,
      pendingChecks: 1,
      nextChapterLabel: '第 7 章',
    },
  ],
  ...overrides,
})

const stub = (responses: {
  projects?: unknown
  project?: unknown
  books?: unknown
  chapters?: unknown
}) => {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = []
  const invoke = async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    switch (command) {
      case 'learning_projects_list':
        return responses.projects ?? []
      case 'learning_project_get':
        return responses.project ?? null
      case 'list_books':
        return responses.books ?? []
      case 'list_chapters':
        return responses.chapters ?? []
      default:
        throw new Error(`未登记命令 ${command}`)
    }
  }
  return { calls, invoke }
}

const build = (responses: Parameters<typeof stub>[0], deps: Partial<ProjectToolDeps> = {}) => {
  const { calls, invoke } = stub(responses)
  return { calls, tools: createProjectReadTools({ invoke, ...deps }) }
}

test('project_list 透传 includeArchived 并截断到上限', async () => {
  const rows = Array.from({ length: MAX_PROJECTS + 5 }, (_, index) =>
    projectRow({ id: `lp-${index}` }),
  )
  const { calls, tools } = build({ projects: rows })
  const result = (await pick(tools, 'project_list').execute(
    { includeArchived: true },
    signal(),
  )) as {
    projects: Array<{ projectId: string; books: Array<{ bookId: string }> }>
    total: number
    includeArchived: boolean
    untrusted: boolean
  }

  assert.equal(calls[0]?.command, 'learning_projects_list')
  assert.deepEqual(calls[0]?.args, { includeArchived: true })
  assert.equal(result.includeArchived, true)
  assert.equal(result.projects.length, MAX_PROJECTS)
  assert.equal(result.total, rows.length)
  assert.equal(result.projects[0]?.books[0]?.bookId, 'book-1')
  assert.equal(result.untrusted, true)
})

test('project_list 缺省不带归档项目', async () => {
  const { calls, tools } = build({ projects: [projectRow()] })
  await pick(tools, 'project_list').execute({}, signal())
  assert.deepEqual(calls[0]?.args, { includeArchived: false })
})

test('project_get 缺省用当前项目，项目不存在时报 not_found', async () => {
  const { calls, tools } = build({ project: projectRow() }, { projectId: 'lp-current' })
  const result = (await pick(tools, 'project_get').execute({}, signal())) as {
    project: { projectId: string; books: Array<{ title: string }> }
  }
  assert.deepEqual(calls[0]?.args, { projectId: 'lp-current' })
  assert.equal(result.project.projectId, 'lp-1')
  assert.equal(result.project.books[0]?.title, '认知负荷与学习')

  const missing = build({ project: null }, {})
  await assert.rejects(
    () => pick(missing.tools, 'project_get').execute({}, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )

  const gone = build({ project: null })
  await assert.rejects(
    () => pick(gone.tools, 'project_get').execute({ projectId: 'lp-x' }, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'not_found',
  )
})

test('library_books 按书名或作者过滤并遵守 limit', async () => {
  const { tools } = build({
    books: [
      { id: 'b1', title: '认知负荷与学习', author: 'A', format: 'epub', fraction: 0.5 },
      { id: 'b2', title: '深度工作', author: 'B', format: 'pdf', fraction: 0.2 },
      { id: 'b3', title: '学习之道', author: '认知科学作者', format: 'txt', fraction: 0 },
    ],
  })
  const byTitle = (await pick(tools, 'library_books').execute(
    { query: '认知', limit: 1 },
    signal(),
  )) as { books: Array<{ bookId: string }>; total: number }
  assert.deepEqual(
    byTitle.books.map((book) => book.bookId),
    ['b1'],
  )
  assert.equal(byTitle.total, 3)

  const byAuthor = (await pick(tools, 'library_books').execute(
    { query: '认知科学作者' },
    signal(),
  )) as { books: Array<{ bookId: string }> }
  assert.deepEqual(
    byAuthor.books.map((book) => book.bookId),
    ['b3'],
  )
})

test('book_chapters 缺省用当前书，超过上限时标记 truncated', async () => {
  const chapters = Array.from({ length: MAX_CHAPTERS + 3 }, (_, index) => ({
    id: `c-${index}`,
    idx: index,
    label: `第 ${index + 1} 章`,
    charCount: 1200 + index,
  }))
  const { calls, tools } = build({ chapters }, { bookId: 'book-current' })
  const result = (await pick(tools, 'book_chapters').execute({}, signal())) as {
    bookId: string
    chapters: Array<{ chapterId: string; index: number; label: string }>
    total: number
    truncated: boolean
  }

  assert.deepEqual(calls[0]?.args, { bookId: 'book-current' })
  assert.equal(result.bookId, 'book-current')
  assert.equal(result.chapters.length, MAX_CHAPTERS)
  assert.equal(result.total, chapters.length)
  assert.equal(result.truncated, true)
  assert.equal(result.chapters[0]?.index, 0)
  assert.equal(result.chapters[0]?.label, '第 1 章')

  const withoutBook = build({ chapters: [] })
  await assert.rejects(
    () => pick(withoutBook.tools, 'book_chapters').execute({}, signal()),
    (error: unknown) => error instanceof ToolError && error.code === 'invalid_arguments',
  )
})
