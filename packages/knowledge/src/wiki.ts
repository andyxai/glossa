/** wiki 文件层的纯逻辑：路径、front matter、锚点哈希与版本递增。 */
import { chunkHash } from './chunk.ts'

export type WikiPageKind = 'index' | 'chapter' | 'concept' | 'entity' | 'relation'

export interface WikiMeta {
  title: string
  kind: WikiPageKind
  sourceCfis: string[]
  version: number
  anchorsHash: string
  compiledAt: number
  stale: boolean
}

const MAX_SLUG = 64

export function wikiPath(kind: WikiPageKind, id: string): string {
  const safe =
    id
      .normalize('NFC')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[.\-\s]+/, '')
      .replace(/[.\-\s]+$/, '')
      .slice(0, MAX_SLUG) || 'page'
  if (kind === 'index') return 'index.md'
  if (kind === 'chapter') return `chapters/${safe}.md`
  if (kind === 'concept') return `concepts/${safe}.md`
  if (kind === 'entity') return `entities/${safe}.md`
  return `relations/${safe}.md`
}

export function anchorsHash(cfis: string[]): string {
  const unique = Array.from(new Set(cfis.map((cfi) => cfi.trim()).filter(Boolean)))
  unique.sort()
  return chunkHash(unique.join('\u0000'))
}

