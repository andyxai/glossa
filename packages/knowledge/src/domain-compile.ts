/**
 * 领域编译的纯 TS 编排：主题规划输入、主题页综合校验、概览/对照/开放问题页。
 *
 * 本模块不发起网络请求，也不读文件。模型调用由调用方注入 `DomainSynthesisPort`；
 * 同一输入重复调用输出逐字节一致，所有页面路径都相对 `<domain>/` 且以 `.md` 结尾。
 */
import { normalizeEntityName } from './entities.ts'
import {
  degradeToEvidenceList,
  EVIDENCE_MISSING_THRESHOLD,
  renderTopicPage,
  SYNTHESIS_DEGRADED_MARKER,
  validateClaims,
  type EvidenceItem,
  type SynthesisClaim,
} from './synthesis.ts'
import {
  planTopics,
  type Topic,
  type TopicEntity,
  type TopicPlanInput,
  type TopicRelation,
  type TopicRules,
} from './topics.ts'
import { attachGeneratedMarker } from './wiki.ts'

// ---------------------------------------------------------------------------
// 领域输入形状
// ---------------------------------------------------------------------------

export interface DomainDescriptor {
  id: string
  name: string
  description?: string
  /** 概览页渲染用；主题规划使用 buildDomainCompileInput 的 books 参数。 */
  books?: readonly DomainBook[]
  rules?: DomainRules
  /** 领域概念取舍；也可通过 entities[].mode 提供。 */
  pinnedEntityIds?: readonly string[]
  excludedEntityIds?: readonly string[]
}

export interface DomainBook {
  id: string
  title: string
  role: 'core' | 'adjacent'
  /** 领域内书权重，约束到 0.1–2，缺省 1。 */
  weight?: number
  /** 书 wiki 版本，概览页展示。 */
  version?: number | string
  wikiVersion?: number | string
}

export interface DomainEntity {
  id: string
  name: string
  type?: string
  bookIds: readonly string[]
  /** 全局重要度，会与成员书角色权重相乘。 */
  importance?: number
  aliases?: readonly string[]
  /** 领域取舍；exclude 优先级高于 pin。 */
  mode?: 'pin' | 'exclude'
}

export interface DomainRelation {
  from: string
  to: string
  type: string
  weight?: number
}

export interface DomainScopeRules {
  includeKeywords?: readonly string[]
  excludeKeywords?: readonly string[]
  languages?: readonly string[]
}

export interface DomainTopicRules {
  max?: number
  minEntities?: number
  preferRelationTypes?: readonly string[]
}

export interface DomainComparisonRule {
  left: string
  right: string
  why?: string
  /** 已由人工/规则给定的差异点；缺省时按证据情况给出保守结论。 */
  differences?: readonly string[]
}

export interface DomainQuestionsRules {
  focus?: readonly string[]
  avoid?: readonly string[]
}

export interface DomainOutputRules {
  language?: string
  tone?: string
  maxClaimsPerSection?: number
}

export interface DomainRules {
  version?: number
  scope?: DomainScopeRules
  topics?: DomainTopicRules
  comparisons?: readonly DomainComparisonRule[]
  questions?: DomainQuestionsRules
  output?: DomainOutputRules
}

export type DomainCompileWarningCode =
  | 'pin_outside_scope'
  | 'exclude_outside_scope'
  | 'pin_and_exclude'
  | 'entity_outside_books'
  | 'no_domain_entities'
  | 'no_domain_relations'
  | 'topic_without_evidence'
  | 'topic_synthesis_failed'
  | 'comparison_target_missing'
  | 'comparison_without_evidence'

export interface DomainCompileWarning {
  code: DomainCompileWarningCode
  message: string
  entityId?: string
  topicSlug?: string
  comparison?: string
}

export interface BuildDomainCompileInputParams {
  domain: DomainDescriptor
  rules?: DomainRules
  books: readonly DomainBook[]
  entities: readonly DomainEntity[]
  relations: readonly DomainRelation[]
  previousTopics?: readonly Topic[]
}

export interface DomainCompileInput {
  domain: DomainDescriptor
  books: DomainBook[]
  entities: TopicEntity[]
  relations: TopicRelation[]
  /** 已收敛到 TopicRules 的规划规则。 */
  rules: TopicRules
  /** 完整领域规则，供综合提示词与概览复用。 */
  domainRules: DomainRules
  planInput: TopicPlanInput
  pinnedEntityIds: string[]
  excludedEntityIds: string[]
  comparisons: DomainComparisonRule[]
  questions: DomainQuestionsRules
  output: DomainOutputRules
  warnings: DomainCompileWarning[]
}

// ---------------------------------------------------------------------------
// 路径：全部相对领域目录、稳定且以 .md 结尾
// ---------------------------------------------------------------------------

const MAX_SLUG = 64

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const uniqueSorted = (values: Iterable<string>): string[] => {
  const seen = new Set<string>()
  for (const value of values) {
    const trimmed = value.trim()
    if (trimmed) seen.add(trimmed)
  }
  return [...seen].sort(compareText)
}

