/**
 * 项目写工具：建项目、改目标/归档、换书单。
 *
 * 全部标成 write，执行前由 humanInTheLoop 中断等用户确认；
 * 每次写入在 Rust 侧记一条 tool_audit，可在助手面板撤销。
 * 删除不在工具里开放：归档已能表达“先不学”，删项目留给界面。
 */
import type { ToolExecutor } from './events.ts'
import type { KnowledgeInvoke } from './knowledge-tools.ts'
import { BOOK_LIST_COMMAND, PROJECT_GET_COMMAND, PROJECT_LIST_COMMAND } from './project-tools.ts'
import { ToolError } from './tools.ts'

export const TOOL_PROJECT_CREATE_COMMAND = 'learning_tool_project_create'
export const TOOL_PROJECT_UPDATE_COMMAND = 'learning_tool_project_update'
export const TOOL_PROJECT_BOOKS_COMMAND = 'learning_tool_project_books_set'

export const MAX_PROJECT_TITLE = 120
export const MAX_PROJECT_GOAL = 500
export const MAX_PROJECT_BOOKS = 200

export interface ProjectWriteDeps {
  invoke: KnowledgeInvoke
  /** 当前项目；update / books_set 未显式给 projectId 时回退。 */
  projectId?: string
  /** 助手会话 id，写进审计的 source_id，便于追到哪一轮对话。 */
  sourceId?: string
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const str = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback

const optionalText = (
  args: Record<string, unknown>,
  name: string,
  limit: number,
): string | undefined => {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new ToolError('invalid_arguments', `参数 ${name} 必须是字符串`)
  }
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length > limit) {
    throw new ToolError('invalid_arguments', `参数 ${name} 最多 ${limit} 字`)
  }
  return trimmed
}

const requiredText = (args: Record<string, unknown>, name: string, limit: number): string => {
  const value = optionalText(args, name, limit)
  if (!value) throw new ToolError('invalid_arguments', `缺少参数 ${name}`)
  return value
}

interface BookInput {
  bookId?: string
  title?: string
  role: 'core' | 'reference'
}

/** 书名比对只看文字：全半角括号、书名号、空白与常见标点都不参与匹配。 */
const normalizeName = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[\s\u3000《》「」『』"'“”‘’·・:：,，.。!！?？_\-—–()（）[\]【】]+/g, '')

const asRows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asRecord) : []

const parseBooks = (args: Record<string, unknown>): BookInput[] => {
  const value = args.books
  if (!Array.isArray(value)) {
    throw new ToolError('invalid_arguments', '参数 books 必须是数组')
  }
  if (value.length === 0) {
    throw new ToolError('invalid_arguments', '项目至少需要一本书')
  }
  if (value.length > MAX_PROJECT_BOOKS) {
    throw new ToolError('invalid_arguments', `一个项目最多 ${MAX_PROJECT_BOOKS} 本书`)
  }
  const seen = new Set<string>()
  return value.map((item) => {
    const row = asRecord(item)
    const bookId = str(row.bookId).trim()
    const title = str(row.title).trim()
    if (!bookId && !title) {
      throw new ToolError('invalid_arguments', 'books 里每项都需要 bookId 或 title')
    }
    if (bookId.length > 128) {
      throw new ToolError('invalid_arguments', '书籍 id 过长')
    }
    if (title.length > MAX_PROJECT_TITLE) {
      throw new ToolError('invalid_arguments', '书名过长')
    }
    const key = bookId || `title:${normalizeName(title)}`
    if (seen.has(key)) {
      throw new ToolError('invalid_arguments', `书籍 ${title || bookId} 重复出现`)
    }
    seen.add(key)
    const role = row.role === undefined || row.role === null ? 'core' : str(row.role)
    if (role !== 'core' && role !== 'reference') {
      throw new ToolError('invalid_arguments', 'role 只能是 core 或 reference')
    }
    return {
      ...(bookId ? { bookId } : {}),
      ...(title ? { title } : {}),
      role,
    }
  })
}

