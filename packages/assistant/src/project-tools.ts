/**
 * 项目读工具：让助手看到“有哪些学习项目、每个项目绑了哪些书、某本书的章目录”。
 *
 * 只读：不读正文、不写任何表。写工具（建项目、改书单、归档、删除）单独注册，
 * 全部需要用户确认并记入工具审计。
 */
import type { ToolExecutor } from './events.ts'
import type { KnowledgeInvoke } from './knowledge-tools.ts'
import { ToolError } from './tools.ts'

export const PROJECT_LIST_COMMAND = 'learning_projects_list'
export const PROJECT_GET_COMMAND = 'learning_project_get'
export const BOOK_LIST_COMMAND = 'list_books'
export const CHAPTER_LIST_COMMAND = 'list_chapters'

export const MAX_PROJECTS = 50
export const MAX_BOOKS = 200
export const MAX_CHAPTERS = 400

const MAX_TITLE = 200
const MAX_GOAL = 500
const MAX_QUERY = 120

export interface ProjectToolDeps {
  invoke: KnowledgeInvoke
  /** 当前项目；project_get 未显式给 projectId 时回退。 */
  projectId?: string
  /** 当前书；book_chapters 未显式给 bookId 时回退。 */
  bookId?: string
}

interface ProjectBookView {
  bookId: string
  title: string
  author: string | null
  role: string
  fraction: number
  chapterCount: number
  readChapters: number
  due: number
  pendingChecks: number
  nextChapterLabel: string | null
}

interface ProjectView {
  projectId: string
  title: string
  goal: string
  kind: string
  status: string
  bookCount: number
  chapterCount: number
  readChapters: number
  solidPlus: number
  due: number
  pendingChecks: number
  books: ProjectBookView[]
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const asRows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asRecord) : []

const str = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const optionalStr = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value : null

