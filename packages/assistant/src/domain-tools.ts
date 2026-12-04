/**
 * 领域与知识变更单工具（K2-5）。
 *
 * 写路径只有一条：`knowledge_change_preview` 生成预览（只插一行预览记录，
 * 不改领域 / 书单 / 页面），宿主在用户核对影响后再调用
 * `knowledge_change_apply`。这里不提供任何直接写 domain 的命令包装：
 * `domain_create` / `domain_book_add` / `page.update` 等只能作为变更单 op
 * 进入 Rust 的类型化白名单，未知 op 与未知 scope 在工具层先拒绝一次。
 *
 * 只读工具 `domain_list` / `domain_page_list` 受 scope 与宿主注入的
 * `allowedDomainIds` 双重约束，助手不能借“列一下”跨到别的领域。
 */
import type { ToolExecutor } from './events.ts'
import type { KnowledgeInvoke, KnowledgeScope } from './knowledge-tools.ts'
import { ToolError } from './tools.ts'

export const DOMAIN_LIST_COMMAND = 'domain_list'
export const DOMAIN_PAGE_LIST_COMMAND = 'domain_page_list'
export const CHANGE_PREVIEW_COMMAND = 'knowledge_change_preview'
export const CHANGE_APPLY_COMMAND = 'knowledge_change_apply'

/** 单次变更最多 50 条 op（与 Rust `MAX_OPS` 对齐）。 */
export const MAX_CHANGE_OPS = 50
/** ≥11 条 op 必须二次确认（与 Rust `CONFIRM_OP_COUNT` 对齐）。 */
export const CONFIRM_OP_THRESHOLD = 11

/** Rust 侧 16 类类型化 op；不在此列表的 op 一律拒绝。 */
export const CHANGE_OP_NAMES = [
  'domain.create',
  'domain.update',
  'domain.archive',
  'domain.add_books',
  'domain.remove_books',
  'domain.pin_concepts',
  'topic.rename',
  'topic.merge',
  'entity.merge',
  'entity.split',
  'entity.update',
  'relation.upsert',
  'relation.delete',
  'page.update',
  'concept_card.upsert',
  'compile.start',
] as const

export type ChangeOpName = (typeof CHANGE_OP_NAMES)[number]

/** 四类高风险 op：确认界面必须单独黄色/红色提示。 */
export const HIGH_RISK_CHANGE_OPS: readonly ChangeOpName[] = [
  'domain.remove_books',
  'entity.merge',
  'entity.split',
  'relation.delete',
]

const ID_MAX = 200
const BOOK_LIST_MAX = 50
const ENTITY_LIST_MAX = 200
const PAGE_CONTENT_MAX = 200_000
const PAGE_PATH_MAX = 400

export interface DomainToolDeps {
  invoke: KnowledgeInvoke
  /** 当前书；scope=book 未显式给 ownerId 时回退。 */
  bookId?: string
  /** 当前领域；scope=domain 未显式给 ownerId 时回退。 */
  domainId?: string
  /**
   * 宿主允许助手访问的领域集合（当前领域上下文 / 用户勾选的范围）。
   * 缺省表示不额外限制；给了空数组表示一个领域都不允许。
   */
  allowedDomainIds?: string[]
  /**
   * 宿主侧“用户已确认这张变更单”的回调。给了它且返回 false 时，
   * apply 直接拒绝执行，不碰后端。
   */
  isChangeConfirmed?(input: { id: string; baseHash: string }): boolean | Promise<boolean>
}

export interface ChangeOpDraft {
  op: ChangeOpName
  [key: string]: unknown
}

export interface ChangeImpactView {
  pages: number
  books: number
  entities: number
  relationsNeedReview: number
}