const writeResult = (
  kind: string,
  raw: unknown,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => {
  const project = asRecord(asRecord(raw).project)
  return {
    kind,
    projectId: str(project.id),
    title: str(project.title),
    status: str(project.status, 'active'),
    bookCount: Number(project.bookCount ?? 0),
    auditId: str(asRecord(raw).auditId),
    ...extra,
    sources: [],
    untrusted: false,
  }
}

export function createProjectWriteTools(deps: ProjectWriteDeps): ToolExecutor[] {
  const invoke = deps.invoke
  if (typeof invoke !== 'function') return []

  /**
   * 上一轮的工具结果不会进入下一轮对话，模型手里常常只有书名/项目名。
   * 所以显式给了名字时按名字解析；解析不到就把候选列出来，模型能自己改对。
   */
  const resolveBooks = async (books: BookInput[]): Promise<BookInput[]> => {
    if (books.every((book) => book.bookId)) return books
    const rows = asRows(await invoke(BOOK_LIST_COMMAND, {}))
    const titles = rows
      .slice(0, 12)
      .map((row) => `《${str(row.title)}》`)
      .join('、')
    return books.map((book) => {
      if (book.bookId) return book
      const wanted = normalizeName(book.title ?? '')
      const exact = rows.filter((row) => normalizeName(str(row.title)) === wanted)
      const loose =
        exact.length > 0
          ? exact
          : rows.filter((row) => {
              const title = normalizeName(str(row.title))
              return title.includes(wanted) || wanted.includes(title)
            })
      if (loose.length === 1) {
        return { bookId: str(loose[0].id), role: book.role }
      }
      if (loose.length > 1) {
        const names = loose.map((row) => `《${str(row.title)}》`).join('、')
        throw new ToolError(
          'invalid_arguments',
          `书库里有 ${loose.length} 本匹配「${book.title}」：${names}；请改用 bookId`,
        )
      }
      throw new ToolError(
        'not_found',
        `书库里没有「${book.title}」${titles ? `；现有书籍：${titles}` : ''}`,
      )
    })
  }

  /** 显式给的 projectId 也可能是项目名；项目名解析能避免模型编造 id。 */
  const resolveProject = async (
    projectId: string | undefined,
    projectTitle: string | undefined,
  ): Promise<{ id: string; project: Record<string, unknown> } | undefined> => {
    const ref = projectId ?? projectTitle
    if (!ref) return undefined
    // Rust 侧找不到项目时是返回错误而不是空值，这里当作“没按 id 命中”继续按名字找。
    let direct: Record<string, unknown> = {}
    try {
      direct = asRecord(await invoke(PROJECT_GET_COMMAND, { projectId: ref }))
    } catch {
      direct = {}
    }
    if (direct.id) return { id: str(direct.id), project: direct }
    const wanted = normalizeName(projectTitle ?? ref)
    const rows = asRows(await invoke(PROJECT_LIST_COMMAND, { includeArchived: true }))
    const matches = rows.filter((row) => normalizeName(str(row.title)) === wanted)
    if (matches.length === 1) {
      return { id: str(matches[0].id), project: matches[0] }
    }
    const names = rows
      .slice(0, 12)
      .map((row) => `《${str(row.title)}》`)
      .join('、')
    if (matches.length > 1) {
      throw new ToolError(
        'invalid_arguments',
        `${matches.length} 个项目都叫「${projectTitle ?? ref}」，请改用 projectId 指定`,
      )
    }
    throw new ToolError(
      'not_found',
      `项目不存在：${projectTitle ?? ref}${names ? `；现有项目：${names}` : ''}`,
    )
  }

  const createProject: ToolExecutor = {
    name: 'project_create',
    description:
      '新建学习项目：名称必填，可带目标与书单。用户说「拿这几本书建个学习项目」时用；书单每本给 bookId（来自 library_books）或 title（书名，工具会解析）。执行前会请用户确认，写错可在写操作记录里撤销。只是聊项目想法、没让建时不要调用。',
    permission: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '项目名称，1–120 字' },
        goal: { type: 'string', description: '学习目标，最多 500 字' },
        books: {
          type: 'array',
          description: '书单，至少 1 本；每本给 bookId 或 title（书名），两者有一即可',
          items: {
            type: 'object',
            properties: {
              bookId: { type: 'string', description: '书籍 id，来自 library_books' },
              title: { type: 'string', description: '书名；没有 id 时用它，工具按书名解析' },
              role: {
                type: 'string',
                enum: ['core', 'reference'],
                description: 'core 为主线书，reference 为参考书；缺省 core',
              },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'books'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const title = requiredText(args, 'title', MAX_PROJECT_TITLE)
      const goal = optionalText(args, 'goal', MAX_PROJECT_GOAL)
      const books = await resolveBooks(parseBooks(args))
      const raw = await invoke(TOOL_PROJECT_CREATE_COMMAND, {
        input: { title, goal: goal ?? null, books },
        sourceId: deps.sourceId,
        toolCallId: context.toolCallId ?? null,
      })
      return writeResult('project_create', raw)
    },
  }

  const updateProject: ToolExecutor = {
    name: 'project_update',
    description:
      '修改学习项目：改名、改目标、归档或恢复。用户明确要求改某个项目时用；只传要改的字段，归档用 status="archived"。定位用 projectId（来自 project_list / project_get）或 projectTitle（项目名），缺省用当前页面项目，不确定 id 就传 projectTitle，不要编造。执行前会请用户确认。',
    permission: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 id；缺省用当前项目' },
        projectTitle: { type: 'string', description: '要修改的项目的名称；没有 id 时用' },
        title: { type: 'string', description: '新项目名称，1–120 字' },
        goal: { type: 'string', description: '新学习目标，最多 500 字' },
        status: {
          type: 'string',
          enum: ['active', 'archived'],
          description: 'active 进行中；archived 归档',
        },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args, context) {
      const projectId = optionalText(args, 'projectId', 128)
      const projectTitle = optionalText(args, 'projectTitle', MAX_PROJECT_TITLE)
      let targetId = projectId ?? deps.projectId
      if (!targetId && !projectTitle) {
        throw new ToolError(
          'invalid_arguments',
          '当前页面没有项目上下文，请给出 projectId 或 projectTitle',
        )
      }
      const title = optionalText(args, 'title', MAX_PROJECT_TITLE)
      const goal = optionalText(args, 'goal', MAX_PROJECT_GOAL)
      const statusValue = optionalText(args, 'status', 16)
      if (!title && goal === undefined && !statusValue) {
        throw new ToolError('invalid_arguments', '没有要修改的字段')
      }
      if (statusValue && statusValue !== 'active' && statusValue !== 'archived') {
        throw new ToolError('invalid_arguments', 'status 只能是 active 或 archived')
      }
      // 更新接口要求全量字段：先读现值，避免把没提到的目标或领域清空。
      let current: Record<string, unknown>
      if (projectId || projectTitle) {
        const resolved = await resolveProject(projectId, projectTitle)
        targetId = resolved?.id
        current = resolved?.project ?? {}
      } else {
        current = asRecord(await invoke(PROJECT_GET_COMMAND, { projectId: targetId }))
      }
      if (!targetId || !current.id) {
        throw new ToolError('not_found', '项目不存在或已删除')
      }
      const raw = await invoke(TOOL_PROJECT_UPDATE_COMMAND, {
        input: {
          id: targetId,
          title: title ?? str(current.title),
          goal: goal ?? str(current.goal),
          domainId: current.domainId ?? null,
          status: statusValue ?? str(current.status, 'active'),
        },
        sourceId: deps.sourceId,
        toolCallId: context.toolCallId ?? null,
      })
      return writeResult('project_update', raw)
    },
  }

  const setBooks: ToolExecutor = {
    name: 'project_books_set',
    description:
      '整体替换项目书单（不是追加）：books 传最终的完整书单，至少 1 本。用户要调整项目用书时用；只加一本就先 project_get 读旧书单再合并。定位用 projectId 或 projectTitle，书籍用 bookId 或 title（不确定 id 就传名字，工具会解析），不要编造。执行前会请用户确认。',
    permission: 'write',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: '项目 id；缺省用当前项目' },
        projectTitle: { type: 'string', description: '项目名称；没有 id 时用' },
        books: {
          type: 'array',
          description: '最终书单，至少 1 本；每本给 bookId 或 title（书名）',
          items: {
            type: 'object',
            properties: {
              bookId: { type: 'string', description: '书籍 id，来自 library_books' },
              title: { type: 'string', description: '书名；没有 id 时用它' },
              role: { type: 'string', enum: ['core', 'reference'] },
            },
            additionalProperties: false,
          },
        },
      },
      required: ['books'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const projectId = optionalText(args, 'projectId', 128)
      const projectTitle = optionalText(args, 'projectTitle', MAX_PROJECT_TITLE)
      let targetId = projectId ?? deps.projectId
      if (!targetId && !projectTitle) {
        throw new ToolError(
          'invalid_arguments',
          '当前页面没有项目上下文，请给出 projectId 或 projectTitle',
        )
      }
      if (projectId || projectTitle) {
        targetId = (await resolveProject(projectId, projectTitle))?.id
      }
      const books = await resolveBooks(parseBooks(args))
      const raw = await invoke(TOOL_PROJECT_BOOKS_COMMAND, {
        input: { projectId: targetId, books },
        sourceId: deps.sourceId,
        toolCallId: context.toolCallId ?? null,
      })
      return writeResult('project_books_set', raw)
    },
  }

  return [createProject, updateProject, setBooks]
}
