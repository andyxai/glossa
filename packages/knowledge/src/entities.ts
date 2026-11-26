/**
 * 实体归并与关系去重的纯计算。
 * 别名匹配在本地完成；低置信裁定由调用方注入，不在此处发起模型请求。
 */

export type EntityType = 'concept' | 'person' | 'term' | 'theory'

export interface EntityDraft {
  /** 编译期临时 id，仅用于本批次内互相引用。 */
  localId: string
  name: string
  type: EntityType
  aliases?: string[]
  description?: string
  sourceCfis: string[]
  confidence?: number
}

export interface MergedEntity {
  id: string
  canonicalName: string
  type: EntityType
  aliases: string[]
  description?: string
  sourceCfis: string[]
  /** 被并入本实体的临时 id，可回退。 */
  mergedLocalIds: string[]
}

export interface EntityMergeResult {
  entities: MergedEntity[]
  /** localId → 合并后实体 id；关系抽取按此重写端点。 */
  mapping: Map<string, string>
  mergedCount: number
}

export const REVIEW_CONFIDENCE = 0.6

/** 全半角、大小写、引号与空白差异不构成新实体。 */
export function normalizeEntityName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’()（）\[\]【】]/g, '')
    .replace(/[\s\u3000]+/g, '')
}

/** 确定合并后 id；同书内稳定，且不包含临时 id。 */
export function entityId(name: string, type: EntityType): string {
  const slug = normalizeEntityName(name).replace(/\s/g, '-') || 'entity'
  return `${type}:${slug}`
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

interface Bucket {
  keys: Set<string>
  drafts: EntityDraft[]
}

export function mergeEntities(drafts: EntityDraft[]): EntityMergeResult {
  const buckets: Bucket[] = []
  const keyToBucket = new Map<string, Bucket>()

  for (const draft of drafts) {
    const keys = unique([draft.name, ...(draft.aliases ?? [])])
      .map(normalizeEntityName)
      .filter(Boolean)
    const matched = Array.from(
      new Set(keys.map((key) => keyToBucket.get(key)).filter(Boolean) as Bucket[]),
    )
    const bucket = matched[0] ?? { keys: new Set<string>(), drafts: [] }
    if (matched.length === 0) buckets.push(bucket)
    // 一条草稿同时命中多个已有桶时把桶合并，避免别名桥接产生重复实体。
    for (const extra of matched.slice(1)) {
      bucket.drafts.push(...extra.drafts)
      for (const key of extra.keys) {
        bucket.keys.add(key)
        keyToBucket.set(key, bucket)
      }
      buckets.splice(buckets.indexOf(extra), 1)
    }
    for (const key of keys) {
      bucket.keys.add(key)
      keyToBucket.set(key, bucket)
    }
    bucket.drafts.push(draft)
  }

  const entities: MergedEntity[] = []
  const mapping = new Map<string, string>()
  let mergedCount = 0

  for (const bucket of buckets) {
    const typed = bucket.drafts.filter((draft) => draft.name.trim() !== '')
    if (typed.length === 0) continue
    const winner = [...typed].sort((a, b) => {
      const cfis = b.sourceCfis.length - a.sourceCfis.length
      if (cfis !== 0) return cfis
      const conf = (b.confidence ?? 0) - (a.confidence ?? 0)
      if (conf !== 0) return conf
      return normalizeEntityName(a.name).localeCompare(normalizeEntityName(b.name))
    })[0]
    const id = entityId(winner.name, winner.type)
    const aliases = unique([
      ...typed.flatMap((draft) => [draft.name, ...(draft.aliases ?? [])]),
    ]).filter((alias) => normalizeEntityName(alias) !== normalizeEntityName(winner.name))
    const sourceCfis = unique(typed.flatMap((draft) => draft.sourceCfis)).sort()
    const mergedLocalIds = typed.map((draft) => draft.localId)
    mergedCount += Math.max(0, typed.length - 1)

    for (const draft of typed) mapping.set(draft.localId, id)
    entities.push({
      id,
      canonicalName: winner.name.trim(),
      type: winner.type,
      aliases,
      description: typed.find((draft) => draft.description)?.description,
      sourceCfis,
      mergedLocalIds,
    })
  }

  return { entities, mapping, mergedCount }
}

/** 自动合并的置信度门槛；低于此值只记录，不改变实体。 */
export const AUTO_MERGE_CONFIDENCE = 0.8

export interface EntityPairCandidate {
  leftId: string
  rightId: string
  leftName: string
  rightName: string
  leftAliases: string[]
  rightAliases: string[]
  leftDescription?: string
  rightDescription?: string
  type: EntityType
  similarity: number
}

export interface EntityMergeDecision {
  leftId: string
  rightId: string
  same: boolean
  confidence: number
  reason?: string
}

const nameBigrams = (value: string): Set<string> => {
  const chars = Array.from(normalizeEntityName(value))
  const result = new Set<string>()
  if (chars.length === 1) result.add(chars[0])
  for (let index = 0; index < chars.length - 1; index += 1) {
    result.add(`${chars[index]}${chars[index + 1]}`)
  }
  return result
}

/** 二元组 Dice 系数；只用于挑出值得送裁定的候选对，不作为合并依据。 */
export function entityNameSimilarity(left: string, right: string): number {
  const a = nameBigrams(left)
  const b = nameBigrams(right)
  if (a.size === 0 || b.size === 0) return 0
  let overlap = 0
  for (const gram of a) if (b.has(gram)) overlap += 1
  return (2 * overlap) / (a.size + b.size)
}

/** 名称相近且同类型的实体对；上限用于控制裁定调用规模。 */
export function similarEntityPairs(entities: MergedEntity[], limit = 12): EntityPairCandidate[] {
  const pairs: EntityPairCandidate[] = []
  for (let left = 0; left < entities.length; left += 1) {
    for (let right = left + 1; right < entities.length; right += 1) {
      const a = entities[left]
      const b = entities[right]
      if (a.type !== b.type) continue
      const similarity = entityNameSimilarity(a.canonicalName, b.canonicalName)
      const contained =
        normalizeEntityName(a.canonicalName).includes(normalizeEntityName(b.canonicalName)) ||
        normalizeEntityName(b.canonicalName).includes(normalizeEntityName(a.canonicalName))
      if (!contained && similarity < 0.5) continue
      pairs.push({
        leftId: a.id,
        rightId: b.id,
        leftName: a.canonicalName,
        rightName: b.canonicalName,
        leftAliases: a.aliases,
        rightAliases: b.aliases,
        leftDescription: a.description,
        rightDescription: b.description,
        type: a.type,
        similarity,
      })
    }
  }
  return pairs.sort((a, b) => b.similarity - a.similarity).slice(0, limit)
}

/** 把高置信裁定结果并回实体表，同时重写 localId → entityId 映射。 */
export function applyEntityMergeDecisions(
  base: EntityMergeResult,
  decisions: EntityMergeDecision[],
): EntityMergeResult {
  const byId = new Map(base.entities.map((entity) => [entity.id, entity]))
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let current = id
    while (parent.get(current) && parent.get(current) !== current) {
      current = parent.get(current) as string
    }
    parent.set(id, current)
    return current
  }
  const union = (left: string, right: string): void => {
    const a = find(left)
    const b = find(right)
    if (a !== b) parent.set(b, a)
  }

  for (const decision of decisions) {
    if (!decision.same || decision.confidence < AUTO_MERGE_CONFIDENCE) continue
    if (decision.leftId === decision.rightId) continue
    if (!byId.has(decision.leftId) || !byId.has(decision.rightId)) continue
    union(decision.leftId, decision.rightId)
  }

  const groups = new Map<string, MergedEntity[]>()
  for (const entity of base.entities) {
    const root = find(entity.id)
    const group = groups.get(root) ?? []
    group.push(entity)
    groups.set(root, group)
  }

  const entities: MergedEntity[] = []
  let mergedCount = base.mergedCount
  for (const group of groups.values()) {
    if (group.length === 1) {
      entities.push(group[0])
      continue
    }
    mergedCount += group.length - 1
    const winner = [...group].sort((a, b) => {
      const sources = b.sourceCfis.length - a.sourceCfis.length
      if (sources !== 0) return sources
      const descriptions = Number(Boolean(b.description)) - Number(Boolean(a.description))
      if (descriptions !== 0) return descriptions
      return a.canonicalName.localeCompare(b.canonicalName)
    })[0]
    const winnerKey = normalizeEntityName(winner.canonicalName)
    const aliases = unique([
      ...group.flatMap((entity) => [entity.canonicalName, ...entity.aliases]),
    ]).filter((alias) => normalizeEntityName(alias) !== winnerKey)
    entities.push({
      id: winner.id,
      canonicalName: winner.canonicalName,
      type: winner.type,
      aliases,
      description: winner.description ?? group.find((entity) => entity.description)?.description,
      sourceCfis: unique(group.flatMap((entity) => entity.sourceCfis)).sort(),
      mergedLocalIds: unique(group.flatMap((entity) => entity.mergedLocalIds)),
    })
  }

  const mapping = new Map<string, string>()
  for (const entity of entities) {
    for (const localId of entity.mergedLocalIds) mapping.set(localId, entity.id)
  }
  return { entities, mapping, mergedCount }
}