export interface ChangePreviewView {
  id: string
  opsHash: string
  impact: ChangeImpactView
  baseHash: string
  requiresConfirm: boolean
  warnings: string[]
  status: string
  /** 便于确认界面复核“≥11 条”；后端 requiresConfirm 已包含该判断。 */
  opCount: number
  /** 是否含高风险 op；后端 requiresConfirm 已包含该判断。 */
  highRisk: boolean
}

export interface ChangeApplyView {
  id: string
  status: string
  appliedOps: number
}

export interface DomainSummaryView {
  id: string
  name: string
  status: string
  bookCount: number
  topicCount: number
  updatedAt: number
}

export interface DomainPageSummaryView {
  id: string
  domainId: string
  path: string
  kind: string
  title: string | null
  version: number
  stale: boolean
  updatedAt: number
}

/* ------------------------------------------------------------------ */
/* 参数校验小工具                                                     */
/* ------------------------------------------------------------------ */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function invalid(message: string): never {
  throw new ToolError('invalid_arguments', message)
}

const asRecord = (value: unknown, field: string): Record<string, unknown> =>
  isRecord(value) ? value : invalid(`${field} 必须是对象`)

const rejectUnknownFields = (
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void => {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) invalid(`${field} 不接受字段 ${key}`)
  }
}

const text = (value: unknown, field: string, max: number): string => {
  if (typeof value !== 'string') invalid(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) invalid(`${field} 不能为空`)
  if (trimmed.length > max) invalid(`${field} 过长`)
  if (trimmed.includes('\0')) invalid(`${field} 含非法字符`)
  return trimmed
}

const optionalText = (
  record: Record<string, unknown>,
  field: string,
  max: number,
): string | undefined => {
  const value = record[field]
  if (value === undefined || value === null || value === '') return undefined
  return text(value, field, max)
}

/** 长正文允许空串与换行，只限制长度与 NUL。 */
const rawText = (value: unknown, field: string, max: number): string => {
  if (typeof value !== 'string') invalid(`${field} 必须是字符串`)
  if (value.length > max) invalid(`${field} 过长`)
  if (value.includes('\0')) invalid(`${field} 含非法字符`)
  return value
}

const textList = (
  value: unknown,
  field: string,
  options: { min: number; max: number; itemMax: number },
): string[] => {
  if (!Array.isArray(value)) invalid(`${field} 必须是字符串数组`)
  if (value.length < options.min || value.length > options.max) {
    invalid(`${field} 需要 ${options.min}–${options.max} 项`)
  }
  return value.map((item) => text(item, field, options.itemMax))
}

const optionalTextList = (
  record: Record<string, unknown>,
  field: string,
  options: { min: number; max: number; itemMax: number },
): string[] | undefined => {
  const value = record[field]
  if (value === undefined || value === null) return undefined
  return textList(value, field, options)
}

const numberIn = (
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback?: number,
): number => {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback
    return invalid(`${field} 不能为空`)
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= min || value > max) {
    invalid(`${field} 必须在 (${min}, ${max}] 内`)
  }
  return value
}

const booleanArg = (value: unknown, field: string, fallback: boolean): boolean => {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') invalid(`${field} 必须是布尔值`)
  return value
}

interface BookDraft {
  id: string
  role: 'core' | 'adjacent'
  weight: number
}

const bookList = (value: unknown, field: string, min: number): BookDraft[] => {
  if (!Array.isArray(value)) invalid(`${field} 必须是数组`)
  if (value.length < min || value.length > BOOK_LIST_MAX) {
    invalid(`${field} 需要 ${min}–${BOOK_LIST_MAX} 项`)
  }
  return value.map((item, index) => {
    const record = asRecord(item, `${field}[${index}]`)
    rejectUnknownFields(record, ['id', 'role', 'weight'], `${field}[${index}]`)
    const id = text(record.id, `${field}[${index}].id`, ID_MAX)
    const role = record.role === undefined ? 'core' : record.role
    if (role !== 'core' && role !== 'adjacent') {
      invalid(`${field}[${index}].role 必须是 core / adjacent`)
    }
    const weight = numberIn(record.weight, `${field}[${index}].weight`, 0, 2, 1)
    if (weight <= 0) invalid(`${field}[${index}].weight 必须大于 0`)
    return { id, role, weight }
  })
}

