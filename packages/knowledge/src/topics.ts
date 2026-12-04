/**
 * 领域主题规划的纯计算。
 *
 * 输入是成员书范围内的实体与关系，输出可直接落库的主题列表。
 * 不发起模型请求：标题润色、证据组装与页面生成都在此层之外完成。
 *
 * 确定性约定：
 * - 实体先按 id 排序再参与打分与聚类，不依赖调用方传入顺序或 Map 插入顺序。
 * - 集合统一排序后输出；浮点分数固定小数位，避免跨进程尾差。
 * - 同一输入 + 同一 seed 的输出逐字节一致。
 */

import { normalizeRelationType } from './entities.ts'

export interface TopicEntity {
  id: string
  name: string
  type?: string
  /** 实体出现在哪些成员书；用于跨书覆盖度打分。 */
  bookIds: string[]
  /** 领域内角色权重，缺省 1。 */
  importance?: number
}

export interface TopicRelation {
  from: string
  to: string
  type: string
  /** 关系置信度/强度，缺省 1。 */
  weight?: number
}

export interface TopicRules {
  /** 主题数上限，允许 3–24，缺省 12。 */
  max?: number
  /** 成主题的最小实体数，允许 2–8，缺省 2。 */
  minEntities?: number
  /** 优先用于聚类的关系类型；空数组表示所有关系等价。 */
  preferRelationTypes?: string[]
  /** 只保留名称命中的实体；pin 与命中项之外的实体不进候选。 */
  includeKeywords?: string[]
  /** 名称命中的实体一律排除，优先级高于 pin。 */
  excludeKeywords?: string[]
  /** 必须进入主题的实体 id。 */
  pin?: string[]
  /** 一律不进入任何主题的实体 id。 */
  exclude?: string[]
}

export interface Topic {
  slug: string
  title: string
  entityIds: string[]
  bookIds: string[]
  weight: number
}

export interface TopicPlanInput {
  entities: TopicEntity[]
  relations?: TopicRelation[]
  rules?: TopicRules
  /** 仅用于等权主题的确定性排序，不影响成员构成。 */
  seed?: string | number
  /** 上版主题；Jaccard ≥ 0.5 时复用其 slug。 */
  previous?: Topic[]
}

export interface TopicPlan {
  topics: Topic[]
  /** 未进入任何主题的候选实体（“其他概念”清单）。 */
  unassignedEntityIds: string[]
  /** 被规则排除的实体，便于报告说明。 */
  excludedEntityIds: string[]
}

export const TOPIC_DEFAULT_MAX = 12
export const TOPIC_DEFAULT_MIN_ENTITIES = 2
export const TOPIC_MAX_LIMIT = 24
export const TOPIC_MIN_LIMIT = 3
export const TOPIC_PIN_BOOST = 3
export const TOPIC_PREFERRED_EDGE_BOOST = 3
export const TOPIC_STABILITY_THRESHOLD = 0.5

/** 按码点比较，避免不同 ICU/locale 下的排序差异。 */
const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const uniqueSorted = (values: string[]): string[] => {
  const seen = new Set<string>()
  for (const value of values) seen.add(value)
  return [...seen].sort(compareIds)
}

