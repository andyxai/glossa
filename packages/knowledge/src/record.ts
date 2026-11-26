/**
 * ChapterRecord：章节知识骨架的唯一事实源（技术方案 §4/§5）。
 *
 * L0 只做确定性抽取——标题树、核心定义、Key Takeaways、术语表、章标题实体、Related 成边。
 * 本模块是纯函数：不发起网络、不写库、不带时间戳；同一输入必须得到同一记录与同一 hash。
 * L1（关键点优先 LLM）在后续切片接入，产出的是同一结构，不另立契约。
 */
import { chunkHash } from './chunk.ts'
import type { RelationDraftInput } from './entities.ts'
import { entityId, normalizeEntityName } from './entities.ts'
import {
  plainSectionBlock,
  prefixLocalId,
  relatedEdges,
  relatedEntryLines,
  siblingTitleKey,
  type ChapterSibling,
  type CompileChapter,
} from './pipeline.ts'

export const RECORD_SCHEMA_VERSION = 1
export const RECORD_EXTRACT_VERSION = 'l0.2'
export const RECORD_PROMPT_VERSION = 'l0'
export const RECORD_KEY_POINT_MIN = 3
export const RECORD_KEY_POINT_MAX = 8
export const RECORD_FIRST_DEFINITION_MAX = 12

export type RecordStatus = 'uncompiled' | 'partial' | 'complete' | 'skipped' | 'stale'

export interface RecordStructureNode {
  level: number
  title: string
  /** 相对章节正文的字符偏移；标题行起点。 */
  offset: number
}

export type RecordKeyPointKind = '论点' | '机制' | '对比' | '步骤' | '反例'

export interface RecordKeyPoint {
  /** `kp:{chapterId}:{n}`，章内稳定，重建不重排。 */
  id: string
  text: string
  kind: RecordKeyPointKind
  /** 产出方式：L0 来自作者写的 Key Takeaways，L1 来自模型。 */
  origin: 'authored' | 'body'
  /** 关键点所在小节标题；缺省表示章级。 */
  section?: string
  cfi?: string
}

export type RecordConceptRole = 'core' | 'support' | 'mention'

export interface RecordConceptLink {
  name: string
  role: RecordConceptRole
  weight: number
  /** 该概念在本章的锚点（首现位置）；L0 无锚点时缺省。 */
  firstCfi?: string
  /** 记录到实体 id；L0 就按名称收敛，与编译路径共用 entityId 才不会劈裂图谱。 */
  entityId: string
  /** L0 出处：章标题 / 术语表 / 首现定义 / 跨章共现名 / 正文。 */
  source: 'chapter_title' | 'glossary' | 'first_definition' | 'cooccurrence' | 'key_point' | 'body'
}

export interface RecordRelatedEntry {
  /** 作者在 Related 小节写下的条目原文（含说明）。 */
  raw: string
  name: string
  /** 解析到的端点：本章概念名或同批章节标题。 */
  target?: string
  /** 是否已产出边；外部页条目只记录不成边。 */
  linked: boolean
}

export interface RecordCoverage {
  /** 本章 H2 小节数。 */
  sections: number
  /** 被关键点覆盖到的小节数。 */
  coveredSections: number
  keyPoints: number
  concepts: number
  relations: number
  /** 缺失项，如 `key_points`/`relations`/`thesis`。 */
  missing: string[]
  /** 预筛或降级原因，必须可解释。 */
  reason?: string
}

export interface ChapterRecordDraft {
  id: string
  bookId: string
  chapterId: string
  recordVersion: number
  schemaVersion: number
  status: RecordStatus
  sourceHash: string
  extractVersion: string
  promptVersion: string
  model: string | null
  thesis: string | null
  thesisCfi: string | null
  structure: RecordStructureNode[]
  keyPoints: RecordKeyPoint[]
  concepts: RecordConceptLink[]
  related: RecordRelatedEntry[]
  coverage: RecordCoverage
  contentHash: string
  /** 待写入 relations 表的边；落库前仍要过实体归并与锚点解析。 */
  relations: RelationDraftInput[]
}