export function domainSafeSlug(value: string): string {
  const slug = value
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[.\-\s]+/, '')
    .replace(/[.\-\s]+$/, '')
    .slice(0, MAX_SLUG)
  return slug || 'page'
}

export const DOMAIN_INDEX_PATH = 'index.md'
export const DOMAIN_OPEN_QUESTIONS_PATH = 'open-questions.md'

export const domainTopicPath = (slug: string): string => `topics/${domainSafeSlug(slug)}.md`

export const domainComparisonPath = (left: string, right: string): string =>
  `comparisons/${domainSafeSlug(`${left} 与 ${right}`)}.md`

// ---------------------------------------------------------------------------
// 主题规划输入
// ---------------------------------------------------------------------------

const clampNumber = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

const normalizeBook = (book: DomainBook): DomainBook => ({
  id: book.id.trim(),
  title: book.title.trim() || book.id.trim(),
  role: book.role === 'adjacent' ? 'adjacent' : 'core',
  weight: clampNumber(book.weight, 1, 0.1, 2),
  ...(book.version !== undefined ? { version: book.version } : {}),
  ...(book.wikiVersion !== undefined ? { wikiVersion: book.wikiVersion } : {}),
})

const normalizeRelation = (relation: DomainRelation): TopicRelation => ({
  from: relation.from.trim(),
  to: relation.to.trim(),
  type: relation.type.trim() || '相关',
  weight: clampNumber(relation.weight, 1, 0, Number.MAX_SAFE_INTEGER),
})

const emptyRules = (): DomainRules => ({})

/**
 * 确定性组装 `planTopics` 输入。
 *
 * - 只保留至少出现在一本成员书中的实体，bookIds 收敛到成员书；
 * - 实体重要度 = 成员书角色权重的最大值 × 实体全局重要度（缺省 1）；
 * - exclude 优先于 pin；未知取舍与成员书外观测记 warning；
 * - 关系端点必须都在候选实体内，否则忽略。
 */