const optionalBookList = (
  record: Record<string, unknown>,
  field: string,
): BookDraft[] | undefined => {
  const value = record[field]
  if (value === undefined || value === null) return undefined
  return bookList(value, field, 0)
}

const scopeArg = (value: unknown): KnowledgeScope => {
  if (value !== 'book' && value !== 'domain' && value !== 'library') {
    invalid('scope 必须是 book / domain / library')
  }
  return value
}

const pagePath = (value: unknown): string => {
  const path = text(value, 'path', PAGE_PATH_MAX)
  if (path.startsWith('/') || path.includes('..') || path.includes('\\')) {
    invalid('知识页路径非法')
  }
  return path
}

const hashText = (value: unknown): string => {
  if (typeof value !== 'string') invalid('baseHash 必须是字符串')
  if (value.length > 128) invalid('baseHash 过长')
  if (value.includes('\0')) invalid('baseHash 含非法字符')
  return value
}

const updatePatch = (value: unknown): Record<string, unknown> => {
  const patch = asRecord(value, 'patch')
  const keys = Object.keys(patch)
  if (keys.length === 0) invalid('patch 不能为空')
  for (const key of keys) {
    if (key !== 'name' && key !== 'description' && key !== 'rules') {
      invalid(`patch 不允许修改字段 ${key}`)
    }
  }
  const next: Record<string, unknown> = {}
  if ('name' in patch) next.name = text(patch.name, 'patch.name', 120)
  if ('description' in patch) {
    if (typeof patch.description !== 'string') invalid('patch.description 必须是字符串')
    next.description = rawText(patch.description, 'patch.description', 4000)
  }
  if ('rules' in patch) {
    next.rules = asRecord(patch.rules, 'patch.rules')
  }
  return next
}

/* ------------------------------------------------------------------ */
/* 16 类 op 结构化校验                                                 */
/* ------------------------------------------------------------------ */