const escapeValue = (value: string): string => value.replace(/\r?\n/g, ' ').replace(/"/g, '\\"')

export function buildFrontMatter(meta: WikiMeta): string {
  const lines = [
    '---',
    `title: "${escapeValue(meta.title)}"`,
    `kind: ${meta.kind}`,
    `version: ${meta.version}`,
    `compiled_at: ${meta.compiledAt}`,
    `anchors_hash: "${meta.anchorsHash}"`,
    `stale: ${meta.stale ? 'true' : 'false'}`,
    'source_cfis:',
    ...meta.sourceCfis.map((cfi) => `  - "${escapeValue(cfi)}"`),
    '---',
  ]
  return `${lines.join('\n')}\n`
}

export function assembleWikiPage(meta: WikiMeta, body: string): string {
  return `${buildFrontMatter(meta)}${body.trimStart()}`
}

export function parseFrontMatter(text: string): {
  meta: Partial<
    Pick<WikiMeta, 'title' | 'kind' | 'version' | 'anchorsHash' | 'compiledAt' | 'stale'>
  > & {
    sourceCfis: string[]
  }
  body: string
} {
  if (!text.startsWith('---\n')) return { meta: { sourceCfis: [] }, body: text }
  const end = text.indexOf('\n---\n', 4)
  if (end === -1) return { meta: { sourceCfis: [] }, body: text }
  const head = text.slice(4, end)
  const body = text.slice(end + 5)
  const meta: {
    title?: string
    kind?: WikiPageKind
    version?: number
    anchorsHash?: string
    compiledAt?: number
    stale?: boolean
    sourceCfis: string[]
  } = { sourceCfis: [] }
  let inCfis = false
  for (const raw of head.split('\n')) {
    const line = raw.trimEnd()
    if (line.startsWith('  - ')) {
      if (inCfis) meta.sourceCfis.push(line.slice(4).replace(/^"|"$/g, ''))
      continue
    }
    const match = /^([a-z_]+):\s*(.*)$/.exec(line)
    if (!match) continue
    const [, key, rawValue] = match
    inCfis = key === 'source_cfis' && rawValue === ''
    const value = rawValue.replace(/^"|"$/g, '')
    if (key === 'title') meta.title = value
    else if (key === 'kind') meta.kind = value as WikiPageKind
    else if (key === 'version') meta.version = Number(value)
    else if (key === 'anchors_hash') meta.anchorsHash = value
    else if (key === 'compiled_at' || key === 'updated_at') meta.compiledAt = Number(value)
    else if (key === 'stale') meta.stale = value === 'true'
  }
  return { meta, body }
}

export interface VersionInput {
  previous?: { version: number; content: string; anchorsHash: string }
  content: string
  anchorsHash: string
}

/** 内容或锚点变化才升版本；否则保持版本并视为“已重编但无变化”。 */
export function nextVersion(input: VersionInput): number {
  if (!input.previous) return 1
  if (
    input.previous.content === input.content &&
    input.previous.anchorsHash === input.anchorsHash
  ) {
    return input.previous.version
  }
  return input.previous.version + 1
}

export interface MergeInput {
  generated: string
  userContent?: string
  /** 用户最后编辑时间与上次编译时间；用户更晚时保留用户版本。 */
  userEditedAt?: number
  lastCompiledAt?: number
}

export function mergeUserEdits(input: MergeInput): { content: string; preserved: boolean } {
  if (!input.userContent) return { content: input.generated, preserved: false }
  const userNewer =
    typeof input.userEditedAt === 'number' &&
    typeof input.lastCompiledAt === 'number' &&
    input.userEditedAt > input.lastCompiledAt
  if (userNewer) return { content: input.userContent, preserved: true }
  return { content: input.generated, preserved: false }
}

// ---------------------------------------------------------------------------
// 书页契约（K1-1）：必备节、生成器与缺节补齐
// ---------------------------------------------------------------------------

/** 需要遵守页面结构契约的三种页；entity/relation 页不在本契约内。 */
export type ContractPageKind = 'index' | 'chapter' | 'concept'

/** 章节名与 TECHNICAL §5.2 逐字一致；顺序即页面顺序。 */
export const BOOK_INDEX_SECTIONS = [
  '这本书在讲什么',
  '章节地图',
  '核心概念',
  '概念关系',
  '阅读提示',
  '编译信息',
] as const

export const CHAPTER_SECTIONS = ['摘要', '结构', '关键概念', '概念关系', '原文出处'] as const

export const CONCEPT_SECTIONS = [
  '本书定义',
  '要点',
  '在本书中的位置',
  '关系',
  '跨书对照',
  '掌握度摘要',
  '出处',
] as const

export const PAGE_SECTIONS: Readonly<Record<ContractPageKind, readonly string[]>> = {
  index: BOOK_INDEX_SECTIONS,
  chapter: CHAPTER_SECTIONS,
  concept: CONCEPT_SECTIONS,
}

/** 书首页“核心概念”的固定上限；机器视图仍以 entities.json 为准。 */
export const BOOK_INDEX_CONCEPT_LIMIT = 12

/** 生成页标记：写入正文，供手改保护判断“上次是否由本系统生成”。 */
export const GENERATED_PAGE_MARKER = '<!-- generated-by: glossa -->'

/** 旧版 index.md 的生成标记（wiki_fs::render_index）；继续识别以免误判手改。 */
const LEGACY_GENERATED_MARKERS = ['由 Glossa 编译生成'] as const

const oneLine = (value: string): string =>
  value
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const linkLabel = (value: string): string =>
  oneLine(value).replace(/\[/g, '［').replace(/\]/g, '］')

const normalizeBody = (value: string): string => value.replace(/\r\n?/g, '\n').trim()

const finiteOrder = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

const headingName = (line: string): string | null => {
  const normalized = line.replace(/\r$/, '')
  const match = /^##\s+(.+?)\s*$/.exec(normalized)
  return match ? match[1].trim() : null
}

const pageLines = (content: string): string[] => content.replace(/\r\n?/g, '\n').split('\n')

export function requiredPageSections(kind: ContractPageKind): readonly string[] {
  return PAGE_SECTIONS[kind]
}

/** 返回页面缺失的必备节；只有二级标题 `## 名称` 才算存在。 */
export function missingPageSections(kind: ContractPageKind, content: string): string[] {
  const present = new Set(
    pageLines(content)
      .map(headingName)
      .filter((name): name is string => Boolean(name)),
  )
  return PAGE_SECTIONS[kind].filter((section) => !present.has(section))
}

export function hasFrontMatter(content: string): boolean {
  if (!content.startsWith('---\n') && !content.startsWith('---\r\n')) return false
  return content.indexOf('\n---', 3) !== -1
}

export interface PageContractCheck {
  ok: boolean
  missingSections: string[]
  hasFrontMatter: boolean
}

/** 编译报告用：缺节只记警告，不阻断生成。 */
export function checkPageContract(kind: ContractPageKind, content: string): PageContractCheck {
  const missingSections = missingPageSections(kind, content)
  return {
    ok: missingSections.length === 0,
    missingSections,
    hasFrontMatter: hasFrontMatter(content),
  }
}

/**
 * 补齐缺失的必备节：保留 front matter / 一级标题 / 已有节内容与顺序，
 * 按契约顺序插入空节；未知的二级节追加在必备节之后。
 */
export function ensurePageSections(kind: ContractPageKind, content: string): string {
  const required = PAGE_SECTIONS[kind]
  const lines = pageLines(content)
  const firstHeading = lines.findIndex((line) => headingName(line) !== null)
  const prefixEnd = firstHeading === -1 ? lines.length : firstHeading
  const prefix = lines.slice(0, prefixEnd).join('\n').replace(/\s+$/, '')

  const blocks: Array<{ heading: string; body: string }> = []
  let current: { heading: string; body: string[] } | null = null
  for (let index = prefixEnd; index < lines.length; index += 1) {
    const name = headingName(lines[index])
    if (name !== null) {
      if (current) blocks.push({ heading: current.heading, body: current.body.join('\n') })
      current = { heading: name, body: [] }
    } else if (current) {
      current.body.push(lines[index])
    }
  }
  if (current) blocks.push({ heading: current.heading, body: current.body.join('\n') })

  const known = new Map<string, string>()
  const extra: Array<{ heading: string; body: string }> = []
  for (const block of blocks) {
    if (required.includes(block.heading)) {
      if (!known.has(block.heading)) known.set(block.heading, block.body.trim())
    } else {
      extra.push(block)
    }
  }

  const out: string[] = []
  if (prefix) out.push(prefix, '')
  for (const heading of required) {
    out.push(`## ${heading}`, '', known.get(heading) ?? '')
  }
  for (const block of extra) {
    out.push(`## ${block.heading}`, '', block.body.trim())
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n*$/, '\n')
}

export interface BookIndexChapterInput {
  id: string
  index: number
  title: string
  summary?: string
}

export interface BookIndexConceptInput {
  id: string
  name: string
  importance?: number
  summary?: string
}

export interface BookIndexRelationInput {
  src: string
  dst: string
  srcName?: string
  dstName?: string
  type?: string
  description?: string
}

export interface BookIndexCompileInfo {
  version?: number | string
  compiledAt?: number | string
  depth?: string
  conceptCount?: number
  relationCount?: number
  warnings?: readonly string[]
}

export interface BookIndexPageInput {
  bookTitle: string
  summary?: string
  chapters?: readonly BookIndexChapterInput[]
  concepts?: readonly BookIndexConceptInput[]
  relations?: readonly BookIndexRelationInput[]
  readingTips?: readonly string[]
  compileInfo?: BookIndexCompileInfo | readonly string[]
}

const pushSection = (lines: string[], heading: string, body: readonly string[]): void => {
  lines.push(`## ${heading}`, '')
  if (body.length > 0) lines.push(...body, '')
}

const sortByIndex = <T extends { index: number }>(items: readonly T[]): T[] =>
  items
    .map((item, order) => ({ item, order }))
    .sort(
      (left, right) =>
        finiteOrder(left.item.index) - finiteOrder(right.item.index) || left.order - right.order,
    )
    .map((entry) => entry.item)

const compareConcepts = (left: BookIndexConceptInput, right: BookIndexConceptInput): number => {
  const byImportance = finiteOrder(right.importance) - finiteOrder(left.importance)
  if (byImportance !== 0) return byImportance
  const leftName = oneLine(left.name)
  const rightName = oneLine(right.name)
  if (leftName < rightName) return -1
  if (leftName > rightName) return 1
  return 0
}

const conceptLink = (id: string, name?: string, prefix = ''): string =>
  `[${linkLabel(name || id)}](${prefix}${wikiPath('concept', id)})`

const chapterLink = (id: string, name?: string, prefix = ''): string =>
  `[${linkLabel(name || id)}](${prefix}${wikiPath('chapter', id)})`

const relationLine = (
  relation: {
    src: string
    dst: string
    srcName?: string
    dstName?: string
    type?: string
    description?: string
  },
  prefix: string,
): string => {
  const type = relation.type ? `（${oneLine(relation.type)}）` : ''
  const description = relation.description ? `：${oneLine(relation.description)}` : ''
  return `- ${conceptLink(relation.src, relation.srcName, prefix)} → ${conceptLink(
    relation.dst,
    relation.dstName,
    prefix,
  )}${type}${description}`
}

const sourceEntries = (
  sourceCfis: readonly string[] | undefined,
  sourceLines: readonly string[] | undefined,
): string[] => {
  if (sourceLines && sourceLines.length > 0) {
    return sourceLines
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => (line.startsWith('- ') ? line : `- ${line}`))
  }
  return (sourceCfis ?? [])
    .map((cfi) => cfi.trim())
    .filter(Boolean)
    .map((cfi) => `- ${cfi}`)
}