export function buildDomainCompileInput(params: BuildDomainCompileInputParams): DomainCompileInput {
  const rules = params.rules ?? params.domain.rules ?? emptyRules()
  const warnings: DomainCompileWarning[] = []

  const books = [...params.books]
    .map(normalizeBook)
    .filter((book) => book.id !== '')
    .sort((left, right) => compareText(left.id, right.id))
  const bookIds = new Set(books.map((book) => book.id))
  const bookWeight = new Map(books.map((book) => [book.id, book.weight ?? 1]))

  const seenEntityIds = new Set<string>()
  const topicEntities: TopicEntity[] = []
  let outsideBooks = 0
  for (const entity of [...params.entities].sort((left, right) => compareText(left.id, right.id))) {
    const id = entity.id.trim()
    if (!id || seenEntityIds.has(id)) continue
    seenEntityIds.add(id)
    const memberBookIds = uniqueSorted(
      (entity.bookIds ?? []).map((bookId) => bookId.trim()).filter((bookId) => bookIds.has(bookId)),
    )
    if (memberBookIds.length === 0) {
      outsideBooks += 1
      continue
    }
    const roleWeight = Math.max(...memberBookIds.map((bookId) => bookWeight.get(bookId) ?? 1))
    const base =
      typeof entity.importance === 'number' &&
      Number.isFinite(entity.importance) &&
      entity.importance > 0
        ? entity.importance
        : 1
    topicEntities.push({
      id,
      name: entity.name.trim() || id,
      type: entity.type?.trim() || 'concept',
      bookIds: memberBookIds,
      importance: Number((roleWeight * base).toFixed(6)),
    })
  }
  topicEntities.sort((left, right) => compareText(left.id, right.id))

  if (outsideBooks > 0) {
    warnings.push({
      code: 'entity_outside_books',
      message: `${outsideBooks} 个实体不在成员书范围内，已忽略`,
    })
  }
  if (topicEntities.length === 0) {
    warnings.push({
      code: 'no_domain_entities',
      message: '领域内没有可用实体，主题规划将为空',
    })
  }

  const memberEntityIds = new Set(topicEntities.map((entity) => entity.id))
  const pinned = new Set<string>()
  const excluded = new Set<string>()
  for (const entity of params.entities) {
    const id = entity.id.trim()
    if (!id) continue
    if (entity.mode === 'pin') pinned.add(id)
    else if (entity.mode === 'exclude') excluded.add(id)
  }
  for (const id of params.domain.pinnedEntityIds ?? []) pinned.add(id.trim())
  for (const id of params.domain.excludedEntityIds ?? []) excluded.add(id.trim())

  for (const id of [...pinned].sort(compareText)) {
    if (!memberEntityIds.has(id)) {
      warnings.push({
        code: 'pin_outside_scope',
        entityId: id,
        message: `钉选实体不在成员书范围内，已忽略：${id}`,
      })
    }
  }
  for (const id of [...excluded].sort(compareText)) {
    if (!memberEntityIds.has(id)) {
      warnings.push({
        code: 'exclude_outside_scope',
        entityId: id,
        message: `排除实体不在成员书范围内，已忽略：${id}`,
      })
    }
  }
  for (const id of [...pinned].sort(compareText)) {
    if (excluded.has(id)) {
      pinned.delete(id)
      warnings.push({
        code: 'pin_and_exclude',
        entityId: id,
        message: `实体同时被钉选与排除，按规则排除：${id}`,
      })
    }
  }

  const memberSet = new Set(topicEntities.map((entity) => entity.id))
  const relations = [...params.relations]
    .map(normalizeRelation)
    .filter(
      (relation) =>
        relation.from !== '' &&
        relation.to !== '' &&
        relation.from !== relation.to &&
        memberSet.has(relation.from) &&
        memberSet.has(relation.to),
    )
    .sort(
      (left, right) =>
        compareText(left.from, right.from) ||
        compareText(left.to, right.to) ||
        compareText(left.type, right.type),
    )

  if (topicEntities.length >= 2 && relations.length === 0) {
    warnings.push({
      code: 'no_domain_relations',
      message: '领域内没有可用关系，主题将主要按实体覆盖度规划',
    })
  }

  const pinnedEntityIds = uniqueSorted([...pinned].filter((id) => memberEntityIds.has(id)))
  const excludedEntityIds = uniqueSorted([...excluded].filter((id) => memberEntityIds.has(id)))

  const topicRules: TopicRules = {
    ...(rules.topics?.max !== undefined ? { max: rules.topics.max } : {}),
    ...(rules.topics?.minEntities !== undefined ? { minEntities: rules.topics.minEntities } : {}),
    preferRelationTypes: [...(rules.topics?.preferRelationTypes ?? [])],
    includeKeywords: [...(rules.scope?.includeKeywords ?? [])],
    excludeKeywords: [...(rules.scope?.excludeKeywords ?? [])],
    pin: pinnedEntityIds,
    exclude: excludedEntityIds,
  }

  const planInput: TopicPlanInput = {
    entities: topicEntities,
    relations,
    rules: topicRules,
    seed: params.domain.id.trim() || 'domain',
    ...(params.previousTopics && params.previousTopics.length > 0
      ? {
          previous: params.previousTopics.map((topic) => ({
            ...topic,
            entityIds: [...topic.entityIds],
            bookIds: [...topic.bookIds],
          })),
        }
      : {}),
  }

  const comparisons = [...(rules.comparisons ?? [])].map((comparison) => ({
    left: comparison.left.trim(),
    right: comparison.right.trim(),
    ...(comparison.why ? { why: comparison.why } : {}),
    ...(comparison.differences ? { differences: [...comparison.differences] } : {}),
  }))
  const questions: DomainQuestionsRules = {
    focus: [...(rules.questions?.focus ?? [])],
    avoid: [...(rules.questions?.avoid ?? [])],
  }
  const output: DomainOutputRules = { ...(rules.output ?? {}) }
  const domainRules: DomainRules = {
    ...(rules.version !== undefined ? { version: rules.version } : {}),
    scope: {
      includeKeywords: [...(rules.scope?.includeKeywords ?? [])],
      excludeKeywords: [...(rules.scope?.excludeKeywords ?? [])],
      languages: [...(rules.scope?.languages ?? [])],
    },
    topics: {
      ...(rules.topics?.max !== undefined ? { max: rules.topics.max } : {}),
      ...(rules.topics?.minEntities !== undefined ? { minEntities: rules.topics.minEntities } : {}),
      preferRelationTypes: [...(rules.topics?.preferRelationTypes ?? [])],
    },
    comparisons,
    questions,
    output,
  }

  return {
    domain: params.domain,
    books,
    entities: topicEntities,
    relations,
    rules: topicRules,
    domainRules,
    planInput,
    pinnedEntityIds,
    excludedEntityIds,
    comparisons,
    questions,
    output,
    warnings,
  }
}

// ---------------------------------------------------------------------------
// 主题综合
// ---------------------------------------------------------------------------

export type DomainPageKind = 'index' | 'topic' | 'comparison' | 'open_questions'

export interface DomainPage {
  path: string
  kind: DomainPageKind
  content: string
  title?: string
  slug?: string
}

export interface DomainSynthesisRequest {
  topic: Topic
  entities: TopicEntity[]
  books: DomainBook[]
  rules: DomainRules
  evidence: EvidenceItem[]
}

export interface DomainSynthesisResult {
  claims: SynthesisClaim[]
  /** 可选的回显证据；校验只接受 `evidenceByTopic` 包内 id。 */
  evidence?: EvidenceItem[]
}

/** 调用方注入的在线模型端口；本模块只负责校验、降级与渲染。 */
export interface DomainSynthesisPort {
  synthesize(
    request: DomainSynthesisRequest,
  ): Promise<DomainSynthesisResult> | DomainSynthesisResult
}

export type EvidenceByTopic =
  ReadonlyMap<string, readonly EvidenceItem[]> | Record<string, readonly EvidenceItem[]>

const evidenceOf = (
  source: EvidenceByTopic,
  topic: Pick<Topic, 'slug' | 'title'>,
): EvidenceItem[] => {
  if (source instanceof Map) {
    return [...(source.get(topic.slug) ?? source.get(topic.title) ?? [])]
  }
  const record = source as Record<string, readonly EvidenceItem[]>
  return [...(record[topic.slug] ?? record[topic.title] ?? [])]
}