/** 解析单条 op；未知 op / 未知字段 / 非法载荷都在这里拒绝。 */
export function parseChangeOp(raw: unknown, index = 0): ChangeOpDraft {
  const record = asRecord(raw, `ops[${index}]`)
  const name = record.op
  if (typeof name !== 'string' || !(CHANGE_OP_NAMES as readonly string[]).includes(name)) {
    invalid(`第 ${index + 1} 条操作不在白名单内：${String(name)}`)
  }
  const op = name as ChangeOpName
  const at = `ops[${index}]`

  switch (op) {
    case 'domain.create': {
      rejectUnknownFields(record, ['op', 'name', 'description', 'rules', 'books'], at)
      const books = optionalBookList(record, 'books')
      return {
        op,
        name: text(record.name, `${at}.name`, 120),
        ...(record.description === undefined
          ? {}
          : { description: rawText(record.description, `${at}.description`, 4000) }),
        ...(record.rules === undefined ? {} : { rules: asRecord(record.rules, `${at}.rules`) }),
        ...(books === undefined ? {} : { books }),
      }
    }
    case 'domain.update': {
      rejectUnknownFields(record, ['op', 'domain', 'patch'], at)
      return {
        op,
        domain: text(record.domain, `${at}.domain`, ID_MAX),
        patch: updatePatch(record.patch),
      }
    }
    case 'domain.archive': {
      rejectUnknownFields(record, ['op', 'domain'], at)
      return { op, domain: text(record.domain, `${at}.domain`, ID_MAX) }
    }
    case 'domain.add_books': {
      rejectUnknownFields(record, ['op', 'domain', 'books'], at)
      return {
        op,
        domain: text(record.domain, `${at}.domain`, ID_MAX),
        books: bookList(record.books, `${at}.books`, 1),
      }
    }
    case 'domain.remove_books': {
      rejectUnknownFields(record, ['op', 'domain', 'bookIds'], at)
      return {
        op,
        domain: text(record.domain, `${at}.domain`, ID_MAX),
        bookIds: textList(record.bookIds, `${at}.bookIds`, {
          min: 1,
          max: BOOK_LIST_MAX,
          itemMax: ID_MAX,
        }),
      }
    }
    case 'domain.pin_concepts': {
      rejectUnknownFields(record, ['op', 'domain', 'mode', 'entities'], at)
      if (record.mode !== 'pin' && record.mode !== 'exclude' && record.mode !== 'clear') {
        invalid(`${at}.mode 必须是 pin / exclude / clear`)
      }
      return {
        op,
        domain: text(record.domain, `${at}.domain`, ID_MAX),
        mode: record.mode,
        entities: textList(record.entities, `${at}.entities`, {
          min: 0,
          max: ENTITY_LIST_MAX,
          itemMax: ID_MAX,
        }),
      }
    }
    case 'topic.rename': {
      rejectUnknownFields(record, ['op', 'topic', 'title'], at)
      return {
        op,
        topic: text(record.topic, `${at}.topic`, ID_MAX),
        title: text(record.title, `${at}.title`, 120),
      }
    }
    case 'topic.merge': {
      rejectUnknownFields(record, ['op', 'sourceTopics', 'targetTopic'], at)
      return {
        op,
        sourceTopics: textList(record.sourceTopics, `${at}.sourceTopics`, {
          min: 1,
          max: 20,
          itemMax: ID_MAX,
        }),
        targetTopic: text(record.targetTopic, `${at}.targetTopic`, ID_MAX),
      }
    }
    case 'entity.merge': {
      rejectUnknownFields(record, ['op', 'source', 'target'], at)
      const source = text(record.source, `${at}.source`, ID_MAX)
      const target = text(record.target, `${at}.target`, ID_MAX)
      if (source === target) invalid('实体合并的 source 与 target 不能相同')
      return { op, source, target }
    }
    case 'entity.split': {
      rejectUnknownFields(record, ['op', 'entity', 'newName', 'aliases', 'sources', 'cards'], at)
      const aliases = optionalTextList(record, 'aliases', { min: 0, max: 20, itemMax: 80 })
      const sources = optionalTextList(record, 'sources', {
        min: 0,
        max: BOOK_LIST_MAX,
        itemMax: ID_MAX,
      })
      const cards = optionalTextList(record, 'cards', {
        min: 0,
        max: BOOK_LIST_MAX,
        itemMax: ID_MAX,
      })
      return {
        op,
        entity: text(record.entity, `${at}.entity`, ID_MAX),
        newName: text(record.newName, `${at}.newName`, 120),
        ...(aliases === undefined ? {} : { aliases }),
        ...(sources === undefined ? {} : { sources }),
        ...(cards === undefined ? {} : { cards }),
      }
    }
    case 'entity.update': {
      rejectUnknownFields(record, ['op', 'entity', 'name', 'aliases', 'description'], at)
      const name = optionalText(record, 'name', 120)
      const aliases = optionalTextList(record, 'aliases', { min: 0, max: 20, itemMax: 80 })
      const description =
        record.description === undefined
          ? undefined
          : rawText(record.description, `${at}.description`, 4000)
      if (name === undefined && aliases === undefined && description === undefined) {
        invalid(`${at} 至少要修改 name / aliases / description 之一`)
      }
      return {
        op,
        entity: text(record.entity, `${at}.entity`, ID_MAX),
        ...(name === undefined ? {} : { name }),
        ...(aliases === undefined ? {} : { aliases }),
        ...(description === undefined ? {} : { description }),
      }
    }
    case 'relation.upsert': {
      rejectUnknownFields(record, ['op', 'src', 'dst', 'type', 'weight', 'provenance'], at)
      const provenance = asRecord(record.provenance, `${at}.provenance`)
      return {
        op,
        src: text(record.src, `${at}.src`, ID_MAX),
        dst: text(record.dst, `${at}.dst`, ID_MAX),
        type: text(record.type, `${at}.type`, 60),
        weight: numberIn(record.weight, `${at}.weight`, 0, 10),
        provenance,
      }
    }
    case 'relation.delete': {
      rejectUnknownFields(record, ['op', 'relationId'], at)
      return { op, relationId: text(record.relationId, `${at}.relationId`, ID_MAX) }
    }
    case 'page.update': {
      rejectUnknownFields(record, ['op', 'scope', 'ownerId', 'path', 'content', 'baseHash'], at)
      const scope = scopeArg(record.scope)
      if (scope !== 'domain') invalid(`${at}.scope 目前只支持 domain 页更新`)
      return {
        op,
        scope,
        ownerId: text(record.ownerId, `${at}.ownerId`, ID_MAX),
        path: pagePath(record.path),
        content: rawText(record.content, `${at}.content`, PAGE_CONTENT_MAX),
        baseHash: hashText(record.baseHash),
      }
    }
    case 'concept_card.upsert': {
      rejectUnknownFields(record, ['op', 'entity', 'book', 'definition', 'points', 'cfis'], at)
      const points = optionalTextList(record, 'points', { min: 0, max: 50, itemMax: 300 })
      const cfis = optionalTextList(record, 'cfis', { min: 0, max: 100, itemMax: 512 })
      return {
        op,
        entity: text(record.entity, `${at}.entity`, ID_MAX),
        book: text(record.book, `${at}.book`, ID_MAX),
        definition: text(record.definition, `${at}.definition`, 4000),
        ...(points === undefined ? {} : { points }),
        ...(cfis === undefined ? {} : { cfis }),
      }
    }
    case 'compile.start': {
      rejectUnknownFields(record, ['op', 'scope', 'ownerId'], at)
      const scope = scopeArg(record.scope)
      if (scope === 'library') invalid(`${at}.scope 不支持整库编译`)
      return {
        op,
        scope,
        ownerId: text(record.ownerId, `${at}.ownerId`, ID_MAX),
      }
    }
    default:
      return invalid(`第 ${index + 1} 条操作不在白名单内：${String(op)}`)
  }
}

