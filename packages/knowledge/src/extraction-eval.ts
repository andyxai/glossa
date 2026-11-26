/**
 * 抽取质量评测：把书稿自带的语义链接当真值，给编译产出的概念与关系打分。
 *
 * 与 eval.ts 的检索评测互补——检索问「找不找得到」，这里问「抽得对不对」。
 * 纯计算，不接数据库与模型，真值可由 tools/eval/knowledge/build-gold.mjs 复现。
 */
import { normalizeEntityName, normalizeRelationType } from './entities.ts'

/** 章节名里的分隔符不构成概念身份差异。 */
const PUNCTUATION = /[\s·:：\-—_/、，,。.!！?？;；+&*`\\]/g

export function normalizeConceptKey(name: string): string {
  return normalizeEntityName(name).replace(PUNCTUATION, '')
}

export interface GoldConcept {
  name: string
  aliases?: string[]
}

export interface ConceptEvalMetrics {
  gold: number
  predicted: number
  matched: number
  precision: number
  recall: number
  f1: number
  missed: string[]
  extra: string[]
}

export interface ExtractionEvalOptions {
  /** 追加别名表：键为规范名，值为同义写法；与真值自带别名合并。 */
  aliases?: Record<string, string[]>
}

const ratio = (numerator: number, denominator: number): number =>
  denominator === 0 ? 0 : numerator / denominator

const f1Of = (precision: number, recall: number): number =>
  precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)

/** 别名 → 规范键；同一别名指向多个概念时保留首个，避免歧义别名放大召回。 */
function aliasIndex(
  entries: ReadonlyArray<{ name: string; aliases?: string[] }>,
  extra: Record<string, string[]> = {},
): Map<string, string> {
  const index = new Map<string, string>()
  const claim = (alias: string, canonical: string) => {
    const key = normalizeConceptKey(alias)
    if (key && !index.has(key)) index.set(key, canonical)
  }
  for (const entry of entries) {
    const canonical = normalizeConceptKey(entry.name)
    if (!canonical) continue
    claim(entry.name, canonical)
    for (const alias of entry.aliases ?? []) claim(alias, canonical)
  }
  for (const [name, aliases] of Object.entries(extra)) {
    const canonical = normalizeConceptKey(name)
    if (!canonical) continue
    claim(name, canonical)
    for (const alias of aliases) claim(alias, canonical)
  }
  return index
}

export function evaluateConceptExtraction(
  gold: readonly GoldConcept[],
  predicted: readonly string[],
  options: ExtractionEvalOptions = {},
): ConceptEvalMetrics {
  const aliases = aliasIndex(gold, options.aliases)
  const resolve = (name: string): string => {
    const key = normalizeConceptKey(name)
    return aliases.get(key) ?? key
  }
  const goldKeys = new Set(gold.map((item) => resolve(item.name)).filter(Boolean))
  const predictedKeys = new Set(predicted.map(resolve).filter(Boolean))
  const matched = [...goldKeys].filter((key) => predictedKeys.has(key))
  const precision = ratio(matched.length, predictedKeys.size)
  const recall = ratio(matched.length, goldKeys.size)
  return {
    gold: goldKeys.size,
    predicted: predictedKeys.size,
    matched: matched.length,
    precision,
    recall,
    f1: f1Of(precision, recall),
    missed: gold.filter((item) => !predictedKeys.has(resolve(item.name))).map((item) => item.name),
    extra: predicted.filter((name) => !goldKeys.has(resolve(name))),
  }
}

/** 前置/包含/因果有方向；对比与协作类语义反过来仍成立。 */
export type RelationDirection = 'directed' | 'symmetric'

export interface GoldRelation {
  id: string
  src: string
  dst: string
  /** 书稿原始标注（如「协作」「实现」），用于分组召回。 */
  label: string
  /** 映射到偏好关系类型；null 表示管线表达不了，只参与存在性评测。 */
  type: string | null
  direction: RelationDirection
}

export interface PredictedRelation {
  src: string
  dst: string
  type: string
}

export interface RelationLabelMetrics {
  label: string
  gold: number
  matched: number
  recall: number
}

export interface RelationEvalMetrics {
  gold: number
  predicted: number
  matched: number
  precision: number
  recall: number
  f1: number
  /** 命中且真值有偏好类型映射的条数，typeAccuracy 的分母。 */
  typeChecked: number
  typeCorrect: number
  typeAccuracy: number
  /** 端点对命中但方向写反；按未命中计，单列出来便于改提示词。 */
  reversed: number
  byLabel: RelationLabelMetrics[]
  missed: GoldRelation[]
  extra: PredictedRelation[]
}

const pairKey = (src: string, dst: string): string => `${src}\u0000${dst}`

const symmetricKey = (src: string, dst: string): string =>
  src < dst ? pairKey(src, dst) : pairKey(dst, src)

export function evaluateRelationExtraction(
  gold: readonly GoldRelation[],
  predicted: readonly PredictedRelation[],
  options: ExtractionEvalOptions = {},
): RelationEvalMetrics {
  const aliases = aliasIndex(
    gold.flatMap((item) => [{ name: item.src }, { name: item.dst }]),
    options.aliases,
  )
  const resolve = (name: string): string => {
    const key = normalizeConceptKey(name)
    return aliases.get(key) ?? key
  }

  const predictions = predicted.map((item) => ({
    raw: item,
    src: resolve(item.src),
    dst: resolve(item.dst),
    type: normalizeRelationType(item.type).type,
  }))

  // 同一端点对可能有多条预测（不同类型）；存在性只认一次，类型取首个命中。
  const byDirected = new Map<string, typeof predictions>()
  const bySymmetric = new Map<string, typeof predictions>()
  const push = (
    map: Map<string, typeof predictions>,
    key: string,
    item: (typeof predictions)[number],
  ) => {
    const list = map.get(key) ?? []
    list.push(item)
    map.set(key, list)
  }
  for (const item of predictions) {
    push(byDirected, pairKey(item.src, item.dst), item)
    push(bySymmetric, symmetricKey(item.src, item.dst), item)
  }

  const consumed = new Set<(typeof predictions)[number]>()
  const matchedGold: GoldRelation[] = []
  const missed: GoldRelation[] = []
  const reversedPairs = new Set<string>()
  let typeChecked = 0
  let typeCorrect = 0

  for (const item of gold) {
    const src = resolve(item.src)
    const dst = resolve(item.dst)
    const candidates =
      item.direction === 'symmetric'
        ? bySymmetric.get(symmetricKey(src, dst))
        : byDirected.get(pairKey(src, dst))
    const hit = candidates?.find((candidate) => !consumed.has(candidate))
    if (!hit) {
      missed.push(item)
      if (item.direction === 'directed' && byDirected.has(pairKey(dst, src))) {
        reversedPairs.add(pairKey(src, dst))
      }
      continue
    }
    consumed.add(hit)
    matchedGold.push(item)
    if (item.type !== null) {
      typeChecked += 1
      if (normalizeRelationType(item.type).type === hit.type) typeCorrect += 1
    }
  }

  const precision = ratio(matchedGold.length, predictions.length)
  const recall = ratio(matchedGold.length, gold.length)
  const labels = new Map<string, RelationLabelMetrics>()
  for (const item of gold) {
    const entry = labels.get(item.label) ?? { label: item.label, gold: 0, matched: 0, recall: 0 }
    entry.gold += 1
    labels.set(item.label, entry)
  }
  for (const item of matchedGold) {
    const entry = labels.get(item.label)
    if (entry) entry.matched += 1
  }
  const byLabel = [...labels.values()]
    .map((entry) => ({ ...entry, recall: ratio(entry.matched, entry.gold) }))
    .sort((left, right) => right.gold - left.gold || left.label.localeCompare(right.label))

  return {
    gold: gold.length,
    predicted: predictions.length,
    matched: matchedGold.length,
    precision,
    recall,
    f1: f1Of(precision, recall),
    typeChecked,
    typeCorrect,
    typeAccuracy: ratio(typeCorrect, typeChecked),
    reversed: reversedPairs.size,
    byLabel,
    missed,
    extra: predictions.filter((item) => !consumed.has(item)).map((item) => item.raw),
  }
}