const clampInt = (
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

const keywordKey = (value: string): string =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')

const relationTypeKey = (value: string): string => normalizeRelationType(value).type

const slugify = (value: string): string => {
  const slug = value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'topic'
}

interface NormalizedRules {
  max: number
  minEntities: number
  prefer: Set<string>
  include: string[]
  excludeKeywords: string[]
  pin: Set<string>
  exclude: Set<string>
}

const normalizeRules = (rules: TopicRules | undefined): NormalizedRules => {
  const source = rules ?? {}
  return {
    max: clampInt(source.max, TOPIC_DEFAULT_MAX, TOPIC_MIN_LIMIT, TOPIC_MAX_LIMIT),
    minEntities: clampInt(source.minEntities, TOPIC_DEFAULT_MIN_ENTITIES, 2, 8),
    prefer: new Set((source.preferRelationTypes ?? []).map(relationTypeKey)),
    include: (source.includeKeywords ?? []).map(keywordKey).filter(Boolean),
    excludeKeywords: (source.excludeKeywords ?? []).map(keywordKey).filter(Boolean),
    pin: new Set((source.pin ?? []).map((id) => id.trim()).filter(Boolean)),
    exclude: new Set((source.exclude ?? []).map((id) => id.trim()).filter(Boolean)),
  }
}

const normalizeEntities = (entities: TopicEntity[]): TopicEntity[] => {
  const byId = new Map<string, TopicEntity>()
  for (const entity of entities) {
    const id = entity.id?.trim()
    if (!id) continue
    const name = entity.name?.trim() || id
    const type = entity.type?.trim() || 'concept'
    const bookIds = uniqueSorted((entity.bookIds ?? []).filter(Boolean))
    const importance =
      typeof entity.importance === 'number' && Number.isFinite(entity.importance)
        ? Math.max(0, entity.importance)
        : 1
    const existing = byId.get(id)
    if (!existing) {
      byId.set(id, { id, name, type, bookIds, importance })
      continue
    }
    existing.bookIds = uniqueSorted([...existing.bookIds, ...bookIds])
    existing.importance = Math.max(existing.importance ?? 1, importance)
    if (compareIds(name, existing.name) < 0) existing.name = name
    if (compareIds(type, existing.type ?? '') < 0) existing.type = type
  }
  return [...byId.values()].sort((left, right) => compareIds(left.id, right.id))
}

interface TopicEdge {
  a: string
  b: string
  type: string
  weight: number
  preferred: boolean
}

const normalizeRelations = (
  relations: TopicRelation[],
  candidates: Set<string>,
  prefer: Set<string>,
): TopicEdge[] => {
  const byKey = new Map<string, TopicEdge>()
  for (const relation of relations) {
    const from = relation.from?.trim()
    const to = relation.to?.trim()
    if (!from || !to || from === to) continue
    if (!candidates.has(from) || !candidates.has(to)) continue
    const type = relation.type?.trim() || '相关'
    const [a, b] = compareIds(from, to) <= 0 ? [from, to] : [to, from]
    const key = `${a}\u0000${b}\u0000${type}`
    const weight =
      typeof relation.weight === 'number' && Number.isFinite(relation.weight)
        ? Math.max(0, relation.weight)
        : 1
    const preferred = prefer.size === 0 || prefer.has(relationTypeKey(type))
    const existing = byKey.get(key)
    if (!existing || weight > existing.weight) {
      byKey.set(key, { a, b, type, weight, preferred })
    }
  }
  return [...byKey.values()].sort(
    (left, right) =>
      compareIds(left.a, right.a) ||
      compareIds(left.b, right.b) ||
      compareIds(left.type, right.type),
  )
}

const scoreEntities = (
  entities: TopicEntity[],
  edges: TopicEdge[],
  pin: Set<string>,
): Map<string, number> => {
  const degree = new Map<string, number>()
  for (const edge of edges) {
    degree.set(edge.a, (degree.get(edge.a) ?? 0) + 1)
    degree.set(edge.b, (degree.get(edge.b) ?? 0) + 1)
  }
  const scores = new Map<string, number>()
  for (const entity of entities) {
    const coverage = entity.bookIds.length
    const relationDegree = degree.get(entity.id) ?? 0
    const pinBoost = pin.has(entity.id) ? TOPIC_PIN_BOOST : 1
    const score =
      Math.max(0, entity.importance ?? 1) *
      (1 + coverage) *
      (1 + Math.log2(1 + relationDegree)) *
      pinBoost
    // 固定精度让并列判断与跨进程输出稳定。
    scores.set(entity.id, Number(score.toFixed(6)))
  }
  return scores
}

class UnionFind {
  private readonly parent = new Map<string, string>()

  constructor(ids: string[]) {
    for (const id of ids) this.parent.set(id, id)
  }

  find(id: string): string {
    let current = id
    while (this.parent.get(current) !== current) {
      const parent = this.parent.get(current) as string
      this.parent.set(current, parent)
      current = parent
    }
    return current
  }

  union(left: string, right: string): void {
    const leftRoot = this.find(left)
    const rightRoot = this.find(right)
    if (leftRoot === rightRoot) return
    // 根取较小 id，保证与合并顺序无关。
    if (compareIds(leftRoot, rightRoot) < 0) this.parent.set(rightRoot, leftRoot)
    else this.parent.set(leftRoot, rightRoot)
  }
}

const buildComponents = (entityIds: string[], edges: TopicEdge[]): string[][] => {
  const unionFind = new UnionFind(entityIds)
  for (const edge of edges) unionFind.union(edge.a, edge.b)
  const groups = new Map<string, string[]>()
  for (const id of [...entityIds].sort(compareIds)) {
    const root = unionFind.find(id)
    const group = groups.get(root)
    if (group) group.push(id)
    else groups.set(root, [id])
  }
  return [...groups.values()]
    .map((members) => members.sort(compareIds))
    .sort((left, right) => compareIds(left[0], right[0]))
}

interface Component {
  entityIds: string[]
  score: number
  pinned: boolean
}

const toComponent = (
  entityIds: string[],
  scores: Map<string, number>,
  pin: Set<string>,
): Component => ({
  entityIds,
  score: Number(entityIds.reduce((sum, id) => sum + (scores.get(id) ?? 0), 0).toFixed(6)),
  pinned: entityIds.some((id) => pin.has(id)),
})

const sortComponents = (components: Component[]): Component[] =>
  components.sort(
    (left, right) =>
      right.score - left.score || compareIds(left.entityIds[0] ?? '', right.entityIds[0] ?? ''),
  )

const edgeStrength = (edge: TopicEdge): number =>
  edge.weight * (edge.preferred ? TOPIC_PREFERRED_EDGE_BOOST : 1)

const groupStrength = (members: Set<string>, topic: Set<string>, edges: TopicEdge[]): number => {
  let strength = 0
  for (const edge of edges) {
    if (members.has(edge.a) && topic.has(edge.b)) strength += edgeStrength(edge)
    else if (members.has(edge.b) && topic.has(edge.a)) strength += edgeStrength(edge)
  }
  return strength
}

const stableHash = (value: string): number => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

const memberSetToTopic = (
  members: Set<string>,
  entitiesById: Map<string, TopicEntity>,
  scores: Map<string, number>,
  exclude: Set<string>,
): Topic | null => {
  // 防御性过滤：排除项即便因调用方数据异常混入也不落页。
  const entityIds = [...members]
    .filter((id) => entitiesById.has(id) && !exclude.has(id))
    .sort(compareIds)
  if (entityIds.length === 0) return null
  const bookIds = uniqueSorted(entityIds.flatMap((id) => entitiesById.get(id)?.bookIds ?? []))
  const weight = Number(entityIds.reduce((sum, id) => sum + (scores.get(id) ?? 0), 0).toFixed(3))
  const titleId = [...entityIds].sort(
    (left, right) => (scores.get(right) ?? 0) - (scores.get(left) ?? 0) || compareIds(left, right),
  )[0]
  const title = entitiesById.get(titleId)?.name || titleId
  return {
    slug: '',
    title,
    entityIds,
    bookIds,
    weight,
  }
}

export function topicJaccard(
  left: Pick<Topic, 'entityIds'> | string[],
  right: Pick<Topic, 'entityIds'> | string[],
): number {
  const leftIds = Array.isArray(left) ? left : left.entityIds
  const rightIds = Array.isArray(right) ? right : right.entityIds
  const a = new Set(leftIds)
  const b = new Set(rightIds)
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const id of a) if (b.has(id)) intersection += 1
  return intersection / (a.size + b.size - intersection)
}