export interface BuildRecordInput {
  bookId: string
  chapter: CompileChapter
  /** 同批章节；Related 指向整章主题时靠它成边。 */
  siblings?: readonly ChapterSibling[]
  /** 跨章共现名（书级预计算，见 sharedHeadingNames）；本章命中者入 support 概念。 */
  sharedNames?: readonly string[]
  recordVersion?: number
}

const HEADING = /^(#{1,6})\s+(.+?)\s*$/
const BULLET = /^[-*]\s+(.+)$/
const TRANSCRIPT_NOTE = /^>\s*\[!note\][^\n]*核心定义[^\n]*$/

interface HeadingLine {
  level: number
  title: string
  offset: number
  /** 本标题正文的结束偏移（下一个同级或更高级标题）。 */
  end: number
}

const normaliseText = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '')

/** 标题树；`offset` 是标题行起点，`end` 是本标题作用域的结束偏移。 */
export function parseHeadings(text: string): HeadingLine[] {
  const lines = normaliseText(text).split('\n')
  const offsets: number[] = []
  let offset = 0
  for (const line of lines) {
    offsets.push(offset)
    offset += line.length + 1
  }
  const headings: HeadingLine[] = []
  lines.forEach((line, index) => {
    const match = HEADING.exec(line.trim())
    if (!match) return
    const level = match[1].length
    const title = match[2].replace(/\s+#+\s*$/, '').trim()
    if (!title) return
    headings.push({ level, title, offset: offsets[index], end: text.length })
  })
  for (let i = 0; i < headings.length; i += 1) {
    for (let j = i + 1; j < headings.length; j += 1) {
      if (headings[j].level <= headings[i].level) {
        headings[i].end = headings[j].offset
        break
      }
    }
  }
  return headings
}

const sectionText = (text: string, heading: HeadingLine): string =>
  normaliseText(text).slice(heading.offset, heading.end)

const stripMarkdown = (value: string): string =>
  value
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim()

/**
 * 纯文本导出把「核心定义」压成行内小节名（前一节标题直接粘在它前面），
 * 其后到行尾的一整段就是定义。句中作宾语的「核心定义」不算小节名。
 */
const CORE_DEFINITION_MARK = '核心定义'
const CORE_DEFINITION_IN_SENTENCE = /[的是在把将对从按用和与或即含及讲了说这该其此个]$/
/** 句中的「X 核心定义是…」：紧跟判断词说明它在句内作宾语。 */
const CORE_DEFINITION_AS_OBJECT = /^[是的了]/
const CORE_DEFINITION_MIN = 8
const CORE_DEFINITION_MAX = 400

function extractPlainCoreDefinition(text: string): string | null {
  const body = normaliseText(text)
  let from = 0
  for (;;) {
    const at = body.indexOf(CORE_DEFINITION_MARK, from)
    if (at === -1) return null
    from = at + CORE_DEFINITION_MARK.length
    if (at > 0 && CORE_DEFINITION_IN_SENTENCE.test(body.slice(0, at).slice(-1))) continue
    const rest = body.slice(from).replace(/^\n+/, '')
    if (CORE_DEFINITION_AS_OBJECT.test(rest)) continue
    const stop = rest.indexOf('\n')
    const value = stripMarkdown((stop === -1 ? rest : rest.slice(0, stop)).trim())
    if (value.length < CORE_DEFINITION_MIN || value.length > CORE_DEFINITION_MAX) continue
    return value
  }
}

/** 作者写在章首的「核心定义」提示块；取第一段作为 thesis 候选。 */
export function extractCoreDefinition(text: string): string | null {
  const lines = normaliseText(text).split('\n')
  const start = lines.findIndex((line) => TRANSCRIPT_NOTE.test(line.trim()))
  if (start === -1) return extractPlainCoreDefinition(text)
  const parts: string[] = []
  for (const line of lines.slice(start + 1)) {
    const body = line.replace(/^\s*>\s?/, '').trim()
    if (!line.trim().startsWith('>')) break
    if (!body) {
      if (parts.length > 0) break
      continue
    }
    parts.push(body)
  }
  const joined = stripMarkdown(parts.join(' ')).trim()
  return joined.length > 0 ? joined : null
}

const TAKEAWAY_HEADING = /^(key takeaways|takeaways|要点|关键要点|本章要点)$/i

/** 作者写下的要点小节；这是 L0 唯一的「关键点」来源，不是模型猜的。 */
export function extractAuthoredKeyPoints(text: string): Array<{ text: string; section: string }> {
  const headings = parseHeadings(text)
  const section = headings.find((item) => TAKEAWAY_HEADING.test(item.title.trim()))
  const points: Array<{ text: string; section: string }> = []
  const push = (raw: string, sectionTitle: string): void => {
    const value = stripMarkdown(raw)
    if (value.length < 4) return
    points.push({ text: value, section: sectionTitle })
  }
  if (section) {
    for (const line of sectionText(text, section).split('\n')) {
      const match = BULLET.exec(line.trim())
      if (match) push(match[1], section.title.trim())
    }
  }
  // epub 导出的纯文本没有 `#` 与列表符号，要点是标题后的裸行块。
  if (points.length === 0) {
    const plain = plainSectionBlock(text, TAKEAWAY_HEADING)
    for (const line of plain?.lines ?? []) push(line, plain!.title)
  }
  return points
}

const GLOSSARY_HEADING = /术语(表|速查|清单)/
const GLOSSARY_BARE = /^(术语表|术语速查|术语速查表|术语清单)$/
const GLOSSARY_TERM_TITLE = /^[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9 （）()·\-_/]{0,30}$/
const GLOSSARY_BULLET_SKIP = new Set(['记住', '提示', '注意', '说明', '例', '注', '要点', '口诀'])

/**
 * 术语表小节里的条目，两种写法都收：
 * ① `- **X**：定义`；② 每个词一个子标题，定义取子标题下第一段。
 * 概念只到 mention 级——术语表是索引，不是论点。
 */
export function extractGlossary(text: string): Array<{ term: string; definition: string }> {
  const body = normaliseText(text)
  const headings = parseHeadings(body)
  const glossary = headings.filter((item) => GLOSSARY_HEADING.test(item.title))
  const terms: Array<{ term: string; definition: string }> = []
  const seen = new Set<string>()
  const push = (term: string, definition: string): void => {
    if (!term || seen.has(term)) return
    if (GLOSSARY_BULLET_SKIP.has(term)) return
    seen.add(term)
    terms.push({ term, definition: stripMarkdown(definition).slice(0, 120) })
  }
  for (const section of glossary) {
    for (const line of sectionText(body, section).split('\n')) {
      const match = BULLET.exec(line.trim())
      if (!match) continue
      const bold = /^\*\*([^*]{1,40})\*\*\s*[：:]\s*(.+)$/.exec(match[1].trim())
      const plain = bold ?? /^([^：:\s]{1,30})\s*[：:]\s*(.+)$/.exec(match[1].trim())
      if (!plain) continue
      push(stripMarkdown(plain[1]), plain[2])
    }
    for (const child of headings) {
      if (child.offset <= section.offset || child.offset >= section.end) continue
      const title = child.title.replace(/^\s*\d+\s*[.、)]\s*/, '').trim()
      if (!GLOSSARY_TERM_TITLE.test(title)) continue
      const firstLine = body
        .slice(child.offset, child.end)
        .split('\n')
        .slice(1)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith('#'))
      if (!firstLine) continue
      push(title, firstLine)
    }
  }
  if (terms.length === 0) {
    const plain = plainSectionBlock(body, GLOSSARY_BARE)
    for (const line of plain?.lines ?? []) {
      const bold = /^\*\*([^*]{1,40})\*\*\s*[：:]\s*(.+)$/.exec(line)
      const match = bold ?? /^([^：:\n]{1,30}?)\s*[：:]\s*(.+)$/.exec(line)
      if (match) push(stripMarkdown(match[1]), match[2])
    }
  }
  return terms
}

