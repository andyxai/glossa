/**
 * 单书编译的纯步骤：抽取结果解析与 Schema 校验、实体归并、溯源过滤、wiki 页组装。
 * 模型调用与锚点解析由调用方注入；本模块不发起网络、不写库、不读文件。
 */
import { splitChapter, type TextChunk } from './chunk.ts'
import {
  applyEntityMergeDecisions,
  AUTO_MERGE_CONFIDENCE,
  entityId,
  mergeEntities,
  mergeRelations,
  needsReview,
  normalizeEntityName,
  normalizeRelationType,
  REVIEW_CONFIDENCE,
  similarEntityPairs,
  type EntityDraft,
  type EntityMergeDecision,
  type EntityPairCandidate,
  type EntityType,
  type MergedEntity,
  type RelationDraftInput,
} from './entities.ts'
import {
  anchorsHash,
  assembleWikiPage,
  attachGeneratedMarker,
  renderBookIndexPage,
  renderChapterPage,
  renderConceptPage,
  shouldWriteGeneratedPage,
  wikiPath,
  type WikiPageKind,
} from './wiki.ts'
import type { CompileReport, CompileWarning, RelationDraft } from './index.ts'
import type { CompileDepth } from './compile-job.ts'
import { collectSchemaErrors, type PromptLanguage } from '@glossa/core'

export interface ChapterAnchorSpan {
  cfi: string
  /** 相对章节正文的字符偏移，左闭右开。 */
  start: number
  end: number
}

export interface CompileChapter {
  id: string
  index: number
  title: string
  text: string
  /** 章节摘要；缺省时章节页摘要节留空。 */
  summary?: string
  /** 本章可用锚点；抽取结果只能引用这些 cfi，溯源阶段再逐条解析。 */
  anchors?: string[]
  /** 锚点位置；提供时按段过滤锚点，并在提示词里附原文片段。 */
  anchorSpans?: ChapterAnchorSpan[]
}

export interface ConceptCandidate {
  /** 章节内临时 id，流水线会加上章节前缀。 */
  localId: string
  /** 被章标题锚点征用前的原 id；清单里留下的编号空洞仍要能解析回本概念。 */
  previousLocalId?: string
  name: string
  type: EntityType
  aliases: string[]
  definition: string
  points: string[]
  sourceCfis: string[]
  confidence: number
}

export interface RelationCandidate {
  srcLocalId: string
  dstLocalId: string
  type: string
  weight: number
  provenanceCfis: string[]
  confidence: number
}

export interface ExtractionRequest {
  stage: 'concepts' | 'relations' | 'verify'
  chapter: CompileChapter
  segmentIndex: number
  segmentCount: number
  /** 关系阶段提供的本章概念（已加章节前缀）。 */
  concepts: ConceptCandidate[]
  attempt: number
  system: string
  user: string
  /** 与流水线共用的取消信号；网络调用应透传给网关。 */
  signal?: AbortSignal
  /** 思考档覆盖：false 关、缺省由 provider/stage 默认决定（L1 思考预算用）。 */
  thinking?: boolean
  /** 记录用阶段名；L1 关键点复用 concepts 端口时区分真实阶段，不参与请求内容。 */
  traceStage?: 'concepts' | 'relations' | 'verify' | 'keyPoints'
}

/** 返回模型原始文本，或直接返回已解析对象（测试与本地 mock 用）。 */
export type ExtractPort = (request: ExtractionRequest) => Promise<string | unknown>

export type ResolveAnchor = (cfi: string) => boolean | Promise<boolean>

export interface MergeAdjudicationRequest {
  pairs: EntityPairCandidate[]
  signal?: AbortSignal
}

/** 名称相近但别名未命中的实体对，由调用方注入在线 LLM 裁定。 */
export type AdjudicatePort = (request: MergeAdjudicationRequest) => Promise<EntityMergeDecision[]>

/**
 * 逐章抽取结果的缓存：续编时命中即跳过模型调用，保证不重复计费。
 * 读失败视为未命中，写失败不影响本次编译。
 */
export interface PipelineCachePort {
  read(key: string): Promise<unknown | null>
  write(key: string, value: unknown): Promise<void>
}

/** 抽取阶段进度：done/total 按章计，chapterTitle 是当前正在抽取的章。 */
export interface CompileExtractProgress {
  done: number
  total: number
  chapterTitle?: string
}

export interface PipelinePorts {
  extract: ExtractPort
  resolveAnchor: ResolveAnchor
  /** 缺省时只做本地别名归并。 */
  adjudicate?: AdjudicatePort
  cache?: PipelineCachePort
  signal?: AbortSignal
  now?: () => number
  /** 抽取进度回调；顺序路径按章上报，图路径自带进度事件、不经此处。 */
  onProgress?: (progress: CompileExtractProgress) => void
  /** 单次抽取的正文上限；超过则按 chunk 分批。 */
  maxCharsPerRequest?: number
  /**
   * 章内段间并发上限；缺省 1（串行）。
   * 本机模型解码受带宽限制，并发只对云端有意义，由调用方按服务地址决定。
   */
  segmentConcurrency?: number
  /** wiki 出处标注用的稳定页码；缺省只写 CFI。 */
  stablePageOfChapter?: (chapterId: string) => number | undefined
  /** 读取磁盘现有页；返回空值视为不存在。用于手改保护判定，不在此处写盘。 */
  existingPageContent?: (path: string) => string | null | undefined
}

export interface CompilePipelineInput {
  jobId: string
  bookId: string
  version: number
  depth: CompileDepth
  chapters: CompileChapter[]
  /** 只编译指定章节序号；缺省为全部。 */
  chapterIndexes?: number[]
  /** 知识页正文（定义/要点/关系类型）的输出语言；概念名始终保留书中写法。 */
  outputLanguage?: PromptLanguage
  /** 书首页标题；缺省用 bookId。 */
  bookTitle?: string
  /** 书首页一句话简介。 */
  bookSummary?: string
  /** 书首页阅读提示；缺省时该节留空但仍写出标题。 */
  readingTips?: string[]
}

export interface DiscardedItem {
  reason: string
  detail?: string
  sourceCfis?: string[]
}

export interface ExtractionFailure {
  chapterId: string
  stage: 'concepts' | 'relations' | 'verify'
  segmentIndex: number
  reason: string
}

export interface GeneratedWikiPage {
  path: string
  title: string
  kind: WikiPageKind
  sourceCfis: string[]
  anchorsHash: string
  body: string
  content: string
}

/** 被并入其他实体的原始条目；保留来源与别名，供撤销合并时恢复。 */
export interface MergedMember {
  id: string
  name: string
  type: EntityType
  aliases: string[]
  sourceCfis: string[]
  definition: string
}

export interface PipelineConcept extends ConceptCandidate {
  entityId: string
  mergedMembers: MergedMember[]
}

/** 模型认为可能同一但置信度不足的实体对，供人工复核；不自动合并。 */
export interface ReviewMerge {
  leftName: string
  rightName: string
  type: EntityType
  confidence: number
  leftCfis: string[]
  rightCfis: string[]
}

export interface AdjudicationStats {
  evaluated: number
  merged: number
  /** 模型判定不是同一实体。 */
  rejected: number
  /** 模型判定是同一实体但置信度不足，进入待复核，不自动合并。 */
  review: number
}

export interface PipelineResult {
  report: CompileReport
  entities: MergedEntity[]
  concepts: PipelineConcept[]
  needsReview: PipelineConcept[]
  reviewMerges: ReviewMerge[]
  relations: RelationDraft[]
  discarded: DiscardedItem[]
  failures: ExtractionFailure[]
  pages: GeneratedWikiPage[]
  /** `shouldWriteGeneratedPage` 判定为 pending 的页面；内容完整，供调用方写 .pending。 */
  pendingPages: GeneratedWikiPage[]
  adjudication: AdjudicationStats
}

export class CompileCancelled extends Error {
  readonly code = 'compile_cancelled'

  constructor() {
    super('编译已取消')
    this.name = 'CompileCancelled'
  }
}

const abortIfNeeded = (signal?: AbortSignal): void => {
  if (signal?.aborted) throw new CompileCancelled()
}

const unique = (values: string[]): string[] => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

// ---------------------------------------------------------------------------
// JSON Schema（只实现抽取结果需要的子集）
// ---------------------------------------------------------------------------

export interface JsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean'
  required?: string[]
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  enum?: unknown[]
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  minimum?: number
  maximum?: number
}

/** 返回错误描述数组；空数组表示通过。 */
export function validateSchema(value: unknown, schema: JsonSchema, path = '$'): string[] {
  return collectSchemaErrors(schema, value, path)
}

const ENTITY_TYPES = ['concept', 'person', 'term', 'theory']

/** 本地模型常把方法/技术写成 method 等自造类型；归一而不是整批拒绝。 */
const ENTITY_TYPE_SYNONYMS: Record<string, EntityType> = {
  概念: 'concept',
  方法: 'concept',
  技术: 'concept',
  系统: 'concept',
  模型: 'concept',
  架构: 'concept',
  框架: 'concept',
  机制: 'concept',
  原则: 'concept',
  concept: 'concept',
  method: 'concept',
  methods: 'concept',
  technique: 'concept',
  system: 'concept',
  model: 'concept',
  architecture: 'concept',
  framework: 'concept',
  mechanism: 'concept',
  术语: 'term',
  工具: 'term',
  产品: 'term',
  term: 'term',
  tool: 'term',
  product: 'term',
  technology: 'term',
  人物: 'person',
  person: 'person',
  people: 'person',
  理论: 'theory',
  学说: 'theory',
  theory: 'theory',
}

const NON_EMPTY = { type: 'string', minLength: 1 } as const

export const CONCEPT_OUTPUT_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['concepts'],
  properties: {
    concepts: {
      type: 'array',
      maxItems: 40,
      items: {
        type: 'object',
        required: ['localId', 'name', 'type', 'definition', 'sourceCfis'],
        properties: {
          localId: { type: 'string', minLength: 1, maxLength: 64 },
          name: { type: 'string', minLength: 1, maxLength: 80 },
          type: { type: 'string', minLength: 1, maxLength: 32 },
          aliases: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 80 } },
          definition: { type: 'string', minLength: 1, maxLength: 2000 },
          points: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 500 } },
          sourceCfis: {
            type: 'array',
            minItems: 1,
            maxItems: 12,
            items: { type: 'string', minLength: 1, maxLength: 512 },
          },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
        },
      },
    },
    chapterDefinition: { type: 'string', maxLength: 400 },
  },
}

export const RELATION_OUTPUT_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['relations'],
  properties: {
    relations: {
      type: 'array',
      maxItems: 60,
      items: {
        type: 'object',
        required: ['srcLocalId', 'dstLocalId', 'type', 'evidence', 'provenanceCfis'],
        properties: {
          srcLocalId: NON_EMPTY,
          dstLocalId: NON_EMPTY,
          type: { type: 'string', minLength: 1, maxLength: 80 },
          evidence: { type: 'string', minLength: 4, maxLength: 200 },
          weight: { type: 'number', minimum: 0, maximum: 1 },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          provenanceCfis: {
            type: 'array',
            minItems: 1,
            maxItems: 12,
            items: { type: 'string', minLength: 1, maxLength: 512 },
          },
        },
      },
    },
  },
}

