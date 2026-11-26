/**
 * 混合回顾编排（LQ-5）：单本书内一次跨章节的 5 题回顾。
 *
 * 纯函数：不读库、不看系统时钟，`now` 与 `seed` 都由调用方传入。
 * 只做单本书内跨章（`quiz_sets.book_id` NOT NULL）；跨书领域复习归知识层 K4。
 *
 * 约束（DESIGN §4.2）：
 * 1. 至少覆盖同一本书的 3 个章节；
 * 2. 同一实体最多 2 题；
 * 3. 相邻两题不来自同一章节；
 * 4. 候选里有 application / counterexample 就必须选 1 道，没有则明示 `missingApplication`；
 * 5. 优先薄弱 / 到期 / 最近错题，余下随机补未检验；
 * 6. 给定 seed 时结果确定。
 *
 * 候选不足时不重复凑题：返回实际数量，并在 `shortfall` 里写清原因。
 */

export const MIXED_REVIEW_DEFAULT_COUNT = 5
export const MIXED_REVIEW_MIN_CHAPTERS = 3
export const MIXED_REVIEW_MAX_PER_ENTITY = 2
export const MIXED_REVIEW_MAX_COUNT = 10

export const QUESTION_FORMS = [
  'definition',
  'mechanism',
  'application',
  'counterexample',
  'comparison',
] as const
export type QuestionForm = (typeof QUESTION_FORMS)[number]

/** 候选题：既有 approved 题，也可以是新生成的变式题。 */
export interface MixedReviewCandidate {
  questionId: string
  entityId: string
  chapterId: string
  bookId: string
  form: QuestionForm
  /** 复习卡到期时间；早于 `now` 视为到期。 */
  dueAt?: number
  /** 薄弱概念（掌握度低或置信度低）。 */
  weak?: boolean
  /** `true` 或最近一次答错的时间戳；用于「最近错题」优先级。 */
  lastWrong?: boolean | number
  stemHash: string
}

export interface MixedReviewOptions {
  /** 当前时间，由调用方传入；本函数不取系统时钟。 */
  now: number
  /** 题量，默认 5。 */
  count?: number
  /** 随机补位的种子；缺省时按输入顺序稳定取题。 */
  seed?: number | string
  /** 指定书；缺省时选候选最多的书（并列取 bookId 字典序最小）。 */
  bookId?: string
}

/** 选题优先级：薄弱 → 到期 → 最近错题 → 未检验。 */
export type MixedReviewTier = 'weak' | 'due' | 'recent_wrong' | 'untested'

export interface MixedReviewPick {
  questionId: string
  entityId: string
  chapterId: string
  bookId: string
  form: QuestionForm
  stemHash: string
  tier: MixedReviewTier
}

export type MixedShortfallReason =
  | 'no_candidates'
  | 'not_enough_candidates'
  | 'entity_cap'
  | 'chapter_diversity'
  | 'adjacent_chapter'

export const MIXED_SHORTFALL_TEXT: Record<MixedShortfallReason, string> = {
  no_candidates: '没有可用候选题',
  not_enough_candidates: '候选题不足，不重复凑题',
  entity_cap: `同一实体最多 ${MIXED_REVIEW_MAX_PER_ENTITY} 题`,
  chapter_diversity: '候选覆盖的章节不足',
  adjacent_chapter: '相邻两题必须来自不同章节',
}

export interface MixedShortfall {
  requested: number
  selected: number
  missing: number
  reasons: MixedShortfallReason[]
  message: string
}

export type MixedReviewWarning = 'insufficient_chapters' | 'missing_application'

export interface MixedPlan {
  /** 本次编排选中的书；没有候选时为 null。 */
  bookId: string | null
  questions: MixedReviewPick[]
  requested: number
  /** 单本书内去重后的候选数。 */
  available: number
  /** 不足题量时的降级说明；满足题量时为 null。 */
  shortfall: MixedShortfall | null
  /** 候选里没有 application / counterexample，明示不造假。 */
  missingApplication: boolean
  /** 实际覆盖的章节，按出题顺序去重。 */
  chapters: string[]
  warnings: MixedReviewWarning[]
}

const isApplicationForm = (form: QuestionForm): boolean =>
  form === 'application' || form === 'counterexample'

const assertNow = (now: number) => {
  if (!Number.isFinite(now) || now <= 0) throw new Error('时间必须是正数毫秒时间戳')
}

