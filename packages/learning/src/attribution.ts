/**
 * 错因（LQ-6）：五类可选值、备注与「答对只有猜的可以标」的判定。
 * 纯函数，Rust 侧 learning.rs 保持同一份枚举与长度上限。
 */

export type Attribution =
  'concept_confusion' | 'detail_forgotten' | 'misread' | 'guessed' | 'unclear'

export const ATTRIBUTIONS: readonly Attribution[] = [
  'concept_confusion',
  'detail_forgotten',
  'misread',
  'guessed',
  'unclear',
] as const

export const ATTRIBUTION_LABELS: Record<Attribution, string> = {
  concept_confusion: '概念混淆',
  detail_forgotten: '细节遗忘',
  misread: '审题偏差',
  guessed: '猜的',
  unclear: '说不清',
}

/** 旧文档写作 detail_forget，落库统一成 detail_forgotten。 */
const ATTRIBUTION_ALIASES: Record<string, Attribution> = {
  detail_forget: 'detail_forgotten',
}

/** 备注上限与 Rust 一致；空白视为没有备注。 */
export const ATTRIBUTION_NOTE_MAX = 200

export const isAttribution = (value: unknown): value is Attribution =>
  typeof value === 'string' && (ATTRIBUTIONS as readonly string[]).includes(value)

/** 非法或空串返回 null，由调用方决定是否报错；别名会归一。 */
export const normalizeAttribution = (value: string | null | undefined): Attribution | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (isAttribution(trimmed)) return trimmed
  return ATTRIBUTION_ALIASES[trimmed] ?? null
}

export type AttributionNoteCheck = { ok: true; note: string | null } | { ok: false; error: string }

export const checkAttributionNote = (value: string | null | undefined): AttributionNoteCheck => {
  if (value === null || value === undefined) return { ok: true, note: null }
  const trimmed = value.trim()
  if (trimmed === '') return { ok: true, note: null }
  if (trimmed.includes('\0')) return { ok: false, error: '错因备注含非法字符' }
  if (trimmed.length > ATTRIBUTION_NOTE_MAX) {
    return { ok: false, error: `错因备注最多 ${ATTRIBUTION_NOTE_MAX} 字` }
  }
  return { ok: true, note: trimmed }
}

export interface AnswerOutcome {
  correct?: boolean | null
  score?: number | null
}

/** 非满分或明确答错都算错题；选择题只看 correct。 */
export const answerIsWrong = (answer: AnswerOutcome): boolean => {
  if (answer.correct === false) return true
  if (typeof answer.score === 'number' && Number.isFinite(answer.score)) {
    return answer.score < 1
  }
  return false
}

/** 答对时只允许标记「猜的」（证据置信度降为 0.5），其他错因拒绝落库。 */
export const attributionAllowed = (wrong: boolean, attribution: Attribution): boolean =>
  wrong || attribution === 'guessed'

/** 复习自评「忘了」等同自评未掌握。 */
export const ratingIsWrong = (rating: 'forgot' | 'hazy' | 'remembered'): boolean =>
  rating === 'forgot'