const SENTENCE_SPLIT = /[。！？；\n]+/
const DEFINITION_VERB = /(是指|指的是|特指|即|是|指)/
const DEFINITION_TERM = /^[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9·\-_ ]{1,19}$/
const DEFINITION_SKIP = new Set([
  '这',
  '这个',
  '那',
  '那个',
  '它',
  '它们',
  '其',
  '此',
  '该',
  '我们',
  '你们',
  '他们',
])

/**
 * 首现定义：「X 是/指/即…」句式，取每个名称第一次出现的句子。
 * 只做保守识别——名称 2–20 字、定义 ≥10 字、跳过代词与标题行，宁可漏也不收垃圾。
 */
export function extractFirstDefinitions(
  text: string,
  exclude?: ReadonlySet<string>,
): Array<{ term: string; definition: string }> {
  const found: Array<{ term: string; definition: string }> = []
  const seen = new Set<string>()
  for (const rawLine of normaliseText(text).split('\n')) {
    const line = rawLine.trim()
    if (!line || /^[#|>*\d]/.test(line)) continue
    for (const rawSentence of line.split(SENTENCE_SPLIT)) {
      const sentence = rawSentence.trim()
      if (sentence.length < 12 || sentence.length > 160) continue
      const match = DEFINITION_VERB.exec(sentence)
      if (!match || match.index === 0) continue
      const term = sentence.slice(0, match.index).trim()
      const definition = sentence.slice(match.index + match[0].length).trim()
      if (!DEFINITION_TERM.test(term) || definition.length < 10) continue
      if (DEFINITION_SKIP.has(term)) continue
      const key = normalizeEntityName(term)
      if (!key || seen.has(key) || exclude?.has(key)) continue
      seen.add(key)
      found.push({ term, definition })
      if (found.length >= RECORD_FIRST_DEFINITION_MAX) return found
    }
  }
  return found
}

export type PrescreenKind = 'study_material' | 'navigation' | 'no_sections'

export interface RecordPrescreen {
  skip: boolean
  kind?: PrescreenKind
  reason?: string
}

/** 与真值集同口径的学习材料词（build-gold.mjs 的 STUDY_MATERIAL），避免两处判定漂移。 */
const STUDY_MATERIAL = /题库|八股|速查|术语表|工具箱|思考题|习题/
const NAVIGATION_TITLE =
  /^(序言?|前言|导言|导读|导览|阅读路径|如何使用|附录|索引|名词索引|参考资料|参考书目|目录|后记|致谢|版权|关于作者)/
const PRESCREEN_MIN_CHARS = 600

/**
 * 章级预筛：只决定「是否进入 L1」，不挡 L0、不挡阅读与原文检索。
 * 判定必须可解释，原因写进 coverage.reason；用户可强制编译该章。
 */
export function prescreenChapter(chapter: Pick<CompileChapter, 'title' | 'text'>): RecordPrescreen {
  const title = chapter.title.trim()
  const material = STUDY_MATERIAL.exec(title)
  if (material) {
    return { skip: true, kind: 'study_material', reason: `study_material:${material[0]}` }
  }
  const navigation = NAVIGATION_TITLE.exec(title)
  if (navigation) {
    return { skip: true, kind: 'navigation', reason: `navigation:${navigation[1]}` }
  }
  const text = normaliseText(chapter.text)
  const hasSubheading = parseHeadings(text).some((item) => item.level >= 2)
  if (!hasSubheading && text.length < PRESCREEN_MIN_CHARS) {
    return {
      skip: true,
      kind: 'no_sections',
      reason: `no_sections:chars=${text.length}`,
    }
  }
  return { skip: false }
}

const COOCCURRENCE_STOP = new Set([
  '小结',
  '总结',
  '本章小结',
  '前言',
  '概述',
  '结语',
  '延伸阅读',
  '参考',
  '相关',
  '另见',
  '核心定义',
  '关键要点',
  '术语表',
  '练习',
  '思考题',
  '目录',
  '索引',
  '导语',
  '引言',
  '简介',
  '背景',
  '案例',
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
  '工程实现要点',
  '机制拆解',
  '面试追问',
  '面试追问链',
  '与其他范式的关系',
  '如何用这一章',
  '一页速览',
])

/** 共现名候选：先剥「一、」「1.」这类编号，再排除通用小节名与学习材料词。 */
const cooccurrenceName = (raw: string): string | null => {
  const name = stripMarkdown(raw)
    .replace(/^#+\s*/, '')
    .replace(/^\s*(?:[一二三四五六七八九十]+[、.．]|\d+[.、)）])\s*/, '')
    .trim()
  if (name.length < 2 || name.length > 24) return null
  if (COOCCURRENCE_STOP.has(name) || COOCCURRENCE_STOP.has(name.toLowerCase())) return null
  if (STUDY_MATERIAL.test(name) || NAVIGATION_TITLE.test(name)) return null
  if (!/[\u4e00-\u9fa5A-Za-z]/.test(name)) return null
  return name
}

/**
 * 跨章共现名：相同专名出现在 ≥2 章的标题树里，说明它可能是真实体。
 * 只产出概念（同名共享实体 id 即形成连通），不凭空造关系类型。
 */
export function sharedHeadingNames(
  chapters: readonly Pick<CompileChapter, 'title' | 'text'>[],
): string[] {
  const keyToChapters = new Map<string, { name: string; chapters: Set<number> }>()
  const add = (raw: string, chapterIndex: number): void => {
    const name = cooccurrenceName(raw)
    if (!name) return
    const key = normalizeEntityName(name)
    if (!key) return
    const entry = keyToChapters.get(key)
    if (entry) entry.chapters.add(chapterIndex)
    else keyToChapters.set(key, { name, chapters: new Set([chapterIndex]) })
  }
  chapters.forEach((chapter, chapterIndex) => {
    add(titleHead(chapter.title), chapterIndex)
    for (const heading of parseHeadings(chapter.text)) {
      if (heading.level === 1) continue
      add(heading.title, chapterIndex)
    }
  })
  return [...keyToChapters.entries()]
    .filter(([, entry]) => entry.chapters.size >= 2)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, entry]) => entry.name)
}