/** 规则与领域页偏好的关系类型；其余类型保留，但进报告单列，便于后续改提示词。 */
export const PREFERRED_RELATION_TYPES = [
  '前置',
  '包含',
  '对比',
  '因果',
  '应用',
  '协作',
  '风险',
  '扩展',
] as const

export type PreferredRelationType = (typeof PREFERRED_RELATION_TYPES)[number]

export interface RelationTypeNormalization {
  /** 去空白、英文小写并映射同义词后的类型。 */
  type: string
  /** 命中偏好集合（含同义词映射）时为 true；未知类型原样保留。 */
  preferred: boolean
}

/** 键均已去空白并小写；有向类型只收录不会反转 src/dst 的同义词，对称类型不限方向。 */
const RELATION_TYPE_SYNONYMS: Record<string, PreferredRelationType> = {
  前置: '前置',
  前提: '前置',
  前序: '前置',
  先于: '前置',
  prerequisite: '前置',
  prerequisites: '前置',
  requires: '前置',
  require: '前置',
  包含: '包含',
  包括: '包含',
  涵盖: '包含',
  含有: '包含',
  contains: '包含',
  contain: '包含',
  includes: '包含',
  include: '包含',
  has_part: '包含',
  对比: '对比',
  比较: '对比',
  对照: '对比',
  区别: '对比',
  异同: '对比',
  compare: '对比',
  compares: '对比',
  contrast: '对比',
  versus: '对比',
  vs: '对比',
  difference: '对比',
  因果: '因果',
  导致: '因果',
  引起: '因果',
  造成: '因果',
  产生: '因果',
  因此: '因果',
  cause: '因果',
  causes: '因果',
  leads_to: '因果',
  results_in: '因果',
  implies: '因果',
  imply: '因果',
  应用: '应用',
  用于: '应用',
  用例: '应用',
  实践: '应用',
  运用: '应用',
  apply: '应用',
  applies: '应用',
  application: '应用',
  used_for: '应用',
  uses: '应用',
  协作: '协作',
  协同: '协作',
  配合: '协作',
  衔接: '协作',
  搭档: '协作',
  联动: '协作',
  搭配: '协作',
  collaboration: '协作',
  collaborates: '协作',
  cooperation: '协作',
  cooperates: '协作',
  works_with: '协作',
  pairs_with: '协作',
  风险: '风险',
  失败: '风险',
  陷阱: '风险',
  坑: '风险',
  反例: '风险',
  失控: '风险',
  过载: '风险',
  隐患: '风险',
  代价: '风险',
  risk: '风险',
  risks: '风险',
  failure: '风险',
  pitfall: '风险',
  tradeoff: '风险',
  扩展: '扩展',
  延伸: '扩展',
  拓展: '扩展',
  补充: '扩展',
  补足: '扩展',
  深入: '扩展',
  extension: '扩展',
  extends: '扩展',
  extend: '扩展',
  supplements: '扩展',
  builds_on: '扩展',
}

