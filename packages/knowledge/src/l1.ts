/**
 * L1：重要性优先的模型侧骨架抽取（技术方案 §5.2）。
 *
 * 纯函数层：章节窗口、span 编号、提示词、输出解析与证据映射。不发起网络、不写库。
 * 与现状的两点差别：①一次调用拿「论点 + 关键点」，不再按段抽概念；
 * ②关系证据只回 span 编号，由管线映射回 CFI 并回读原文，模型没有抄错原句的机会。
 */
import { parseJsonText, type CompileChapter, type ConceptCandidate } from './pipeline.ts'
import { parseHeadings } from './record.ts'
import type { RecordKeyPointKind } from './record.ts'

export const KEYPOINT_PROMPT_VERSION = 'kp1'
export const SPAN_RELATION_PROMPT_VERSION = 'sr1'
export const KEYPOINT_MIN = 3
export const KEYPOINT_MAX = 8
export const THESIS_MAX_CHARS = 80
export const KEYPOINT_TEXT_MAX_CHARS = 80
export const KEYPOINT_LEAD_MAX_CHARS = 400
export const L1_SPAN_MAX_CHARS = 120
export const L1_RELATION_MIN_CORE = 5
export const L1_RELATION_CHAR_BUDGET = 1800
export const L1_RELATION_MAX_WINDOWS = 4
export const L1_RELATION_WINDOW_CHARS = 600

export const KEY_POINT_KINDS: readonly RecordKeyPointKind[] = [
  '论点',
  '机制',
  '对比',
  '步骤',
  '反例',
] as const

/** 书籍栏目而不是知识小节：不进关键点窗口，也不计入关键点覆盖率分母。 */
export const L1_BOILERPLATE_SECTIONS = new Set([
  '小结',
  '本章小结',
  '总结',
  '前言',
  '结语',
  '延伸阅读',
  '参考',
  '相关',
  '另见',
  '术语表',
  '练习',
  '思考题',
  '参考文献',
  '参考书目',
  '目录',
  '索引',
  '名词索引',
  '导语',
  '结论',
  '下一章',
  '上一章',
  '导航',
  'sources',
  'related',
  'references',
  'key takeaways',
  'takeaways',
  'summary',
  'conclusion',
  '外部参考',
  '调研笔记',
  '工程实践',
  '机制拆解',
  '面试追问',
  '面试追问链',
  '一页速览',
])

// ---------------------------------------------------------------------------
// 思考预算：与 prompt_version 一起记入记录（§5.2）
// ---------------------------------------------------------------------------

export const REASONING_BUDGETS = ['off', 'short', 'default'] as const
export type ReasoningBudget = (typeof REASONING_BUDGETS)[number]

export interface StageBudgets {
  keyPoints: ReasoningBudget
  relations: ReasoningBudget
  verify: ReasoningBudget
}

/**
 * 默认档＝现状：关键点跟随 provider 默认思考；关系与复核沿用应用侧已强制关思考
 * （任务 #40 的 600s 超时方差修复）。改默认值必须由 A/B 数据定（§12 D-9）。
 */
export const DEFAULT_STAGE_BUDGETS: StageBudgets = {
  keyPoints: 'default',
  relations: 'off',
  verify: 'off',
}

export const AB_BUDGET_VARIANTS: StageBudgets[] = REASONING_BUDGETS.map((budget) => ({
  keyPoints: budget,
  relations: budget,
  verify: budget,
}))

/**
 * 预算进 prompt_version：改档位即换缓存键，旧记录按「版本落后」重编，
 * 不会把两种思考档的产物混在同一版本下比较。
 */
export function promptVersionFor(base: string, budgets: StageBudgets): string {
  return `${base}+kp:${budgets.keyPoints},rel:${budgets.relations},ver:${budgets.verify}`
}

// ---------------------------------------------------------------------------
// 章节窗口与 span 编号
// ---------------------------------------------------------------------------

export interface L1Span {
  /** 提示词里的引用编号（k1… 或 r1…），全局唯一。 */
  id: string
  /** 相对章节正文的字符偏移，左闭右开。 */
  start: number
  end: number
  text: string
}

export interface L1Window {
  /** 实质小节序号，1 起。 */
  index: number
  title: string
  /** 小节正文（不含标题行）区间。 */
  start: number
  end: number
  lead: string
  leadStart: number
  /** 首段句级 span；关键点只能引用这些编号。 */
  spans: L1Span[]
}