const compileInfoLines = (info: BookIndexCompileInfo | readonly string[] | undefined): string[] => {
  if (!info) return []
  if (Array.isArray(info)) {
    return (info as readonly string[])
      .map(oneLine)
      .filter(Boolean)
      .map((line) => `- ${line}`)
  }
  const typed = info as BookIndexCompileInfo
  const lines: string[] = []
  if (typed.version !== undefined) lines.push(`- 编译版本：${typed.version}`)
  if (typed.compiledAt !== undefined) lines.push(`- 编译时间：${typed.compiledAt}`)
  if (typed.depth) lines.push(`- 编译深度：${oneLine(typed.depth)}`)
  if (typed.conceptCount !== undefined) lines.push(`- 概念数：${typed.conceptCount}`)
  if (typed.relationCount !== undefined) lines.push(`- 关系数：${typed.relationCount}`)
  for (const warning of typed.warnings ?? []) {
    const text = oneLine(warning)
    if (text) lines.push(`- 警告：${text}`)
  }
  return lines
}

/**
 * 生成书首页正文。所有必备节都会写出标题，空节不省略；
 * 概念按重要度降序、同分按名称升序，最多 `BOOK_INDEX_CONCEPT_LIMIT` 个。
 */
export function renderBookIndexPage(input: BookIndexPageInput): string {
  const bookTitle = oneLine(input.bookTitle) || '未命名书籍'
  const summary = oneLine(input.summary ?? '')
  const lines: string[] = [
    `# ${bookTitle}`,
    `> ${summary || '暂无简介'}`,
    GENERATED_PAGE_MARKER,
    '',
  ]

  pushSection(lines, '这本书在讲什么', summary ? [summary] : [])

  const chapterBody = sortByIndex(input.chapters ?? []).map((chapter) => {
    const suffix = chapter.summary ? `：${oneLine(chapter.summary)}` : ''
    return `- ${chapterLink(chapter.id, chapter.title)}${suffix}`
  })
  pushSection(lines, '章节地图', chapterBody)

  const conceptBody = (input.concepts ?? [])
    .slice()
    .sort(compareConcepts)
    .slice(0, BOOK_INDEX_CONCEPT_LIMIT)
    .map((concept) => {
      const suffix = concept.summary ? `：${oneLine(concept.summary)}` : ''
      return `- ${conceptLink(concept.id, concept.name)}${suffix}`
    })
  pushSection(lines, '核心概念', conceptBody)

  const relationBody = (input.relations ?? []).map((relation) => relationLine(relation, ''))
  pushSection(lines, '概念关系', relationBody)

  const tipBody = (input.readingTips ?? [])
    .map(oneLine)
    .filter(Boolean)
    .map((tip) => `- ${tip}`)
  pushSection(lines, '阅读提示', tipBody)

  pushSection(lines, '编译信息', compileInfoLines(input.compileInfo))
  return lines.join('\n').replace(/\n*$/, '\n')
}

