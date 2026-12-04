/**
 * 领域页综合的纯校验与渲染。
 *
 * 只接受带证据的论断：模型输出先过 validateClaims，再交给 renderTopicPage。
 * 证据缺失过多时由 degradeToEvidenceList 生成不编造来源的清单页。
 * 本文件不发起模型请求，也不拼提示词。
 */

export interface EvidenceItem {
  id?: string
  /** 原文摘录或概念卡定义。 */
  text?: string
  definition?: string
  points?: string[]
  bookId?: string
  chapterIndex?: number | string
  entityId?: string
  /** 调用方已判定该条证据缺失；优先级高于文本内容。 */
  missing?: boolean
}

/** 证据 id 形状：entityId|bookId|chapterIndex。 */
export const evidenceId = (
  entityId: string,
  bookId: string,
  chapterIndex: number | string,
): string => `${entityId.trim()}|${bookId.trim()}|${String(chapterIndex).trim()}`

export type EvidenceIndex =
  | ReadonlyMap<string, EvidenceItem | string>
  | Record<string, EvidenceItem | string>
  | EvidenceItem[]

export interface SynthesisClaim {
  text: string
  /** 只能指向证据包内的 id；空数组视为无证据。 */
  evidence?: string[]
  section?: string
  heading?: string
}

export type ClaimDropReason =
  'empty_text' | 'missing_evidence' | 'unknown_evidence' | 'number_without_source'

export interface ValidatedClaim extends SynthesisClaim {
  text: string
  evidence: string[]
}

export interface DroppedClaim extends SynthesisClaim {
  droppedReason: ClaimDropReason
  /** 便于报告定位，例如具体哪些数字找不到来源。 */
  detail?: string
}

export interface ClaimValidationResult {
  accepted: ValidatedClaim[]
  dropped: DroppedClaim[]
  total: number
  acceptedCount: number
  droppedCount: number
  /** 丢弃数 / 总数；0 条输入时为 0。 */
  dropRate: number
  /** 被接受论断中带至少一条证据的比例，恒为 1（无输入时为 1）。 */
  citationRate: number
  droppedReasonCounts: Record<ClaimDropReason, number>
}

const compareIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const uniqueSorted = (values: string[]): string[] => {
  const seen = new Set<string>()
  for (const value of values) seen.add(value)
  return [...seen].sort(compareIds)
}

const normalizeEvidenceText = (item: EvidenceItem | undefined): string => {
  if (!item) return ''
  return [item.text, item.definition, ...(item.points ?? [])]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
    .join('\n')
}

const resolveEvidenceId = (item: EvidenceItem): string => {
  const explicit = item.id?.trim()
  if (explicit) return explicit
  if (item.entityId && item.bookId !== undefined && item.chapterIndex !== undefined) {
    return evidenceId(item.entityId, item.bookId, item.chapterIndex)
  }
  return ''
}

const normalizeEvidenceIndex = (index: EvidenceIndex): Map<string, EvidenceItem> => {
  const result = new Map<string, EvidenceItem>()
  const add = (key: string, value: EvidenceItem | string): void => {
    const id = key.trim()
    if (!id || result.has(id)) return
    result.set(
      id,
      typeof value === 'string' ? { id, text: value } : { ...value, id: value.id?.trim() || id },
    )
  }

  if (index instanceof Map) {
    for (const [key, value] of index.entries()) add(key, value)
    return result
  }
  if (Array.isArray(index)) {
    for (const item of index) {
      const id = resolveEvidenceId(item)
      if (id) add(id, item)
    }
    return result
  }
  const record = index as Record<string, EvidenceItem | string>
  for (const key of Object.keys(record)) {
    add(key, record[key])
  }
  return result
}

const normalizeNumericText = (value: string): string =>
  value
    .normalize('NFKC')
    .replace(/[\s\u3000]+/g, '')
    .replace(/％/g, '%')