const headingEndOffset = (text: string, offset: number): number => {
  const newline = text.indexOf('\n', offset)
  return newline === -1 ? text.length : newline + 1
}

const isBoilerplate = (title: string): boolean =>
  L1_BOILERPLATE_SECTIONS.has(title.trim().toLowerCase()) ||
  L1_BOILERPLATE_SECTIONS.has(title.trim())

const skipWhitespace = (text: string, from: number, to: number): number => {
  let cursor = from
  while (cursor < to && /\s/.test(text[cursor] as string)) cursor += 1
  return cursor
}

/** 取首段：跳空行与围栏代码块，遇到空行结束；超长时退到最后一个句末标点。 */
function leadParagraph(
  text: string,
  start: number,
  end: number,
  limit: number,
): {
  leadStart: number
  lead: string
} {
  let cursor = skipWhitespace(text, start, end)
  if (cursor >= end) return { leadStart: cursor, lead: '' }
  // 段首若是围栏代码，整段跳过（代码不是关键点素材）。
  if (text.startsWith('```', cursor) || text.startsWith('~~~', cursor)) {
    const fence = text.slice(cursor, cursor + 3)
    const close = text.indexOf(fence, cursor + 3)
    if (close !== -1) {
      cursor = skipWhitespace(text, close + fence.length, end)
    }
  }
  if (cursor >= end) return { leadStart: cursor, lead: '' }
  const rest = text.slice(cursor, end)
  const blank = rest.search(/\n\s*\n/)
  let paragraph = blank === -1 ? rest : rest.slice(0, blank)
  if (paragraph.length > limit) {
    const cut = paragraph.slice(0, limit)
    const boundary = Math.max(
      cut.lastIndexOf('。'),
      cut.lastIndexOf('！'),
      cut.lastIndexOf('？'),
      cut.lastIndexOf('.'),
    )
    paragraph = boundary >= limit * 0.5 ? cut.slice(0, boundary + 1) : cut
  }
  const leading = paragraph.length - paragraph.trimStart().length
  return { leadStart: cursor + leading, lead: paragraph.trim() }
}

/** 按句切分；超长句先按逗号再按硬截断，保证每个 span ≤ maxChars。 */
function spanTexts(text: string, start: number, end: number, maxChars: number): L1Span[] {
  const spans: L1Span[] = []
  const raw = text.slice(start, end)
  const sentence = /[^。！？!?；;]+[。！？!?；;]?/g
  let match: RegExpExecArray | null
  while ((match = sentence.exec(raw)) !== null) {
    let cursor = start + match.index
    let piece = match[0]
    while (piece.length > maxChars) {
      const cut = piece.slice(0, maxChars)
      const comma = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf(','), cut.lastIndexOf('、'))
      const size = comma > maxChars * 0.4 ? comma + 1 : maxChars
      spans.push({ id: '', start: cursor, end: cursor + size, text: piece.slice(0, size) })
      cursor += size
      piece = piece.slice(size)
    }
    if (piece.length > 0) {
      spans.push({ id: '', start: cursor, end: cursor + piece.length, text: piece })
    }
  }
  return spans
    .map((span) => {
      const leading = span.text.length - span.text.trimStart().length
      const trimmed = span.text.trim()
      return {
        ...span,
        start: span.start + leading,
        end: span.start + leading + trimmed.length,
        text: trimmed,
      }
    })
    .filter((span) => span.text.length > 0)
}

/**
 * 关键点阶段窗口：每个实质 H2 的首段，按句编号为 k1…。
 * 章首导语（首个 H2 之前）单独成窗口，标题记「章首」。
 */
