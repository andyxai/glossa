/**
 * 文件夹扫描与导入：路径只能来自原生选择器。
 *
 * 读工具只回放扫描预览；写工具用 scanId 取回路径再导入，模型没有传路径的参数。
 * 导入走工具审计，可在助手面板撤销（撤销会删掉本次新建的书并把书与项目归属还原）。
 */
import type { ToolExecutor } from './events.ts'
import type { KnowledgeInvoke } from './knowledge-tools.ts'
import { ToolError } from './tools.ts'

export const FOLDER_SCAN_COMMAND = 'folder_scan_get'
export const PROJECT_IMPORT_COMMAND = 'learning_tool_project_import'

export const MAX_SCAN_ENTRIES = 400
export const MAX_SCAN_DEPTH = 4

export interface ProjectImportDeps {
  invoke: KnowledgeInvoke
  /** 用户刚扫描的文件夹；工具未显式给 scanId 时回退。 */
  scanId?: string
  /** 会话 id，写进工具审计用于回溯。 */
  sourceId?: string
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const asRows = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asRecord) : []

const str = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback

const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const truncate = (value: string, limit = 200): string =>
  value.length > limit ? `${value.slice(0, limit)}…` : value

interface ScanNodeView {
  kind: string
  name: string
  relativePath: string
  bookCount: number
  children?: ScanNodeView[]
}

const toNode = (
  row: Record<string, unknown>,
  depth: number,
  budget: { left: number },
): ScanNodeView | null => {
  if (budget.left <= 0) return null
  budget.left -= 1
  const node: ScanNodeView = {
    kind: str(row.kind, 'book'),
    name: truncate(str(row.name)),
    relativePath: truncate(str(row.relativePath)),
    bookCount: num(row.bookCount),
  }
  if (depth < MAX_SCAN_DEPTH) {
    const children = asRows(row.children)
      .map((child) => toNode(child, depth + 1, budget))
      .filter((child): child is ScanNodeView => child !== null)
    if (children.length > 0) node.children = children
  }
  return node
}

const scanIdArg = (args: Record<string, unknown>, deps: ProjectImportDeps): string => {
  const explicit = args.scanId
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== 'string' || !explicit.trim()) {
      throw new ToolError('invalid_arguments', '参数 scanId 必须是非空字符串')
    }
    return explicit.trim()
  }
  if (deps.scanId) return deps.scanId
  throw new ToolError('invalid_arguments', '还没有选过文件夹：请用户先用「选文件夹」选择并扫描')
}

export function createProjectImportTools(deps: ProjectImportDeps): ToolExecutor[] {
  const invoke = deps.invoke
  if (typeof invoke !== 'function') return []

  const scan: ToolExecutor = {
    name: 'project_scan',
    description:
      '读取用户刚选中的文件夹的扫描预览（只读）：目录层级、会变成几本书、哪些被跳过。用户选完文件夹、导入前想确认内容时用。只能读用户已选的文件夹，不能指定任意路径；真正导入用 project_import_folder。',
    permission: 'read',
    timeoutMs: 15_000,
    parameters: {
      type: 'object',
      properties: {
        scanId: { type: 'string', description: '扫描句柄；缺省用用户刚扫描的文件夹' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const scanId = scanIdArg(args, deps)
      const report = asRecord(await invoke(FOLDER_SCAN_COMMAND, { scanId }))
      const budget = { left: MAX_SCAN_ENTRIES }
      const entries = asRows(report.entries)
        .map((row) => toNode(row, 0, budget))
        .filter((node): node is ScanNodeView => node !== null)
      const skipped = asRows(report.skipped)
        .slice(0, 50)
        .map((row) => ({
          name: truncate(str(row.name)),
          reason: truncate(str(row.reason)),
        }))
      return {
        kind: 'project_scan',
        scanId: str(report.scanId, scanId),
        title: truncate(str(report.title)),
        folderKind: str(report.kind, 'folder'),
        bookCount: num(report.bookCount),
        entries,
        skipped,
        truncated: budget.left <= 0,
        sources: [],
        untrusted: true,
      }
    },
  }

  const importFolder: ToolExecutor = {
    name: 'project_import_folder',
    description:
      '把用户刚选中并扫描过的文件夹导入为一个阅读项目（写操作，需用户确认）。用户确认导入时用：保留目录层级，每本书成为书库里的普通书，可在写操作记录里撤销。不能指定任意路径；没扫描过就先 project_scan。',
    permission: 'write',
    timeoutMs: 120_000,
    parameters: {
      type: 'object',
      properties: {
        scanId: { type: 'string', description: '扫描句柄；缺省用用户刚扫描的文件夹' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args, context) {
      const scanId = scanIdArg(args, deps)
      const result = asRecord(
        await invoke(PROJECT_IMPORT_COMMAND, {
          scanId,
          sourceId: deps.sourceId,
          toolCallId: context.toolCallId ?? null,
        }),
      )
      return {
        kind: 'project_import_folder',
        scanId,
        projectId: str(result.projectId),
        title: truncate(str(result.title)),
        bookCount: num(result.bookCount),
        skipped: num(result.skipped),
        auditId: str(result.auditId),
        sources: [],
        untrusted: false,
      }
    },
  }

  return [scan, importFolder]
}