export const RELATION_VERIFY_SCHEMA: JsonSchema = {
  type: 'object',
  required: ['decisions'],
  properties: {
    decisions: {
      type: 'array',
      maxItems: 80,
      items: {
        type: 'object',
        required: ['index', 'keep'],
        properties: {
          index: { type: 'integer', minimum: 1, maximum: 200 },
          keep: { type: 'boolean' },
          reason: { type: 'string', maxLength: 200 },
        },
      },
    },
  },
}

/**
 * 修掉本地模型常见的 JSON 瑕疵：字符串内未转义的英文双引号、裸换行、尾逗号。
 * 只在严格解析失败后兜底，修复结果仍要过 Schema 校验，不掩盖内容错误。
 */
function repairJsonText(input: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (!inString) {
      out += char
      if (char === '"') inString = true
      continue
    }
    if (escaped) {
      out += char
      escaped = false
      continue
    }
    if (char === '\\') {
      out += char
      escaped = true
      continue
    }
    if (char === '"') {
      // 字符串内的引号只有在后面紧跟结构分隔符时才算收尾，否则是正文引用。
      let next = index + 1
      while (next < input.length && /\s/.test(input[next])) next += 1
      const follower = input[next]
      if (
        follower === undefined ||
        follower === ',' ||
        follower === '}' ||
        follower === ']' ||
        follower === ':'
      ) {
        out += char
        inString = false
      } else {
        out += '\\"'
      }
      continue
    }
    if (char === '\n') {
      out += '\\n'
      continue
    }
    if (char === '\r') {
      out += '\\r'
      continue
    }
    if (char === '\t') {
      out += '\\t'
      continue
    }
    out += char
  }
  // 模型偶尔漏写数组键的值，直接接下一个键（`"points","sourceCfis":`）；
  // 其余字段完好，补空数组比丢掉整段概念划算。
  return out
    .replace(
      /("(?:points|aliases|sourceCfis)")\s*,(?=\s*"(?:localId|name|type|definition|aliases|points|sourceCfis|confidence|chapterDefinition)"\s*:)/g,
      '$1:[],',
    )
    .replace(/,\s*([}\]])/g, '$1')
}