export function chapterWindows(
  chapter: CompileChapter,
  options: { leadChars?: number; prefix?: string } = {},
): L1Window[] {
  const text = chapter.text
  const limit = options.leadChars ?? KEYPOINT_LEAD_MAX_CHARS
  const prefix = options.prefix ?? 'k'
  const headings = parseHeadings(text)
  const h1 = headings.find((heading) => heading.level === 1)
  const h2 = headings.filter((heading) => heading.level === 2)
  const introStart = h1 ? headingEndOffset(text, h1.offset) : 0
  const candidates: Array<{ title: string; start: number; end: number }> = []
  const introEnd = h2[0]?.offset ?? text.length
  if (introEnd > introStart && text.slice(introStart, introEnd).trim().length >= 40) {
    candidates.push({ title: '章首', start: introStart, end: introEnd })
  }
  for (const heading of h2) {
    if (isBoilerplate(heading.title)) continue
    candidates.push({
      title: heading.title,
      start: headingEndOffset(text, heading.offset),
      end: heading.end,
    })
  }
  const windows: L1Window[] = []
  let counter = 0
  for (const candidate of candidates) {
    const { leadStart, lead } = leadParagraph(text, candidate.start, candidate.end, limit)
    if (lead.length === 0) continue
    const spans = spanTexts(text, leadStart, leadStart + lead.length, L1_SPAN_MAX_CHARS).map(
      (span) => {
        counter += 1
        return { ...span, id: `${prefix}${counter}` }
      },
    )
    if (spans.length === 0) continue
    windows.push({
      index: windows.length + 1,
      title: candidate.title,
      start: candidate.start,
      end: candidate.end,
      lead,
      leadStart,
      spans,
    })
  }
  return windows
}

/** span 起点落在哪个锚点区间内就取哪个 cfi；没有位置信息时返回 null（不猜）。 */
export function spanCfiOf(chapter: CompileChapter, start: number): string | null {
  const spans = chapter.anchorSpans
  if (!spans?.length) return null
  const hit = spans.find((span) => span.start <= start && start < span.end)
  return hit?.cfi ?? null
}

// ---------------------------------------------------------------------------
// 关键点优先抽取（1 次/章）
// ---------------------------------------------------------------------------

export interface L1KeyPoint {
  id: string
  text: string
  kind: RecordKeyPointKind
  spanId: string
  section: string
  start: number
  cfi?: string
  origin: 'body'
}

export interface L1KeyPointProblem {
  code:
    | 'thesis_missing'
    | 'thesis_too_long'
    | 'thesis_vague'
    | 'key_point_no_locator'
    | 'key_point_too_long'
    | 'key_point_duplicate'
    | 'kind_fallback'
    | 'key_points_insufficient'
  detail?: string
}

export interface L1KeyPointResult {
  thesis: string | null
  /** 论点出处：thesisSpan 映射到的锚点；没给或映射失败时缺省。 */
  thesisCfi?: string
  keyPoints: L1KeyPoint[]
  /** 被关键点覆盖到的实质小节数。 */
  coveredSections: number
  missingSections: string[]
  problems: L1KeyPointProblem[]
}

const THESIS_VAGUE = /^(本章|这一章|本节|本书|该书)(主要|将|会|介绍|讲述|讨论|围绕|聚焦)/

const kindOf = (value: unknown): RecordKeyPointKind | null => {
  const text = typeof value === 'string' ? value.trim() : ''
  return (KEY_POINT_KINDS as readonly string[]).includes(text) ? (text as RecordKeyPointKind) : null
}

const conceptLine = (concepts: readonly ConceptCandidate[]): string => {
  if (concepts.length === 0) return '（无）'
  return concepts
    .slice(0, 40)
    .map(
      (concept) =>
        `- ${concept.name}${concept.aliases.length > 0 ? `（${concept.aliases.join('、')}）` : ''}`,
    )
    .join('\n')
}

export function buildKeyPointPrompt(
  chapter: CompileChapter,
  concepts: readonly ConceptCandidate[],
  windows: readonly L1Window[],
  outputLanguage?: { name: string },
): { system: string; user: string } {
  const outline = windows
    .map(
      (window) =>
        `## ${window.title}\n${window.spans.map((span) => `${span.id}: ${span.text}`).join('\n')}`,
    )
    .join('\n\n')
  return {
    system: [
      '你是书籍知识编译助手。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      `JSON 形状：{"thesis":"全章论点","thesisSpan":"k1","keyPoints":[{"text":"关键点","kind":"论点|机制|对比|步骤|反例","span":"k1","section":"小节标题"}]}`,
      `thesis 用一句话说清本章最核心的结论（≤${THESIS_MAX_CHARS} 字），不得以「本章介绍」「本节讨论」开头，不得空泛。`,
      'thesisSpan 选支撑该论点的那一句编号；没有单独支撑句时省略该字段。',
      `keyPoints ${KEYPOINT_MIN}–${KEYPOINT_MAX} 条，按重要性排序；每条 ≤${KEYPOINT_TEXT_MAX_CHARS} 字，是可直接学习的判断或机制，不是小节复述。`,
      '每个列出的实质小节至少给出一条关键点；「章首」窗口只在有明确总起判断时取用。',
      'span 必须逐字复制大纲里某一行的编号，不得编造、不得用范围；该句必须支撑这条关键点。',
      'section 填写该 span 所在小节标题；kind 只能取给定五类之一：论点（主张/结论）、机制（如何运作）、对比（差异/取舍）、步骤（可执行顺序）、反例（失败模式）。',
      '只依据给定文字，不补充书外知识；重复意思只保留一条。',
      `keyPoints 文本用${outputLanguage?.name ?? '中文'}书写。`,
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      '本章概念（名称（别名））：',
      conceptLine(concepts),
      '实质小节与首段（span 编号: 句子）：',
      outline || '（无）',
    ].join('\n'),
  }
}

