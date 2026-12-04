import type { CitationSeed } from './context/citations.ts'
import type { ToolExecutor } from './events.ts'
import { createKnowledgeReadTools, type KnowledgeToolDeps } from './knowledge-tools.ts'

export {
  KNOWLEDGE_READ_PAGE_COMMAND,
  KNOWLEDGE_SEARCH_COMMAND,
  MAX_KNOWLEDGE_PAGE_CHARS,
  UNREAD_FOLD_MARKER,
  compareCfi,
  createKnowledgeReadTools,
  filterKnowledgeHits,
  foldUnreadContent,
  type KnowledgeHitView,
  type KnowledgePageView,
  type KnowledgeScope,
  type KnowledgeToolDeps,
} from './knowledge-tools.ts'

export interface ToolSourceRef {
  bookId: string
  cfi?: string
  chapterId?: string
  chapterIndex?: number
  path?: string
}

export interface SearchTextHit {
  cfi: string
  chapterId: string
  chapterIndex?: number
  text: string
}

export interface AnnotationHit {
  id: string
  cfi: string
  quote: string
  note?: string
  chapterIndex?: number
}

/** 已发布产物视图：插件生成材料，不是原文，引用时需标明出处与新鲜度。 */
export interface ArtifactHitView {
  id: string
  title: string
  kind: string
  revision: string
  freshness: 'current' | 'stale' | 'unknown'
  updatedAt: number
  text: string
}

export interface WikiPageView {
  title: string
  path: string
  content: string
  /** wiki 页的来源 CFI，供引用保留原文回链。 */
  sourceCfis?: string[]
}

export interface EntityMasteryView {
  value: number | null
  confidence: number
  state: string
  lowConfidence: boolean
}

export interface EntityView {
  id: string
  canonicalName: string
  type: string
  description?: string
  sourceCfis: string[]
  mastery?: EntityMasteryView
}

export interface ContextView {
  cfi: string
  chapterId: string
  chapterIndex?: number
  text: string
}

export interface ReviewEnqueueView {
  itemId: string
  dueAt: number
  alreadyActive: boolean
}

export interface ConceptCardWriteInput {
  entityId: string
  definition: string
  points: string[]
  sourceCfis: string[]
}

export interface ConceptCardWriteView {
  cardId: string
  version: number
}

export interface WikiWriteView {
  path: string
  bytes: number
}

export interface NoteWriteView {
  annotationId: string
}

export interface CompileWriteView {
  jobId: string
  version: number
  /** 本次实际编译的章节数；整书编译时由宿主回填。 */
  chapterCount?: number
}

/** 编译任务读视图：状态、进度与完成后的摘要计数。 */
export interface CompileJobView {
  jobId: string
  status: string
  stage: string
  progress: number
  version: number
  updatedAt: number
  chapterCount?: number
  error?: string
  concepts?: number
  relations?: number
  needsReview?: number
  discarded?: number
}

/** 写工具依赖：由宿主注入；缺省时不注册写工具，书中内容无法触发写操作。 */
export interface AssistantWriteDeps {
  enqueueReview(entityId: string, ctx?: { toolCallId?: string }): Promise<ReviewEnqueueView>
  createConceptCard(
    input: ConceptCardWriteInput,
    ctx?: { toolCallId?: string },
  ): Promise<ConceptCardWriteView>
  updateWiki(
    input: { path: string; content: string },
    ctx?: { toolCallId?: string },
  ): Promise<WikiWriteView>
  saveNote(
    input: { cfi: string; quote: string; note: string },
    ctx?: { toolCallId?: string },
  ): Promise<NoteWriteView>
  /** 只传章节 id，不传路径；缺省整书编译。 */
  startCompile(chapterIds?: string[], ctx?: { toolCallId?: string }): Promise<CompileWriteView>
}