const oneLine = (value: string): string =>
  value
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const forceDegradedPage = (topic: Topic, markdown: string, ratio: number): string => {
  const body = markdown.replace(/\r\n?/g, '\n')
  const lines = body.split('\n')
  const h1 = lines.findIndex((line) => /^#\s+/.test(line))
  const head = h1 === -1 ? '' : lines.slice(0, h1 + 1).join('\n')
  const rest =
    h1 === -1
      ? body
      : lines
          .slice(h1 + 1)
          .join('\n')
          .replace(/^\n+/, '')
  const note = `> 论断缺失 ${(ratio * 100).toFixed(1)}%（超过 30%），本页降级为证据清单，不提供跨书综合。`
  const front = [
    '---',
    `topic: ${JSON.stringify(topic.slug)}`,
    `${SYNTHESIS_DEGRADED_MARKER}: true`,
    `evidence_missing_ratio: ${ratio.toFixed(3)}`,
    '---',
  ].join('\n')
  return `${front}\n\n${head ? `${head}\n\n` : ''}${note}\n\n${rest}`.replace(/\n*$/, '\n')
}

export interface DomainTopicReport {
  slug: string
  title: string
  path: string
  entityIds: string[]
  bookIds: string[]
  claimTotal: number
  acceptedCount: number
  droppedCount: number
  dropRate: number
  citationRate: number
  evidencePresent: number
  evidenceMissing: number
  evidenceMissingRatio: number
  degraded: boolean
  degradedMarker: string | null
  failed: boolean
  droppedReasons: Record<string, number>
}

export interface DomainTopicsResult {
  pages: DomainPage[]
  reports: DomainTopicReport[]
  warnings: DomainCompileWarning[]
}

export interface CompileDomainTopicsParams {
  input: DomainCompileInput
  port: DomainSynthesisPort
  evidenceByTopic: EvidenceByTopic
}

/**
 * 规划主题并逐主题生成页面。
 * 无证据主题跳过；模型失败保留证据清单页；论断丢弃率或证据缺失率超过 30% 时降级。
 */
export async function compileDomainTopics(
  params: CompileDomainTopicsParams,
): Promise<DomainTopicsResult> {
  const { input, port, evidenceByTopic } = params
  const topics = planTopics(input.planInput)
  const entityById = new Map(input.entities.map((entity) => [entity.id, entity]))
  const pages: DomainPage[] = []
  const reports: DomainTopicReport[] = []
  const warnings: DomainCompileWarning[] = []

  for (const topic of topics) {
    const evidence = evidenceOf(evidenceByTopic, topic)
    if (evidence.length === 0) {
      warnings.push({
        code: 'topic_without_evidence',
        topicSlug: topic.slug,
        message: `主题缺少证据，已跳过：${topic.title}`,
      })
      continue
    }

    let claims: SynthesisClaim[] = []
    let failed = false
    try {
      const result = await port.synthesize({
        topic,
        entities: topic.entityIds
          .map((id) => entityById.get(id))
          .filter((entity): entity is TopicEntity => Boolean(entity)),
        books: input.books,
        rules: input.domainRules,
        evidence,
      })
      claims = [...(result.claims ?? [])]
    } catch (error) {
      failed = true
      warnings.push({
        code: 'topic_synthesis_failed',
        topicSlug: topic.slug,
        message: `主题综合失败，已降级为证据清单：${topic.title}（${
          error instanceof Error ? error.message : String(error)
        }）`,
      })
    }

    const validation = validateClaims(claims, evidence)
    const evidencePage = degradeToEvidenceList(topic, evidence)
    const degraded = evidencePage.degraded || validation.dropRate > EVIDENCE_MISSING_THRESHOLD

    const content = failed
      ? attachGeneratedMarker(evidencePage.markdown)
      : degraded
        ? evidencePage.degraded
          ? attachGeneratedMarker(evidencePage.markdown)
          : attachGeneratedMarker(
              forceDegradedPage(topic, evidencePage.markdown, validation.dropRate),
            )
        : attachGeneratedMarker(renderTopicPage(topic, validation.accepted))

    const path = domainTopicPath(topic.slug)
    pages.push({
      path,
      kind: 'topic',
      content,
      title: topic.title,
      slug: topic.slug,
    })
    reports.push({
      slug: topic.slug,
      title: topic.title,
      path,
      entityIds: [...topic.entityIds],
      bookIds: [...topic.bookIds],
      claimTotal: validation.total,
      acceptedCount: validation.acceptedCount,
      droppedCount: validation.droppedCount,
      dropRate: validation.dropRate,
      citationRate: validation.citationRate,
      evidencePresent: evidencePage.presentCount,
      evidenceMissing: evidencePage.missingCount,
      evidenceMissingRatio: evidencePage.missingRatio,
      degraded,
      degradedMarker: degraded ? SYNTHESIS_DEGRADED_MARKER : null,
      failed,
      droppedReasons: { ...validation.droppedReasonCounts },
    })
  }

  return { pages, reports, warnings }
}

// ---------------------------------------------------------------------------
// 概览页
// ---------------------------------------------------------------------------

export const DOMAIN_INDEX_SECTIONS = [
  '领域范围',
  '书单',
  '主题地图',
  '核心概念',
  '主要分歧',
  '待解问题',
  '编译信息',
] as const

export interface DomainConceptSummary {
  id: string
  name: string
  bookIds?: readonly string[]
  importance?: number
}

export interface DomainConflictSummary {
  id: string
  summary: string
  status?: string
  topicSlug?: string
}

export interface DomainOpenQuestionSummary {
  question: string
  status?: string
  topicSlug?: string
  evidence?: readonly string[]
}

export interface DomainOverviewCounts {
  books?: number
  coreBooks?: number
  concepts?: number
  relations?: number
  topics?: number
  comparisons?: number
  pages?: number
  conflicts?: number
  openQuestions?: number
  pendingReview?: number
  reviewItems?: readonly string[]
  conceptList?: readonly DomainConceptSummary[]
  conflictList?: readonly DomainConflictSummary[]
  openQuestionList?: readonly DomainOpenQuestionSummary[]
}

export interface DomainOverviewParams {
  domain: DomainDescriptor
  topics: readonly Topic[]
  counts: DomainOverviewCounts
}

const pushSection = (lines: string[], heading: string, body: readonly string[]): void => {
  lines.push(`## ${heading}`, '')
  if (body.length > 0) lines.push(...body, '')
}

const versionLabel = (book: DomainBook): string => {
  const version = book.version ?? book.wikiVersion
  return version === undefined ? '' : `（编译版本 ${version}）`
}

const sortTopicsForOverview = (topics: readonly Topic[]): Topic[] =>
  [...topics].sort(
    (left, right) =>
      right.weight - left.weight ||
      compareText(left.slug, right.slug) ||
      compareText(left.title, right.title),
  )

/** 确定性生成领域概览；不调用模型，不读取文件。 */
export function synthesizeDomainOverview(params: DomainOverviewParams): DomainPage {
  const { domain, counts } = params
  const rules = domain.rules ?? emptyRules()
  const title = oneLine(domain.name) || '未命名领域'
  const description = oneLine(domain.description ?? '')
  const lines: string[] = [`# ${title}`, `> ${description || '暂无简介'}`, '']

  const scopeLines: string[] = []
  if (description) scopeLines.push(`- 简介：${description}`)
  const max = rules.topics?.max
  const minEntities = rules.topics?.minEntities
  if (max !== undefined || minEntities !== undefined) {
    scopeLines.push(`- 主题规划：上限 ${max ?? 12} 个，最少 ${minEntities ?? 3} 个实体成主题`)
  }
  const prefer = (rules.topics?.preferRelationTypes ?? []).map(oneLine).filter(Boolean)
  if (prefer.length > 0) scopeLines.push(`- 优先关系：${prefer.join('、')}`)
  const include = (rules.scope?.includeKeywords ?? []).map(oneLine).filter(Boolean)
  if (include.length > 0) scopeLines.push(`- 范围关键词：${include.join('、')}`)
  const exclude = (rules.scope?.excludeKeywords ?? []).map(oneLine).filter(Boolean)
  if (exclude.length > 0) scopeLines.push(`- 排除关键词：${exclude.join('、')}`)
  if (rules.comparisons && rules.comparisons.length > 0) {
    scopeLines.push(`- 指定对照：${rules.comparisons.length} 组`)
  }
  const focus = (rules.questions?.focus ?? []).map(oneLine).filter(Boolean)
  if (focus.length > 0) scopeLines.push(`- 问题偏好：${focus.join('、')}`)
  const avoid = (rules.questions?.avoid ?? []).map(oneLine).filter(Boolean)
  if (avoid.length > 0) scopeLines.push(`- 避免考察：${avoid.join('、')}`)
  pushSection(lines, '领域范围', scopeLines)

  const books = [...(domain.books ?? [])].sort(
    (left, right) =>
      (left.role === right.role ? 0 : left.role === 'core' ? -1 : 1) ||
      compareText(left.id, right.id),
  )
  const bookLines =
    books.length > 0
      ? books.map(
          (book) =>
            `- [${book.role === 'adjacent' ? 'adjacent' : 'core'}] 《${oneLine(
              book.title,
            )}》 权重 ${book.weight ?? 1}${versionLabel(book)}`,
        )
      : counts.books !== undefined
        ? [`- 共 ${counts.books} 本书（未登记明细）`]
        : ['暂无成员书']
  pushSection(lines, '书单', bookLines)

  const topics = sortTopicsForOverview(params.topics)
  const topicLines =
    topics.length > 0
      ? topics.map(
          (topic) =>
            `- [${oneLine(topic.title)}](topics/${domainSafeSlug(topic.slug)}.md)：${
              topic.entityIds.length
            } 个概念，覆盖 ${topic.bookIds.length} 本书`,
        )
      : ['暂无主题，先规划主题后再编译。']
  pushSection(lines, '主题地图', topicLines)

  const concepts = [...(counts.conceptList ?? [])].sort(
    (left, right) =>
      (right.bookIds?.length ?? 0) - (left.bookIds?.length ?? 0) ||
      (right.importance ?? 0) - (left.importance ?? 0) ||
      compareText(left.name, right.name) ||
      compareText(left.id, right.id),
  )
  const conceptLines =
    concepts.length > 0
      ? concepts.map((concept) => {
          const coverage = concept.bookIds?.length ?? 0
          const suffix = coverage > 0 ? `（覆盖 ${coverage} 本书）` : ''
          return `- [[entity:${concept.id}|${oneLine(concept.name)}]]${suffix}`
        })
      : ['暂无概念清单（以主题地图为准）。']
  pushSection(lines, '核心概念', conceptLines)

  const conflicts = [...(counts.conflictList ?? [])]
    .filter((conflict) => conflict.status !== 'resolved')
    .sort(
      (left, right) =>
        compareText(left.status ?? 'open', right.status ?? 'open') ||
        compareText(left.id, right.id),
    )
  const conflictLines =
    conflicts.length > 0
      ? conflicts.map((conflict) => {
          const topic = conflict.topicSlug
            ? `；主题 [${conflict.topicSlug}](topics/${domainSafeSlug(conflict.topicSlug)}.md)`
            : ''
          return `- ${oneLine(conflict.summary)}（状态 ${
            conflict.status ?? 'open'
          }${topic}）[[conflict:${conflict.id}]]`
        })
      : ['暂无未解决冲突。']
  pushSection(lines, '主要分歧', conflictLines)

  const openQuestions = [...(counts.openQuestionList ?? [])].sort(
    (left, right) =>
      compareText(left.status ?? 'open', right.status ?? 'open') ||
      compareText(left.question, right.question),
  )
  const questionLines =
    openQuestions.length > 0
      ? openQuestions.map((question) => {
          const topic = question.topicSlug
            ? `；来源主题 [${question.topicSlug}](topics/${domainSafeSlug(question.topicSlug)}.md)`
            : ''
          return `- ${oneLine(question.question)}（状态 ${question.status ?? 'open'}${topic}）`
        })
      : counts.openQuestions !== undefined && counts.openQuestions > 0
        ? [`- 开放问题 ${counts.openQuestions} 条（见 [open-questions.md](open-questions.md)）。`]
        : ['暂无开放问题。']
  pushSection(lines, '待解问题', questionLines)

  const infoLines: string[] = []
  if (counts.books !== undefined) infoLines.push(`- 成员书：${counts.books}`)
  if (counts.coreBooks !== undefined) infoLines.push(`- 核心书：${counts.coreBooks}`)
  if (counts.concepts !== undefined) infoLines.push(`- 概念：${counts.concepts}`)
  if (counts.relations !== undefined) infoLines.push(`- 关系：${counts.relations}`)
  infoLines.push(`- 主题：${counts.topics ?? topics.length}`)
  if (counts.comparisons !== undefined) infoLines.push(`- 对照：${counts.comparisons}`)
  if (counts.pages !== undefined) infoLines.push(`- 页面：${counts.pages}`)
  if (counts.conflicts !== undefined) infoLines.push(`- 冲突：${counts.conflicts}`)
  if (counts.openQuestions !== undefined) infoLines.push(`- 待解问题：${counts.openQuestions}`)
  infoLines.push(`- 待复核：${counts.pendingReview ?? 0} 项`)
  for (const item of counts.reviewItems ?? []) {
    const text = oneLine(item)
    if (text) infoLines.push(`- 待复核项：${text}`)
  }
  pushSection(lines, '编译信息', infoLines)

  const content = attachGeneratedMarker(
    `${lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/\n*$/, '')}\n`,
  )
  return { path: DOMAIN_INDEX_PATH, kind: 'index', content, title }
}

// ---------------------------------------------------------------------------
// 对照页
// ---------------------------------------------------------------------------

export type EvidenceByEntity =
  ReadonlyMap<string, readonly EvidenceItem[]> | Record<string, readonly EvidenceItem[]>

export interface BuildDomainComparisonParams {
  domain: DomainDescriptor
  rules?: DomainRules
  entities?: readonly DomainEntity[]
  evidenceByEntity?: EvidenceByEntity
}

export interface DomainComparisonPagesResult {
  pages: DomainPage[]
  warnings: DomainCompileWarning[]
}

const entityEvidence = (source: EvidenceByEntity | undefined, entityId: string): EvidenceItem[] => {
  if (!source) return []
  if (source instanceof Map) return [...(source.get(entityId) ?? [])]
  const record = source as Record<string, readonly EvidenceItem[]>
  return [...(record[entityId] ?? [])]
}

const isPresentEvidence = (item: EvidenceItem): boolean =>
  item.missing !== true &&
  [item.text, item.definition, ...(item.points ?? [])].some(
    (part) => typeof part === 'string' && part.trim() !== '',
  )

const evidenceLine = (item: EvidenceItem): string => {
  const parts: string[] = []
  if (item.text?.trim()) parts.push(item.text.trim())
  if (item.definition?.trim()) parts.push(`定义：${item.definition.trim()}`)
  for (const point of item.points ?? []) {
    if (point.trim()) parts.push(`要点：${point.trim()}`)
  }
  const id = item.id ? `（证据：${item.id}）` : ''
  return `- ${parts.join('；') || '证据不足'}${id}`
}

const buildEntityIndex = (entities: readonly DomainEntity[]): Map<string, DomainEntity> => {
  const index = new Map<string, DomainEntity>()
  for (const entity of [...entities].sort((left, right) => compareText(left.id, right.id))) {
    for (const key of [entity.id, entity.name, ...(entity.aliases ?? [])]) {
      const normalized = normalizeEntityName(key)
      if (normalized && !index.has(normalized)) index.set(normalized, entity)
    }
  }
  return index
}

/**
 * 按 `rules.comparisons` 生成对照页。
 * 单侧无证据时该侧写“证据不足”；两侧都无证据时差异点也降级为“证据不足”。
 */
export function buildDomainComparisonPages(
  params: BuildDomainComparisonParams,
): DomainComparisonPagesResult {
  const rules = params.rules ?? params.domain.rules ?? emptyRules()
  const index = buildEntityIndex(params.entities ?? [])
  const warnings: DomainCompileWarning[] = []
  const pages: DomainPage[] = []
  const usedPaths = new Set<string>()

  for (const comparison of rules.comparisons ?? []) {
    const leftName = comparison.left.trim()
    const rightName = comparison.right.trim()
    if (!leftName || !rightName) continue
    const leftEntity = index.get(normalizeEntityName(leftName))
    const rightEntity = index.get(normalizeEntityName(rightName))
    const leftLabel = leftEntity?.name.trim() || leftName
    const rightLabel = rightEntity?.name.trim() || rightName
    const label = `${leftLabel} 与 ${rightLabel}`

    if (!leftEntity) {
      warnings.push({
        code: 'comparison_target_missing',
        comparison: label,
        message: `对照左侧目标不存在：${leftName}`,
      })
    }
    if (!rightEntity) {
      warnings.push({
        code: 'comparison_target_missing',
        comparison: label,
        message: `对照右侧目标不存在：${rightName}`,
      })
    }

    const leftEvidence = (leftEntity ? entityEvidence(params.evidenceByEntity, leftEntity.id) : [])
      .filter(isPresentEvidence)
      .sort((a, b) => compareText(a.id ?? '', b.id ?? ''))
    const rightEvidence = (
      rightEntity ? entityEvidence(params.evidenceByEntity, rightEntity.id) : []
    )
      .filter(isPresentEvidence)
      .sort((a, b) => compareText(a.id ?? '', b.id ?? ''))
    const noEvidence = leftEvidence.length === 0 && rightEvidence.length === 0
    if (noEvidence) {
      warnings.push({
        code: 'comparison_without_evidence',
        comparison: label,
        message: `对照缺少证据，已降级为“证据不足”：${label}`,
      })
    }

    const lines: string[] = [`# ${label}`, `> ${oneLine(comparison.why ?? '规则指定对照')}`, '']
    pushSection(
      lines,
      `左侧：${leftLabel}`,
      leftEvidence.length > 0 ? leftEvidence.map(evidenceLine) : ['证据不足'],
    )
    pushSection(
      lines,
      `右侧：${rightLabel}`,
      rightEvidence.length > 0 ? rightEvidence.map(evidenceLine) : ['证据不足'],
    )

    const differences = (comparison.differences ?? []).map(oneLine).filter(Boolean)
    const differenceLines =
      differences.length > 0
        ? differences.map((difference) => `- ${difference}`)
        : noEvidence
          ? ['- 证据不足，暂不判定差异。']
          : leftEvidence.length === 0
            ? [`- 仅右侧有证据，左侧证据不足，暂不判定差异。`]
            : rightEvidence.length === 0
              ? [`- 仅左侧有证据，右侧证据不足，暂不判定差异。`]
              : ['- 两侧均有证据；规则未指定差异点，需结合原文复核。']
    pushSection(lines, '差异点', differenceLines)

    const cited = uniqueSorted([
      ...leftEvidence.map((item) => item.id ?? ''),
      ...rightEvidence.map((item) => item.id ?? ''),
    ])
    pushSection(
      lines,
      '证据与出处',
      cited.length > 0 ? cited.map((id) => `- \`${id}\``) : ['（无可用证据）'],
    )

    let path = domainComparisonPath(leftLabel, rightLabel)
    if (usedPaths.has(path)) {
      const base = path.replace(/\.md$/, '')
      let suffix = 2
      while (usedPaths.has(`${base}-${suffix}.md`)) suffix += 1
      path = `${base}-${suffix}.md`
    }
    usedPaths.add(path)
    pages.push({
      path,
      kind: 'comparison',
      content: attachGeneratedMarker(
        `${lines
          .join('\n')
          .replace(/\n{3,}/g, '\n\n')
          .replace(/\n*$/, '')}\n`,
      ),
      title: label,
    })
  }

  pages.sort((left, right) => compareText(left.path, right.path))
  return { pages, warnings }
}

// ---------------------------------------------------------------------------
// 开放问题页
// ---------------------------------------------------------------------------

export type DomainQuestionStatus = 'open' | 'partially_answered' | 'resolved'

export interface DomainConflictInput {
  id: string
  summary: string
  status?: DomainQuestionStatus | string
  topicSlug?: string
  evidence?: readonly string[]
}

export interface DomainMissingEvidenceInput {
  topicSlug?: string
  topicTitle?: string
  entityId?: string
  bookId?: string
  chapterIndex?: number | string
  reason?: string
}

export interface DomainOpenQuestionInput {
  question: string
  topicSlug?: string
  evidence?: readonly string[]
  status?: DomainQuestionStatus | string
}

export interface BuildOpenQuestionsParams {
  domain: DomainDescriptor
  conflicts?: readonly DomainConflictInput[]
  questions?: readonly DomainOpenQuestionInput[]
  missingEvidence?: readonly DomainMissingEvidenceInput[]
}

export const DOMAIN_OPEN_QUESTION_SECTIONS = ['冲突', '缺失证据', '开放问题', '编译信息'] as const

const statusRank = (status: string | undefined): number => {
  if (status === 'resolved') return 2
  if (status === 'partially_answered') return 1
  return 0
}

const statusLabel = (status: string | undefined): string => status ?? 'open'

/**
 * 汇总冲突与缺失证据，确定性渲染 `open-questions.md`。
 * 冲突无证据时同时进入“缺失证据”，避免把无来源判断写成开放问题。
 */
export function buildOpenQuestionsPage(params: BuildOpenQuestionsParams): DomainPage {
  const title = oneLine(params.domain.name) || '未命名领域'
  const conflicts = [...(params.conflicts ?? [])].sort(
    (left, right) =>
      statusRank(left.status) - statusRank(right.status) || compareText(left.id, right.id),
  )
  const missing = [...(params.missingEvidence ?? [])].sort(
    (left, right) =>
      compareText(left.topicSlug ?? '', right.topicSlug ?? '') ||
      compareText(left.topicTitle ?? '', right.topicTitle ?? '') ||
      compareText(left.entityId ?? '', right.entityId ?? '') ||
      compareText(left.bookId ?? '', right.bookId ?? '') ||
      compareText(String(left.chapterIndex ?? ''), String(right.chapterIndex ?? '')),
  )
  const questions = [...(params.questions ?? [])].sort(
    (left, right) =>
      statusRank(left.status) - statusRank(right.status) ||
      compareText(left.question, right.question),
  )

  const lines: string[] = [
    `# ${title} · 开放问题`,
    '> 汇总冲突与缺失证据；未解决项优先，不自动编造问题。',
    '',
  ]

  const conflictLines =
    conflicts.length > 0
      ? conflicts.map((conflict) => {
          const topic = conflict.topicSlug
            ? `；来源主题 [${conflict.topicSlug}](topics/${domainSafeSlug(conflict.topicSlug)}.md)`
            : ''
          const evidence =
            conflict.evidence && conflict.evidence.length > 0
              ? `；证据：${uniqueSorted(conflict.evidence).join('；')}`
              : '；证据不足'
          return `- ${oneLine(conflict.summary)}（状态 ${statusLabel(
            conflict.status,
          )}${topic}${evidence}）[[conflict:${conflict.id}]]`
        })
      : ['暂无冲突。']
  pushSection(lines, '冲突', conflictLines)

  const missingLines: string[] = []
  let missingCount = 0
  for (const conflict of conflicts) {
    if (!conflict.evidence || conflict.evidence.length === 0) {
      missingCount += 1
      missingLines.push(`- 冲突 ${conflict.id}：缺少证据（${oneLine(conflict.summary)}）`)
    }
  }
  for (const item of missing) {
    missingCount += 1
    const topic = item.topicTitle || item.topicSlug
    const target = item.entityId || item.bookId || '未知对象'
    const chapter = item.chapterIndex !== undefined ? ` 第 ${item.chapterIndex} 章` : ''
    const reason = item.reason ? `：${oneLine(item.reason)}` : ''
    missingLines.push(
      `- ${topic ? `主题 ${oneLine(topic)}` : '主题未标注'} · ${target}${chapter}${reason}`,
    )
  }
  pushSection(lines, '缺失证据', missingLines.length > 0 ? missingLines : ['暂无缺失证据。'])

  const questionLines =
    questions.length > 0
      ? questions.map((question) => {
          const topic = question.topicSlug
            ? `；来源主题 [${question.topicSlug}](topics/${domainSafeSlug(question.topicSlug)}.md)`
            : ''
          const evidence =
            question.evidence && question.evidence.length > 0
              ? `；证据：${uniqueSorted(question.evidence).join('；')}`
              : ''
          return `- ${oneLine(question.question)}（状态 ${statusLabel(
            question.status,
          )}${topic}${evidence}）`
        })
      : ['暂无开放问题。']
  pushSection(lines, '开放问题', questionLines)

  pushSection(lines, '编译信息', [
    `- 冲突：${conflicts.length}`,
    `- 缺失证据：${missingCount}`,
    `- 开放问题：${questions.length}`,
  ])

  return {
    path: DOMAIN_OPEN_QUESTIONS_PATH,
    kind: 'open_questions',
    content: attachGeneratedMarker(
      `${lines
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/\n*$/, '')}\n`,
    ),
    title: `${title} · 开放问题`,
  }
}