const relationTypeKey = (value: string): string =>
  value
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()

/** 关系类型规整：去空白 → 英文小写 → 同义词映射；未知类型保留并标记 preferred=false。 */
export function normalizeRelationType(value: string): RelationTypeNormalization {
  const key = relationTypeKey(value)
  const mapped = RELATION_TYPE_SYNONYMS[key]
  if (mapped) return { type: mapped, preferred: true }
  return { type: key, preferred: false }
}

export interface RelationDraftInput {
  srcLocalId: string
  dstLocalId: string
  type: string
  weight?: number
  provenanceCfis: string[]
  confidence?: number
  /** 边的来源：authored=作者 Related 条目；body=L1 正文 span 抽取；manual=人工。 */
  origin?: 'authored' | 'body' | 'manual'
}

export interface RelationRecord {
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  provenanceCfis: string[]
}

export interface RelationMergeResult {
  relations: RelationRecord[]
  /** 无 provenance、端点未解析或自环的关系，按原因计数。 */
  discarded: { missingProvenance: number; unresolvedEndpoint: number; selfLoop: number }
}

export function mergeRelations(
  drafts: RelationDraftInput[],
  mapping: Map<string, string>,
): RelationMergeResult {
  const discarded = { missingProvenance: 0, unresolvedEndpoint: 0, selfLoop: 0 }
  const byKey = new Map<string, RelationRecord>()

  for (const draft of drafts) {
    const provenance = unique(draft.provenanceCfis)
    if (provenance.length === 0) {
      discarded.missingProvenance += 1
      continue
    }
    const src = mapping.get(draft.srcLocalId)
    const dst = mapping.get(draft.dstLocalId)
    if (!src || !dst) {
      discarded.unresolvedEndpoint += 1
      continue
    }
    if (src === dst) {
      discarded.selfLoop += 1
      continue
    }
    const type = draft.type.trim()
    if (!type) {
      discarded.unresolvedEndpoint += 1
      continue
    }
    const key = `${src}\u0000${dst}\u0000${type}`
    const existing = byKey.get(key)
    if (existing) {
      existing.weight = Math.max(existing.weight, draft.weight ?? 1)
      existing.provenanceCfis = unique([...existing.provenanceCfis, ...provenance]).sort()
      continue
    }
    byKey.set(key, {
      srcEntityId: src,
      dstEntityId: dst,
      type,
      weight: draft.weight ?? 1,
      provenanceCfis: provenance.sort(),
    })
  }

  return { relations: [...byKey.values()], discarded }
}

export interface Reviewable {
  sourceCfis: string[]
  confidence?: number
}

/** 低置信或锚点未全部解析的条目进复核，不直接写库。 */
export function needsReview(item: Reviewable, resolvedCfis: number): boolean {
  const total = item.sourceCfis.length
  if (total === 0) return true
  if (resolvedCfis < total) return true
  return (item.confidence ?? 1) < REVIEW_CONFIDENCE
}