/** 取第一个括号配平的 JSON 值，容忍后面继续输出说明或第二个 JSON。 */
function firstJsonSlice(text: string): string | null {
  const start = text.search(/[[{]/)
  if (start === -1) return null
  const stack: string[] = []
  let inString = false
  let escaped = false
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{' || char === '[') {
      stack.push(char === '{' ? '}' : ']')
      continue
    }
    if (char === '}' || char === ']') {
      if (stack.pop() !== char) return null
      if (stack.length === 0) return text.slice(start, cursor + 1)
    }
  }
  return null
}

/**
 * 模型追加了额外键之后常漏掉最外层的收尾括号，整段结果因此被丢。
 * 按未闭合栈补齐；仍在字符串内说明是被截断，不猜内容。
 */
function closeUnbalancedJson(text: string): string | null {
  const start = text.search(/[[{]/)
  if (start === -1) return null
  const stack: string[] = []
  let inString = false
  let escaped = false
  for (let cursor = start; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{' || char === '[') {
      stack.push(char === '{' ? '}' : ']')
      continue
    }
    if (char === '}' || char === ']') {
      if (stack.pop() !== char) return null
    }
  }
  if (inString || stack.length === 0) return null
  return text.slice(start) + stack.reverse().join('')
}

/** 从模型文本里取出 JSON；容忍代码围栏、前后说明文字与常见转义瑕疵。 */
export function parseJsonText(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.search(/[[{]/)
  const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'))
  const legacy = start === -1 || end <= start ? candidate : candidate.slice(start, end + 1)
  const bodies = [firstJsonSlice(candidate), legacy, closeUnbalancedJson(candidate)].filter(
    (body, index, list): body is string => body !== null && list.indexOf(body) === index,
  )
  let firstError: unknown = null
  for (const body of bodies) {
    try {
      return JSON.parse(body)
    } catch (error) {
      firstError = firstError ?? error
      try {
        return JSON.parse(repairJsonText(body))
      } catch {
        // 继续尝试下一个候选。
      }
    }
  }
  if (start === -1 || end <= start) throw new Error('模型输出不是合法 JSON')
  throw firstError instanceof Error ? firstError : new Error('模型输出不是合法 JSON')
}

// ---------------------------------------------------------------------------
// 提示词
// ---------------------------------------------------------------------------

const CONCEPT_LIMITS: Record<CompileDepth, number> = { quick: 8, standard: 16, deep: 28 }

const chapterPrefix = (chapterIndex: number): string => `ch${chapterIndex}:`

/** 去掉模型可能自行加上的章前缀（含写错章节序号的情况）。 */
const withoutChapterPrefix = (localId: string): string =>
  localId.replace(/^ch-?\d+[:：]\s*/i, '').trim()

/** 与当前段重叠的锚点；没有位置信息时返回 null，提示词退回整章 cfi 列表。 */
const anchorsInSegment = (
  chapter: CompileChapter,
  segment?: { start: number; end: number },
): ChapterAnchorSpan[] | null => {
  if (!chapter.anchorSpans?.length) return null
  if (!segment) return chapter.anchorSpans
  return chapter.anchorSpans.filter((span) => span.start < segment.end && span.end > segment.start)
}

const allowedAnchorCfis = (
  chapter: CompileChapter,
  segment: { start: number; end: number },
): Set<string> | null => {
  const spans = anchorsInSegment(chapter, segment)
  return spans ? new Set(spans.map((span) => span.cfi)) : null
}

/**
 * 模型偶尔把锚点压成裸路径（`/6/10`），丢掉 epubcfi 外壳与字符偏移；
 * 这种写法过不了整串比对，会把整段概念判成无溯源丢掉（实测一章首段 13 个概念丢了 10 个）。
 * 只在本段锚点里能唯一定位时补全，命中多个就不认——不做模糊扩召回。
 */
const recoverBareAnchor = (raw: string, allowed: Set<string> | null): string | null => {
  if (!allowed) return null
  // asCfiArray 已把裸路径包成 epubcfi(/6/12)，这里剥壳后再比对路径。
  const path = raw
    .trim()
    .replace(/^epubcfi\(/, '')
    .replace(/\)$/, '')
  if (!/^\/\d+(?:\/\d+)*$/.test(path)) return null
  const hits = [...allowed].filter((cfi) => cfi.includes(`${path}[`) || cfi.includes(`${path}:`))
  return hits.length === 1 ? hits[0] : null
}

/** 只保留本段锚点；裸路径能唯一定位的补成完整 cfi。 */
const scopedAnchors = (cfis: string[], allowed: Set<string> | null): string[] => {
  if (!allowed) return cfis
  const kept: string[] = []
  for (const cfi of cfis) {
    if (allowed.has(cfi)) kept.push(cfi)
    else {
      const recovered = recoverBareAnchor(cfi, allowed)
      if (recovered) kept.push(recovered)
    }
  }
  return kept
}

const anchorBlock = (chapter: CompileChapter, segment?: { start: number; end: number }): string => {
  const spans = anchorsInSegment(chapter, segment)
  if (spans) {
    if (spans.length === 0) return '（本段没有可用锚点，sourceCfis 留空数组）'
    return spans
      .slice(0, 200)
      .map(({ cfi, start, end }) => {
        const snippet = chapter.text
          .slice(start, Math.min(end, start + 60))
          .replace(/\s+/g, ' ')
          .trim()
        return snippet ? `- ${cfi} | ${snippet}` : `- ${cfi}`
      })
      .join('\n')
  }
  const anchors = unique(chapter.anchors ?? []).slice(0, 200)
  if (anchors.length === 0) return '（本章没有可用锚点，sourceCfis 留空数组）'
  return anchors.map((cfi) => `- ${cfi}`).join('\n')
}

export function buildConceptPrompt(
  chapter: CompileChapter,
  depth: CompileDepth,
  outputLanguage?: PromptLanguage,
  segment?: { start: number; end: number; text?: string },
): { system: string; user: string } {
  const limit = CONCEPT_LIMITS[depth]
  return {
    system: [
      '你是书籍知识编译助手。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      `JSON 形状：{"concepts":[{"localId":"c1","name":"概念名","type":"concept|person|term|theory","aliases":[],"definition":"书中定义","points":["要点"],"sourceCfis":["本段锚点"],"confidence":0.9}],"chapterDefinition":"章标题这个概念的定义"}`,
      '规则：只抽取正文明确支持的概念，不补充书外知识；sourceCfis 只能取本段锚点；名称用书中写法。',
      '只抽取与书籍主题相关的知识性概念（技术、方法、原理、系统、术语、理论）；读者身份、作者经历、课程或训练营、致谢、出版与配套资料等书籍元信息一律不抽取。',
      '同一概念不要用不同名称重复输出（如「评估方法」与「评估机制」）；简写与全称合并，全称放 aliases。',
      '名称必须是简短名词短语（建议不超过 12 个字），不要用完整句子、公式或含 = + → 、 等符号的表达式；公式与解释写进 definition。',
      'definition 用一到两句说明书中定义；points 列 1–3 条正文支持的要点，不要复述定义。',
      'chapterDefinition 写「章标题」这个概念本身的定义，取章首的定义或概要，不要复述某个子概念；正文没给出就留空字符串。',
      '章标题这个概念由系统按章补入，concepts 里不要再输出它，也不要把它的名字当别名。',
      '字符串内的英文双引号必须转义（\\"）；引用原文优先用「」，不要输出未转义的引号。',
      `definition 与 points 用${outputLanguage?.name ?? '中文'}书写；name、aliases 保持书中原文，便于与正文锚点对应。`,
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      `最多 ${limit} 个概念，每条至少一个 sourceCfis。`,
      '可用锚点（cfi | 原文片段）：',
      anchorBlock(chapter, segment),
      '正文：',
      segment?.text ?? chapter.text,
    ].join('\n'),
  }
}

const RELATED_HEADING = /^#{1,6}\s*(Related|关联|延伸阅读|相关章节|参见)\s*$/i
const RELATED_BARE = /^(Related|关联|延伸阅读|相关章节|参见)$/i
/** 纯文本导出里的已知小节标题：整行就是标题，没有 `#`。 */
const PLAIN_SECTION_BOUNDARY =
  /^(Related|关联|延伸阅读|相关章节|参见|Sources|来源|参考|参考资料|参考书目|Key Takeaways|Takeaways|要点|关键要点|本章要点|要点回顾|术语表|术语速查|术语速查表|术语清单|练习|思考题|本章小结)$/i

/**
 * epub 导出的章节正文没有 markdown 标记，小节标题是整行裸文本：
 * 取标题后第一个连续块——跳过标题后的空行，遇到空行或下一个已知小节标题即停。
 */
export function plainSectionBlock(
  text: string,
  pattern: RegExp,
): { title: string; lines: string[] } | null {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const title = lines[i].trim()
    if (!title || /^#{1,6}\s/.test(title) || !pattern.test(title)) continue
    const body: string[] = []
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j].trim()
      if (!line) {
        if (body.length > 0) break
        continue
      }
      if (/^#{1,6}\s/.test(line) || PLAIN_SECTION_BOUNDARY.test(line)) break
      body.push(line)
    }
    return { title, lines: body }
  }
  return null
}

/**
 * Related 小节在正文末尾，离概念清单七十多行，模型整段忽略它。
 * v4/v6 两轮 34 份关系输出里，拿 Related 条目做证据的关系为 0 条。
 * 这里把条目抽出来单独摆到清单下面，跟章标题注入同样的确定性做法。
 * markdown 取列表项；纯文本导出取裸行块。
 */
export function relatedEntryLines(text: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => RELATED_HEADING.test(line.trim()))
  const entries: string[] = []
  if (start !== -1) {
    for (const line of lines.slice(start + 1)) {
      const trimmed = line.trim()
      if (/^#{1,6}\s/.test(trimmed)) break
      if (/^[-*]\s+/.test(trimmed)) entries.push(trimmed.replace(/^[-*]\s+/, ''))
    }
  }
  if (entries.length > 0) return entries
  return plainSectionBlock(text, RELATED_BARE)?.lines ?? []
}

/**
 * Related 条目名与概念名/章标题的比对键。同一名字在书里写法不一：
 * 条目写 [[Agent-Skills生态]]，章标题写「46　Agent Skills 生态」；空格与连字符不算差异。
 */
const relatedKey = (name: string): string => normalizeEntityName(name).replace(/[-_·・]/g, '')

/** 条目名取破折号前的部分；名字里本就带连字符（Rule-Layering-L0L3）时不能按连字符切。 */
function relatedEntryName(entry: string): string {
  return relatedKey(entry.split(/\s*[—–]\s*|\s+-\s+/)[0] ?? '')
}

/** 目录标题去掉冒号后的副标题与前置章号，只留主段；与 titleCoreConcept 同一口径。 */
export function siblingTitleKey(title: string): string {
  return relatedKey(title.split(/[：:（(]/)[0] ?? '').replace(/^\d+/, '')
}

/** 同一次编译里参与的其他章节；Related 常指向整章主题，那些章节标题才是端点。 */
export interface ChapterSibling {
  index: number
  title: string
}

/**
 * 条目常写章标题的短名：[[Skill自优化]] 对章标题「Skill 自优化总览」。
 * 精确命中优先；短名是唯一前缀时才认，避免「Agent」这类短词连到任意一章。
 */
function matchSiblingTitle(
  siblings: readonly ChapterSibling[] | undefined,
  currentIndex: number,
  key: string,
): ChapterSibling | undefined {
  if (!key) return undefined
  const others = (siblings ?? []).filter((item) => item.index !== currentIndex)
  const exact = others.filter((item) => siblingTitleKey(item.title) === key)
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined
  if (key.length < 4) return undefined
  const prefixed = others.filter((item) => siblingTitleKey(item.title).startsWith(key))
  return prefixed.length === 1 ? prefixed[0] : undefined
}

/** 别章标题的端点 id，与章标题注入用同一个保留 id，合并后自然落到同一实体。 */
const siblingLocalId = (chapterIndex: number): string => prefixLocalId(chapterIndex, 'title')

/**
 * Related 条目的说明是作者写下的关系断言，类型和方向按词表就能读出。
 * 模型在同一批真值上有两次把「…的前提」写成反箭头，交给代码判更稳。
 * reverse：说明讲的是条目概念对本章的角色（「X 是本章的前提」即 X → 本章）。
 */
const RELATED_CUE_RULES: ReadonlyArray<{ type: string; pattern: RegExp; reverse: boolean }> = [
  { type: '包含', pattern: /所属知识域|所属层|所属篇|知识域/, reverse: true },
  { type: '前置', pattern: /依赖|前提|先读|基础(?!设施)|前置/, reverse: true },
  { type: '对比', pattern: /对比|区别|差异|替代|versus|\bvs\b/i, reverse: false },
  { type: '协作', pattern: /衔接|配合|搭档|联动|协同|搭配|组合/, reverse: false },
  { type: '应用', pattern: /载体|实现|落地|工程化|落到/, reverse: true },
  { type: '扩展', pattern: /扩展|延伸|补充|补足|深入/, reverse: false },
  { type: '风险', pattern: /失败|风险|坑|陷阱|反例|失控|过载|合规/, reverse: false },
]

/** 被否定的断言不成关系：「不需要先掌握 X」推不出前置。 */
const RELATED_NEGATION = /不需要|不必|无需|不用先|不能|不是|并非|不构成|不算|无须/

/** 少数说明反过来写明「本章是目标的前置/基础」，此时不换向。 */
const RELATED_SELF_IS_SOURCE =
  /本文[^。]{0,12}是其(前置|基础)|本章[^。]{0,12}是其(前置|基础)|是[^。]{0,20}(方法论基础|共性基础)/

/** 条目破折号后的说明；名字里自带的连字符（Rule-Layering-L0L3）不算分隔符。 */
function relatedCue(entry: string): string {
  const parts = entry.split(/\s*[—–]\s*|\s+-\s+/)
  return parts.length > 1 ? parts.slice(1).join(' — ') : ''
}

/**
 * Related 小节 → 关系边。端点先找本章概念，再按唯一前缀找同批别章标题；
 * 没有说明、说明被否定或端点落空的条目不产出，宁缺毋滥与模型口径一致。
 */
export function relatedEdges(
  chapter: CompileChapter,
  concepts: readonly ConceptCandidate[],
  siblings: readonly ChapterSibling[] | undefined,
  provenanceCfis: readonly string[],
): RelationDraftInput[] {
  const titleId = prefixLocalId(chapter.index, 'title')
  const title = concepts.find((item) => item.localId === titleId)
  if (!title || provenanceCfis.length === 0) return []
  const titleKey = relatedKey(title.name)
  const seen = new Set<string>()
  const edges: RelationDraftInput[] = []
  for (const entry of relatedEntryLines(chapter.text)) {
    const key = relatedEntryName(entry)
    const cue = relatedCue(entry)
    if (!key || !cue || key === titleKey) continue
    const hit = concepts.find(
      (concept) =>
        concept.localId !== titleId &&
        [concept.name, ...concept.aliases].some((name) => {
          const candidate = relatedKey(name)
          return candidate === key || candidate.startsWith(key)
        }),
    )
    const targetId = hit?.localId ?? matchSiblingTitle(siblings, chapter.index, key)?.index
    const dstId = typeof targetId === 'number' ? siblingLocalId(targetId) : targetId
    if (!dstId) continue
    const rule = RELATED_CUE_RULES.find((item) => {
      const match = item.pattern.exec(cue)
      if (!match) return false
      const window = cue.slice(Math.max(0, match.index - 24), match.index + 24)
      return !RELATED_NEGATION.test(window)
    })
    if (!rule) continue
    const swap = rule.reverse && !RELATED_SELF_IS_SOURCE.test(cue)
    const srcLocalId = swap ? dstId : titleId
    const dstLocalId = swap ? titleId : dstId
    const dedupeKey = `${srcLocalId}|${dstLocalId}|${rule.type}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    edges.push({
      srcLocalId,
      dstLocalId,
      type: rule.type,
      weight: 1,
      provenanceCfis: provenanceCfis.slice(0, 1),
      confidence: 1,
    })
  }
  return edges
}

/** 关系阶段不再把 Related 小节交给模型：条目已由 relatedEdges 确定性成边。 */
export function stripRelatedSection(text: string): string {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => {
    const trimmed = line.trim()
    return RELATED_HEADING.test(trimmed) || RELATED_BARE.test(trimmed)
  })
  if (start === -1) return text
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    const trimmed = (lines[index] ?? '').trim()
    if (/^#{1,6}\s/.test(trimmed) || PLAIN_SECTION_BOUNDARY.test(trimmed)) {
      end = index
      break
    }
  }
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n')
}

export function buildRelationPrompt(
  chapter: CompileChapter,
  concepts: ConceptCandidate[],
  outputLanguage?: PromptLanguage,
  segment?: { start: number; end: number; text?: string; index?: number },
): { system: string; user: string } {
  const prefix = chapterPrefix(chapter.index)
  const limit = Math.min(10, Math.max(4, concepts.length))
  const exposed = concepts.map((concept) => {
    // 只暴露段内 localId（去掉章/段前缀），避免模型照抄前缀或写错段号。
    const scoped = concept.localId.startsWith(prefix)
      ? concept.localId.slice(prefix.length)
      : concept.localId
    // 别段补进来的概念保留原段号：去掉后会与本段同号的 cN 撞成歧义端点。
    const localId =
      segment?.index === undefined
        ? scoped.replace(/^s\d+:/i, '')
        : scoped.replace(new RegExp(`^s${segment.index}:`, 'i'), '')
    return { concept, localId }
  })
  const list = exposed
    .map(({ concept, localId }) => `- ${localId} | ${concept.name} | ${concept.aliases.join('、')}`)
    .join('\n')
  return {
    system: [
      '你是书籍知识编译助手。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      'JSON 形状：{"relations":[{"srcLocalId":"c1","dstLocalId":"c2","type":"关系类型","evidence":"正文支撑句","weight":1,"provenanceCfis":["本章锚点"],"confidence":0.9}]}',
      '概念清单每行格式为：localId | 名称 | 别名（别名可能为空）。',
      '端点必须逐字复制第一列的 localId，不得改写、不得用名称代替 ID，也不得连接清单外的概念。',
      'evidence 必须从本段正文逐字摘录支撑该关系的原句（不超过 80 字），不得改写、拼接或凭印象编造。',
      '原句超过 80 字时，摘录其中连续的一段（可只含关系一端），不要靠删字、跳字或省略括注来压缩长度——删改过的摘录会被判为证据不符而整条丢弃。',
      'evidence 中要出现与类型相符的表述（包含用「包括/组成/属于」，前置用「前置/前提/需要」）；只把两个概念并列提起不算关系。',
      'evidence 必须提到关系至少一端的概念名或别名，不能只写「本章」「这类技术」等泛称。',
      '同属一份前置知识清单的并列项之间没有前置关系，不要互连。',
      '前置关系不要连向「实验和思考题」「配套代码仓库」等书籍栏目：它们是学习材料，不是被前置的知识点。',
      '只输出正文中有明确句子支撑的关系；宁缺毋滥，不确定就不输出。同属一章、章节相邻、词义相近都不构成关系证据。',
      '关系类型与方向（src → dst）：',
      '- 前置：src 是理解 dst 前必须先掌握的背景或先修，src 先于 dst；',
      '- 包含：src 是整体或上位概念，dst 是其中的组成部分或子类；',
      '- 因果：src 导致、促成或直接引起 dst；',
      '- 对比：正文把两者明确并列比较，方向和类型可以互换；',
      '- 应用：src 是 dst 的具体实践或使用方式（用 dst 解决问题）；',
      '- 协作：两者配合、衔接或联动完成同一目标，方向和类型可以互换；',
      '- 风险：一方是另一方的失败模式、陷阱或代价，方向和类型可以互换；',
      '- 扩展：一方在另一方基础上延伸或补充，方向和类型可以互换。',
      '方向示例（只判断方向，不要输出示例中的概念）：微积分 → 前置 → 梯度下降；数据库 → 包含 → 索引。',
      '只有正文出现对应表述时才输出该类型：',
      '- 前置：「需要先」「前置知识」「基础」「再学」等；',
      '- 包含：「由…组成」「包括」「分为」「属于」「是…的一种」等；',
      '- 因果：「导致」「因此」「使得」「引起」等；',
      '- 对比：「相比」「不同」「而是」等；',
      '- 应用：「用…解决」「用于」「通过…实现」等；',
      '- 协作：「配合」「衔接」「搭档」「联动」等；',
      '- 风险：「失败」「陷阱」「坑」「反例」等；',
      '- 扩展：「扩展」「延伸」「补充」等。',
      '「前置」「包含」最易写反：src 必须是先修或上位概念，读不通就删掉。',
      '全书章节安排不是概念关系：「某章介绍 X」「目录包含 X」不得作为包含关系的证据；章节先后也不构成前置关系。',
      '包含关系必须来自同一段正文对概念本身的组成或分类表述。',
      '不要用「包含」表示「书中讲到了」「读者需要阅读」；只用于概念之间的组成或分类。',
      '不要用「应用」充当兜底类型；无法归入以上关系类型时不要输出。',
      'provenanceCfis 必须非空且取自本段锚点，只选直接支撑该关系的那一条。',
      `关系类型（type）用${outputLanguage?.name ?? '中文'}书写；概念名保持原样。`,
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      // 与段相关的变量放 user：system 逐字节稳定才吃得到前缀缓存。
      `本段最多 ${limit} 条；同一对概念只保留最贴切的一个类型；不要自环。`,
      '概念（localId | 名称 | 别名）：',
      list || '（无）',
      '可用锚点（cfi | 原文片段）：',
      anchorBlock(chapter, segment),
      '正文：',
      stripRelatedSection(segment?.text ?? chapter.text),
    ].join('\n'),
  }
}

// ---------------------------------------------------------------------------
// 分段与抽取
// ---------------------------------------------------------------------------

export interface RelationVerifyCandidate {
  /** 复核提示词里的 1 起序号。 */
  index: number
  type: string
  srcName: string
  dstName: string
  evidence: string
}

/**
 * 逐条复核关系：只看证据句能否支撑该方向和类型。
 * 词汇表只作复核不可用时的兜底，避免「决定/转化为」这类正常表述被误杀。
 */
export function buildRelationVerifyPrompt(
  chapter: CompileChapter,
  candidates: RelationVerifyCandidate[],
): { system: string; user: string } {
  return {
    system: [
      '你是书籍知识图谱的审核员。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      'JSON 形状：{"decisions":[{"index":1,"keep":true,"reason":"简短理由"}]}',
      '对下面每一条候选关系，判断 evidence 这句话是否直接支撑「src → 类型 → dst」。',
      '- 方向和类型都要能从证据句读出；读不通或需要正文以外的推断就 keep=false；',
      '- 证据只是把两个概念并列提起、讲章节安排、或说「书中介绍了」时 keep=false；',
      '- 证据出现「第…章」「本章」「完整技术栈」「全书结构」等章节或目录描述时，不能作为包含关系的证据；',
      '- 两个概念共同依赖同一个基础时，它们之间没有前置关系（如「线性代数有助于理解嵌入和注意力机制」不能推出嵌入 → 前置 → 注意力）；',
      '- 先确认证据句里提到的是这两个概念（或别名）；讲的是清单里其他概念时 keep=false；',
      '- 证据明确写出「是…的前提」「需要先」「有助于理解」且对象正是 dst 时，即使同时带阅读建议，也按前置 keep=true；',
      '- 包含必须有明确的组成或分类表述（由…组成、包括、分为、属于、是…的一种、公式里的 = 或 +）；「在…中体验到」「涉及」「一起讨论」不算包含；',
      '- 前置的 src 必须是先修或上位概念；包含的 src 必须是整体或上位；方向写反就 keep=false；',
      '- 证据要求补充上下文才能成立、或两个概念只是同属一份没有关系说明的清单时 keep=false。',
      '每个候选都必须给出 index 和 keep，不要遗漏，不要输出候选以外的条目。',
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      '候选（序号. src → 类型 → dst｜证据）：',
      candidates
        .map(
          (item) =>
            `${item.index}. ${item.srcName} → ${item.type} → ${item.dstName}｜${item.evidence}`,
        )
        .join('\n'),
    ].join('\n'),
  }
}

interface Segment {
  index: number
  count: number
  text: string
  /** 相对章节正文的字符偏移。 */
  start: number
  end: number
}

/** 有界并发；返回数组与输入同序，保证归并结果与串行一致。 */
async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const size = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  const results = new Array<R>(items.length)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await fn(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: size }, () => worker()))
  return results
}

function segmentsOf(chapter: CompileChapter, maxChars: number): Segment[] {
  if (chapter.text.length <= maxChars) {
    return [{ index: 0, count: 1, text: chapter.text, start: 0, end: chapter.text.length }]
  }
  // 抽取分段不要重叠：overlap 会把段首退到词/代码行中间（实测 ch19 段首成「gent 化…」、
  // ch34 段首成「E --> D6[…]」），模型据此抽出残词概念名，且同一段文字被相邻两段重复抽取。
  // 检索索引仍保留 overlap，两处用途不同。
  const chunks: TextChunk[] = splitChapter(chapter.text, chapter.id, { overlapRatio: 0 })
  const groups: TextChunk[][] = []
  let current: TextChunk[] = []
  let currentLength = 0
  for (const chunk of chunks) {
    if (current.length > 0 && currentLength + chunk.text.length > maxChars) {
      groups.push(current)
      current = [chunk]
      currentLength = chunk.text.length
    } else {
      current.push(chunk)
      currentLength += chunk.text.length + 1
    }
  }
  if (current.length > 0) groups.push(current)
  return groups.map((group, index) => {
    // 用原文切片而不是拼接 chunk，偏移量才能与锚点位置对齐。
    const start = group[0].charStart
    const end = group[group.length - 1].charEnd
    return {
      index,
      count: groups.length,
      text: chapter.text.slice(start, end),
      start,
      end,
    }
  })
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : fallback

const asStringArray = (value: unknown, limit: number): string[] =>
  unique(asArray(value).filter((item): item is string => typeof item === 'string')).slice(0, limit)

// 模型常丢掉 epubcfi(...) 外壳只吐内部路径；不补壳则锚点过滤与解析全失配，整章概念被丢光。
const asCfiArray = (value: unknown, limit: number): string[] =>
  unique(
    asStringArray(value, limit).map((raw) => {
      const cfi = raw.trim()
      return cfi.startsWith('/') ? `epubcfi(${cfi})` : cfi
    }),
  )

const asNumber = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const asEntityType = (value: unknown): EntityType => {
  const key = typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : ''
  if (ENTITY_TYPES.includes(key as EntityType)) return key as EntityType
  return ENTITY_TYPE_SYNONYMS[key] ?? 'concept'
}

/** 抽取 + Schema 校验；失败重试一次，仍失败返回 null 并交给调用方计数。 */
async function extractOnce(
  ports: PipelinePorts,
  request: Omit<ExtractionRequest, 'attempt' | 'system' | 'user'>,
  schema: JsonSchema,
  prompt: { system: string; user: string },
  cacheKey: string,
): Promise<{ value: unknown } | { error: string }> {
  if (ports.cache) {
    try {
      const cached = await ports.cache.read(cacheKey)
      if (cached != null && validateSchema(cached, schema).length === 0) {
        return { value: cached }
      }
    } catch {
      // 缓存读失败按未命中处理。
    }
  }
  let lastError = ''
  // 抛错（超时/网络）与产出了不合法 JSON 是两回事：前者根本没输出，
  // 让模型去改双引号转义是错的指令，该要求它直接输出、别长篇推演。
  let lastFailureWasNoOutput = false
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    abortIfNeeded(ports.signal)
    try {
      // 第二次把上一次的失败原因带回提示词，避免原样重试得到同样的坏 JSON。
      const retryHint = lastFailureWasNoOutput
        ? `上一次调用未产出可用输出（${lastError}）。这次请直接输出合法 JSON，不要长篇推演，条目宁少勿多。`
        : `上一次输出无法解析（${lastError}）。请重新输出合法 JSON：字符串内的英文双引号写成 \\" 或改用「」。`
      const attemptPrompt =
        attempt === 1
          ? prompt
          : {
              system: prompt.system,
              user: `${prompt.user}\n\n${retryHint}`,
            }
      // 只有 ports.extract 自己抛才是「没输出」；拿到输出后立刻翻回 false，
      // 之后 parseJsonText 抛（输出不是合法 JSON）仍属「输出不合法」。
      lastFailureWasNoOutput = true
      const raw = await ports.extract({
        ...request,
        ...attemptPrompt,
        attempt,
        signal: ports.signal,
      })
      lastFailureWasNoOutput = false
      const parsed = typeof raw === 'string' ? parseJsonText(raw) : raw
      const errors = validateSchema(parsed, schema)
      if (errors.length === 0) {
        if (ports.cache) {
          try {
            await ports.cache.write(cacheKey, parsed)
          } catch {
            // 缓存写失败不影响编译。
          }
        }
        return { value: parsed }
      }
      lastError = errors.slice(0, 3).join('；')
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      // 超时/取消重试只会把等待翻倍，直接交给调用方按章降级。
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'timeout' || code === 'aborted') break
    }
  }
  return { error: lastError || '抽取失败' }
}

// ---------------------------------------------------------------------------
// 结果归一化
// ---------------------------------------------------------------------------

/** 章节内 id 统一加章节前缀；多段章节再加段号，避免各段 c1/c2 互相覆盖。 */
export const prefixLocalId = (
  chapterIndex: number,
  localId: string,
  segmentIndex = 0,
  segmentCount = 1,
): string => {
  const prefix = chapterPrefix(chapterIndex)
  const clean = localId.trim().replace(/^ch-?\d+[:：]\s*/i, '')
  if (segmentCount > 1 && /^s\d+:/i.test(clean)) return `${prefix}${clean}`
  const scope = segmentCount > 1 ? `${prefix}s${segmentIndex}:` : prefix
  return clean.startsWith(scope) ? clean : `${scope}${clean}`
}

function normalizeConcepts(
  value: unknown,
  chapter: CompileChapter,
  failures: ExtractionFailure[],
  segment: Segment,
): ConceptCandidate[] {
  const items = asArray((value as { concepts?: unknown }).concepts)
  const result: ConceptCandidate[] = []
  const seen = new Set<string>()
  const allowed = allowedAnchorCfis(chapter, segment)
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const localId = asString(record.localId).trim()
    const name = asString(record.name).trim()
    if (!localId || !name) {
      failures.push({
        chapterId: chapter.id,
        stage: 'concepts',
        segmentIndex: segment.index,
        reason: '概念缺少 localId 或名称',
      })
      continue
    }
    const key = prefixLocalId(chapter.index, localId, segment.index, segment.count)
    if (seen.has(key)) continue
    seen.add(key)
    const sourceCfis = asCfiArray(record.sourceCfis, 12)
    result.push({
      localId: key,
      name,
      type: asEntityType(record.type),
      aliases: asStringArray(record.aliases, 8),
      definition: asString(record.definition).trim(),
      points: asStringArray(record.points, 12),
      // 有位置信息时只留本段锚点，挡住模型抄别段 cfi。
      sourceCfis: scopedAnchors(sourceCfis, allowed),
      confidence: clamp(asNumber(record.confidence, 1), 0, 1),
    })
  }
  return result
}

interface ChapterConceptIndex {
  byId: Map<string, ConceptCandidate>
  byBareId: Map<string, ConceptCandidate[]>
  byName: Map<string, ConceptCandidate[]>
}

function buildConceptIndex(
  concepts: ConceptCandidate[],
  chapterIndex: number,
  segmentIndex?: number,
): ChapterConceptIndex {
  const prefix = chapterPrefix(chapterIndex)
  const byId = new Map<string, ConceptCandidate>()
  const byBareId = new Map<string, ConceptCandidate[]>()
  const byName = new Map<string, ConceptCandidate[]>()
  const add = (
    map: Map<string, ConceptCandidate[]>,
    key: string,
    concept: ConceptCandidate,
  ): void => {
    if (!key) return
    const list = map.get(key)
    if (list) {
      if (!list.includes(concept)) list.push(concept)
    } else {
      map.set(key, [concept])
    }
  }
  for (const concept of concepts) {
    for (const id of [concept.localId, concept.previousLocalId]) {
      if (!id) continue
      byId.set(id, concept)
      const bare = id.startsWith(prefix) ? id.slice(prefix.length) : id
      add(byBareId, bare, concept)
      // 多段章节的 localId 形如 s0:c1；模型常按提示词只回 c1，段内唯一时也认。
      // 别段补进来的概念在提示词里带原段号，不登记裸键：每段都从 c1 编号，
      // 登记了就把本段自己的 c1 顶成双候选，整条关系按歧义丢弃。
      const owner = /^s(\d+):/i.exec(bare)
      const foreign =
        owner !== null && segmentIndex !== undefined && Number(owner[1]) !== segmentIndex
      if (!foreign) {
        const segmentFree = bare.includes(':') ? bare.slice(bare.lastIndexOf(':') + 1) : bare
        add(byBareId, segmentFree, concept)
      }
    }
    add(byName, normalizeEntityName(concept.name), concept)
    for (const alias of concept.aliases) add(byName, normalizeEntityName(alias), concept)
  }
  return { byId, byBareId, byName }
}

type EndpointResolution =
  | { kind: 'matched'; concept: ConceptCandidate }
  | { kind: 'ambiguous'; candidates: ConceptCandidate[] }
  | { kind: 'missing' }

/**
 * 严格按固定顺序解析端点：① 原样精确匹配 localId；② 去掉章前缀后匹配；
 * ③ 本章唯一名称/别名匹配。任何一步出现多候选都返回 ambiguous，交调用方丢弃，不猜。
 */
function resolveEndpoint(
  index: ChapterConceptIndex,
  raw: string,
  external?: Map<string, string>,
): EndpointResolution {
  const exact = index.byId.get(raw)
  if (exact) return { kind: 'matched', concept: exact }

  // 别章标题只在给全形 chN:title 时认，不做裸名模糊匹配：那会把正文里同名概念带错章。
  const externalName = external?.get(raw)
  if (externalName) {
    return {
      kind: 'matched',
      concept: {
        localId: raw,
        name: externalName,
        type: 'concept',
        aliases: [],
        definition: '',
        points: [],
        sourceCfis: [],
        confidence: 1,
      },
    }
  }

  const bare = withoutChapterPrefix(raw)
  if (bare) {
    const byBareId = index.byBareId.get(bare) ?? []
    if (byBareId.length === 1) return { kind: 'matched', concept: byBareId[0] }
    if (byBareId.length > 1) return { kind: 'ambiguous', candidates: byBareId }
  }

  for (const key of new Set([normalizeEntityName(bare), normalizeEntityName(raw)])) {
    if (!key) continue
    const byName = index.byName.get(key) ?? []
    if (byName.length === 1) return { kind: 'matched', concept: byName[0] }
    if (byName.length > 1) return { kind: 'ambiguous', candidates: byName }
  }
  return { kind: 'missing' }
}

interface NormalizedRelations {
  /** 通过结构、证据逐字与端点解析的候选，等待模型复核。 */
  verify: Array<{ draft: RelationDraftInput; candidate: RelationVerifyCandidate }>
  /** 歧义端点等关系级丢弃；按原因进编译报告。 */
  discarded: DiscardedItem[]
  /** 未命中偏好集合的关系类型（已规整），用于报告计数。 */
  unknownTypes: string[]
  /** 模型输出的关系条数（含被丢弃的），用于判断本章关系是否全部无效。 */
  attempts: number
}

/**
 * 各关系类型在正文里的表述线索；复核不可用时用它兜底。
 * 证据要求逐字摘录，技术书里常用并列对照（A 偏…，B 是…）和箭头表因果，
 * 不带连接词，所以线索必须同时收结构词与符号，否则降级时会误丢有效关系。
 */
const RELATION_EVIDENCE_CUES: Record<string, string[]> = {
  前置: [
    '前置',
    '先于',
    '先学',
    '先掌握',
    '需要先',
    '需要',
    '前提',
    '基于',
    '有助于',
    '才能',
    '再学',
  ],
  包含: ['包含', '包括', '组成', '分为', '属于', '一种', '一部分', '构成', '涵盖', '=', '+'],
  因果: ['导致', '因此', '所以', '使得', '引起', '造成', '促使', '从而', '因果', '→', '=>', '->'],
  对比: [
    '相比',
    '不同',
    '区别',
    '而是',
    '对比',
    '反之',
    '差异',
    '但',
    '另一种',
    '一侧',
    '偏',
    '侧重',
    '而',
    '则',
    '相较',
  ],
  应用: ['用于', '通过', '解决', '实现', '借助', '运用'],
  协作: ['协作', '协同', '配合', '衔接', '搭档', '联动', '搭配', '组合', '互补'],
  风险: ['风险', '失败', '陷阱', '坑', '反例', '失控', '过载', '隐患', '代价', '合规'],
  扩展: ['扩展', '延伸', '拓展', '补充', '补足', '深入', '基础上'],
}

/**
 * 证据与正文比对的规整：模型摘录时会丢掉 markdown 强调符、把弯引号写成直引号，
 * 只去空白会把这类逐字摘录判成「证据不符」。实测 13 条误杀里 11 条出自这两种改写。
 * 两侧同样处理，编造的句子仍然匹配不上。
 */
const compactText = (text: string): string =>
  text
    .replace(/\s+/g, '')
    .replace(/[*_`~>]/g, '')
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‘’‚‛]/g, "'")

const cueAccepts = (type: string, evidence: string): boolean => {
  const cues = RELATION_EVIDENCE_CUES[type]
  if (!cues) return true
  const compact = compactText(evidence)
  return cues.some((cue) => compact.includes(cue))
}

function normalizeRelations(
  value: unknown,
  chapter: CompileChapter,
  concepts: ConceptCandidate[],
  failures: ExtractionFailure[],
  segment: Segment,
  external?: Map<string, string>,
): NormalizedRelations {
  const items = asArray((value as { relations?: unknown }).relations)
  const index = buildConceptIndex(concepts, chapter.index, segment.index)
  const result: NormalizedRelations['verify'] = []
  const discarded: DiscardedItem[] = []
  const unknownTypes: string[] = []
  const allowed = allowedAnchorCfis(chapter, segment)
  const segmentText = compactText(segment.text)
  // Related 小节条目既是端点的合法来源，也是复核眼里唯一的「条目即关系断言」依据。
  const relatedTexts = relatedEntryLines(segment.text).map(compactText)
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const srcRaw = asString(record.srcLocalId).trim()
    const dstRaw = asString(record.dstLocalId).trim()
    const evidence = asString(record.evidence).trim()
    const rawProvenance = asCfiArray(record.provenanceCfis, 12)
    const provenance = scopedAnchors(rawProvenance, allowed)
    const rawType = asString(record.type).trim()
    if (!srcRaw || !dstRaw || !rawType || !evidence || provenance.length === 0) {
      // 结构不完整的关系不进入合并；无 provenance 或证据句的关系绝不下传。
      failures.push({
        chapterId: chapter.id,
        stage: 'relations',
        segmentIndex: segment.index,
        reason: '关系缺少端点、类型、evidence 或 provenance',
      })
      continue
    }
    const compactEvidence = compactText(evidence)
    if (!segmentText.includes(compactEvidence)) {
      discarded.push({
        reason: 'relation_evidence_mismatch',
        detail: `${srcRaw} → ${dstRaw}｜${evidence.slice(0, 60)}`,
      })
      continue
    }
    const srcResolution = resolveEndpoint(index, srcRaw, external)
    const dstResolution = resolveEndpoint(index, dstRaw, external)
    const fromRelated = relatedTexts.some((entry) => entry.includes(compactEvidence))
    // 别章端点只放行 Related 条目：正文里的跨章提及仍按「章节安排不构成关系」拒绝。
    const usesExternal = external?.has(srcRaw) || external?.has(dstRaw)
    if (usesExternal && !fromRelated) {
      failures.push({
        chapterId: chapter.id,
        stage: 'relations',
        segmentIndex: segment.index,
        reason: `跨章端点只允许来自 Related 条目：${srcRaw} → ${dstRaw}`,
      })
      continue
    }
    if (srcResolution.kind === 'ambiguous' || dstResolution.kind === 'ambiguous') {
      discarded.push({
        reason: 'relation_endpoint_ambiguous',
        detail: `${srcRaw} → ${dstRaw}`,
      })
      continue
    }
    if (srcResolution.kind !== 'matched' || dstResolution.kind !== 'matched') {
      failures.push({
        chapterId: chapter.id,
        stage: 'relations',
        segmentIndex: segment.index,
        reason: `关系端点不在本章概念内：${srcRaw} → ${dstRaw}`,
      })
      continue
    }
    const type = normalizeRelationType(rawType)
    if (!type.preferred) unknownTypes.push(type.type)
    const draft: RelationDraftInput = {
      srcLocalId: srcResolution.concept.localId,
      dstLocalId: dstResolution.concept.localId,
      type: type.type,
      weight: clamp(asNumber(record.weight, 1), 0, 1),
      provenanceCfis: provenance,
      confidence: clamp(asNumber(record.confidence, 1), 0, 1),
    }
    result.push({
      draft,
      candidate: {
        index: result.length + 1,
        type: type.type,
        srcName: srcResolution.concept.name,
        dstName: dstResolution.concept.name,
        evidence,
      },
    })
  }
  return { verify: result, discarded, unknownTypes, attempts: items.length }
}

/** 一次模型复核判定候选关系去留；复核调用失败时退回词汇线索。 */
async function verifyRelations(
  ports: PipelinePorts,
  chapter: CompileChapter,
  segment: Segment,
  concepts: ConceptCandidate[],
  candidates: NormalizedRelations['verify'],
  failures: ExtractionFailure[],
): Promise<{ accepted: RelationDraftInput[]; discarded: DiscardedItem[] }> {
  if (candidates.length === 0) return { accepted: [], discarded: [] }
  const piece = { ...chapter, text: segment.text }
  const prompt = buildRelationVerifyPrompt(
    piece,
    candidates.map((item) => item.candidate),
  )
  const outcome = await extractOnce(
    ports,
    {
      stage: 'verify',
      chapter: piece,
      segmentIndex: segment.index,
      segmentCount: segment.count,
      concepts,
    },
    RELATION_VERIFY_SCHEMA,
    prompt,
    `verify:${chapter.id}:${segment.index}`,
  )
  if ('error' in outcome) {
    failures.push({
      chapterId: chapter.id,
      stage: 'verify',
      segmentIndex: segment.index,
      reason: `关系复核失败，已退回词汇校验：${outcome.error}`,
    })
  }
  const decisions = new Map<number, boolean>()
  if (!('error' in outcome)) {
    for (const item of asArray((outcome.value as { decisions?: unknown }).decisions)) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const index = Math.floor(asNumber(record.index, 0))
      if (index < 1 || typeof record.keep !== 'boolean') continue
      decisions.set(index, record.keep)
    }
  }
  const accepted: RelationDraftInput[] = []
  const discarded: DiscardedItem[] = []
  for (const { draft, candidate } of candidates) {
    const keep = decisions.get(candidate.index)
    if (keep === true) {
      accepted.push(draft)
      continue
    }
    if (keep === false) {
      discarded.push({
        reason: 'relation_rejected_by_verifier',
        detail: `${candidate.type}｜${candidate.evidence.slice(0, 60)}`,
      })
      continue
    }
    // 复核没有给出该条（或整次复核失败）时，用词汇线索兜底。
    if (cueAccepts(candidate.type, candidate.evidence)) {
      accepted.push(draft)
      continue
    }
    discarded.push({
      reason: 'relation_evidence_cue_missing',
      detail: `${candidate.type}｜${candidate.evidence.slice(0, 60)}`,
    })
  }
  return { accepted, discarded }
}

// ---------------------------------------------------------------------------
// 溯源
// ---------------------------------------------------------------------------

async function resolveAll(cfis: string[], resolveAnchor: ResolveAnchor): Promise<string[]> {
  const resolved: string[] = []
  for (const cfi of unique(cfis)) {
    try {
      if (await resolveAnchor(cfi)) resolved.push(cfi)
    } catch {
      // 解析失败按未解析处理，不阻断整批编译。
    }
  }
  return resolved
}

function makePage(
  kind: WikiPageKind,
  id: string,
  title: string,
  sourceCfis: string[],
  body: string,
): GeneratedWikiPage {
  const path = wikiPath(kind, id)
  const hash = anchorsHash(sourceCfis)
  // 所有生成页都带标记；渲染器已写入时 attachGeneratedMarker 原样返回。
  const markedBody = attachGeneratedMarker(body)
  const content = assembleWikiPage(
    {
      title,
      kind,
      sourceCfis,
      version: 1,
      anchorsHash: hash,
      // 版本与时间由调用方在落盘前重算；这里保持确定性。
      compiledAt: 0,
      stale: false,
    },
    markedBody,
  )
  return { path, title, kind, sourceCfis, anchorsHash: hash, body: markedBody, content }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

export interface ChapterExtraction {
  chapterId: string
  concepts: ConceptCandidate[]
  relations: RelationDraftInput[]
  failures: ExtractionFailure[]
  discarded: DiscardedItem[]
  warnings: CompileWarning[]
  unknownRelationTypes: Record<string, number>
}

/** 只认章摘要：epub 正文是 textContent，章首标题与导航粘成一块，截出来的是导航不是定义。 */
const titleDefinition = (chapter: CompileChapter): string =>
  chapter.summary?.trim().slice(0, 200) ?? ''

/**
 * 目录标签形如「9　ReAct：最经典的 Agent 循环」，规整键含章号与副标题，与模型抽出的
 * 「ReAct」不相等，注入概念别名又为空，于是同一事物在实体表里劈成两个节点、关系两半分挂。
 * 这里按主段（取冒号/括号前）认出模型已抽到的那个概念，让它兼任标题锚点。
 *
 * 判据是「主段 = 若干数字 + 候选名」：数字残留即章号，故不依赖章号层数与分隔符。
 * 不用包含匹配，否则「调用」会被认成「工具调用」的标题锚点。
 */
const titleCoreConcept = (
  chapter: CompileChapter,
  concepts: ConceptCandidate[],
): ConceptCandidate | undefined => {
  const head = normalizeEntityName(chapter.title.split(/[：:（(]/)[0] ?? '')
  if (!head) return undefined
  const candidates = concepts.filter((item) =>
    [item.name, ...item.aliases].some((name) => {
      const key = normalizeEntityName(name)
      return (
        key.length > 0 &&
        head.endsWith(key) &&
        /^\d*$/.test(head.slice(0, head.length - key.length))
      )
    }),
  )
  return [...candidates].sort((a, b) => {
    const cfis = b.sourceCfis.length - a.sourceCfis.length
    if (cfis !== 0) return cfis
    return (b.confidence ?? 0) - (a.confidence ?? 0)
  })[0]
}

/**
 * 单章概念 + 关系抽取。
 *
 * 图按章调用它并逐章落检查点；抽取失败只影响本章，不阻塞其他章。
 * `runCompilePipeline` 内部也走同一条路径，避免两套实现漂移。
 */
export async function extractChapter(
  chapter: CompileChapter,
  input: Pick<CompilePipelineInput, 'depth' | 'outputLanguage'> & {
    /** 同批编译的其他章节；Related 指向整章主题时靠它把条目映射成跨章端点。 */
    siblings?: readonly ChapterSibling[]
  },
  ports: PipelinePorts,
): Promise<ChapterExtraction> {
  // 3000 而非 6000：5481 字单段（20 概念、开思考）实测两次 600 秒全超时，整章关系归零。
  const maxChars = Math.max(500, ports.maxCharsPerRequest ?? 3000)
  const failures: ExtractionFailure[] = []
  const discarded: DiscardedItem[] = []
  const warnings: CompileWarning[] = []
  const unknownRelationTypes: Record<string, number> = {}
  const siblings = (input.siblings ?? []).filter((item) => item.index !== chapter.index)
  const externalEndpoints = new Map(
    siblings.map((item) => [siblingLocalId(item.index), item.title.trim()]),
  )

  // 1. 概念抽取
  const segments = segmentsOf(chapter, maxChars)
  const concepts: ConceptCandidate[] = []
  const conceptsBySegment = new Map<number, ConceptCandidate[]>()
  const seenConcepts = new Set<string>()
  let chapterDefinition = ''
  abortIfNeeded(ports.signal)
  // 段间只并发调用，归并仍按段序串行，保证 chapterDefinition 与概念顺序可复现。
  const conceptOutcomes = await mapWithLimit(
    segments,
    ports.segmentConcurrency ?? 1,
    async (segment) => {
      abortIfNeeded(ports.signal)
      const piece = { ...chapter, text: segment.text }
      const prompt = buildConceptPrompt(piece, input.depth, input.outputLanguage, segment)
      const outcome = await extractOnce(
        ports,
        {
          stage: 'concepts',
          chapter: piece,
          segmentIndex: segment.index,
          segmentCount: segment.count,
          concepts: [],
        },
        CONCEPT_OUTPUT_SCHEMA,
        prompt,
        `concepts:${chapter.id}:${segment.index}`,
      )
      return { segment, outcome }
    },
  )
  for (const { segment, outcome } of conceptOutcomes) {
    if ('error' in outcome) {
      failures.push({
        chapterId: chapter.id,
        stage: 'concepts',
        segmentIndex: segment.index,
        reason: outcome.error,
      })
      continue
    }
    // 只认首个非空输出：章首的定义/概要落在首段，后续段拿不到。
    if (!chapterDefinition) {
      chapterDefinition = asString(
        (outcome.value as { chapterDefinition?: unknown }).chapterDefinition,
      ).trim()
    }
    const extracted = normalizeConcepts(outcome.value, chapter, failures, segment)
    conceptsBySegment.set(segment.index, extracted)
    for (const candidate of extracted) {
      if (seenConcepts.has(candidate.localId)) continue
      seenConcepts.add(candidate.localId)
      concepts.push(candidate)
    }
  }

  // 章标题本身也是概念，且是跨章关系的端点骨架。模型有时只把它写进别的概念的
  // 要点里（Agent 书 ch9 的「异常治理」即如此），因此这里确定性补一条。
  // 概念阶段全段失败时不补：否则空壳标题会顶掉 no_concepts 守卫，把失败当成功发布。
  const titleKey = normalizeEntityName(chapter.title)
  const titleAnchor = chapter.anchors?.[0] ?? chapter.anchorSpans?.[0]?.cfi
  if (conceptsBySegment.size > 0 && titleKey && titleAnchor) {
    const extractedTitle =
      concepts.find(
        (item) =>
          normalizeEntityName(item.name) === titleKey ||
          item.aliases.some((alias) => normalizeEntityName(alias) === titleKey),
      ) ?? titleCoreConcept(chapter, concepts)
    const titleConcept: ConceptCandidate = extractedTitle ?? {
      localId: prefixLocalId(chapter.index, 'title'),
      name: chapter.title.trim(),
      type: 'concept',
      aliases: [],
      definition: (chapterDefinition || titleDefinition(chapter)).slice(0, 200),
      points: [],
      sourceCfis: [titleAnchor],
      confidence: 1,
    }
    // 模型抽到的标题只落在某一段，其余段的 Related 小节就缺「本章主题」端点，只能空输出。
    // 沿用原 cN 补进别段会与那段自己的 cN 撞成歧义端点，故统一改用裸 id 恒为 title 的保留 id。
    const reservedId = prefixLocalId(chapter.index, 'title')
    if (titleConcept.localId !== reservedId) titleConcept.previousLocalId = titleConcept.localId
    titleConcept.localId = reservedId
    if (!extractedTitle) concepts.push(titleConcept)
    for (const scoped of conceptsBySegment.values()) {
      if (!scoped.includes(titleConcept)) scoped.push(titleConcept)
    }
  }

  // Related 小节常指向本章别段抽出的概念（ch19 的「Skill 库压缩与编译治理」落在 s0，
  // 断言写在 s1）。提示词禁止连清单外的概念，模型只能正确沉默，这类关系因此永远抽不到。
  // 只补本段正文确实提到的，规模有界（实测每段 +1~4 行）。沿用原对象而不复制：
  // localId 仍带原段号，实体映射才认得；提示词按段号区分，不与本段 cN 撞名。
  if (segments.length > 1) {
    for (const segment of segments) {
      const scoped = conceptsBySegment.get(segment.index)
      if (!scoped) continue
      const body = normalizeEntityName(segment.text)
      for (const concept of concepts) {
        if (scoped.includes(concept)) continue
        const mentioned = [concept.name, ...concept.aliases]
          .map(normalizeEntityName)
          .some((key) => key.length >= 2 && body.includes(key))
        if (mentioned) scoped.push(concept)
      }
    }
  }

  // 2. Related 条目确定性成边：说明即断言，类型与方向不必再问模型。
  const relations: RelationDraftInput[] = []
  const relatedSegment = segments.find((segment) => relatedEntryLines(segment.text).length > 0)
  if (relatedSegment) {
    const cfis =
      anchorsInSegment(chapter, relatedSegment)?.map((span) => span.cfi) ?? chapter.anchors ?? []
    relations.push(
      ...relatedEdges(
        { ...chapter, text: relatedSegment.text },
        concepts,
        siblings,
        cfis.slice(0, 1),
      ),
    )
  }

  // 3. 正文关系抽取（端点限本段清单，避免把正文没提的别段概念硬凑成关系）
  if (concepts.length >= 2) {
    let attempts = 0
    let accepted = 0
    let errors = 0
    // 每段独立的抽取 + 复核合成一个任务；副作用先落局部数组，再按段序归并。
    const relationOutcomes = await mapWithLimit(
      segments,
      ports.segmentConcurrency ?? 1,
      async (segment) => {
        abortIfNeeded(ports.signal)
        const scoped = segment.count > 1 ? (conceptsBySegment.get(segment.index) ?? []) : concepts
        if (scoped.length < 2) return null
        // Related 小节已确定性成边；只剩小节本身的段没必要再问模型。
        if (compactText(stripRelatedSection(segment.text)).length === 0) return null
        const piece = { ...chapter, text: segment.text }
        const prompt = buildRelationPrompt(piece, scoped, input.outputLanguage, segment)
        const localFailures: ExtractionFailure[] = []
        const outcome = await extractOnce(
          ports,
          {
            stage: 'relations',
            chapter: piece,
            segmentIndex: segment.index,
            segmentCount: segment.count,
            concepts: scoped,
          },
          RELATION_OUTPUT_SCHEMA,
          prompt,
          `relations:${chapter.id}:${segment.index}`,
        )
        if ('error' in outcome) {
          localFailures.push({
            chapterId: chapter.id,
            stage: 'relations',
            segmentIndex: segment.index,
            reason: outcome.error,
          })
          return {
            failures: localFailures,
            discarded: [] as DiscardedItem[],
            accepted: [] as RelationDraftInput[],
            attempts: 0,
            errors: 1,
            unknownTypes: [] as string[],
          }
        }
        const normalized = normalizeRelations(
          outcome.value,
          chapter,
          scoped,
          localFailures,
          segment,
          externalEndpoints,
        )
        const verified = await verifyRelations(
          ports,
          chapter,
          segment,
          scoped,
          normalized.verify,
          localFailures,
        )
        return {
          failures: localFailures,
          discarded: [...normalized.discarded, ...verified.discarded],
          accepted: verified.accepted,
          attempts: normalized.attempts,
          errors: 0,
          unknownTypes: normalized.unknownTypes,
        }
      },
    )
    for (const outcome of relationOutcomes) {
      if (!outcome) continue
      failures.push(...outcome.failures)
      discarded.push(...outcome.discarded)
      relations.push(...outcome.accepted)
      attempts += outcome.attempts
      accepted += outcome.accepted.length
      errors += outcome.errors
      for (const type of outcome.unknownTypes) {
        unknownRelationTypes[type] = (unknownRelationTypes[type] ?? 0) + 1
      }
    }
    // 每章降级：模型失败且本章没有任何关系（含 Related 确定性边）时只记告警。
    if (relations.length === 0 && (errors > 0 || attempts > 0)) {
      warnings.push({
        code: 'relation_missing',
        chapterId: chapter.id,
        message: `本章关系抽取缺失，已仅保留概念与 wiki 页：${chapter.title}`,
      })
    }
  }

  // 确定性边与正文关系可能落到同一对端点；同一 (src, dst, type) 只留一条。
  const seenRelations = new Set<string>()
  const uniqueRelations = relations.filter((item) => {
    const key = `${item.srcLocalId}|${item.dstLocalId}|${item.type}`
    if (seenRelations.has(key)) return false
    seenRelations.add(key)
    return true
  })
  return {
    chapterId: chapter.id,
    concepts,
    relations: uniqueRelations,
    failures,
    discarded,
    warnings,
    unknownRelationTypes,
  }
}

export interface BookExtraction {
  chapters: CompileChapter[]
  candidates: Map<string, ConceptCandidate>
  chapterConceptIds: Map<string, string[]>
  relationInputs: RelationDraftInput[]
  failures: ExtractionFailure[]
  discarded: DiscardedItem[]
  warnings: CompileWarning[]
  unknownRelationTypes: Record<string, number>
}

/** 本次参与编译的章节：指定序号时只取这些，否则全书，按书内顺序。 */
export function selectedChapters(input: CompilePipelineInput): CompileChapter[] {
  const selected =
    input.chapterIndexes && input.chapterIndexes.length > 0 ? new Set(input.chapterIndexes) : null
  return input.chapters
    .filter((chapter) => !selected || selected.has(chapter.index))
    .slice()
    .sort((a, b) => a.index - b.index)
}

/** 把各章抽取产物合成全书抽取结果；章节顺序决定 wiki 页与告警顺序。 */
export function mergeExtraction(
  chapters: readonly CompileChapter[],
  artifacts: readonly ChapterExtraction[],
): BookExtraction {
  const candidates = new Map<string, ConceptCandidate>()
  const chapterConceptIds = new Map<string, string[]>()
  const relationInputs: RelationDraftInput[] = []
  const failures: ExtractionFailure[] = []
  const discarded: DiscardedItem[] = []
  const warnings: CompileWarning[] = []
  const unknownRelationTypes: Record<string, number> = {}

  for (const artifact of artifacts) {
    for (const candidate of artifact.concepts) candidates.set(candidate.localId, candidate)
    chapterConceptIds.set(
      artifact.chapterId,
      artifact.concepts.map((candidate) => candidate.localId),
    )
    relationInputs.push(...artifact.relations)
    failures.push(...artifact.failures)
    discarded.push(...artifact.discarded)
    warnings.push(...artifact.warnings)
    for (const [type, count] of Object.entries(artifact.unknownRelationTypes)) {
      unknownRelationTypes[type] = (unknownRelationTypes[type] ?? 0) + count
    }
  }

  return {
    chapters: [...chapters],
    candidates,
    chapterConceptIds,
    relationInputs,
    failures,
    discarded,
    warnings,
    unknownRelationTypes,
  }
}

/** 顺序抽取全书（旧路径）；图路径按章并发调用 `extractChapter`。 */
export async function extractChapters(
  input: CompilePipelineInput,
  ports: PipelinePorts,
): Promise<BookExtraction> {
  const chapters = selectedChapters(input)
  const artifacts: ChapterExtraction[] = []
  const siblings = chapters.map((chapter) => ({ index: chapter.index, title: chapter.title }))
  const total = chapters.length
  for (let index = 0; index < chapters.length; index++) {
    const chapter = chapters[index]
    ports.onProgress?.({ done: index, total, chapterTitle: chapter.title })
    artifacts.push(
      await extractChapter(
        chapter,
        { depth: input.depth, outputLanguage: input.outputLanguage, siblings },
        ports,
      ),
    )
    ports.onProgress?.({ done: index + 1, total, chapterTitle: chapter.title })
  }
  return mergeExtraction(chapters, artifacts)
}

export async function runCompilePipeline(
  input: CompilePipelineInput,
  ports: PipelinePorts,
): Promise<PipelineResult> {
  const extraction = await extractChapters(input, ports)
  return assembleCompilation(input, ports, extraction)
}

/** 抽取完成后的归并、溯源、wiki 组装；图在 merge 节点调用。 */
export async function assembleCompilation(
  input: CompilePipelineInput,
  ports: PipelinePorts,
  extraction: BookExtraction,
): Promise<PipelineResult> {
  const { chapters, candidates, chapterConceptIds, relationInputs } = extraction
  const { failures, discarded, warnings, unknownRelationTypes } = extraction

  // 3. 实体归并
  const drafts: EntityDraft[] = [...candidates.values()].map((candidate) => ({
    localId: candidate.localId,
    name: candidate.name,
    type: candidate.type,
    aliases: candidate.aliases,
    description: candidate.definition,
    sourceCfis: candidate.sourceCfis,
    confidence: candidate.confidence,
  }))
  let merged = mergeEntities(drafts)
  const adjudication: AdjudicationStats = { evaluated: 0, merged: 0, rejected: 0, review: 0 }
  const reviewMerges: ReviewMerge[] = []
  if (ports.adjudicate) {
    const pairs = similarEntityPairs(merged.entities)
    if (pairs.length > 0) {
      abortIfNeeded(ports.signal)
      let decisions: EntityMergeDecision[] = []
      try {
        decisions = await ports.adjudicate({ pairs, signal: ports.signal })
      } catch {
        // 裁定失败保持本地别名归并，不阻断整次编译。
      }
      const allowed = new Set(pairs.map((pair) => `${pair.leftId}\u0000${pair.rightId}`))
      const deduped = new Map<string, EntityMergeDecision>()
      for (const decision of decisions) {
        const key = `${decision.leftId}\u0000${decision.rightId}`
        if (!allowed.has(key) || decision.leftId === decision.rightId) continue
        const current = deduped.get(key)
        if (!current || decision.confidence > current.confidence) deduped.set(key, decision)
      }
      const valid = [...deduped.values()]
      const accepted = valid.filter(
        (decision) => decision.same && decision.confidence >= AUTO_MERGE_CONFIDENCE,
      )
      const review = valid.filter(
        (decision) => decision.same && decision.confidence < AUTO_MERGE_CONFIDENCE,
      )
      const byId = new Map(merged.entities.map((entity) => [entity.id, entity]))
      for (const decision of review) {
        const left = byId.get(decision.leftId)
        const right = byId.get(decision.rightId)
        reviewMerges.push({
          leftName: left?.canonicalName ?? decision.leftId,
          rightName: right?.canonicalName ?? decision.rightId,
          type: left?.type ?? right?.type ?? 'concept',
          confidence: decision.confidence,
          leftCfis: left?.sourceCfis ?? [],
          rightCfis: right?.sourceCfis ?? [],
        })
      }
      const before = merged.entities.length
      merged = applyEntityMergeDecisions(merged, valid)
      adjudication.evaluated = pairs.length
      adjudication.merged = before - merged.entities.length
      adjudication.rejected = valid.length - accepted.length - review.length
      adjudication.review = review.length
    }
  }
  const pointsByLocalId = new Map<string, string[]>()
  for (const candidate of candidates.values()) {
    pointsByLocalId.set(candidate.localId, candidate.points)
  }

  // 4. 关系合并与低置信筛除
  const relationMerge = mergeRelations(relationInputs, merged.mapping)
  discarded.push(
    ...Object.entries(relationMerge.discarded)
      .filter(([, count]) => count > 0)
      .map(([reason, count]) => ({ reason: `relation_${reason}`, detail: String(count) })),
  )
  let relations: RelationDraft[] = []
  for (const relation of relationMerge.relations) {
    if (relation.provenanceCfis.length === 0) {
      // mergeRelations 已过滤无 provenance，这里只是双保险。
      discarded.push({ reason: 'relation_missing_provenance' })
      continue
    }
    if (relation.weight <= 0) {
      // relations 表要求 weight > 0，零权重关系整批写入会失败。
      discarded.push({
        reason: 'relation_zero_weight',
        detail: `${relation.srcEntityId} → ${relation.dstEntityId}`,
      })
      continue
    }
    const source = relationInputs.find(
      (item) =>
        merged.mapping.get(item.srcLocalId) === relation.srcEntityId &&
        merged.mapping.get(item.dstLocalId) === relation.dstEntityId &&
        item.type === relation.type,
    )
    const confidence = source?.confidence ?? 1
    if (confidence < REVIEW_CONFIDENCE) {
      discarded.push({
        reason: 'relation_low_confidence',
        detail: `${relation.srcEntityId} → ${relation.dstEntityId}`,
        sourceCfis: relation.provenanceCfis,
      })
      continue
    }
    relations.push({
      srcEntityId: relation.srcEntityId,
      dstEntityId: relation.dstEntityId,
      type: relation.type,
      weight: relation.weight,
      provenanceCfis: relation.provenanceCfis,
    })
  }

  // 5. 溯源过滤（实体）
  const concepts: PipelineConcept[] = []
  const review: PipelineConcept[] = []
  for (const entity of merged.entities) {
    abortIfNeeded(ports.signal)
    const resolved = await resolveAll(entity.sourceCfis, ports.resolveAnchor)
    if (resolved.length === 0) {
      discarded.push({
        reason: 'unresolved_anchor',
        detail: entity.id,
        sourceCfis: entity.sourceCfis,
      })
      continue
    }
    const mergedCandidates = entity.mergedLocalIds
      .map((localId) => candidates.get(localId))
      .filter((candidate): candidate is ConceptCandidate => Boolean(candidate))
    const winner =
      mergedCandidates.find((candidate) => candidate.name.trim() === entity.canonicalName) ??
      mergedCandidates[0]
    const points = unique(
      mergedCandidates.flatMap((item) => pointsByLocalId.get(item.localId) ?? []),
    ).slice(0, 12)
    const resolvedSet = new Set(resolved)
    const mergedMembers: MergedMember[] = []
    const seenMemberIds = new Set<string>([entity.id])
    for (const candidate of mergedCandidates) {
      if (candidate.localId === winner?.localId) continue
      const id = entityId(candidate.name, candidate.type)
      if (seenMemberIds.has(id)) continue
      seenMemberIds.add(id)
      mergedMembers.push({
        id,
        name: candidate.name,
        type: candidate.type,
        aliases: candidate.aliases,
        sourceCfis: unique(candidate.sourceCfis.filter((cfi) => resolvedSet.has(cfi))),
        definition: candidate.definition,
      })
    }
    const concept: PipelineConcept = {
      localId: entity.mergedLocalIds[0] ?? entity.id,
      name: entity.canonicalName,
      type: entity.type,
      aliases: entity.aliases,
      definition: entity.description ?? winner?.definition ?? '',
      points,
      sourceCfis: resolved,
      confidence: Math.min(
        winner?.confidence ?? 1,
        ...[...mergedCandidates].map((candidate) => candidate.confidence),
      ),
      entityId: entity.id,
      mergedMembers,
    }
    // 部分锚点未解析或置信度低都进复核，不直接入库。
    const partial = resolved.length < unique(entity.sourceCfis).length
    if (
      partial ||
      needsReview(
        { sourceCfis: entity.sourceCfis, confidence: concept.confidence },
        resolved.length,
      )
    ) {
      review.push(concept)
    } else {
      concepts.push(concept)
    }
  }

  // 5b. 关系端点必须落在已通过溯源的概念上，否则外键写入会整批失败。
  const persistedEntityIds = new Set(concepts.map((concept) => concept.entityId))
  relations = relations.filter((relation) => {
    const keep =
      persistedEntityIds.has(relation.srcEntityId) && persistedEntityIds.has(relation.dstEntityId)
    if (!keep) {
      discarded.push({
        reason: 'relation_endpoint_dropped',
        detail: `${relation.srcEntityId} → ${relation.dstEntityId}`,
      })
    }
    return keep
  })

  // 6. wiki 页
  const anchorChapter = new Map<string, string>()
  for (const chapter of input.chapters) {
    for (const cfi of chapter.anchors ?? []) anchorChapter.set(cfi, chapter.id)
  }
  // 页码来自章节累计字数，编译期写死；正文变化重编时同步刷新。
  const sourceLine = (cfi: string): string => {
    const chapterId = anchorChapter.get(cfi)
    const page = chapterId ? ports.stablePageOfChapter?.(chapterId) : undefined
    return page === undefined ? `- ${cfi}` : `- ${cfi}（稳定页 ${page}）`
  }
  const entityChapters = new Map<string, Array<{ id: string; index: number; title: string }>>()
  for (const chapter of chapters) {
    for (const localId of chapterConceptIds.get(chapter.id) ?? []) {
      const entityId = merged.mapping.get(localId)
      if (!entityId) continue
      const locations = entityChapters.get(entityId) ?? []
      if (!locations.some((location) => location.id === chapter.id)) {
        locations.push({ id: chapter.id, index: chapter.index, title: chapter.title })
        entityChapters.set(entityId, locations)
      }
    }
  }
  for (const locations of entityChapters.values()) {
    locations.sort((left, right) => left.index - right.index || left.id.localeCompare(right.id))
  }

  const pages: GeneratedWikiPage[] = []
  const conceptByEntity = new Map(concepts.map((concept) => [concept.entityId, concept]))
  const conceptName = (entityId: string): string =>
    conceptByEntity.get(entityId)?.name ??
    merged.entities.find((entity) => entity.id === entityId)?.canonicalName ??
    entityId

  const chapterPages: GeneratedWikiPage[] = []
  for (const chapter of chapters) {
    const chapterEntityIds = new Set(
      unique(
        (chapterConceptIds.get(chapter.id) ?? [])
          .map((localId) => merged.mapping.get(localId) ?? '')
          .filter(Boolean),
      ),
    )
    const chapterConcepts = [...chapterEntityIds]
      .map((entityId) => conceptByEntity.get(entityId))
      .filter((concept): concept is PipelineConcept => Boolean(concept))
    const chapterRelations = relations.filter(
      (relation) =>
        chapterEntityIds.has(relation.srcEntityId) && chapterEntityIds.has(relation.dstEntityId),
    )
    const chapterSources = unique(
      chapterConcepts.length > 0
        ? chapterConcepts.flatMap((concept) => concept.sourceCfis)
        : [...(chapter.anchors ?? [])],
    )
    chapterPages.push(
      makePage(
        'chapter',
        chapter.id,
        chapter.title,
        unique(chapterSources),
        renderChapterPage({
          id: chapter.id,
          index: chapter.index,
          title: chapter.title,
          ...(chapter.summary ? { summary: chapter.summary } : {}),
          concepts: chapterConcepts.map((concept) => ({
            id: concept.entityId,
            name: concept.name,
            ...(concept.definition ? { summary: concept.definition } : {}),
          })),
          relations: chapterRelations.map((relation) => ({
            src: relation.srcEntityId,
            dst: relation.dstEntityId,
            srcName: conceptName(relation.srcEntityId),
            dstName: conceptName(relation.dstEntityId),
            type: relation.type,
          })),
          sourceCfis: unique(chapterConcepts.flatMap((concept) => concept.sourceCfis)),
          sourceLines: chapterSources.map(sourceLine),
        }),
      ),
    )
  }
  pages.push(...chapterPages.sort((a, b) => a.path.localeCompare(b.path)))
  pages.push(
    ...concepts
      .map((concept) => {
        const entity = merged.entities.find((item) => item.id === concept.entityId)
        const conceptRelations = relations.filter(
          (relation) =>
            relation.srcEntityId === concept.entityId || relation.dstEntityId === concept.entityId,
        )
        return makePage(
          'concept',
          concept.entityId,
          concept.name,
          concept.sourceCfis,
          renderConceptPage({
            name: concept.name,
            ...(concept.definition ? { definition: concept.definition } : {}),
            aliases: entity?.aliases ?? concept.aliases,
            points: concept.points,
            locations: (entityChapters.get(concept.entityId) ?? []).map((location) => ({
              chapterId: location.id,
              chapterIndex: location.index,
              chapterTitle: location.title,
            })),
            relations: conceptRelations.map((relation) => {
              const targetId =
                relation.srcEntityId === concept.entityId
                  ? relation.dstEntityId
                  : relation.srcEntityId
              return {
                targetId,
                targetName: conceptName(targetId),
                type: relation.type,
                weight: relation.weight,
              }
            }),
            // 单书编译阶段没有其他书的概念卡；该节仍写出“暂无其他书”。
            crossBooks: [],
            mastery: null,
            sourceCfis: concept.sourceCfis,
            sourceLines: concept.sourceCfis.map(sourceLine),
          }),
        )
      })
      .sort((a, b) => a.path.localeCompare(b.path)),
  )

  const discardReasonCounts = (): Record<string, number> => {
    const counts: Record<string, number> = {}
    const bump = (key: string) => {
      counts[key] = (counts[key] ?? 0) + 1
    }
    for (const item of discarded) bump(item.reason)
    // 失败条目只有散文原因，按阶段归类；relation_failed 里包含缺溯源与复核失败。
    for (const failure of failures) {
      bump(failure.stage === 'concepts' ? 'concept_failed' : 'relation_failed')
    }
    return counts
  }

  // 质量门槛：概念够多却零关系时，任务仍完成，但报告要能驱动“关系抽取待复核”。
  const relationYieldZero = concepts.length >= 5 && relations.length === 0
  if (relationYieldZero) {
    warnings.push({ code: 'relation_yield_zero', message: '关系抽取待复核' })
  }
  const relationsPer100Concepts =
    concepts.length > 0 ? Number(((relations.length / concepts.length) * 100).toFixed(2)) : 0

  const report: CompileReport = {
    jobId: input.jobId,
    bookId: input.bookId,
    version: input.version,
    concepts: concepts.length,
    relations: relations.length,
    merged: merged.mergedCount,
    needsReview: review.length + adjudication.review,
    discarded: discarded.length + failures.length,
    discardedReasons: discardReasonCounts(),
    relationsPer100Concepts,
    ...(Object.keys(unknownRelationTypes).length > 0
      ? { unknownRelationTypes: { ...unknownRelationTypes } }
      : {}),
    ...(warnings.length > 0 ? { warnings: [...warnings] } : {}),
    needsRelationReview: relationYieldZero,
  }

  const bookTitle = input.bookTitle?.trim() || input.bookId
  const indexBody = renderBookIndexPage({
    bookTitle,
    ...(input.bookSummary ? { summary: input.bookSummary } : {}),
    chapters: input.chapters.map((chapter) => ({
      id: chapter.id,
      index: chapter.index,
      title: chapter.title,
      ...(chapter.summary ? { summary: chapter.summary } : {}),
    })),
    concepts: concepts.map((concept) => ({
      id: concept.entityId,
      name: concept.name,
      importance: Number(
        ((entityChapters.get(concept.entityId)?.length ?? 0) + concept.confidence / 100).toFixed(6),
      ),
      ...(concept.definition ? { summary: concept.definition } : {}),
    })),
    relations: relations.map((relation) => ({
      src: relation.srcEntityId,
      dst: relation.dstEntityId,
      srcName: conceptName(relation.srcEntityId),
      dstName: conceptName(relation.dstEntityId),
      type: relation.type,
    })),
    readingTips: input.readingTips,
    compileInfo: {
      version: input.version,
      compiledAt: 0,
      depth: input.depth,
      conceptCount: concepts.length,
      relationCount: relations.length,
      warnings: warnings.map((warning) => warning.message),
    },
  })
  pages.unshift(
    makePage(
      'index',
      input.bookId,
      bookTitle,
      unique(concepts.flatMap((concept) => concept.sourceCfis)),
      indexBody,
    ),
  )

  const pendingPages: GeneratedWikiPage[] = []
  if (ports.existingPageContent) {
    for (const page of pages) {
      let existing: string | null | undefined
      try {
        existing = ports.existingPageContent(page.path)
      } catch {
        existing = undefined
      }
      if (shouldWriteGeneratedPage(existing, page.content) === 'pending') {
        pendingPages.push(page)
      }
    }
  }

  return {
    report,
    entities: merged.entities,
    concepts,
    needsReview: review,
    reviewMerges,
    relations,
    discarded,
    failures,
    pages,
    pendingPages,
    adjudication,
  }
}
