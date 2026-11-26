/**
 * 引用编号与校验。
 *
 * 检索片段进入上下文时编号为 [S1]…[Sn]；模型被要求在句末标注编号。
 * 校验只接受「编号存在 + 引文与片段有足够词面重叠」的引用，
 * 宁可标未溯源，也不放过无依据的引用。
 */

export interface CitationSeed {
  id: string
  text: string
  cfi?: string
  path?: string
  bookId?: string
  chapterId?: string
  chapterIndex?: number
  title?: string
}

export interface CitationPassage extends CitationSeed {
  /** 上下文里的编号，如 S1。 */
  label: string
}

export interface CitationRef {
  label: string
  passageId: string
  cfi?: string
  path?: string
  bookId?: string
  chapterId?: string
  chapterIndex?: number
}

export type CitationSourceStatus = 'resolved' | 'partial' | 'missing'
/** 只表示词面/规则检查未发现矛盾，不代表语义已核验。 */
export type CitationSupportStatus = 'checked-consistent' | 'unsupported' | 'uncertain'

export interface UnsupportedClaim {
  sentence: string
  labels: string[]
  score: number
  reason: 'overlap' | 'negation' | 'number'
}

export interface CitationReport {
  citations: CitationRef[]
  /** 回答里出现、但片段里不存在的编号。 */
  invalidLabels: string[]
  /** 编号存在，但句子与片段重叠不足或存在极性/数字矛盾。 */
  unsupported: UnsupportedClaim[]
  /** 有实质内容却没有编号的句子。 */
  uncited: string[]
  /** 来源是否可解析：与陈述是否被支持分开表达。 */
  sourceStatus: CitationSourceStatus
  support: CitationSupportStatus
  verdict: 'ok' | 'partial' | 'unsupported'
}

export const CITATION_OVERLAP_THRESHOLD = 0.22

/** 少于这个可见字数的句子不当作事实性陈述（如「好的」「结论如下」）。 */
const MIN_CLAIM_CHARS = 6

const LABEL_PATTERN = /\[S(\d+)\]/g
const CFI_PATTERN = /epubcfi\([^)\s]*\)/gi
const SENTENCE_PATTERN = /[^。！？!?\n]+[。！？!?]?/g

/** cfi 里带 `!`、`:` 和括号，切句前先换成占位符，免得定位符被切成两半。 */
const CFI_SLOT = /\uE000\d+\uE001/g
const cfiSlot = (index: number): string => `\uE000${index}\uE001`