/**
 * 解析关键点输出。定位失败的关键点直接丢弃并留 problem；
 * 通过的按原文位置排序后编号，保证 `kp:{chapterId}:{n}` 与正文顺序一致。
 */
export function parseKeyPointOutput(
  raw: unknown,
  chapter: CompileChapter,
  windows: readonly L1Window[],
): L1KeyPointResult {
  const problems: L1KeyPointProblem[] = []
  const parsed = typeof raw === 'string' ? parseJsonText(raw) : raw
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const rawThesis = typeof record.thesis === 'string' ? record.thesis.trim() : ''
  let thesis: string | null = null
  if (rawThesis.length === 0) {
    problems.push({ code: 'thesis_missing' })
  } else if (rawThesis.length > THESIS_MAX_CHARS) {
    problems.push({ code: 'thesis_too_long', detail: `${rawThesis.length}` })
  } else if (THESIS_VAGUE.test(rawThesis)) {
    problems.push({ code: 'thesis_vague', detail: rawThesis })
  } else {
    thesis = rawThesis
  }

  const spanIndex = new Map<string, { window: L1Window; span: L1Span }>()
  for (const window of windows) {
    for (const span of window.spans) spanIndex.set(span.id, { window, span })
  }
  const thesisSpanId = typeof record.thesisSpan === 'string' ? record.thesisSpan.trim() : ''
  const thesisSpan = spanIndex.get(thesisSpanId)?.span
  const thesisCfi = thesisSpan ? (spanCfiOf(chapter, thesisSpan.start) ?? undefined) : undefined
  const windowByTitle = new Map(windows.map((window) => [window.title, window]))

  const items = Array.isArray(record.keyPoints) ? record.keyPoints : []
  const seen = new Set<string>()
  const kept: Array<Omit<L1KeyPoint, 'id'>> = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (text.length === 0) {
      problems.push({ code: 'key_point_no_locator', detail: 'empty_text' })
      continue
    }
    if (text.length > KEYPOINT_TEXT_MAX_CHARS) {
      problems.push({ code: 'key_point_too_long', detail: text.slice(0, 24) })
      continue
    }
    const spanId = typeof entry.span === 'string' ? entry.span.trim() : ''
    const locator = spanIndex.get(spanId)
    const sectionTitle = typeof entry.section === 'string' ? entry.section.trim() : ''
    const sectionWindow = locator?.window ?? windowByTitle.get(sectionTitle)
    if (!locator && !sectionWindow) {
      problems.push({ code: 'key_point_no_locator', detail: text.slice(0, 24) })
      continue
    }
    const key = text.replace(/\s+/g, '')
    if (seen.has(key)) {
      problems.push({ code: 'key_point_duplicate', detail: text.slice(0, 24) })
      continue
    }
    seen.add(key)
    let kind = kindOf(entry.kind)
    if (!kind) {
      kind = '论点'
      problems.push({
        code: 'kind_fallback',
        detail: typeof entry.kind === 'string' ? entry.kind : '',
      })
    }
    const start = locator?.span.start ?? sectionWindow!.leadStart
    const cfi = spanCfiOf(chapter, start) ?? undefined
    kept.push({
      text,
      kind,
      spanId: locator?.span.id ?? '',
      section: sectionWindow!.title,
      start,
      ...(cfi ? { cfi } : {}),
      origin: 'body',
    })
  }
  kept.sort((left, right) => left.start - right.start)
  const keyPoints: L1KeyPoint[] = kept.map((item, index) => ({
    ...item,
    id: `kp:${chapter.id}:${index + 1}`,
  }))
  if (keyPoints.length < KEYPOINT_MIN) {
    problems.push({ code: 'key_points_insufficient', detail: `${keyPoints.length}` })
  }

  const covered = new Set(keyPoints.map((item) => item.section))
  const missingSections = windows
    .map((window) => window.title)
    .filter((title) => !covered.has(title))
  return {
    thesis,
    ...(thesisCfi ? { thesisCfi } : {}),
    keyPoints,
    coveredSections: covered.size,
    missingSections,
    problems,
  }
}