export interface ChapterStructureInput {
  title: string
  summary?: string
}

export interface ChapterKeyConceptInput {
  id: string
  name: string
  summary?: string
}

export interface ChapterRelationInput {
  src: string
  dst: string
  srcName?: string
  dstName?: string
  type?: string
}

export interface ChapterPageInput {
  id: string
  /** 0 起始的章节序号，用于标题“第 N 章”。 */
  index: number
  title: string
  summary?: string
  structure?: string | readonly ChapterStructureInput[]
  concepts?: readonly ChapterKeyConceptInput[]
  relations?: readonly ChapterRelationInput[]
  sourceCfis?: readonly string[]
  /** 已格式化的出处行（可含稳定页码），优先于 sourceCfis。 */
  sourceLines?: readonly string[]
}

export function renderChapterPage(input: ChapterPageInput): string {
  const title = oneLine(input.title) || '未命名章节'
  const heading = /^第.+章/.test(title) ? title : `第 ${finiteOrder(input.index) + 1} 章 ${title}`
  const lines: string[] = [`# ${heading}`, GENERATED_PAGE_MARKER, '']

  pushSection(lines, '摘要', input.summary ? [normalizeBody(input.summary)] : [])

  const structureBody: string[] = []
  if (typeof input.structure === 'string') {
    const text = normalizeBody(input.structure)
    if (text) structureBody.push(text)
  } else {
    for (const entry of input.structure ?? []) {
      const entryTitle = oneLine(entry.title)
      if (!entryTitle) continue
      structureBody.push(`- ${entryTitle}${entry.summary ? `：${oneLine(entry.summary)}` : ''}`)
    }
  }
  pushSection(lines, '结构', structureBody)

  const conceptBody = (input.concepts ?? []).map((concept) => {
    const suffix = concept.summary ? `：${oneLine(concept.summary)}` : ''
    return `- ${conceptLink(concept.id, concept.name, '../')}${suffix}`
  })
  pushSection(lines, '关键概念', conceptBody)

  const relationBody = (input.relations ?? []).map((relation) => relationLine(relation, '../'))
  pushSection(lines, '概念关系', relationBody)

  pushSection(lines, '原文出处', sourceEntries(input.sourceCfis, input.sourceLines))
  return lines.join('\n').replace(/\n*$/, '\n')
}