const truncate = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, limit)}…` : value

const stringArg = (
  args: Record<string, unknown>,
  name: string,
  required = true,
): string | undefined => {
  const value = args[name]
  if (value === undefined || value === null) {
    if (required) throw new ToolError('invalid_arguments', `缺少参数 ${name}`)
    return undefined
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new ToolError('invalid_arguments', `参数 ${name} 必须是非空字符串`)
  }
  return value.trim()
}

const numberArg = (
  args: Record<string, unknown>,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number => {
  const value = args[name]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ToolError('invalid_arguments', `参数 ${name} 必须是数字`)
  }
  return Math.min(max, Math.max(min, Math.floor(value)))
}

const booleanArg = (args: Record<string, unknown>, name: string): boolean => {
  const value = args[name]
  return value === true
}

const toProjectBook = (row: Record<string, unknown>): ProjectBookView => ({
  bookId: str(row.bookId),
  title: truncate(str(row.title), MAX_TITLE),
  author: optionalStr(row.author),
  role: str(row.role, 'core'),
  fraction: Math.min(1, Math.max(0, num(row.fraction))),
  chapterCount: num(row.chapterCount),
  readChapters: num(row.readChapters),
  due: num(row.due),
  pendingChecks: num(row.pendingChecks),
  nextChapterLabel: optionalStr(row.nextChapterLabel),
})

const toProject = (row: Record<string, unknown>): ProjectView => ({
  projectId: str(row.id),
  title: truncate(str(row.title), MAX_TITLE),
  goal: truncate(str(row.goal), MAX_GOAL),
  kind: str(row.kind, 'single'),
  status: str(row.status, 'active'),
  bookCount: num(row.bookCount),
  chapterCount: num(row.chapterCount),
  readChapters: num(row.readChapters),
  solidPlus: num(row.solidPlus),
  due: num(row.due),
  pendingChecks: num(row.pendingChecks),
  books: asRows(row.books).slice(0, MAX_BOOKS).map(toProjectBook),
})

export function createProjectReadTools(deps: ProjectToolDeps): ToolExecutor[] {
  const invoke = deps.invoke
  if (typeof invoke !== 'function') return []

  const projectList: ToolExecutor = {
    name: 'project_list',
    description:
      '列出学习项目（只读）：名称、目标、书单、章数与到期数。用户问「我有哪些项目」或需要定位项目 id 时用；默认不含已归档项目，要看归档时把 includeArchived 设为 true。问项目内部书籍正文不要用它，改用 book_chapters / search_text。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        includeArchived: { type: 'boolean', description: '是否包含已归档项目' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const includeArchived = booleanArg(args, 'includeArchived')
      const rows = asRows(await invoke(PROJECT_LIST_COMMAND, { includeArchived })).map(toProject)
      return {
        kind: 'project_list',
        includeArchived,
        projects: rows.slice(0, MAX_PROJECTS),
        total: rows.length,
        sources: [],
        untrusted: true,
      }
    },
  }

  const projectGet: ToolExecutor = {
    name: 'project_get',
    description:
      '读取一个学习项目的详情（只读）：目标、书单、每本书的读完比例与到期数。用户问某个项目进展、或改书单前需要旧书单时用；不传 projectId 时用当前页面所在项目。不返回书正文，也没有到期项明细（用学习域工具）。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 id；缺省用当前项目' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const projectId = stringArg(args, 'projectId', false) ?? deps.projectId
      if (!projectId) {
        throw new ToolError('invalid_arguments', '当前页面没有项目上下文，请给出 projectId')
      }
      const row = await invoke(PROJECT_GET_COMMAND, { projectId })
      if (!row || typeof row !== 'object') {
        throw new ToolError('not_found', '项目不存在或已删除')
      }
      return {
        kind: 'project_get',
        project: toProject(asRecord(row)),
        sources: [],
        untrusted: true,
      }
    },
  }

  const libraryBooks: ToolExecutor = {
    name: 'library_books',
    description:
      '列出书库里的书（只读）：书名、作者、格式、读完比例。建项目选书、确认某本书在不在库里时用，query 按书名或作者子串过滤。不要用它搜书内正文（用 search_text）；书多时先按关键字过滤再取 id。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '书名或作者关键字；缺省列出全部' },
        limit: { type: 'number', description: '最多返回条数，1–50' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const query = (stringArg(args, 'query', false) ?? '').toLowerCase()
      if (query.length > MAX_QUERY) {
        throw new ToolError('invalid_arguments', '检索词过长')
      }
      const limit = numberArg(args, 'limit', 20, 1, 50)
      const rows = asRows(await invoke(BOOK_LIST_COMMAND, {}))
      const matched = (
        query
          ? rows.filter((row) => {
              const title = str(row.title).toLowerCase()
              const author = str(row.author).toLowerCase()
              return title.includes(query) || author.includes(query)
            })
          : rows
      ).slice(0, Math.min(limit, MAX_BOOKS))
      return {
        kind: 'library_books',
        query,
        books: matched.map((row) => ({
          bookId: str(row.id),
          title: truncate(str(row.title), MAX_TITLE),
          author: optionalStr(row.author),
          format: str(row.format),
          fraction: Math.min(1, Math.max(0, num(row.fraction))),
        })),
        total: rows.length,
        sources: [],
        untrusted: true,
      }
    },
  }

  const bookChapters: ToolExecutor = {
    name: 'book_chapters',
    description:
      '读取一本书的章目录（只读）：章序号、标题与字数。说明「这本书有几章、前几章是哪几章」或取章节 id 给 start_compile 时用。项目书单只按整本书绑定，不能只放某几章；要读正文用 get_context / search_text。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        bookId: { type: 'string', description: '书籍 id；缺省用当前书' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const bookId = stringArg(args, 'bookId', false) ?? deps.bookId
      if (!bookId) {
        throw new ToolError('invalid_arguments', '缺少 bookId')
      }
      const rows = asRows(await invoke(CHAPTER_LIST_COMMAND, { bookId }))
      return {
        kind: 'book_chapters',
        bookId,
        chapters: rows.slice(0, MAX_CHAPTERS).map((row) => ({
          chapterId: str(row.id),
          index: num(row.idx),
          label: truncate(str(row.label), MAX_TITLE),
          charCount: num(row.charCount),
        })),
        total: rows.length,
        truncated: rows.length > MAX_CHAPTERS,
        sources: [],
        untrusted: true,
      }
    },
  }

  return [projectList, projectGet, libraryBooks, bookChapters]
}