/** 只用日期数字决定优先级，保证不依赖系统时钟。 */
function tierOf(candidate: MixedReviewCandidate, now: number): MixedReviewTier {
  if (candidate.weak === true) return 'weak'
  if (candidate.dueAt !== undefined && candidate.dueAt <= now) return 'due'
  if (candidate.lastWrong !== undefined && candidate.lastWrong !== false) return 'recent_wrong'
  return 'untested'
}

function wrongRecency(candidate: MixedReviewCandidate): number {
  return typeof candidate.lastWrong === 'number' && Number.isFinite(candidate.lastWrong)
    ? candidate.lastWrong
    : 0
}

/** FNV-1a 32 位，仅用于把字符串 seed 折成数字。 */
function foldSeed(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function seedToInt(seed: number | string | undefined): number {
  if (typeof seed === 'number' && Number.isFinite(seed)) return seed >>> 0
  if (typeof seed === 'string') return foldSeed(seed)
  return 0
}

/** mulberry32：小而稳定的 PRNG，仅做同 seed 可复现的洗牌。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function validateCandidates(candidates: readonly MixedReviewCandidate[]): void {
  for (const candidate of candidates) {
    for (const [key, value] of [
      ['questionId', candidate.questionId],
      ['entityId', candidate.entityId],
      ['chapterId', candidate.chapterId],
      ['bookId', candidate.bookId],
      ['stemHash', candidate.stemHash],
    ] as const) {
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`候选题 ${candidate.questionId || '(未知)'} 缺少 ${key}`)
      }
    }
    if (!QUESTION_FORMS.includes(candidate.form)) {
      throw new Error(`候选题 ${candidate.questionId} 的问法未知：${candidate.form}`)
    }
  }
}

function chooseBook(
  candidates: readonly MixedReviewCandidate[],
  requestedBookId: string | undefined,
): string | null {
  if (requestedBookId !== undefined) return requestedBookId
  const counts = new Map<string, number>()
  for (const candidate of candidates) {
    counts.set(candidate.bookId, (counts.get(candidate.bookId) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = -1
  for (const [bookId, count] of counts) {
    if (count > bestCount || (count === bestCount && best !== null && bookId < best)) {
      best = bookId
      bestCount = count
    }
  }
  return best
}

interface Ranked {
  candidate: MixedReviewCandidate
  tier: MixedReviewTier
  recency: number
  tie: number
}

function rank(
  candidates: readonly MixedReviewCandidate[],
  now: number,
  seed: number | string | undefined,
): Ranked[] {
  const random = seed === undefined ? null : mulberry32(seedToInt(seed))
  return candidates
    .map((candidate, index) => ({
      candidate,
      tier: tierOf(candidate, now),
      recency: wrongRecency(candidate),
      tie: random ? random() : index,
    }))
    .sort((a, b) => {
      const tierOrder: MixedReviewTier[] = ['weak', 'due', 'recent_wrong', 'untested']
      const byTier = tierOrder.indexOf(a.tier) - tierOrder.indexOf(b.tier)
      if (byTier !== 0) return byTier
      if (a.tier === 'recent_wrong' && a.recency !== b.recency) return b.recency - a.recency
      return a.tie - b.tie
    })
}

/**
 * 相邻不同章的可行性：任何章节的题量不得超过 ceil(n / 2)。
 * 超出时从最大章节尾部（优先级最低）删题，且不删掉唯一的应用/反例题。
 */
function trimForAdjacency(picks: readonly MixedReviewPick[]): {
  kept: MixedReviewPick[]
  trimmed: boolean
} {
  let kept = picks.slice()
  let trimmed = false
  while (kept.length > 1) {
    const counts = new Map<string, number>()
    for (const pick of kept) {
      counts.set(pick.chapterId, (counts.get(pick.chapterId) ?? 0) + 1)
    }
    let maxChapter = ''
    let maxCount = 0
    for (const [chapterId, count] of counts) {
      if (count > maxCount) {
        maxChapter = chapterId
        maxCount = count
      }
    }
    if (maxCount <= Math.ceil(kept.length / 2)) break

    const applicationIndexes = kept
      .map((pick, index) => (isApplicationForm(pick.form) ? index : -1))
      .filter((index) => index >= 0)
    let removalIndex = -1
    for (let index = kept.length - 1; index >= 0; index -= 1) {
      if (kept[index].chapterId !== maxChapter) continue
      if (applicationIndexes.length === 1 && applicationIndexes[0] === index) continue
      removalIndex = index
      break
    }
    if (removalIndex < 0) break
    kept = kept.filter((_, index) => index !== removalIndex)
    trimmed = true
  }
  return { kept, trimmed }
}

/** 按章节轮转重排：每轮取剩余最多且不等于上一章的章节，章节内部保持优先级。 */
function interleaveByChapter(picks: readonly MixedReviewPick[]): MixedReviewPick[] {
  const groups = new Map<string, MixedReviewPick[]>()
  for (const pick of picks) {
    const group = groups.get(pick.chapterId)
    if (group) group.push(pick)
    else groups.set(pick.chapterId, [pick])
  }
  const entries = [...groups.entries()]
  const remaining = entries.map(([, group]) => group.length)
  const ordered: MixedReviewPick[] = []
  let lastChapter = ''
  while (ordered.length < picks.length) {
    let best = -1
    for (let index = 0; index < entries.length; index += 1) {
      if (remaining[index] === 0) continue
      if (entries[index][0] === lastChapter) continue
      if (best < 0 || remaining[index] > remaining[best]) best = index
    }
    if (best < 0) best = remaining.findIndex((count) => count > 0)
    const [chapterId, group] = entries[best]
    const next = group.shift()
    if (!next) break
    ordered.push(next)
    remaining[best] -= 1
    lastChapter = chapterId
  }
  return ordered
}

function toPick(ranked: Ranked): MixedReviewPick {
  return {
    questionId: ranked.candidate.questionId,
    entityId: ranked.candidate.entityId,
    chapterId: ranked.candidate.chapterId,
    bookId: ranked.candidate.bookId,
    form: ranked.candidate.form,
    stemHash: ranked.candidate.stemHash,
    tier: ranked.tier,
  }
}

function shortfallMessage(
  reasons: readonly MixedShortfallReason[],
  available: number,
  requested: number,
  chapters: number,
  desiredChapters: number,
): string {
  const details = reasons.map((reason) => {
    if (reason === 'not_enough_candidates') {
      return `候选只有 ${available} 道，少于 ${requested} 道`
    }
    if (reason === 'chapter_diversity') {
      return `候选只覆盖 ${chapters} 个章节，不足 ${desiredChapters} 章`
    }
    return MIXED_SHORTFALL_TEXT[reason]
  })
  return details.join('；')
}

/**
 * 编排一次混合回顾。
 *
 * 同一输入（含 seed）永远返回同一结果；没有 seed 时按输入顺序稳定取题。
 */
export function planMixedReview(
  candidates: readonly MixedReviewCandidate[],
  options: MixedReviewOptions,
): MixedPlan {
  const now = options.now
  assertNow(now)
  const requested = options.count ?? MIXED_REVIEW_DEFAULT_COUNT
  if (!Number.isInteger(requested) || requested < 1 || requested > MIXED_REVIEW_MAX_COUNT) {
    throw new Error(`题量必须是 1..${MIXED_REVIEW_MAX_COUNT} 的整数`)
  }
  validateCandidates(candidates)

  const bookId = chooseBook(candidates, options.bookId)
  const bookCandidates = bookId === null ? [] : candidates.filter((c) => c.bookId === bookId)

  // 同一题干只留优先级最高的一条，避免混合回顾里出现重复题干。
  const seenIds = new Set<string>()
  const seenStems = new Set<string>()
  const ranked = rank(bookCandidates, now, options.seed).filter((entry) => {
    if (seenIds.has(entry.candidate.questionId)) return false
    if (seenStems.has(entry.candidate.stemHash)) return false
    seenIds.add(entry.candidate.questionId)
    seenStems.add(entry.candidate.stemHash)
    return true
  })

  const picks: MixedReviewPick[] = []
  const pickedIds = new Set<string>()
  const entityCounts = new Map<string, number>()
  const chapterCounts = new Map<string, number>()
  const chapterLimit = Math.ceil(requested / 2)

  const canAdd = (entry: Ranked): boolean => {
    const candidate = entry.candidate
    if (pickedIds.has(candidate.questionId)) return false
    if ((entityCounts.get(candidate.entityId) ?? 0) >= MIXED_REVIEW_MAX_PER_ENTITY) return false
    if ((chapterCounts.get(candidate.chapterId) ?? 0) >= chapterLimit) return false
    return true
  }

  const add = (entry: Ranked): void => {
    picks.push(toPick(entry))
    pickedIds.add(entry.candidate.questionId)
    entityCounts.set(
      entry.candidate.entityId,
      (entityCounts.get(entry.candidate.entityId) ?? 0) + 1,
    )
    chapterCounts.set(
      entry.candidate.chapterId,
      (chapterCounts.get(entry.candidate.chapterId) ?? 0) + 1,
    )
  }

  // 先保应用/反例题：候选里有就必须进 1 道。
  const application = ranked.find((entry) => isApplicationForm(entry.candidate.form))
  if (application) add(application)

  const desiredChapters = Math.min(MIXED_REVIEW_MIN_CHAPTERS, requested)

  /**
   * 按优先级取题，但为尚未覆盖的章节预留名额。
   * `reserve` 为 false 时只做兜底补位（章节覆盖已不可达时仍尽量给够题量）。
   */
  const tryAdd = (entry: Ranked, reserve: boolean): boolean => {
    if (!canAdd(entry)) return false
    if (reserve) {
      const remainingAfter = requested - picks.length - 1
      const covered = chapterCounts.size
      const wouldCover = (chapterCounts.get(entry.candidate.chapterId) ?? 0) === 0 ? 1 : 0
      const needAfter = Math.max(0, desiredChapters - (covered + wouldCover))
      if (needAfter > remainingAfter) return false
    }
    add(entry)
    return true
  }

  for (const entry of ranked) {
    if (picks.length >= requested) break
    tryAdd(entry, true)
  }

  // 章节覆盖不可达时的降级：按优先级补满题量，由 warnings 明示章节不足。
  for (const entry of ranked) {
    if (picks.length >= requested) break
    tryAdd(entry, false)
  }

  const { kept, trimmed } = trimForAdjacency(picks)
  const questions = interleaveByChapter(kept)
  const chapters = [...new Set(questions.map((question) => question.chapterId))]
  const missingApplication = !questions.some((question) => isApplicationForm(question.form))
  const missing = requested - questions.length

  const entityLeft = new Map<string, number>()
  const chapterLeft = new Map<string, number>()
  for (const question of questions) {
    entityLeft.set(question.entityId, (entityLeft.get(question.entityId) ?? 0) + 1)
    chapterLeft.set(question.chapterId, (chapterLeft.get(question.chapterId) ?? 0) + 1)
  }
  const selectedIds = new Set(questions.map((question) => question.questionId))
  let entityBlocked = false
  let adjacentBlocked = trimmed
  for (const entry of ranked) {
    if (selectedIds.has(entry.candidate.questionId)) continue
    if ((entityLeft.get(entry.candidate.entityId) ?? 0) >= MIXED_REVIEW_MAX_PER_ENTITY) {
      entityBlocked = true
    } else if (
      (chapterLeft.get(entry.candidate.chapterId) ?? 0) >= Math.ceil(questions.length / 2)
    ) {
      adjacentBlocked = true
    }
  }

  const reasons: MixedShortfallReason[] = []
  if (missing > 0) {
    if (ranked.length === 0) reasons.push('no_candidates')
    else if (ranked.length < requested) reasons.push('not_enough_candidates')
    if (chapters.length < desiredChapters) reasons.push('chapter_diversity')
    if (entityBlocked) reasons.push('entity_cap')
    if (adjacentBlocked) reasons.push('adjacent_chapter')
    if (reasons.length === 0) reasons.push('not_enough_candidates')
  }

  const warnings: MixedReviewWarning[] = []
  if (chapters.length < desiredChapters) warnings.push('insufficient_chapters')
  if (missingApplication) warnings.push('missing_application')

  const shortfall: MixedShortfall | null =
    missing > 0
      ? {
          requested,
          selected: questions.length,
          missing,
          reasons,
          message: shortfallMessage(
            reasons,
            ranked.length,
            requested,
            chapters.length,
            desiredChapters,
          ),
        }
      : null

  return {
    bookId,
    questions,
    requested,
    available: ranked.length,
    shortfall,
    missingApplication,
    chapters,
    warnings,
  }
}