export interface ConceptLocationInput {
  chapterId?: string
  /** 0 起始的章节序号。 */
  chapterIndex?: number
  chapterTitle?: string
  summary?: string
}

export interface ConceptRelationInput {
  targetId: string
  targetName?: string
  type?: string
  weight?: number
}

export interface ConceptMasteryInput {
  state?: string
  confidence?: number
  lastEvidence?: string
}

export interface ConceptCrossBookCard {
  bookTitle: string
  definition?: string
  points?: readonly string[]
  version?: number | string
  sourceCfis?: readonly string[]
  sourceLines?: readonly string[]
}

export interface ConceptPageInput {
  name: string
  definition?: string
  aliases?: readonly string[]
  points?: readonly string[]
  locations?: readonly ConceptLocationInput[]
  relations?: readonly ConceptRelationInput[]
  /** 其他书上的同实体卡片；空数组表示单书，仍保留“暂无其他书”。 */
  crossBooks?: readonly ConceptCrossBookCard[]
  mastery?: ConceptMasteryInput | null
  sourceCfis?: readonly string[]
  /** 已格式化的出处行（可含稳定页码），优先于 sourceCfis。 */
  sourceLines?: readonly string[]
}

const locationLine = (location: ConceptLocationInput): string => {
  const parts: string[] = []
  if (location.chapterTitle) {
    const chapterName = oneLine(location.chapterTitle)
    const prefix =
      location.chapterIndex === undefined ? '' : `第 ${finiteOrder(location.chapterIndex) + 1} 章 `
    parts.push(
      location.chapterId
        ? chapterLink(location.chapterId, `${prefix}${chapterName}`, '../')
        : `${prefix}${chapterName}`,
    )
  } else if (location.chapterIndex !== undefined) {
    const label = `第 ${finiteOrder(location.chapterIndex) + 1} 章`
    parts.push(location.chapterId ? chapterLink(location.chapterId, label, '../') : label)
  } else if (location.chapterId) {
    parts.push(chapterLink(location.chapterId, undefined, '../'))
  }
  if (location.summary) parts.push(oneLine(location.summary))
  return parts.filter(Boolean).join('：')
}