// ---------------------------------------------------------------------------
// 关键点定向补关系（span 证据）
// ---------------------------------------------------------------------------

export interface L1RelationWindow {
  title: string
  /** 本节取用的正文区间（含关键点首段，长度受预算约束）。 */
  start: number
  end: number
  spans: L1Span[]
}

/**
 * 关系阶段输入：只取关键点所在小节的原文，句编号 r1…。
 * 章节长度只影响选了哪几段，不增加调用次数（§5.2）。
 */
export function relationWindows(
  chapter: CompileChapter,
  keyPoints: readonly Pick<L1KeyPoint, 'section'>[],
  options: { charBudget?: number; maxWindows?: number; windowChars?: number } = {},
): L1RelationWindow[] {
  const charBudget = options.charBudget ?? L1_RELATION_CHAR_BUDGET
  const maxWindows = options.maxWindows ?? L1_RELATION_MAX_WINDOWS
  const windowChars = options.windowChars ?? L1_RELATION_WINDOW_CHARS
  const sections = new Set(keyPoints.map((item) => item.section))
  const selected = chapterWindows(chapter).filter((window) => sections.has(window.title))
  const windows: L1RelationWindow[] = []
  let counter = 0
  let used = 0
  for (const window of selected.slice(0, maxWindows)) {
    const room = Math.min(windowChars, charBudget - used)
    if (room <= 0) break
    const end = Math.min(window.end, window.start + room)
    const spans = spanTexts(chapter.text, window.start, end, L1_SPAN_MAX_CHARS).map((span) => {
      counter += 1
      return { ...span, id: `r${counter}` }
    })
    if (spans.length === 0) continue
    used += end - window.start
    windows.push({ title: window.title, start: window.start, end, spans })
  }
  return windows
}

export interface L1SpanRelation {
  srcLocalId: string
  dstLocalId: string
  type: string
  spanId: string
  /** span 原文，供复核阶段直接使用；模型从未抄写它。 */
  evidence: string
  provenanceCfis: string[]
  weight: number
  confidence: number
}

export interface L1SpanRelationDrop {
  reason:
    | 'span_missing'
    | 'endpoint_unknown'
    | 'self_loop'
    | 'duplicate'
    | 'span_no_anchor'
    | 'verify_rejected'
  detail?: string
}

export interface L1SpanRelationResult {
  relations: L1SpanRelation[]
  dropped: L1SpanRelationDrop[]
}

export function buildSpanRelationPrompt(
  chapter: CompileChapter,
  concepts: readonly ConceptCandidate[],
  windows: readonly L1RelationWindow[],
  outputLanguage?: { name: string },
): { system: string; user: string } {
  const prefix = `ch${chapter.index}:`
  const exposed = concepts.map((concept) => {
    const scoped = concept.localId.startsWith(prefix)
      ? concept.localId.slice(prefix.length)
      : concept.localId
    return { localId: scoped.replace(/^s\d+:/i, ''), concept }
  })
  const list = exposed
    .map(({ concept, localId }) => `- ${localId} | ${concept.name} | ${concept.aliases.join('、')}`)
    .join('\n')
  const numbered = windows
    .map(
      (window) =>
        `## ${window.title}\n${window.spans.map((span) => `${span.id}: ${span.text}`).join('\n')}`,
    )
    .join('\n\n')
  return {
    system: [
      '你是书籍知识编译助手。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      'JSON 形状：{"relations":[{"srcLocalId":"c1","dstLocalId":"c2","type":"关系类型","span":"r1","weight":1,"confidence":0.9}]}',
      '概念清单每行格式为：localId | 名称 | 别名（别名可能为空）。',
      '端点必须逐字复制第一列的 localId，不得改写、不得用名称代替 ID，也不得连接清单外的概念；不要自环。',
      'span 必须逐字复制正文里某一行的编号（如 r3）。该句必须同时提到关系两端的名称或别名，并能读出这个类型——不要选只把两个概念并列提起的句子。',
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
      '只有正文出现对应表述时才输出该类型（前置「需要先/前提/基础」、包含「由…组成/包括/分为/属于」、因果「导致/因此/使得/引起」、对比「相比/不同/而是」、应用「用…解决/用于/通过…实现」、协作「配合/衔接/联动」、风险「失败/陷阱/反例」、扩展「扩展/延伸/补充」）。',
      '「前置」「包含」最易写反：src 必须是先修或上位概念，读不通就不输出。',
      '全书章节安排不是概念关系：「某章介绍 X」「目录包含 X」不得作为证据；章节先后不构成前置关系。',
      '不要用「应用」充当兜底类型；无法归入以上关系类型时不要输出。',
      `关系类型（type）用${outputLanguage?.name ?? '中文'}书写；概念名保持原样。`,
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      '同一对概念只保留最贴切的一个类型。',
      '概念（localId | 名称 | 别名）：',
      list || '（无）',
      '关键点小节正文（span 编号: 句子）：',
      numbered || '（无）',
    ].join('\n'),
  }
}