const relatedEntryDisplay = (raw: string): string =>
  raw
    .replace(/^\s*\[\[([^\]]+)\]\]\s*/, '$1')
    .split(/\s*[—–]\s*|\s+-\s+/)[0]
    .trim()

/** 章标题主段（去掉章号与副标题），与 pipeline 的 titleCoreConcept 同一口径。 */
export const titleHead = (title: string): string =>
  title
    .split(/[：:（(]/)[0]
    .replace(/^\s*\d+\s*/, '')
    .trim()

const chapterTitleConcept = (chapter: CompileChapter): RecordConceptLink => {
  const name = titleHead(chapter.title) || chapter.title.trim()
  return {
    name,
    role: 'core',
    weight: 1,
    firstCfi: chapter.anchors?.[0],
    entityId: entityId(name, 'concept'),
    source: 'chapter_title',
  }
}

const contentFingerprint = (draft: Omit<ChapterRecordDraft, 'contentHash'>): string =>
  chunkHash(
    JSON.stringify({
      schema: draft.schemaVersion,
      status: draft.status,
      thesis: draft.thesis,
      structure: draft.structure,
      keyPoints: draft.keyPoints,
      concepts: draft.concepts,
      related: draft.related,
      coverage: draft.coverage,
      relations: draft.relations.map((item) => ({
        src: item.srcLocalId,
        dst: item.dstLocalId,
        type: item.type,
        cfis: item.provenanceCfis,
      })),
    }),
  )

/** 给 L1 覆盖后的记录重算指纹：内容指纹规则只有这一处，避免两套哈希漂移。 */
export function withContentHash(
  draft: Omit<ChapterRecordDraft, 'contentHash'>,
): ChapterRecordDraft {
  return { ...draft, contentHash: contentFingerprint(draft) }
}

/**
 * L0 记录。没有 LLM、没有 Related 也能产出可用骨架：结构 + 作者要点 + 章标题实体。
 * 有 Related 且本章有锚点时，`relatedEdges` 一并成边（origin=authored）。
 */
export function buildL0Record(input: BuildRecordInput): ChapterRecordDraft {
  const { bookId, chapter } = input
  const text = normaliseText(chapter.text)
  const headings = parseHeadings(text)
  const structure: RecordStructureNode[] = headings.map((item) => ({
    level: item.level,
    title: item.title,
    offset: item.offset,
  }))

  const thesis = extractCoreDefinition(text) ?? chapter.summary?.trim() ?? null
  const authored = extractAuthoredKeyPoints(text).slice(0, RECORD_KEY_POINT_MAX)
  const sectionIndex = new Map(headings.map((item) => [item.title, item]))
  const keyPoints: RecordKeyPoint[] = authored.map((point, index) => {
    const section = sectionIndex.get(point.section)
    return {
      id: `kp:${chapter.id}:${index + 1}`,
      text: point.text,
      kind: '论点',
      origin: 'authored',
      ...(section ? { section: point.section } : {}),
    }
  })

  const titleConcept = chapterTitleConcept(chapter)
  const glossary = extractGlossary(text)
  const conceptKeys = new Set([
    normalizeEntityName(titleConcept.name),
    ...glossary.map((item) => normalizeEntityName(item.term)),
  ])
  const definitions = extractFirstDefinitions(text, conceptKeys)
  for (const item of definitions) conceptKeys.add(normalizeEntityName(item.term))
  const shared = (input.sharedNames ?? []).filter((name) => {
    const key = normalizeEntityName(name)
    if (!key || conceptKeys.has(key)) return false
    return text.includes(name)
  })
  for (const name of shared) conceptKeys.add(normalizeEntityName(name))
  const concepts: RecordConceptLink[] = [
    titleConcept,
    ...glossary.map((item) => ({
      name: item.term,
      role: 'mention' as const,
      weight: 0.2,
      entityId: entityId(item.term, 'term'),
      source: 'glossary' as const,
    })),
    ...definitions.map((item) => ({
      name: item.term,
      role: 'support' as const,
      weight: 0.6,
      entityId: entityId(item.term, 'concept'),
      source: 'first_definition' as const,
    })),
    ...shared.map((name) => ({
      name,
      role: 'support' as const,
      weight: 0.4,
      entityId: entityId(name, 'concept'),
      source: 'cooccurrence' as const,
    })),
  ]

  const titleLocalId = prefixLocalId(chapter.index, 'title')
  const titleCandidate = {
    localId: titleLocalId,
    name: titleConcept.name,
    type: 'concept' as const,
    aliases: [] as string[],
    definition: thesis ?? '',
    points: [] as string[],
    sourceCfis: chapter.anchors?.slice(0, 1) ?? [],
    confidence: 1,
  }
  const provenance = chapter.anchors?.slice(0, 1) ?? []
  const relations = relatedEdges(chapter, [titleCandidate], input.siblings, provenance).map(
    (edge) => ({
      ...edge,
      srcLocalId: edge.srcLocalId === titleCandidate.localId ? titleConcept.name : edge.srcLocalId,
      dstLocalId: edge.dstLocalId === titleCandidate.localId ? titleConcept.name : edge.dstLocalId,
    }),
  )

  const endpointOf = (name: string): string | undefined => {
    if (name === titleConcept.name) return titleConcept.name
    const key = siblingTitleKey(name)
    if (!key) return undefined
    const hit = (input.siblings ?? []).find((item) => {
      const title = siblingTitleKey(item.title)
      return title === key || (key.length >= 4 && title.startsWith(key))
    })
    return hit ? prefixLocalId(hit.index, 'title') : undefined
  }
  const related: RecordRelatedEntry[] = relatedEntryLines(text).map((raw) => {
    const name = relatedEntryDisplay(raw)
    const endpoint = endpointOf(name)
    return {
      raw,
      name,
      linked:
        endpoint !== undefined &&
        relations.some((edge) => edge.srcLocalId === endpoint || edge.dstLocalId === endpoint),
      ...(endpoint ? { target: name } : {}),
    }
  })

  const h2 = headings.filter((item) => item.level === 2)
  const coveredSections = new Set(
    keyPoints.map((point) => point.section).filter((name): name is string => Boolean(name)),
  ).size
  const missing: string[] = []
  if (!thesis) missing.push('thesis')
  if (keyPoints.length < RECORD_KEY_POINT_MIN) missing.push('key_points')
  if (relations.length === 0 && related.length > 0) missing.push('relations')
  const prescreen = prescreenChapter(chapter)

  const draft: Omit<ChapterRecordDraft, 'contentHash'> = {
    id: `${chapter.id}@${input.recordVersion ?? 1}`,
    bookId,
    chapterId: chapter.id,
    recordVersion: input.recordVersion ?? 1,
    schemaVersion: RECORD_SCHEMA_VERSION,
    status: prescreen.skip ? 'skipped' : 'partial',
    sourceHash: chunkHash(text),
    extractVersion: RECORD_EXTRACT_VERSION,
    promptVersion: RECORD_PROMPT_VERSION,
    model: null,
    thesis,
    thesisCfi: chapter.anchors?.[0] ?? null,
    structure,
    keyPoints,
    concepts,
    related,
    coverage: {
      sections: h2.length,
      coveredSections,
      keyPoints: keyPoints.length,
      concepts: concepts.length,
      relations: relations.length,
      missing,
      ...(prescreen.reason ? { reason: prescreen.reason } : {}),
    },
    relations,
  }
  return { ...draft, contentHash: contentFingerprint(draft) }
}

export interface BuildBookRecordsInput {
  bookId: string
  chapters: readonly CompileChapter[]
  recordVersion?: number
}

/** 单书 L0 回填：先算跨章共现名，再逐章建记录；纯代码、幂等。 */
export function buildL0Records(input: BuildBookRecordsInput): ChapterRecordDraft[] {
  const shared = sharedHeadingNames(input.chapters)
  const siblings = input.chapters.map((chapter) => ({
    index: chapter.index,
    title: chapter.title,
  }))
  return input.chapters.map((chapter) =>
    buildL0Record({
      bookId: input.bookId,
      chapter,
      siblings,
      sharedNames: shared,
      recordVersion: input.recordVersion,
    }),
  )
}

/** 记录是否过期：正文变了、抽取版本变了或 prompt 变了都要重建。 */
export function recordNeedsRefresh(
  previous: Pick<ChapterRecordDraft, 'sourceHash' | 'extractVersion' | 'promptVersion'>,
  next: Pick<ChapterRecordDraft, 'sourceHash' | 'extractVersion' | 'promptVersion'>,
): boolean {
  return (
    previous.sourceHash !== next.sourceHash ||
    previous.extractVersion !== next.extractVersion ||
    previous.promptVersion !== next.promptVersion
  )
}