const masteryLines = (mastery: ConceptMasteryInput | null | undefined): string[] => {
  if (!mastery || !mastery.state || !oneLine(mastery.state)) return ['- 状态：未测']
  const lines = [`- 状态：${oneLine(mastery.state)}`]
  if (typeof mastery.confidence === 'number' && Number.isFinite(mastery.confidence)) {
    lines.push(`- 置信度：${mastery.confidence}`)
  }
  if (mastery.lastEvidence) {
    const evidence = oneLine(mastery.lastEvidence)
    if (evidence) lines.push(`- 最近证据：${evidence}`)
  }
  return lines
}

const crossBookLines = (cards: readonly ConceptCrossBookCard[]): string[] => {
  if (cards.length === 0) return ['暂无其他书']
  const lines: string[] = []
  for (const card of cards) {
    lines.push(`### 《${oneLine(card.bookTitle) || '未命名书籍'}》`, '')
    lines.push(`- 定义：${oneLine(card.definition ?? '') || '暂无定义'}`)
    const points = (card.points ?? []).map(oneLine).filter(Boolean)
    if (points.length > 0) lines.push(`- 要点：${points.join('；')}`)
    if (card.version !== undefined) lines.push(`- 编译版本：${card.version}`)
    const sources = sourceEntries(card.sourceCfis, card.sourceLines)
      .map((line) => line.replace(/^- /, ''))
      .filter(Boolean)
    lines.push(`- 出处：${sources.length > 0 ? sources.join('；') : '暂无'}`)
    lines.push('')
  }
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * 生成概念页正文。跨书对照节始终存在：没有其他书卡片时写“暂无其他书”；
 * 掌握度为空的只写“未测”，不输出任何分数。
 */
export function renderConceptPage(input: ConceptPageInput): string {
  const name = oneLine(input.name) || '未命名概念'
  const lines: string[] = [`# ${name}`, GENERATED_PAGE_MARKER, '']

  const definitionBody: string[] = []
  const definition = normalizeBody(input.definition ?? '')
  if (definition) definitionBody.push(definition)
  const aliases = (input.aliases ?? []).map(oneLine).filter(Boolean)
  if (aliases.length > 0) definitionBody.push(`别名：${aliases.join('、')}`)
  pushSection(lines, '本书定义', definitionBody)

  const pointBody = (input.points ?? [])
    .map(oneLine)
    .filter(Boolean)
    .map((point) => `- ${point}`)
  pushSection(lines, '要点', pointBody)

  const locationBody = (input.locations ?? [])
    .map(locationLine)
    .filter(Boolean)
    .map((line) => `- ${line}`)
  pushSection(lines, '在本书中的位置', locationBody)

  const relationBody = (input.relations ?? []).map((relation) => {
    const type = relation.type ? `（${oneLine(relation.type)}）` : ''
    const weight =
      typeof relation.weight === 'number' && Number.isFinite(relation.weight)
        ? ` 权重 ${relation.weight}`
        : ''
    return `- ${conceptLink(relation.targetId, relation.targetName, '../')}${type}${weight}`
  })
  pushSection(lines, '关系', relationBody)

  pushSection(lines, '跨书对照', crossBookLines(input.crossBooks ?? []))
  pushSection(lines, '掌握度摘要', masteryLines(input.mastery))
  pushSection(lines, '出处', sourceEntries(input.sourceCfis, input.sourceLines))
  return lines.join('\n').replace(/\n*$/, '\n')
}

// ---------------------------------------------------------------------------
// 机器视图一致性
// ---------------------------------------------------------------------------

export interface MachineViewConsistency {
  /** 两个集合完全一致（去重后数量相同且无任何一方缺失）。 */
  ok: boolean
  pageCount: number
  machineCount: number
  missingInPage: string[]
  missingInMachine: string[]
}

const uniqueIds = (ids: readonly string[]): string[] =>
  Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean))).sort()