/**
 * 解析 span 关系输出：span 必须在编号表内且能映射到章节锚点，否则丢弃。
 * 原文不回查字符串——span 内容由管线持有，模型只有编号可写错。
 */
export function parseSpanRelationOutput(
  raw: unknown,
  chapter: CompileChapter,
  concepts: readonly ConceptCandidate[],
  windows: readonly L1RelationWindow[],
): L1SpanRelationResult {
  const parsed = typeof raw === 'string' ? parseJsonText(raw) : raw
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const items = Array.isArray(record.relations) ? record.relations : []
  const prefix = `ch${chapter.index}:`
  const known = new Map<string, ConceptCandidate>()
  for (const concept of concepts) {
    const scoped = concept.localId.startsWith(prefix)
      ? concept.localId.slice(prefix.length)
      : concept.localId
    known.set(scoped.replace(/^s\d+:/i, ''), concept)
    known.set(concept.localId, concept)
  }
  const spanIndex = new Map<string, L1Span>()
  for (const window of windows) {
    for (const span of window.spans) spanIndex.set(span.id, span)
  }
  const relations: L1SpanRelation[] = []
  const dropped: L1SpanRelationDrop[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const srcLocalId = typeof entry.srcLocalId === 'string' ? entry.srcLocalId.trim() : ''
    const dstLocalId = typeof entry.dstLocalId === 'string' ? entry.dstLocalId.trim() : ''
    const type = typeof entry.type === 'string' ? entry.type.trim() : ''
    if (!known.has(srcLocalId) || !known.has(dstLocalId)) {
      dropped.push({ reason: 'endpoint_unknown', detail: `${srcLocalId}->${dstLocalId}` })
      continue
    }
    const spanId = typeof entry.span === 'string' ? entry.span.trim() : ''
    const span = spanIndex.get(spanId)
    if (!span) {
      dropped.push({ reason: 'span_missing', detail: `${srcLocalId}->${dstLocalId}` })
      continue
    }
    const cfi = spanCfiOf(chapter, span.start)
    if (!cfi) {
      dropped.push({ reason: 'span_no_anchor', detail: span.id })
      continue
    }
    const src = known.get(srcLocalId)!
    const dst = known.get(dstLocalId)!
    if (src.localId === dst.localId) {
      dropped.push({ reason: 'self_loop', detail: src.localId })
      continue
    }
    const key = `${src.localId}|${dst.localId}|${type}`
    if (seen.has(key)) {
      dropped.push({ reason: 'duplicate', detail: key })
      continue
    }
    seen.add(key)
    const weight =
      typeof entry.weight === 'number' && Number.isFinite(entry.weight)
        ? Math.min(1, Math.max(0, entry.weight))
        : 1
    const confidence =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? Math.min(1, Math.max(0, entry.confidence))
        : 0.5
    relations.push({
      srcLocalId: src.localId,
      dstLocalId: dst.localId,
      type,
      spanId: span.id,
      evidence: span.text,
      provenanceCfis: [cfi],
      weight,
      confidence,
    })
  }
  return { relations, dropped }
}

/** 关系阶段门槛：core 概念 <5 的章不进关系阶段，记录 `relations_optional`，不算失败。 */
export function relationStageDecision(coreCount: number): {
  run: boolean
  missing?: 'relations_optional'
} {
  return coreCount < L1_RELATION_MIN_CORE
    ? { run: false, missing: 'relations_optional' }
    : { run: true }
}