const clean = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\[s\d+\]/g, '')
    .replace(CFI_PATTERN, '')
    .replace(CFI_SLOT, '')
    .replace(/cfi\s*[:：]/gi, '')
    .replace(/[\s，,。．.？?！!、：:；;（）()「」“”"'’`*#>|_-]+/g, '')

const visibleLength = (text: string): number => clean(text).length

const bigrams = (text: string): Set<string> => {
  const chars = [...clean(text)]
  const grams = new Set<string>()
  if (chars.length === 1) grams.add(chars[0])
  for (let index = 0; index < chars.length - 1; index += 1) {
    grams.add(`${chars[index]}${chars[index + 1]}`)
  }
  return grams
}

/**
 * 片段对句子的覆盖率：交集 / 较短集合。
 *
 * 用较短集合作分母，短句里若包含片段的关键表述就能得到高分；
 * 无关句子只共享常见字时分数仍然很低。
 */
export function overlapScore(sentence: string, passage: string): number {
  const left = bigrams(sentence)
  const right = bigrams(passage)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const gram of left) if (right.has(gram)) shared += 1
  return shared / Math.min(left.size, right.size)
}

const NEGATION_PATTERN = /不能|不会|不是|没有|没能|无法|并非|未曾|不存在|不支持|不可|不应|不必|不再/

const NUMBER_PATTERN = /\d+(?:\.\d+)?%?/g

const withoutLocators = (text: string): string =>
  text.replace(CFI_PATTERN, '').replace(/\[s\d+\]/gi, '')

const isNegated = (text: string): boolean => NEGATION_PATTERN.test(withoutLocators(text))

const numbersOf = (text: string): string[] => [
  ...new Set(withoutLocators(text).match(NUMBER_PATTERN) ?? []),
]

/** 用片段内与句子重叠最高的一句做极性/数字比较，避免整段多句互相稀释。 */
const supportingText = (sentence: string, passage: string): string => {
  const parts = passage.match(SENTENCE_PATTERN) ?? [passage]
  let best = passage
  let bestScore = -1
  for (const part of parts) {
    const score = overlapScore(sentence, part)
    if (score > bestScore) {
      bestScore = score
      best = part
    }
  }
  return best
}

/**
 * 词面重叠高但意思相反的轻量拦截。
 * 中文数字与条件/因果等更复杂语义本批不处理，仍归入“未核验”。
 */
const contradictionOf = (sentence: string, passage: string): 'negation' | 'number' | null => {
  const supportText = supportingText(sentence, passage)
  if (isNegated(sentence) !== isNegated(supportText)) return 'negation'
  const claimNumbers = numbersOf(sentence)
  if (claimNumbers.length > 0) {
    const passageNumbers = new Set(numbersOf(supportText))
    if (claimNumbers.some((value) => !passageNumbers.has(value))) return 'number'
  }
  return null
}

export function numberPassages(seeds: readonly CitationSeed[]): CitationPassage[] {
  const seen = new Set<string>()
  const passages: CitationPassage[] = []
  for (const seed of seeds) {
    if (!seed.text.trim() || seen.has(seed.id)) continue
    seen.add(seed.id)
    passages.push({ ...seed, label: `S${passages.length + 1}` })
  }
  return passages
}

const labelsIn = (sentence: string): string[] => {
  const labels: string[] = []
  for (const match of sentence.matchAll(LABEL_PATTERN)) {
    const label = `S${match[1]}`
    if (!labels.includes(label)) labels.push(label)
  }
  return labels
}

const cfisIn = (sentence: string): string[] => {
  const cfis: string[] = []
  for (const match of sentence.matchAll(CFI_PATTERN)) {
    if (!cfis.includes(match[0])) cfis.push(match[0])
  }
  return cfis
}

/**
 * 标注常写在句末标点之后（`"…。" [S1]` 或单独一行的 cfi），
 * 会被切出来变成只有编号/定位符的碎片；并回上一句，否则引用等于没写。
 */
const sentencesOf = (answer: string): string[] => {
  const cfis = [...answer.matchAll(CFI_PATTERN)].map((match) => match[0])
  let masked = answer
  for (let index = 0; index < cfis.length; index += 1) {
    masked = masked.replace(cfis[index], cfiSlot(index))
  }

  const sentences: string[] = []
  for (const raw of masked.match(SENTENCE_PATTERN) ?? []) {
    const sentence = raw.trim()
    if (!sentence) continue
    const carriesSource = labelsIn(sentence).length > 0 || sentence.search(CFI_SLOT) >= 0
    if (carriesSource && visibleLength(sentence) === 0) {
      let target = sentences.length - 1
      while (target >= 0 && visibleLength(sentences[target]) === 0) target -= 1
      if (target >= 0) {
        sentences[target] += sentence
        continue
      }
    }
    sentences.push(sentence)
  }

  return sentences.map((sentence) =>
    sentence.replace(CFI_SLOT, (slot) => cfis[Number(slot.replace(/[\uE000\uE001]/g, ''))] ?? slot),
  )
}

/**
 * 校验回答里的引用。
 *
 * 引用可以写编号（[S1]），也可以直接写片段自带的 cfi；
 * 两者都要求正文与片段有足够词面重叠，写错定位符同样算无依据。
 *
 * - 编号不存在 → `invalidLabels`
 * - 有编号/定位符但重叠低于阈值，或 cfi 不对应任何片段 → `unsupported`
 * - 实质句子没有任何编号或 cfi → `uncited`
 * - 任一 invalid / unsupported → verdict='unsupported'；仅有 uncited → 'partial'
 */
export function verifyCitations(
  answer: string,
  passages: readonly CitationPassage[],
  threshold = CITATION_OVERLAP_THRESHOLD,
): CitationReport {
  const byLabel = new Map(passages.map((passage) => [passage.label, passage]))
  const citations: CitationRef[] = []
  const invalidLabels: string[] = []
  const unsupported: UnsupportedClaim[] = []
  const uncited: string[] = []
  const seenCitations = new Set<string>()

  for (const sentence of sentencesOf(answer)) {
    if (visibleLength(sentence) < MIN_CLAIM_CHARS) continue
    const labels = labelsIn(sentence)
    const cfis = cfisIn(sentence)
    if (labels.length === 0 && cfis.length === 0) {
      uncited.push(sentence)
      continue
    }

    let best = 0
    let hasKnownSource = false
    const candidates: CitationPassage[] = []
    for (const label of labels) {
      const passage = byLabel.get(label)
      if (!passage) {
        if (!invalidLabels.includes(label)) invalidLabels.push(label)
        continue
      }
      hasKnownSource = true
      candidates.push(passage)
    }
    for (const cfi of cfis) {
      const passage = passages.find((item) => item.cfi === cfi)
      if (!passage || candidates.includes(passage)) continue
      hasKnownSource = true
      candidates.push(passage)
    }

    let bestPassage: CitationPassage | undefined
    const accepted: CitationPassage[] = []
    for (const passage of candidates) {
      const score = overlapScore(sentence, passage.text)
      if (!bestPassage || score > best) {
        best = score
        bestPassage = passage
      }
      if (score < threshold) continue
      if (contradictionOf(sentence, passage.text)) continue
      accepted.push(passage)
    }

    const labelsOrCfis = labels.length > 0 ? labels : cfis
    if (!hasKnownSource || best < threshold) {
      unsupported.push({ sentence, labels: labelsOrCfis, score: best, reason: 'overlap' })
      continue
    }
    if (accepted.length === 0) {
      unsupported.push({
        sentence,
        labels: labelsOrCfis,
        score: best,
        reason: bestPassage
          ? (contradictionOf(sentence, bestPassage.text) ?? 'overlap')
          : 'overlap',
      })
      continue
    }
    for (const passage of accepted) {
      if (seenCitations.has(passage.id)) continue
      seenCitations.add(passage.id)
      citations.push({
        label: passage.label,
        passageId: passage.id,
        ...(passage.cfi ? { cfi: passage.cfi } : {}),
        ...(passage.path ? { path: passage.path } : {}),
        ...(passage.bookId ? { bookId: passage.bookId } : {}),
        ...(passage.chapterId ? { chapterId: passage.chapterId } : {}),
        ...(typeof passage.chapterIndex === 'number' ? { chapterIndex: passage.chapterIndex } : {}),
      })
    }
  }

  const verdict: CitationReport['verdict'] =
    invalidLabels.length > 0 || unsupported.length > 0
      ? 'unsupported'
      : uncited.length > 0
        ? 'partial'
        : 'ok'
  const sourceStatus: CitationSourceStatus =
    invalidLabels.length === 0 ? 'resolved' : citations.length > 0 ? 'partial' : 'missing'
  const support: CitationSupportStatus =
    unsupported.length > 0 ? 'unsupported' : uncited.length > 0 ? 'uncertain' : 'checked-consistent'

  return { citations, invalidLabels, unsupported, uncited, sourceStatus, support, verdict }
}