/**
 * 校验页面实体列表与机器视图（entities.json / 实体表）是否一致。
 * 入参为实体 id；页面侧应按页面实际列出的实体传入，不能拿截断后的索引列表冒充全量。
 */
export function checkMachineViewConsistency(
  pageEntityIds: readonly string[],
  machineEntityIds: readonly string[],
): MachineViewConsistency {
  const page = uniqueIds(pageEntityIds)
  const machine = uniqueIds(machineEntityIds)
  const pageSet = new Set(page)
  const machineSet = new Set(machine)
  const missingInPage = machine.filter((id) => !pageSet.has(id))
  const missingInMachine = page.filter((id) => !machineSet.has(id))
  return {
    ok: missingInPage.length === 0 && missingInMachine.length === 0,
    pageCount: page.length,
    machineCount: machine.length,
    missingInPage,
    missingInMachine,
  }
}

// ---------------------------------------------------------------------------
// 手改保护（TS 侧只做判定，实际落盘由调用方写 .pending）
// ---------------------------------------------------------------------------

export function isGeneratedPage(content: string | null | undefined): boolean {
  if (!content) return false
  if (content.includes(GENERATED_PAGE_MARKER)) return true
  return LEGACY_GENERATED_MARKERS.some((marker) => content.includes(marker))
}

/** 给已生成内容补标记；已有标记时原样返回，front matter 不会被破坏。 */
export function attachGeneratedMarker(content: string): string {
  const normalized = content.replace(/\r\n?/g, '\n')
  if (normalized.includes(GENERATED_PAGE_MARKER)) return normalized

  let prefixEnd = 0
  if (normalized.startsWith('---\n')) {
    const end = normalized.indexOf('\n---\n', 4)
    if (end !== -1) prefixEnd = end + 5
  }
  const lines = normalized.slice(prefixEnd).split('\n')
  const h1 = lines.findIndex((line) => /^#\s+/.test(line))
  lines.splice(h1 === -1 ? 0 : h1 + 1, 0, GENERATED_PAGE_MARKER)
  return `${normalized.slice(0, prefixEnd)}${lines.join('\n')}`
}

export type GeneratedPageWriteDecision = 'write' | 'pending'

/**
 * 最小纯判定：现有页没有生成标记说明不是本系统上次生成的，调用方应写 .pending；
 * 空页面或已有生成标记时可直接覆盖（版本文件由调用方保留）。
 */
export function shouldWriteGeneratedPage(
  existingContent: string | null | undefined,
  nextContent: string,
): GeneratedPageWriteDecision {
  void nextContent
  if (!existingContent || existingContent.trim() === '') return 'write'
  return isGeneratedPage(existingContent) ? 'write' : 'pending'
}