/** 解析整张变更单的 ops；空单、超 50 条、未知 op 全部拒绝。 */
export function parseChangeOps(value: unknown): ChangeOpDraft[] {
  if (!Array.isArray(value)) invalid('ops 必须是数组')
  if (value.length === 0) invalid('变更单至少要有一条操作')
  if (value.length > MAX_CHANGE_OPS) {
    invalid(`单次变更最多 ${MAX_CHANGE_OPS} 条操作`)
  }
  return value.map((item, index) => parseChangeOp(item, index))
}

/** 判断变更单是否需要二次确认（≥11 条或含高风险 op）。 */
export function changeOpsNeedConfirm(ops: readonly ChangeOpDraft[]): boolean {
  return (
    ops.length >= CONFIRM_OP_THRESHOLD || ops.some((op) => HIGH_RISK_CHANGE_OPS.includes(op.op))
  )
}

/* ------------------------------------------------------------------ */
/* 作用域                                                             */
/* ------------------------------------------------------------------ */

const rawOwner = (value: unknown): string => {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') invalid('ownerId 必须是字符串')
  return value.trim()
}

const assertDomainAllowed = (domainId: string, deps: DomainToolDeps): void => {
  if (deps.allowedDomainIds === undefined) return
  if (!deps.allowedDomainIds.includes(domainId)) {
    invalid(`领域 ${domainId} 不在当前允许范围内`)
  }
}

