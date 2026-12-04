/**
 * 掌握度是证据聚合，不是单一分数。
 *
 * 规则：
 * - 只有证据能改变掌握度；无证据返回 untested，不返回 0。
 * - 证据在读取时按半衰期惰性衰减，不写回数据库。
 * - 负证据衰减后只会靠近中性，不会把错误洗成"扎实"。
 * - 置信度与分值分开输出；低置信由调用方决定是否调度。
 */

export type EvidenceKind =
  | 'choice_correct'
  | 'choice_incorrect'
  | 'short_answer'
  | 'feynman'
  | 'socratic'
  | 'self_rating'
  | 'manual'

export type MasteryState = 'untested' | 'weak' | 'learning' | 'solid' | 'mastered'

export const MASTERY_MODEL_VERSION = 1

export const EVIDENCE_WEIGHTS: Record<EvidenceKind, number> = {
  choice_correct: 1,
  choice_incorrect: 1,
  short_answer: 1.5,
  feynman: 2.5,
  socratic: 0.8,
  self_rating: 0.5,
  manual: 2,
}

const DERIVED_POLARITY: Partial<Record<EvidenceKind, -1 | 1>> = {
  choice_correct: 1,
  choice_incorrect: -1,
}

export interface DecayParams {
  halfLifeDays: number
  /** 有效证据量到置信度的缩放；越大越保守。 */
  confidenceScale: number
  /** 净证据量到分值的缩放；越大越保守。 */
  valueScale: number
}

export const DEFAULT_DECAY_PARAMS: DecayParams = {
  halfLifeDays: 45,
  confidenceScale: 4,
  valueScale: 3,
}

export const LOW_CONFIDENCE = 0.4

const DAY_MS = 86_400_000

export interface EvidenceInput {
  id: string
  entityId: string
  kind: EvidenceKind
  confidence: number
  createdAt: number
  polarity?: -1 | 0 | 1
  bookId?: string
  sourceType?: string
  sourceId?: string
  sourceCfi?: string
}

export interface EvidenceRecord extends EvidenceInput {
  polarity: -1 | 0 | 1
  weight: number
}

export interface MasteryResult {
  entityId: string | null
  /** null 表示未检验，不是 0 分。 */
  value: number | null
  confidence: number
  state: MasteryState
  evidenceCount: number
  lastEvidenceAt: number | null
  modelVersion: number
  lowConfidence: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function evidencePolarity(kind: EvidenceKind, provided?: -1 | 0 | 1): -1 | 0 | 1 {
  const derived = DERIVED_POLARITY[kind]
  if (derived !== undefined) {
    if (provided !== undefined && provided !== derived) {
      throw new Error(`证据类型 ${kind} 的极性由类型决定，不接受 ${provided}`)
    }
    return derived
  }
  if (provided === undefined) {
    throw new Error(`证据类型 ${kind} 必须显式给出 polarity`)
  }
  return provided
}

export function createEvidence(input: EvidenceInput): EvidenceRecord {
  if (!input.id.trim()) throw new Error('证据 id 不能为空')
  if (!input.entityId.trim()) throw new Error('证据 entityId 不能为空')
  if (!Number.isFinite(input.createdAt) || input.createdAt <= 0) {
    throw new Error('证据 createdAt 必须是正数毫秒时间戳')
  }
  if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) {
    throw new Error('证据 confidence 必须在 0..1')
  }
  return {
    ...input,
    polarity: evidencePolarity(input.kind, input.polarity),
    weight: EVIDENCE_WEIGHTS[input.kind],
  }
}

export function decayFactor(now: number, createdAt: number, halfLifeDays: number): number {
  if (!Number.isFinite(halfLifeDays) || halfLifeDays <= 0) {
    throw new Error('半衰期必须是正数')
  }
  if (now <= createdAt) return 1
  return Math.pow(0.5, (now - createdAt) / (halfLifeDays * DAY_MS))
}

export function masteryState(value: number | null, _confidence: number): MasteryState {
  if (value === null) return 'untested'
  if (value < 40) return 'weak'
  if (value < 70) return 'learning'
  if (value < 85) return 'solid'
  return 'mastered'
}

export function computeMastery(
  evidence: readonly EvidenceInput[],
  now: number,
  params: DecayParams = DEFAULT_DECAY_PARAMS,
  modelVersion = MASTERY_MODEL_VERSION,
): MasteryResult {
  if (!Number.isFinite(now) || now <= 0) throw new Error('now 必须是正数毫秒时间戳')
  const seen = new Set<string>()
  const unique: EvidenceRecord[] = []
  let entityId: string | null = null

  for (const raw of evidence) {
    if (seen.has(raw.id)) continue
    seen.add(raw.id)
    const record = createEvidence(raw)
    if (record.createdAt > now) continue
    if (entityId === null) entityId = record.entityId
    else if (entityId !== record.entityId) throw new Error('一次计算只能包含同一实体的证据')
    unique.push(record)
  }

  if (unique.length === 0) {
    return {
      entityId,
      value: null,
      confidence: 0,
      state: 'untested',
      evidenceCount: 0,
      lastEvidenceAt: null,
      modelVersion,
      lowConfidence: true,
    }
  }

  let positive = 0
  let negative = 0
  let effective = 0
  let lastEvidenceAt = 0

  for (const record of unique) {
    const decay = decayFactor(now, record.createdAt, params.halfLifeDays)
    const strength = record.weight * record.confidence * decay
    effective += strength
    if (record.polarity > 0) positive += strength
    else if (record.polarity < 0) negative += strength
    lastEvidenceAt = Math.max(lastEvidenceAt, record.createdAt)
  }

  const net = positive - negative
  const value = clamp(50 + 50 * Math.tanh(net / params.valueScale), 0, 100)
  const confidence = clamp(1 - Math.exp(-effective / params.confidenceScale), 0, 1)

  return {
    entityId,
    value,
    confidence,
    state: masteryState(value, confidence),
    evidenceCount: unique.length,
    lastEvidenceAt,
    modelVersion,
    lowConfidence: confidence < LOW_CONFIDENCE,
  }
}