const extractNumbers = (text: string): string[] => {
  const normalized = normalizeNumericText(text)
  return uniqueSorted(normalized.match(/\d+(?:[.,]\d+)*(?:%)?/g) ?? [])
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const numberIsSourced = (token: string, sourceText: string): boolean => {
  const haystack = normalizeNumericText(sourceText)
  if (!haystack) return false
  const pattern = new RegExp(`(?<![0-9.,])${escapeRegExp(token)}(?![0-9.,])`, 'u')
  return pattern.test(haystack)
}

/**
 * 校验模型输出的论断。
 * 规则：至少一条存在的证据；任一证据 id 不存在即整条丢弃；
 * 论断里的阿拉伯数字/百分号必须在被引证据原文中找到。
 */
export function validateClaims(
  claims: SynthesisClaim[],
  evidenceIndex: EvidenceIndex,
): ClaimValidationResult {
  const index = normalizeEvidenceIndex(evidenceIndex)
  const accepted: ValidatedClaim[] = []
  const dropped: DroppedClaim[] = []
  const droppedReasonCounts: Record<ClaimDropReason, number> = {
    empty_text: 0,
    missing_evidence: 0,
    unknown_evidence: 0,
    number_without_source: 0,
  }

  const drop = (claim: SynthesisClaim, droppedReason: ClaimDropReason, detail?: string): void => {
    dropped.push({
      ...claim,
      ...(detail ? { detail } : {}),
      droppedReason,
    })
    droppedReasonCounts[droppedReason] += 1
  }

  for (const claim of claims) {
    const text = (claim.text ?? '').trim()
    if (!text) {
      drop(claim, 'empty_text')
      continue
    }
    const evidence = uniqueSorted((claim.evidence ?? []).map((id) => id.trim()).filter(Boolean))
    if (evidence.length === 0) {
      drop(claim, 'missing_evidence')
      continue
    }
    const unknown = evidence.filter((id) => !index.has(id))
    if (unknown.length > 0) {
      drop(claim, 'unknown_evidence', `证据不存在：${unknown.join('、')}`)
      continue
    }

    const sourceText = evidence.map((id) => normalizeEvidenceText(index.get(id))).join('\n')
    const unsourced = extractNumbers(text).filter((token) => !numberIsSourced(token, sourceText))
    if (unsourced.length > 0) {
      drop(claim, 'number_without_source', `数字无来源：${unsourced.join('、')}`)
      continue
    }

    accepted.push({ ...claim, text, evidence })
  }

  const total = claims.length
  return {
    accepted,
    dropped,
    total,
    acceptedCount: accepted.length,
    droppedCount: dropped.length,
    dropRate: total === 0 ? 0 : dropped.length / total,
    citationRate:
      accepted.length === 0
        ? 1
        : accepted.filter((claim) => claim.evidence.length > 0).length / accepted.length,
    droppedReasonCounts,
  }
}

/** 超过该比例的缺失即触发清单页降级。 */
export const EVIDENCE_MISSING_THRESHOLD = 0.3
export const SYNTHESIS_DEGRADED_MARKER = 'synthesis_degraded'

export interface TopicIdentity {
  slug: string
  title: string
  entityIds?: string[]
}

export interface EvidenceListPage {
  slug: string
  title: string
  markdown: string
  degraded: boolean
  /** 缺失条数 / 去重后的证据条数；无证据时为 1。 */
  missingRatio: number
  presentCount: number
  missingCount: number
  totalCount: number
  degradedMarker: string | null
}

const isMissingEvidence = (item: EvidenceItem): boolean =>
  item.missing === true || normalizeEvidenceText(item).trim() === ''

const collectEvidence = (evidence: EvidenceItem[]): EvidenceItem[] => {
  const byId = new Map<string, EvidenceItem>()
  for (const item of evidence) {
    const id = resolveEvidenceId(item)
    if (!id) continue
    const existing = byId.get(id)
    if (!existing || (isMissingEvidence(existing) && !isMissingEvidence(item))) {
      byId.set(id, { ...item, id })
    }
  }
  return [...byId.values()].sort((left, right) => compareIds(left.id ?? '', right.id ?? ''))
}

const evidenceBook = (item: EvidenceItem): string =>
  item.bookId?.trim() || item.id?.split('|')[1]?.trim() || '未标注'

const evidenceChapter = (item: EvidenceItem): string =>
  item.chapterIndex !== undefined ? String(item.chapterIndex) : item.id?.split('|')[2]?.trim() || ''

const evidenceBody = (item: EvidenceItem): string => {
  const parts: string[] = []
  if (item.text?.trim()) parts.push(item.text.trim())
  if (item.definition?.trim()) parts.push(`定义：${item.definition.trim()}`)
  for (const point of item.points ?? []) {
    if (point.trim()) parts.push(`要点：${point.trim()}`)
  }
  return parts.join('；')
}

/**
 * 证据缺失 > 30% 时生成降级清单页，并在页首写入 synthesis_degraded。
 * 只复述存在的证据；缺失条目不补写、不推测。
 */
export function degradeToEvidenceList(
  topic: TopicIdentity,
  evidence: EvidenceItem[],
): EvidenceListPage {
  const items = collectEvidence(evidence)
  const present = items.filter((item) => !isMissingEvidence(item))
  const missing = items.filter(isMissingEvidence)
  const missingRatio = items.length === 0 ? 1 : missing.length / items.length
  const degraded = missingRatio > EVIDENCE_MISSING_THRESHOLD

  const lines: string[] = []
  if (degraded) {
    lines.push(
      '---',
      `topic: ${JSON.stringify(topic.slug)}`,
      `${SYNTHESIS_DEGRADED_MARKER}: true`,
      `evidence_missing_ratio: ${missingRatio.toFixed(3)}`,
      '---',
      '',
    )
  }
  lines.push(`# ${topic.title || topic.slug}`, '')
  if (degraded) {
    lines.push(
      `> 证据缺失 ${(missingRatio * 100).toFixed(1)}%（超过 30%），本页降级为证据清单，不提供跨书综合。`,
      '',
    )
  }
  lines.push('## 证据清单', '')

  if (present.length === 0) {
    lines.push('（无可用证据，仅保留主题概览。）', '')
  } else {
    const groups = new Map<string, EvidenceItem[]>()
    for (const item of present) {
      const book = evidenceBook(item)
      const group = groups.get(book)
      if (group) group.push(item)
      else groups.set(book, [item])
    }
    for (const book of [...groups.keys()].sort(compareIds)) {
      lines.push(`### ${book}`, '')
      const group = (groups.get(book) ?? []).sort((left, right) => {
        const leftChapter = evidenceChapter(left)
        const rightChapter = evidenceChapter(right)
        return (
          compareIds(leftChapter.padStart(8, '0'), rightChapter.padStart(8, '0')) ||
          compareIds(left.id ?? '', right.id ?? '')
        )
      })
      for (const item of group) {
        const chapter = evidenceChapter(item)
        const suffix = chapter ? `（第 ${chapter} 章）` : ''
        lines.push(`- \`${item.id}\`${suffix}：${evidenceBody(item)}`)
      }
      lines.push('')
    }
  }

  return {
    slug: topic.slug,
    title: topic.title,
    markdown: `${lines.join('\n').replace(/\n+$/, '')}\n`,
    degraded,
    missingRatio,
    presentCount: present.length,
    missingCount: missing.length,
    totalCount: items.length,
    degradedMarker: degraded ? SYNTHESIS_DEGRADED_MARKER : null,
  }
}

/** 与 TECHNICAL §8.3 一致的固定节顺序。 */
export const TOPIC_SECTIONS = [
  '一句话结论',
  '共识',
  '分歧与边界',
  '机制与因果',
  '例子与应用',
  '开放问题',
  '证据与出处',
] as const

export type TopicSection = (typeof TOPIC_SECTIONS)[number]

const SECTION_ALIASES: Record<string, TopicSection> = {
  一句话结论: '一句话结论',
  结论: '一句话结论',
  共识: '共识',
  分歧与边界: '分歧与边界',
  分歧: '分歧与边界',
  边界: '分歧与边界',
  机制与因果: '机制与因果',
  机制: '机制与因果',
  因果: '机制与因果',
  例子与应用: '例子与应用',
  例子: '例子与应用',
  应用: '例子与应用',
  开放问题: '开放问题',
  待解问题: '开放问题',
  证据与出处: '证据与出处',
  证据: '证据与出处',
  出处: '证据与出处',
}

const normalizeSection = (raw: string | undefined): TopicSection => {
  if (!raw) return '共识'
  const key = raw
    .normalize('NFKC')
    .replace(/^#+\s*/, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[:：]$/, '')
  return SECTION_ALIASES[key] ?? '共识'
}

const EMPTY_SECTION_TEXT: Record<TopicSection, string> = {
  一句话结论: '证据不足，暂不给出跨书结论。',
  共识: '本书内成立、跨书证据不足。',
  分歧与边界: '暂无跨书分歧记录。',
  机制与因果: '暂无跨书机制证据。',
  例子与应用: '暂无应用证据。',
  开放问题: '暂无未解问题。',
  证据与出处: '（本页暂无引用证据）',
}

export interface TopicPageClaim {
  text: string
  evidence?: string[]
  section?: string
  heading?: string
}

export const citationOf = (evidence: string[]): string => `（证据：${evidence.join('；')}）`

/**
 * 按 §8.3 的固定节渲染主题页。
 * 无证据的论断不进入正文，保证页面引用率 100%。
 */
export function renderTopicPage(topic: TopicIdentity, claims: TopicPageClaim[]): string {
  const grouped = new Map<TopicSection, ValidatedClaim[]>()
  for (const section of TOPIC_SECTIONS) grouped.set(section, [])

  const valid: ValidatedClaim[] = []
  for (const claim of claims) {
    const text = (claim.text ?? '').trim()
    const evidence = uniqueSorted((claim.evidence ?? []).map((id) => id.trim()).filter(Boolean))
    if (!text || evidence.length === 0) continue
    const section = normalizeSection(claim.section ?? claim.heading)
    const entry: ValidatedClaim = { text, evidence, section }
    valid.push(entry)
    grouped.get(section)?.push(entry)
  }

  const lines: string[] = [`# ${topic.title || topic.slug}`, '']
  for (const section of TOPIC_SECTIONS) {
    lines.push(`## ${section}`, '')
    const sectionClaims = grouped.get(section) ?? []
    if (section === '证据与出处') {
      const evidenceIds = uniqueSorted(valid.flatMap((claim) => claim.evidence))
      if (evidenceIds.length === 0) {
        lines.push(EMPTY_SECTION_TEXT[section], '')
        continue
      }
      const byBook = new Map<string, string[]>()
      for (const id of evidenceIds) {
        const book = id.split('|')[1]?.trim() || '未标注'
        const group = byBook.get(book)
        if (group) group.push(id)
        else byBook.set(book, [id])
      }
      for (const book of [...byBook.keys()].sort(compareIds)) {
        lines.push(`### ${book}`)
        for (const id of (byBook.get(book) ?? []).sort(compareIds)) {
          lines.push(`- \`${id}\``)
        }
      }
      lines.push('')
      continue
    }

    if (sectionClaims.length === 0) {
      lines.push(EMPTY_SECTION_TEXT[section], '')
      continue
    }
    if (section === '一句话结论') {
      for (const claim of sectionClaims) {
        lines.push(`${claim.text}${citationOf(claim.evidence)}`)
      }
      lines.push('')
      continue
    }
    for (const claim of sectionClaims) {
      lines.push(`- ${claim.text}${citationOf(claim.evidence)}`)
    }
    lines.push('')
  }

  return `${lines.join('\n').replace(/\n+$/, '')}\n`
}