/** 预览 / 只读工具共用的 owner 解析：book/domain 必须落到具体所有者。 */
export function resolveDomainOwner(
  scope: KnowledgeScope,
  value: unknown,
  deps: Pick<DomainToolDeps, 'bookId' | 'domainId'>,
): string {
  if (scope === 'library') return rawOwner(value)
  const explicit = rawOwner(value)
  const fallback = scope === 'book' ? deps.bookId : deps.domainId
  const owner = explicit || fallback?.trim() || ''
  if (!owner) invalid(`scope=${scope} 需要 ownerId：助手不能跨范围预览`)
  if (owner.length > ID_MAX) invalid('ownerId 过长')
  return owner
}

/* ------------------------------------------------------------------ */
/* 返回归一化                                                         */
/* ------------------------------------------------------------------ */

const stringOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined

const numberOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

const stringListOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []

const normalizePreview = (payload: unknown, ops: readonly ChangeOpDraft[]): ChangePreviewView => {
  if (!isRecord(payload)) throw new Error('变更预览返回格式异常：期望对象')
  const id = stringOf(payload.id)
  if (!id) throw new Error('变更预览缺少 id')
  const impactRaw = isRecord(payload.impact) ? payload.impact : {}
  const highRisk = ops.some((op) => HIGH_RISK_CHANGE_OPS.includes(op.op))
  return {
    id,
    opsHash: stringOf(payload.opsHash) ?? stringOf(payload.ops_hash) ?? '',
    impact: {
      pages: numberOf(impactRaw.pages),
      books: numberOf(impactRaw.books),
      entities: numberOf(impactRaw.entities),
      relationsNeedReview: numberOf(
        impactRaw.relationsNeedReview ?? impactRaw.relations_need_review,
      ),
    },
    baseHash: stringOf(payload.baseHash) ?? stringOf(payload.base_hash) ?? '',
    // 后端已算好；工具层再按 op 条数与高风险复核，避免宿主漏传字段。
    requiresConfirm:
      payload.requiresConfirm === true ||
      payload.requires_confirm === true ||
      changeOpsNeedConfirm(ops),
    warnings: stringListOf(payload.warnings),
    status: stringOf(payload.status) ?? 'previewed',
    opCount: ops.length,
    highRisk,
  }
}

const normalizeApply = (payload: unknown): ChangeApplyView => {
  if (!isRecord(payload)) throw new Error('变更应用返回格式异常：期望对象')
  const id = stringOf(payload.id)
  if (!id) throw new Error('变更应用缺少 id')
  return {
    id,
    status: stringOf(payload.status) ?? 'applied',
    appliedOps: numberOf(payload.appliedOps ?? payload.applied_ops),
  }
}

const normalizeDomain = (raw: unknown): DomainSummaryView | null => {
  if (!isRecord(raw)) return null
  const id = stringOf(raw.id)
  if (!id) return null
  return {
    id,
    name: stringOf(raw.name) ?? id,
    status: stringOf(raw.status) ?? 'active',
    bookCount: numberOf(raw.bookCount ?? raw.book_count),
    topicCount: numberOf(raw.topicCount ?? raw.topic_count),
    updatedAt: numberOf(raw.updatedAt ?? raw.updated_at),
  }
}

const normalizeDomainPage = (raw: unknown): DomainPageSummaryView | null => {
  if (!isRecord(raw)) return null
  const id = stringOf(raw.id)
  const domainId = stringOf(raw.domainId) ?? stringOf(raw.domain_id)
  const path = stringOf(raw.path)
  if (!id || !domainId || !path) return null
  return {
    id,
    domainId,
    path,
    kind: stringOf(raw.kind) ?? 'topic',
    title: stringOf(raw.title) ?? null,
    version: numberOf(raw.version),
    stale: raw.stale === true,
    updatedAt: numberOf(raw.updatedAt ?? raw.updated_at),
  }
}

/* ------------------------------------------------------------------ */
/* 工具                                                               */
/* ------------------------------------------------------------------ */