/**
 * 主题结构稳定度：上版每个主题与新版最相似主题的 Jaccard 均值。
 * 新版新增主题不会拉高分数；上版主题消失会直接拉低分数。
 */
export function topicStability(previous: Topic[], next: Topic[]): number {
  if (previous.length === 0) return next.length === 0 ? 1 : 0
  if (next.length === 0) return 0
  let total = 0
  for (const topic of previous) {
    let best = 0
    for (const candidate of next) {
      const score = topicJaccard(topic, candidate)
      if (score > best) best = score
    }
    total += best
  }
  return total / previous.length
}

interface PlanSeed {
  entities: TopicEntity[]
  edges: TopicEdge[]
  rules: NormalizedRules
  scores: Map<string, number>
  candidates: string[]
  excluded: string[]
  seed: string
  previous: Topic[]
}

const buildPlan = (input: TopicPlanInput): PlanSeed => {
  const rules = normalizeRules(input.rules)
  const entities = normalizeEntities(input.entities ?? [])
  const entitiesById = new Map(entities.map((entity) => [entity.id, entity]))
  const pinned = rules.pin

  const candidates: string[] = []
  const excluded: string[] = []
  for (const entity of entities) {
    const nameKey = keywordKey(entity.name)
    const keywordExcluded = rules.excludeKeywords.some((keyword) => nameKey.includes(keyword))
    const explicitExcluded = rules.exclude.has(entity.id)
    const keywordIncluded =
      rules.include.length === 0 || rules.include.some((keyword) => nameKey.includes(keyword))
    const allowed =
      !explicitExcluded && !keywordExcluded && (keywordIncluded || pinned.has(entity.id))
    if (allowed) candidates.push(entity.id)
    else excluded.push(entity.id)
  }

  const candidateSet = new Set(candidates)
  const edges = normalizeRelations(input.relations ?? [], candidateSet, rules.prefer)
  const scores = scoreEntities(
    candidates.map((id) => entitiesById.get(id) as TopicEntity),
    edges,
    pinned,
  )

  return {
    entities,
    edges,
    rules,
    scores,
    candidates: [...candidates].sort(compareIds),
    excluded: [...excluded].sort(compareIds),
    seed: input.seed === undefined ? '' : String(input.seed),
    previous: input.previous ?? [],
  }
}