export const VERIFY_PROMPT_VERSION = 'vr1'
/** 复核单条断言的输入上限：关键点 + span 原文 ≤1.5k 字（§5.4）。 */
export const L1_VERIFY_MAX_CHARS = 1500
/** 高置信边抽检率（初值 30%，随人工金标准确率调整）；低置信边全查。 */
export const L1_VERIFY_SAMPLE_RATE = 0.3
export const L1_VERIFY_SAMPLE_CONFIDENCE = 0.9

export interface L1VerifyItem {
  id: string
  srcName: string
  dstName: string
  type: string
  /** 产生该边的关键点文本；无则省略。 */
  keyPoint?: string
  /** span 原文（模型从未抄写它）。 */
  evidence: string
}

export interface L1VerifyVerdict {
  id: string
  ok: boolean
  reason?: string
}

export interface L1VerifyResult {
  verdicts: L1VerifyVerdict[]
  /** 模型漏答的编号；漏答不判死（复核是抽检，不是完整性门槛）。 */
  missing: string[]
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/**
 * 确定性抽检：低置信边全查；高置信边按关系键散列抽 `rate`。
 * 用散列而不是随机数，保证同一输入在不同进程/重跑下抽到同一批边。
 */
export function verifySample(
  relations: readonly L1SpanRelation[],
  rate = L1_VERIFY_SAMPLE_RATE,
): L1SpanRelation[] {
  const threshold = Math.round(Math.min(1, Math.max(0, rate)) * 1000)
  return relations.filter((relation) => {
    if (relation.confidence < L1_VERIFY_SAMPLE_CONFIDENCE) return true
    const key = `${relation.srcLocalId}|${relation.dstLocalId}|${relation.type}|${relation.spanId}`
    return fnv1a(key) % 1000 < threshold
  })
}

export function buildVerifyPrompt(
  chapter: CompileChapter,
  items: readonly L1VerifyItem[],
  outputLanguage?: { name: string },
): { system: string; user: string } {
  const numbered = items
    .map((item) => {
      const lines = [
        ...(item.keyPoint ? [`关键点：${item.keyPoint}`] : []),
        `原文：${item.evidence}`,
        `断言：${item.srcName} --${item.type}--> ${item.dstName}`,
      ]
      const body = lines.join('\n')
      const bounded =
        body.length > L1_VERIFY_MAX_CHARS ? `${body.slice(0, L1_VERIFY_MAX_CHARS - 1)}…` : body
      return `## ${item.id}\n${bounded}`
    })
    .join('\n\n')
  return {
    system: [
      '你是书籍知识编译的复核员。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      'JSON 形状：{"verdicts":[{"id":"v1","ok":true,"reason":""}]}',
      '只依据给出的「关键点」和「原文」判断，不得使用书外知识、不得替原文补充细节。',
      '原文必须同时提到断言两端的名称或别名，并且能读出该类型与方向，才判 ok=true。',
      '原文只是把两个概念并列提起、读不出方向/类型，或与断言矛盾时判 ok=false，reason 用 40 字内说明（用同一语言）。',
      '每条断言都要给结论；宁可判 false 也不要猜测。',
      `reason 用${outputLanguage?.name ?? '中文'}书写。`,
    ].join('\n'),
    user: [
      `章节：${chapter.title}`,
      '待核对的断言（编号 + 关键点/原文/断言）：',
      numbered || '（无）',
    ].join('\n'),
  }
}

export function parseVerifyOutput(raw: unknown, ids: readonly string[]): L1VerifyResult {
  const parsed = typeof raw === 'string' ? parseJsonText(raw) : raw
  const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  const items = Array.isArray(record.verdicts) ? record.verdicts : []
  const wanted = new Set(ids)
  const verdicts: L1VerifyVerdict[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!wanted.has(id) || seen.has(id)) continue
    const rawOk = entry.ok
    const ok =
      typeof rawOk === 'boolean'
        ? rawOk
        : typeof rawOk === 'string'
          ? !/^(false|no|否|不通过|错)$/i.test(rawOk.trim())
          : true
    const reason = typeof entry.reason === 'string' ? entry.reason.trim() : ''
    seen.add(id)
    verdicts.push({ id, ok, ...(reason ? { reason } : {}) })
  }
  return { verdicts, missing: ids.filter((id) => !seen.has(id)) }
}