/** 四类工具：两张只读 + 预览（写权限但只落预览行）+ 应用（须宿主确认）。 */
export function createDomainTools(deps: DomainToolDeps): ToolExecutor[] {
  const invoke = deps.invoke
  if (typeof invoke !== 'function') return []

  const domainList: ToolExecutor = {
    name: 'domain_list',
    description:
      '列出领域（只读）：名称与成员书数量。用户问「有哪些领域」或需要领域 id 时用；scope=domain 只返回当前领域，library 返回全库。不返回领域页正文（用 domain_page_list / knowledge_read_page），也不写任何数据。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['domain', 'library'],
          description: 'domain 只列当前领域；library 列全库',
        },
        ownerId: {
          type: 'string',
          description: 'scope=domain 时的领域 id；缺省用当前领域',
        },
        includeArchived: { type: 'boolean', description: '是否包含已归档领域' },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      const scope: 'domain' | 'library' =
        args.scope === undefined || args.scope === null
          ? deps.domainId
            ? 'domain'
            : 'library'
          : args.scope === 'domain' || args.scope === 'library'
            ? args.scope
            : invalid('scope 必须是 domain / library')
      const includeArchived = booleanArg(args.includeArchived, 'includeArchived', false)
      const owner = scope === 'domain' ? rawOwner(args.ownerId) || deps.domainId?.trim() || '' : ''
      if (scope === 'domain') {
        if (!owner) invalid('scope=domain 需要 ownerId')
        assertDomainAllowed(owner, deps)
      }

      const payload = await invoke(DOMAIN_LIST_COMMAND, { includeArchived })
      if (!Array.isArray(payload)) throw new Error('领域列表返回格式异常：期望数组')
      const domains = payload
        .map((raw) => normalizeDomain(raw))
        .filter((row): row is DomainSummaryView => row !== null)
        .filter((row) => (scope === 'domain' ? row.id === owner : true))
        .filter(
          (row) => deps.allowedDomainIds === undefined || deps.allowedDomainIds.includes(row.id),
        )

      return {
        kind: 'domain_list',
        scope,
        ownerId: owner || null,
        domains,
        count: domains.length,
        sources: [],
        untrusted: false,
      }
    },
  }

  const domainPageList: ToolExecutor = {
    name: 'domain_page_list',
    description:
      '列出某个领域的页面目录（只读，不含正文）：路径与标题。用户要看领域里有哪些页、或需要页面 path 给 knowledge_read_page 时用。只能列当前允许范围内的领域，跨领域请求直接拒绝；页内正文要另读。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['domain'],
          description: '固定为 domain：领域页只属于领域',
        },
        ownerId: {
          type: 'string',
          description: '领域 id；缺省用当前领域',
        },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args) {
      if (args.scope !== undefined && args.scope !== null && args.scope !== 'domain') {
        invalid('domain_page_list 只支持 scope=domain')
      }
      if (args.ownerId !== undefined && args.ownerId !== null && typeof args.ownerId !== 'string') {
        invalid('ownerId 必须是字符串')
      }
      const owner =
        (typeof args.ownerId === 'string' ? args.ownerId.trim() : '') || deps.domainId?.trim() || ''
      if (!owner) invalid('domain_page_list 需要 ownerId')
      assertDomainAllowed(owner, deps)

      const payload = await invoke(DOMAIN_PAGE_LIST_COMMAND, { domainId: owner })
      if (!Array.isArray(payload)) throw new Error('领域页列表返回格式异常：期望数组')
      const pages = payload
        .map((raw) => normalizeDomainPage(raw))
        .filter((row): row is DomainPageSummaryView => row !== null)
        .filter((row) => row.domainId === owner)

      return {
        kind: 'domain_page_list',
        scope: 'domain',
        ownerId: owner,
        pages,
        count: pages.length,
        sources: [],
        untrusted: false,
      }
    },
  }

  const changePreview: ToolExecutor = {
    name: 'knowledge_change_preview',
    description:
      '生成领域/知识变更单预览：只校验并计算影响面，不直接改领域、书单或页面。用户要增删改领域结构时先用它；入参是 16 类结构化 op，≥11 条或含高风险 op 时要用户二次确认。写操作必须走变更单，用户确认后由宿主调用 knowledge_change_apply，不要绕过预览直接改。',
    permission: 'write',
    timeoutMs: 20_000,
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['book', 'domain', 'library'],
          description: '变更范围：当前书 / 当前领域 / 全库',
        },
        ownerId: {
          type: 'string',
          description: 'scope=book 时为书 id，scope=domain 时为领域 id；scope=library 忽略',
        },
        title: { type: 'string', description: '变更单标题，不超过 200 字' },
        intent: { type: 'string', description: '为什么做这次变更，不超过 2000 字' },
        ops: {
          type: 'array',
          description:
            '1–50 条类型化操作；op 只能是 domain.create/domain.update/domain.archive/domain.add_books/domain.remove_books/domain.pin_concepts/topic.rename/topic.merge/entity.merge/entity.split/entity.update/relation.upsert/relation.delete/page.update/concept_card.upsert/compile.start',
          items: { type: 'object' },
        },
      },
      required: ['scope', 'title', 'ops'],
      additionalProperties: false,
    },
    async execute(args) {
      const scope = scopeArg(args.scope)
      const ownerId = resolveDomainOwner(scope, args.ownerId, deps)
      if (scope === 'domain' && ownerId) assertDomainAllowed(ownerId, deps)
      const title = text(args.title, 'title', 200)
      const intent =
        args.intent === undefined || args.intent === null
          ? ''
          : rawText(args.intent, 'intent', 2000)
      const ops = parseChangeOps(args.ops)

      const payload = await invoke(CHANGE_PREVIEW_COMMAND, {
        scope,
        ownerId: ownerId || '',
        title,
        intent,
        ops,
        actor: 'assistant',
      })
      const preview = normalizePreview(payload, ops)
      return {
        kind: 'knowledge_change_preview',
        ...preview,
        sources: [],
        untrusted: false,
      }
    },
  }

  const changeApply: ToolExecutor = {
    name: 'knowledge_change_apply',
    description:
      '应用一张已预览的变更单。用户显式确认影响后才可调用，confirmed=true 表示用户已核对；没有对应预览就不要调用。≥11 条 op 或高风险 op 未确认时返回 confirmation_required，基线变化返回 stale_base，两者都原样上报且不自动重试。',
    permission: 'write',
    timeoutMs: 30_000,
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: '预览返回的变更单 id',
        },
        baseHash: {
          type: 'string',
          description: '预览返回的 baseHash；基线变化时后端返回 stale_base',
        },
        confirmed: {
          type: 'boolean',
          description: '用户是否已核对影响；高风险或 ≥11 条 op 必须为 true',
        },
      },
      required: ['id', 'baseHash', 'confirmed'],
      additionalProperties: false,
    },
    async execute(args) {
      const id = text(args.id, 'id', ID_MAX)
      const baseHash = hashText(args.baseHash)
      if (typeof args.confirmed !== 'boolean') invalid('confirmed 必须是布尔值')
      const confirmed = args.confirmed
      if (deps.isChangeConfirmed && !(await deps.isChangeConfirmed({ id, baseHash }))) {
        invalid('宿主尚未确认这张变更单，拒绝应用')
      }

      // 不包 catch：confirmation_required / stale_base 由后端原样返回给宿主。
      const payload = await invoke(CHANGE_APPLY_COMMAND, { id, baseHash, confirmed })
      const applied = normalizeApply(payload)
      return {
        kind: 'knowledge_change_apply',
        ...applied,
        sources: [],
        untrusted: false,
      }
    },
  }

  return [domainList, domainPageList, changePreview, changeApply]
}