export interface AssistantToolDeps {
  bookId: string
  /** 防剧透上界：章节序号超过该值的命中与上下文一律丢弃。 */
  maxChapterIndex?: number
  searchText(query: string, limit: number): Promise<SearchTextHit[]>
  /** wiki 优先召回；宿主未实现时问答图退回原文检索。 */
  searchWiki?(query: string, limit: number): Promise<CitationSeed[]>
  searchAnnotations(query: string, limit: number): Promise<AnnotationHit[]>
  readWiki(path: string): Promise<WikiPageView | null>
  getContext(cfi: string, beforeChars: number, afterChars: number): Promise<ContextView | null>
  lookupConcept(name: string): Promise<EntityView[]>
  /**
   * 知识层读工具依赖；缺省时不注册 knowledge_search / knowledge_read_page，
   * 助手只能读当前书的 wiki。只读：不提供任何写入口。
   */
  knowledge?: KnowledgeToolDeps
  /** 编译任务读依赖；缺省时不注册 compile_status。只读，不发起编译。 */
  compileStatus?(limit: number): Promise<CompileJobView[]>
  /**
   * 已保存产物（本书与全库）的发现入口；缺省时不注册 search_artifacts。
   * 与原文检索分开：产物是插件生成材料，不能当成书里的原话。
   */
  artifacts?(query: string | undefined, limit: number): Promise<ArtifactHitView[]>
  writes?: AssistantWriteDeps
}

export type ToolErrorCode = 'invalid_arguments' | 'not_found' | 'out_of_bounds'

export class ToolError extends Error {
  readonly code: ToolErrorCode

  constructor(code: ToolErrorCode, message: string) {
    super(message)
    this.name = 'ToolError'
    this.code = code
  }
}

const MAX_QUERY = 120
const MAX_SNIPPET = 1200
const MAX_WIKI = 6000
const MAX_CONTEXT = 4000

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

const withinBound = (deps: AssistantToolDeps, chapterIndex?: number): boolean =>
  deps.maxChapterIndex === undefined ||
  chapterIndex === undefined ||
  chapterIndex <= deps.maxChapterIndex