const planFromSeed = (seed: PlanSeed): TopicPlan => {
  const { rules, edges, scores, candidates, excluded } = seed
  const entitiesById = new Map(seed.entities.map((entity) => [entity.id, entity]))

  const preferredEdges = edges.filter((edge) => edge.preferred)
  const components = buildComponents(candidates, preferredEdges).map((members) =>
    toComponent(members, scores, rules.pin),
  )
  const qualifying = sortComponents(
    components.filter((component) => component.entityIds.length >= rules.minEntities),
  )
  const kept = qualifying.slice(0, rules.max)
  const overflow = qualifying.slice(rules.max)
  const undersized = components.filter(
    (component) => component.entityIds.length < rules.minEntities,
  )
  let pool = sortComponents([...overflow, ...undersized])

  // 没有任何达标簇时，pin 是用户显式意图，允许单独成主题（可能少于 minEntities）。
  if (kept.length === 0) {
    const pinnedIds = candidates.filter((id) => rules.pin.has(id))
    if (pinnedIds.length > 0) {
      kept.push(toComponent(pinnedIds, scores, rules.pin))
      const pinnedSet = new Set(pinnedIds)
      pool = pool
        .map((component) => ({
          ...component,
          entityIds: component.entityIds.filter((id) => !pinnedSet.has(id)),
        }))
        .filter((component) => component.entityIds.length > 0)
    }
  }

  const topicMembers: Set<string>[] = kept.map((component) => new Set(component.entityIds))
  const assigned = new Set<string>()
  for (const members of topicMembers) {
    for (const id of members) assigned.add(id)
  }

  for (const component of pool) {
    const remaining = component.entityIds.filter((id) => !assigned.has(id))
    if (remaining.length === 0) continue
    if (topicMembers.length === 0) break
    const members = new Set(remaining)
    let bestIndex = 0
    let bestStrength = -1
    for (let index = 0; index < topicMembers.length; index += 1) {
      const strength = groupStrength(members, topicMembers[index], edges)
      if (strength > bestStrength) {
        bestStrength = strength
        bestIndex = index
      }
    }
    const pinned = remaining.some((id) => rules.pin.has(id))
    // 无连边但被 pin 的实体并入权重最高的主题，保证 pin 必入。
    if (bestStrength <= 0 && !pinned) continue
    const target = topicMembers[bestIndex]
    for (const id of remaining) {
      target.add(id)
      assigned.add(id)
    }
  }

  const topics: Topic[] = []
  for (const members of topicMembers) {
    const topic = memberSetToTopic(members, entitiesById, scores, rules.exclude)
    if (topic) topics.push(topic)
  }

  // 等权主题用 seed 参与排序，保证同 seed 可复现；再加入 id 作为最终平局键。
  topics.sort(
    (left, right) =>
      right.weight - left.weight ||
      stableHash(`${seed.seed}\u0000${left.entityIds.join('|')}`) -
        stableHash(`${seed.seed}\u0000${right.entityIds.join('|')}`) ||
      compareIds(left.entityIds[0] ?? '', right.entityIds[0] ?? '') ||
      compareIds(left.title, right.title),
  )

  // 与上版 Jaccard ≥ 0.5 的复用 slug；标题可改，slug 不改。
  const usedPrevious = new Set<number>()
  const previous = seed.previous
  for (const topic of topics) {
    let bestIndex = -1
    let bestScore = -1
    for (let index = 0; index < previous.length; index += 1) {
      if (usedPrevious.has(index)) continue
      const score = topicJaccard(topic, previous[index])
      if (score >= TOPIC_STABILITY_THRESHOLD && score > bestScore) {
        bestScore = score
        bestIndex = index
      }
    }
    if (bestIndex >= 0) {
      usedPrevious.add(bestIndex)
      const previousSlug = previous[bestIndex].slug?.trim()
      if (previousSlug) topic.slug = previousSlug
    }
  }

  const usedSlugs = new Set<string>()
  for (const topic of topics) {
    const base = topic.slug || slugify(topic.title)
    let slug = base
    let suffix = 2
    while (usedSlugs.has(slug)) {
      slug = `${base}-${suffix}`
      suffix += 1
    }
    topic.slug = slug
    usedSlugs.add(slug)
  }

  return {
    topics,
    unassignedEntityIds: candidates.filter((id) => !assigned.has(id)),
    excludedEntityIds: excluded,
  }
}

/** 主题规划完整结果：主题 + 未归属清单 + 被排除清单。 */
export function buildTopicPlan(input: TopicPlanInput): TopicPlan {
  return planFromSeed(buildPlan(input))
}

/** 主题数组；调用方需要“其他概念”清单时用 buildTopicPlan。 */
export function planTopics(input: TopicPlanInput): Topic[] {
  return buildTopicPlan(input).topics
}