const truncate = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit)}…`

/** 五个内置读工具；只读、带来源、受防剧透上界约束。 */
export function createReadTools(deps: AssistantToolDeps): ToolExecutor[] {
  const searchText: ToolExecutor = {
    name: 'search_text',
    description:
      '在本书正文中检索原文片段，返回带 CFI 的命中。找某个说法/术语出现在哪、需要原文证据时用。query 写 1–3 个关键词、空格分隔（如「评估 维度」），不要贴整句问句；已知段落位置用 get_context，找笔记用 search_annotations，找知识页用 knowledge_search。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词' },
        limit: { type: 'number', description: '最多返回条数，1–10' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args) {
      const query = stringArg(args, 'query') as string
      if (query.length > MAX_QUERY) {
        throw new ToolError('invalid_arguments', '检索词过长')
      }
      const limit = numberArg(args, 'limit', 6, 1, 10)
      const hits = (await deps.searchText(query, limit))
        .filter((hit) => withinBound(deps, hit.chapterIndex))
        .slice(0, limit)
      return {
        kind: 'search_text',
        query,
        hits: hits.map((hit) => ({
          cfi: hit.cfi,
          chapterId: hit.chapterId,
          text: truncate(hit.text, MAX_SNIPPET),
        })),
        sources: hits.map((hit) => ({
          bookId: deps.bookId,
          cfi: hit.cfi,
          chapterId: hit.chapterId,
          chapterIndex: hit.chapterIndex,
          text: truncate(hit.text, MAX_SNIPPET),
        })),
        untrusted: true,
      }
    },
  }

  const searchAnnotations: ToolExecutor = {
    name: 'search_annotations',
    description:
      '检索本书的标注与笔记，返回带 CFI 的命中。用户问自己划过的重点、写过的笔记时用。不搜正文（用 search_text）、不搜知识页（用 knowledge_search）；没有命中就如实说明，不要编造。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词' },
        limit: { type: 'number', description: '最多返回条数，1–10' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args) {
      const query = stringArg(args, 'query') as string
      if (query.length > MAX_QUERY) {
        throw new ToolError('invalid_arguments', '检索词过长')
      }
      const limit = numberArg(args, 'limit', 6, 1, 10)
      const hits = (await deps.searchAnnotations(query, limit))
        .filter((hit) => withinBound(deps, hit.chapterIndex))
        .slice(0, limit)
      return {
        kind: 'search_annotations',
        query,
        hits: hits.map((hit) => ({
          id: hit.id,
          cfi: hit.cfi,
          quote: truncate(hit.quote, MAX_SNIPPET),
          note: hit.note ? truncate(hit.note, MAX_SNIPPET) : undefined,
        })),
        sources: hits.map((hit) => ({
          bookId: deps.bookId,
          cfi: hit.cfi,
          chapterIndex: hit.chapterIndex,
          text: truncate(hit.quote, MAX_SNIPPET),
        })),
        untrusted: true,
      }
    },
  }

  const readWiki: ToolExecutor = {
    name: 'read_wiki',
    description:
      '按路径读取本书已编译的 wiki 页全文，返回正文与来源 CFI。用户要求展开某个知识点、核对已有整理时用；path 必须来自知识检索结果或页面目录。编译产物不存在或尚未编译时用 start_compile 说明，不要凭印象补写页面内容。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'wiki 页相对路径，例如 concepts/x.md' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async execute(args) {
      const path = stringArg(args, 'path') as string
      if (path.length > 256 || path.includes('..') || path.startsWith('/')) {
        throw new ToolError('invalid_arguments', 'wiki 路径非法')
      }
      const page = await deps.readWiki(path)
      if (!page) {
        throw new ToolError('not_found', `未找到 wiki 页：${path}`)
      }
      const sourceCfi = page.sourceCfis?.find((cfi) => cfi.trim())
      return {
        kind: 'read_wiki',
        path: page.path,
        title: page.title,
        content: truncate(page.content, MAX_WIKI),
        sources: [
          {
            bookId: deps.bookId,
            path: page.path,
            ...(sourceCfi ? { cfi: sourceCfi } : {}),
          },
        ],
        untrusted: true,
      }
    },
  }

  const getContext: ToolExecutor = {
    name: 'get_context',
    description:
      '按 CFI 读取某个段落的前后文，返回所属章节与正文。解释代词指代、理解某段在语境中的意思、核对引文上下文时用。CFI 必须来自检索结果或阅读位置；找某一主题出现处用 search_text，不要用它遍历全书。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        cfi: { type: 'string', description: '段落 CFI' },
        before: { type: 'number', description: '前文长度，0–2000' },
        after: { type: 'number', description: '后文长度，0–2000' },
      },
      required: ['cfi'],
      additionalProperties: false,
    },
    async execute(args) {
      const cfi = stringArg(args, 'cfi') as string
      const before = numberArg(args, 'before', 600, 0, 2000)
      const after = numberArg(args, 'after', 600, 0, 2000)
      const context = await deps.getContext(cfi, before, after)
      if (!context) {
        throw new ToolError('not_found', '未找到该位置的上下文')
      }
      if (!withinBound(deps, context.chapterIndex)) {
        throw new ToolError('out_of_bounds', '该位置超出当前阅读位置，已开启防剧透')
      }
      return {
        kind: 'get_context',
        cfi: context.cfi,
        chapterId: context.chapterId,
        text: truncate(context.text, MAX_CONTEXT),
        sources: [
          {
            bookId: deps.bookId,
            cfi: context.cfi,
            chapterId: context.chapterId,
            chapterIndex: context.chapterIndex,
            text: truncate(context.text, MAX_SNIPPET),
          },
        ],
        untrusted: true,
      }
    },
  }

  const lookupConcept: ToolExecutor = {
    name: 'lookup_concept',
    description:
      '按名称查找本书已编译的概念/实体，返回类型、描述与出处 CFI。需要把自然语言里的概念对应到知识层实体（如要给实体 id 才能用的写工具）时用。不要用它检索任意关键词；概念不存在时不要编造 id，可先 compile_status 确认本书是否已编译。',
    permission: 'read',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '概念或实体名称' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    async execute(args) {
      const name = stringArg(args, 'name') as string
      if (name.length > MAX_QUERY) {
        throw new ToolError('invalid_arguments', '名称过长')
      }
      const entities = await deps.lookupConcept(name)
      return {
        kind: 'lookup_concept',
        name,
        entities: entities.map((entity) => ({
          id: entity.id,
          canonicalName: entity.canonicalName,
          type: entity.type,
          description: entity.description ? truncate(entity.description, MAX_SNIPPET) : undefined,
          sourceCfis: entity.sourceCfis.slice(0, 20),
          mastery: entity.mastery
            ? {
                value: entity.mastery.value,
                confidence: entity.mastery.confidence,
                state: entity.mastery.state,
                lowConfidence: entity.mastery.lowConfidence,
              }
            : undefined,
        })),
        sources: entities.flatMap((entity) =>
          entity.sourceCfis.slice(0, 20).map((cfi) => ({
            bookId: deps.bookId,
            cfi,
          })),
        ),
        untrusted: false,
      }
    },
  }

  const tools = [searchText, searchAnnotations, readWiki, getContext, lookupConcept]
  // 知识层读工具只在宿主注入 invoke 时注册：没有知识索引就没有跨范围读取。
  if (deps.knowledge) {
    tools.push(
      ...createKnowledgeReadTools({
        ...deps.knowledge,
        bookId: deps.knowledge.bookId ?? deps.bookId,
      }),
    )
  }
  if (deps.compileStatus) {
    const readCompileStatus = deps.compileStatus
    tools.push({
      name: 'compile_status',
      description:
        '查看当前书最近的编译任务：状态、进度、编译范围，以及完成后的概念/关系/待复核计数。用户问编译进度或上次编译结果时调用；要发起编译用 start_compile，不要用本工具代替。',
      permission: 'read',
      timeoutMs: 5_000,
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 5,
            description: '返回最近几条任务，缺省 1。',
          },
        },
        required: [],
        additionalProperties: false,
      },
      async execute(args) {
        const limit = numberArg(args, 'limit', 1, 1, 5)
        const jobs = await readCompileStatus(limit)
        return {
          kind: 'compile_status',
          jobs: jobs.slice(0, limit),
          sources: [],
          untrusted: false,
        }
      },
    })
  }
  if (deps.artifacts) {
    const listArtifacts = deps.artifacts
    tools.push({
      name: 'search_artifacts',
      description:
        '查找本书与全库已保存的插件产物（对照表、讲义、自测题等），返回标题、类型、版本、是否过期与正文摘录。用户问到之前保存的材料、或需要复用已有整理时用；产物是插件/AI 生成的材料，引用时说明来源与是否过期，不要当作书中原话；要原文用 search_text。',
      permission: 'read',
      timeoutMs: 10_000,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选关键词，匹配标题与正文；不填按最近保存列出。',
          },
          limit: { type: 'number', description: '最多返回条数，1–5' },
        },
        required: [],
        additionalProperties: false,
      },
      async execute(args) {
        const query = stringArg(args, 'query', false)
        if (query && query.length > MAX_QUERY) {
          throw new ToolError('invalid_arguments', '检索词过长')
        }
        const limit = numberArg(args, 'limit', 5, 1, 5)
        const hits = (await listArtifacts(query, limit)).slice(0, limit)
        return {
          kind: 'search_artifacts',
          query,
          artifacts: hits.map((hit) => ({
            id: hit.id,
            title: hit.title,
            kind: hit.kind,
            revision: hit.revision,
            freshness: hit.freshness,
            updatedAt: hit.updatedAt,
            text: truncate(hit.text, MAX_SNIPPET),
          })),
          sources: [],
          untrusted: true,
        }
      },
    })
  }
  return tools
}

const stringListArg = (
  args: Record<string, unknown>,
  name: string,
  options: { min: number; max: number; itemMax: number },
): string[] => {
  const value = args[name]
  if (value === undefined || value === null) {
    throw new ToolError('invalid_arguments', `缺少参数 ${name}`)
  }
  if (!Array.isArray(value)) {
    throw new ToolError('invalid_arguments', `参数 ${name} 必须是字符串数组`)
  }
  const items = value.map((item) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new ToolError('invalid_arguments', `参数 ${name} 的每一项都必须是非空字符串`)
    }
    const trimmed = item.trim()
    if (trimmed.length > options.itemMax) {
      throw new ToolError('invalid_arguments', `参数 ${name} 的单项过长`)
    }
    return trimmed
  })
  if (items.length < options.min || items.length > options.max) {
    throw new ToolError('invalid_arguments', `参数 ${name} 需要 ${options.min}–${options.max} 项`)
  }
  return items
}

/** 可选字符串数组：缺省返回 undefined，由宿主决定整书范围。 */
const optionalStringListArg = (
  args: Record<string, unknown>,
  name: string,
  options: { max: number; itemMax: number },
): string[] | undefined => {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  return stringListArg(args, name, { min: 1, max: options.max, itemMax: options.itemMax })
}

/**
 * 五个内置写工具：都要求用户逐次确认，执行与审计由宿主落库。
 * 未注入 writes 时返回空数组，保证只读宿主仍然无法写。
 */
export function createWriteTools(deps: AssistantToolDeps): ToolExecutor[] {
  const writes = deps.writes
  if (!writes) return []

  const addToReview: ToolExecutor = {
    name: 'add_to_review',
    description:
      '把当前书中已编译的概念加入复习队列。用户明确要求「加入复习/安排复习」且已用 lookup_concept 拿到 entity_id 时调用；执行前会请用户确认。不要自行决定替用户排复习，也不要传编造的 id。',
    permission: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        entity_id: { type: 'string', description: '概念的实体 id，来自 lookup_concept' },
      },
      required: ['entity_id'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const entityId = stringArg(args, 'entity_id') as string
      if (entityId.length > 128) {
        throw new ToolError('invalid_arguments', '概念 id 过长')
      }
      const result = await writes.enqueueReview(entityId, { toolCallId: context.toolCallId })
      return {
        kind: 'add_to_review',
        entityId,
        itemId: result.itemId,
        dueAt: result.dueAt,
        alreadyActive: result.alreadyActive,
        sources: [],
        untrusted: false,
      }
    },
  }

  const createConceptCard: ToolExecutor = {
    name: 'create_concept_card',
    description:
      '为当前书中的概念新建一张带原文出处的概念卡。用户想沉淀某个知识点且已有检索证据时调用；source_cfis 必须逐字取自 search_text/get_context 的检索结果，执行前会请用户确认。没有原文出处时不要建卡，可先检索补充证据。',
    permission: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        entity_id: { type: 'string', description: '概念的实体 id，来自 lookup_concept' },
        definition: { type: 'string', description: '一句话定义，不超过 4000 字' },
        points: {
          type: 'array',
          items: { type: 'string' },
          description: '2–6 条要点，每条不超过 300 字',
        },
        source_cfis: {
          type: 'array',
          items: { type: 'string' },
          description: '1–20 条原文 CFI，必须来自检索结果',
        },
      },
      required: ['entity_id', 'definition', 'source_cfis'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const entityId = stringArg(args, 'entity_id') as string
      if (entityId.length > 128) {
        throw new ToolError('invalid_arguments', '概念 id 过长')
      }
      const definition = stringArg(args, 'definition') as string
      if (definition.length > 4000) {
        throw new ToolError('invalid_arguments', '概念定义过长')
      }
      const points =
        args.points === undefined
          ? []
          : stringListArg(args, 'points', { min: 0, max: 6, itemMax: 300 })
      const sourceCfis = stringListArg(args, 'source_cfis', {
        min: 1,
        max: 20,
        itemMax: 512,
      })
      const result = await writes.createConceptCard(
        {
          entityId,
          definition,
          points,
          sourceCfis,
        },
        { toolCallId: context.toolCallId },
      )
      return {
        kind: 'create_concept_card',
        entityId,
        cardId: result.cardId,
        version: result.version,
        sources: sourceCfis.map((cfi) => ({ bookId: deps.bookId, cfi })),
        untrusted: false,
      }
    },
  }

  const updateWiki: ToolExecutor = {
    name: 'update_wiki',
    description:
      '改写当前书已编译的知识页正文。用户明确要求修订某个知识页时调用；path 必须来自 read_wiki，content 是完整新正文，执行前会请用户确认。不要顺手「优化」用户没要求的页面。',
    permission: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'wiki 页相对路径，例如 concepts/x.md' },
        content: { type: 'string', description: '完整新正文，不超过 40000 字' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const path = stringArg(args, 'path') as string
      if (
        path.length > 256 ||
        path.startsWith('/') ||
        path.includes('..') ||
        path.includes('\\') ||
        path.includes('\0')
      ) {
        throw new ToolError('invalid_arguments', 'wiki 路径非法')
      }
      const content = args.content
      if (typeof content !== 'string' || content.length > 40_000 || content.includes('\0')) {
        throw new ToolError('invalid_arguments', 'wiki 正文非法')
      }
      const result = await writes.updateWiki({ path, content }, { toolCallId: context.toolCallId })
      return {
        kind: 'update_wiki',
        path: result.path,
        bytes: result.bytes,
        sources: [{ bookId: deps.bookId, path }],
        untrusted: false,
      }
    },
  }

  const saveNote: ToolExecutor = {
    name: 'save_note',
    description:
      '把一条笔记挂到原文位置上。用户明确要保存笔记/想法时调用；quote 必须逐字取自 search_text/get_context 的结果，执行前会请用户确认。只是讨论、总结、复述时不要保存，也不要替用户代写笔记内容。',
    permission: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        cfi: { type: 'string', description: '原文段落 CFI' },
        quote: { type: 'string', description: '原文片段，不超过 500 字' },
        note: { type: 'string', description: '笔记内容，不超过 4000 字' },
      },
      required: ['cfi', 'quote', 'note'],
      additionalProperties: false,
    },
    async execute(args, context) {
      const cfi = stringArg(args, 'cfi') as string
      if (cfi.length > 512) {
        throw new ToolError('invalid_arguments', '原文位置过长')
      }
      const quote = stringArg(args, 'quote') as string
      if (quote.length > 500) {
        throw new ToolError('invalid_arguments', '原文片段过长')
      }
      const note = stringArg(args, 'note') as string
      if (note.length > 4000) {
        throw new ToolError('invalid_arguments', '笔记内容过长')
      }
      const result = await writes.saveNote({ cfi, quote, note }, { toolCallId: context.toolCallId })
      return {
        kind: 'save_note',
        annotationId: result.annotationId,
        sources: [{ bookId: deps.bookId, cfi }],
        untrusted: false,
      }
    },
  }

  const startCompile: ToolExecutor = {
    name: 'start_compile',
    description:
      '为当前书发起一次知识编译任务；可只编译指定章节。用户明确要求编译/重建知识时调用，执行前会请用户确认。章节 id 必须来自 book_chapters 的返回，不要编造；只是查进度用 compile_status，不要自动重试上次失败的编译。',
    permission: 'write',
    timeoutMs: 10_000,
    parameters: {
      type: 'object',
      properties: {
        chapter_ids: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 200,
          description: '只编译这些章节；缺省编译整本。',
        },
      },
      required: [],
      additionalProperties: false,
    },
    async execute(args, context) {
      const chapterIds = optionalStringListArg(args, 'chapter_ids', { max: 200, itemMax: 128 })
      const result = await writes.startCompile(chapterIds, { toolCallId: context.toolCallId })
      return {
        kind: 'start_compile',
        jobId: result.jobId,
        version: result.version,
        ...(result.chapterCount !== undefined ? { chapterCount: result.chapterCount } : {}),
        sources: [],
        untrusted: false,
      }
    },
  }

  return [addToReview, createConceptCard, updateWiki, saveNote, startCompile]
}
