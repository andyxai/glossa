#!/usr/bin/env node
/**
 * 知识层评测 harness（K5-3）。
 *
 * 只评测纯函数层与夹具契约：不接数据库、不接 Tauri、不调真实模型、不联网。
 * 同一输入重复运行逐字节一致（唯一不稳定的是报告里的时间戳与耗时）。
 *
 * 用法：
 *   node tools/eval/knowledge/run.mjs
 *   node tools/eval/knowledge/run.mjs --out /path/to/report.json
 *   node tools/eval/knowledge/run.mjs --out -        # 只把 JSON 打到 stdout
 *
 * 默认报告落仓内：<repo>/runs/knowledge-layer/<YYYYMMDD>-eval/report.json
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..')
const fixturesDir = path.join(here, 'fixtures')
const startedAt = Date.now()

// ---------------------------------------------------------------------------
// 参数与输出
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2)
let outArg = null
for (let index = 0; index < argv.length; index += 1) {
  if (argv[index] === '--out') {
    outArg = argv[index + 1]
    index += 1
  } else if (argv[index].startsWith('--out=')) {
    outArg = argv[index].slice('--out='.length)
  }
}

const pad = (value) => String(value).padStart(2, '0')
const now = new Date()
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
const defaultOut = path.resolve(
  repoRoot,
  'runs',
  'knowledge-layer',
  `${stamp}-eval`,
  'report.json',
)
const outPath = outArg === '-' ? null : path.resolve(outArg ?? defaultOut)

const readJson = (name) => JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf8'))
const booksFixture = readJson('books.json')
const domainFixture = readJson('domain.json')
const changesetsFixture = readJson('changesets.json')
const conflictsFixture = readJson('conflicts.json')
const queriesFixture = readJson('queries.json')
const extractionGold = readJson('agent-book-extraction.json')

const K = await import('../../../packages/knowledge/src/index.ts')
const mixed = await import('../../../packages/learning/src/quiz/mixed.ts')

// ---------------------------------------------------------------------------
// 最小断言框架：失败必须带 case id + 断言名
// ---------------------------------------------------------------------------

class AssertionError extends Error {
  constructor(assertion, detail) {
    super(detail ? `${assertion}: ${detail}` : assertion)
    this.name = 'AssertionError'
    this.assertion = assertion
  }
}

const fail = (assertion, detail) => {
  throw new AssertionError(assertion, detail)
}
const assert = (condition, assertion, detail) => {
  if (!condition) fail(assertion, detail)
}
const assertEqual = (actual, expected, assertion) => {
  if (actual !== expected) {
    fail(assertion, `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`)
  }
}
const assertDeepEqual = (actual, expected, assertion) => {
  const left = JSON.stringify(actual)
  const right = JSON.stringify(expected)
  if (left !== right) fail(assertion, `实际 ${left.slice(0, 300)}，期望 ${right.slice(0, 300)}`)
}

const suites = []
const currentSuite = (id, title) => {
  const suite = { id, title, cases: [] }
  suites.push(suite)
  return suite
}

const runCase = async (suite, id, name, fn) => {
  const started = Date.now()
  try {
    await fn()
    suite.cases.push({ id, name, status: 'pass', durationMs: Date.now() - started })
  } catch (error) {
    suite.cases.push({
      id,
      name,
      status: 'fail',
      assertion: error instanceof AssertionError ? error.assertion : 'unexpected_error',
      message: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    })
  }
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const stableJson = (value) => JSON.stringify(value)
const unique = (values) => [...new Set(values)]
const countBy = (values) => {
  const out = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

// ---------------------------------------------------------------------------
// Rust 契约读取（不执行 Rust，只做文本契约对账）
// ---------------------------------------------------------------------------

const rustSource = fs.readFileSync(
  path.join(repoRoot, 'apps', 'desktop', 'src-tauri', 'src', 'knowledge_changes.rs'),
  'utf8',
)

const rustOpNames = unique(
  [...rustSource.matchAll(/ChangeOp::\w+\s*\{\s*\.\.\s*\}\s*=>\s*"([^"]+)"/g)].map(
    (match) => match[1],
  ),
).sort()

const variantToOp = new Map()
for (const match of rustSource.matchAll(
  /#\[serde\(rename = "([^"]+)"\)\]\s*\n\s*(\w+)\s*\{/g,
)) {
  variantToOp.set(match[2], match[1])
}
const highRiskBlock = /fn is_high_risk[\s\S]*?fn is_enabled_v1/.exec(rustSource)?.[0] ?? ''
const rustHighRiskOps = unique(
  [...highRiskBlock.matchAll(/ChangeOp::(\w+)\s*\{\s*\.\.\s*\}/g)]
    .map((match) => variantToOp.get(match[1]))
    .filter(Boolean),
).sort()

const rustResolutionKinds = (
  /const RESOLUTION_KINDS: \[&str; 5\] = \[([\s\S]*?)\];/.exec(rustSource)?.[1] ?? ''
)
  .match(/"([^"]+)"/g)
  ?.map((item) => item.slice(1, -1)) ?? []

const rustConfirmCount = Number(
  /const CONFIRM_OP_COUNT: usize = (\d+);/.exec(rustSource)?.[1] ?? 0,
)
const rustMaxOps = Number(/const MAX_OPS: usize = (\d+);/.exec(rustSource)?.[1] ?? 0)

// ---------------------------------------------------------------------------
// 书夹具 → 确定性 wiki 页
// ---------------------------------------------------------------------------

const bookById = new Map(booksFixture.books.map((book) => [book.id, book]))

const allChapters = (book) => book.chapters.map((chapter) => ({ ...chapter, bookId: book.id }))

const chapterConcepts = (chapter) => chapter.concepts ?? []

const conceptOccurrences = (book) => {
  const map = new Map()
  for (const chapter of book.chapters) {
    for (const concept of chapterConcepts(chapter)) {
      const entry = map.get(concept.id) ?? { concept, chapters: [] }
      entry.chapters.push(chapter)
      map.set(concept.id, entry)
    }
  }
  return map
}

const allBookRelations = (book) =>
  book.chapters.flatMap((chapter) =>
    (chapter.relations ?? []).map((relation) => ({ ...relation, chapterId: chapter.id })),
  )

const metaOf = (title, kind, cfis, version = 1) => ({
  title,
  kind,
  sourceCfis: unique(cfis),
  version,
  anchorsHash: K.anchorsHash(cfis),
  compiledAt: 0,
  stale: false,
})

function buildBookPages(book) {
  const pages = []
  const relations = allBookRelations(book)
  const occurrences = conceptOccurrences(book)
  const conceptIds = [...occurrences.keys()]
  const indexCfis = unique(conceptIds.flatMap((id) => occurrences.get(id).concept.sourceCfis))

  const indexBody = K.renderBookIndexPage({
    bookTitle: book.title,
    summary: book.summary,
    chapters: book.chapters.map((chapter) => ({
      id: chapter.id,
      index: chapter.index,
      title: chapter.title,
      summary: chapter.summary,
    })),
    concepts: conceptIds.map((id) => {
      const { concept, chapters } = occurrences.get(id)
      return {
        id,
        name: concept.name,
        importance: concept.importance,
        summary: `${concept.definition}（出现于第 ${chapters[0].index + 1} 章）`,
      }
    }),
    relations: relations.map((relation) => ({
      src: relation.src,
      dst: relation.dst,
      srcName: occurrences.get(relation.src)?.concept.name,
      dstName: occurrences.get(relation.dst)?.concept.name,
      type: relation.type,
    })),
    readingTips: book.readingTips,
    compileInfo: {
      version: 1,
      compiledAt: 0,
      depth: 'standard',
      conceptCount: conceptIds.length,
      relationCount: relations.length,
      warnings: [],
    },
  })
  pages.push({
    path: K.wikiPath('index', book.id),
    kind: 'index',
    title: book.title,
    content: K.assembleWikiPage(metaOf(book.title, 'index', indexCfis), indexBody),
  })

  for (const chapter of book.chapters) {
    const ids = new Set(chapterConcepts(chapter).map((concept) => concept.id))
    const chapterRelations = (chapter.relations ?? []).filter(
      (relation) => ids.has(relation.src) && ids.has(relation.dst),
    )
    const body = K.renderChapterPage({
      id: chapter.id,
      index: chapter.index,
      title: chapter.title,
      summary: chapter.summary,
      structure: chapterConcepts(chapter).map((concept) => ({
        title: concept.name,
        summary: concept.definition,
      })),
      concepts: chapterConcepts(chapter).map((concept) => ({
        id: concept.id,
        name: concept.name,
        summary: concept.definition,
      })),
      relations: chapterRelations.map((relation) => ({
        src: relation.src,
        dst: relation.dst,
        srcName: chapterConcepts(chapter).find((item) => item.id === relation.src)?.name,
        dstName: chapterConcepts(chapter).find((item) => item.id === relation.dst)?.name,
        type: relation.type,
      })),
      sourceCfis: chapterConcepts(chapter).flatMap((concept) => concept.sourceCfis),
    })
    pages.push({
      path: K.wikiPath('chapter', chapter.id),
      kind: 'chapter',
      title: chapter.title,
      content: K.assembleWikiPage(
        metaOf(
          chapter.title,
          'chapter',
          chapterConcepts(chapter).flatMap((concept) => concept.sourceCfis),
        ),
        body,
      ),
    })
  }

  for (const [id, { concept, chapters }] of occurrences) {
    const conceptRelations = relations.filter(
      (relation) => relation.src === id || relation.dst === id,
    )
    const body = K.renderConceptPage({
      name: concept.name,
      definition: concept.definition,
      aliases: concept.aliases,
      points: concept.points,
      locations: chapters.map((chapter) => ({
        chapterId: chapter.id,
        chapterIndex: chapter.index,
        chapterTitle: chapter.title,
      })),
      relations: conceptRelations.map((relation) => {
        const targetId = relation.src === id ? relation.dst : relation.src
        return {
          targetId,
          targetName: occurrences.get(targetId)?.concept.name ?? targetId,
          type: relation.type,
          weight: relation.weight,
        }
      }),
      crossBooks: book.crossBookCards?.[id] ?? [],
      mastery: null,
      sourceCfis: concept.sourceCfis,
    })
    pages.push({
      path: K.wikiPath('concept', id),
      kind: 'concept',
      title: concept.name,
      content: K.assembleWikiPage(metaOf(concept.name, 'concept', concept.sourceCfis), body),
    })
  }

  return {
    pages: pages.map((page) => ({ ...page, bookId: book.id, corpusPath: `books/${book.id}/${page.path}` })),
    conceptIds,
    relations,
  }
}

const bookCorpora = booksFixture.books.map((book) => ({
  book,
  ...buildBookPages(book),
}))

const bookCorpus = bookCorpora.flatMap((corpus) => corpus.pages)

// ---------------------------------------------------------------------------
// 领域夹具 → 规划、概览、主题、对照、开放问题
// ---------------------------------------------------------------------------

const domainBooks = domainFixture.domain.books
const domainMemberIds = new Set(domainBooks.map((book) => book.id))

const chapterIndexOfEntity = (entityId, bookId) => {
  const book = bookById.get(bookId)
  if (!book) return 0
  for (const chapter of book.chapters) {
    if (chapterConcepts(chapter).some((concept) => concept.id === entityId)) return chapter.index
  }
  return 0
}

const evidenceForEntity = (entityId, bookId) =>
  K.evidenceId(entityId, bookId, chapterIndexOfEntity(entityId, bookId))

const domainInput = K.buildDomainCompileInput({
  domain: domainFixture.domain,
  rules: domainFixture.domain.rules,
  books: domainBooks,
  entities: domainFixture.entities,
  relations: domainFixture.relations,
})

const domainPlan = K.buildTopicPlan(domainInput.planInput)

const entityNameById = new Map(domainFixture.entities.map((entity) => [entity.id, entity.name]))
const entityBookIdsById = new Map(
  domainFixture.entities.map((entity) => [entity.id, entity.bookIds]),
)

const domainOverviewParams = {
  domain: {
    ...domainFixture.domain,
    rules: domainFixture.domain.rules,
  },
  topics: domainPlan.topics,
  counts: {
    books: domainBooks.length,
    coreBooks: domainBooks.filter((book) => book.role === 'core').length,
    concepts: domainInput.entities.length - domainInput.excludedEntityIds.length,
    relations: domainInput.relations.length,
    topics: domainPlan.topics.length,
    comparisons: domainFixture.domain.rules.comparisons.length,
    pages: domainPlan.topics.length + 2,
    conflicts: domainFixture.synthesis.conflictSummaries.length,
    openQuestions: domainFixture.synthesis.openQuestions.length,
    pendingReview: 1,
    reviewItems: ['概念卡出处待补'],
    conceptList: domainFixture.entities
      .filter((entity) => !domainInput.excludedEntityIds.includes(entity.id))
      .map((entity) => ({
        id: entity.id,
        name: entity.name,
        bookIds: entity.bookIds,
        importance: entity.importance,
      })),
    conflictList: domainFixture.synthesis.conflictSummaries,
    openQuestionList: domainFixture.synthesis.openQuestions,
  },
}

const domainIndexPage = K.synthesizeDomainOverview(domainOverviewParams)

const domainComparison = K.buildDomainComparisonPages({
  domain: domainFixture.domain,
  rules: domainFixture.domain.rules,
  entities: domainFixture.entities,
  evidenceByEntity: {
    'e-overfitting': [
      {
        id: evidenceForEntity('e-overfitting', 'book_ml'),
        text: '模型在训练集上表现过好，换数据就退化。',
      },
    ],
    'e-regularization': [
      {
        id: evidenceForEntity('e-regularization', 'book_stats'),
        text: '在目标函数中加入惩罚以限制模型复杂度。',
      },
    ],
  },
})

const domainOpenQuestions = K.buildOpenQuestionsPage({
  domain: domainFixture.domain,
  conflicts: domainFixture.synthesis.conflictSummaries,
  questions: domainFixture.synthesis.openQuestions,
  missingEvidence: domainFixture.synthesis.missingEvidence,
})

const domainMindmapTopics = domainPlan.topics.map((topic) => ({
  slug: topic.slug,
  title: topic.title,
  entityIds: topic.entityIds,
  bookIds: topic.bookIds,
  weight: topic.weight,
}))

const buildDomainMindmapText = () =>
  K.buildDomainMindmap({
    domainTitle: domainFixture.domain.name,
    topics: domainMindmapTopics,
    entityOf: (entityId) => ({
      name: entityNameById.get(entityId) ?? entityId,
      bookIds: entityBookIdsById.get(entityId) ?? [],
    }),
    bookOf: (bookId) => bookById.get(bookId)?.title ?? null,
  })

const domainMindmapText = buildDomainMindmapText()

// 主题页：用固定 claim 模板与证据，不打模型。
const topicEvidence = new Map()
for (let index = 0; index < domainPlan.topics.length; index += 1) {
  const topic = domainPlan.topics[index]
  const items = []
  for (const entityId of topic.entityIds) {
    const bookId = entityBookIdsById.get(entityId)?.[0] ?? 'book_stats'
    items.push({ id: evidenceForEntity(entityId, bookId), text: `${entityNameById.get(entityId)} 的定义摘录` })
  }
  if (index === domainFixture.synthesis.degradeTopicIndex) {
    const { present, missing } = domainFixture.synthesis.degradeEvidence
    const kept = items.slice(0, present)
    for (let slot = 0; slot < missing; slot += 1) {
      kept.push({ id: `e-missing-${slot}|book_stats|9`, missing: true })
    }
    topicEvidence.set(topic.slug, kept)
  } else {
    topicEvidence.set(topic.slug, items)
  }
}

const synthesisPort = {
  synthesize({ topic, evidence }) {
    const template = domainFixture.synthesis.claimTemplates[0]
    const firstPresent = evidence.find((item) => item.missing !== true && item.text)
    return {
      claims: firstPresent
        ? [
            {
              text: template.replace('{name}', topic.title),
              evidence: [firstPresent.id],
              section: '共识',
            },
          ]
        : [],
    }
  },
}

const domainCompile = await K.compileDomainTopics({
  input: domainInput,
  port: synthesisPort,
  evidenceByTopic: topicEvidence,
})

const domainPageCorpus = [
  {
    path: domainIndexPage.path,
    content: domainIndexPage.content,
    title: domainIndexPage.title,
  },
  ...domainCompile.pages.map((page) => ({ path: page.path, content: page.content, title: page.title })),
  ...domainComparison.pages.map((page) => ({ path: page.path, content: page.content, title: page.title })),
  {
    path: domainOpenQuestions.path,
    content: domainOpenQuestions.content,
    title: domainOpenQuestions.title,
  },
].map((page) => ({
  ...page,
  corpusPath: `domains/${domainFixture.domain.id}/${page.path}`,
}))

const corpus = [...bookCorpus, ...domainPageCorpus]
const corpusByPath = new Map(corpus.map((page) => [page.corpusPath, page]))

// ---------------------------------------------------------------------------
// 检索：SQLite FTS5（node:sqlite，若可用）或子串降级
// ---------------------------------------------------------------------------

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/

const segmentForIndex = (text) => {
  let out = ''
  for (const char of text) {
    out += CJK.test(char) ? ` ${char} ` : char
  }
  return out.replace(/\s+/g, ' ').trim()
}

const ftsQueryOf = (query) => {
  const phrases = []
  let cjkRun = ''
  let latinRun = ''
  const flushCjk = () => {
    if (cjkRun) {
      phrases.push(`"${Array.from(cjkRun).join(' ')}"`)
      cjkRun = ''
    }
  }
  const flushLatin = () => {
    if (latinRun) {
      phrases.push(`"${latinRun.replace(/"/g, '""')}"`)
      latinRun = ''
    }
  }
  for (const char of query) {
    if (CJK.test(char)) {
      flushLatin()
      cjkRun += char
    } else if (/[A-Za-z0-9_]/.test(char)) {
      flushCjk()
      latinRun += char
    } else {
      flushCjk()
      flushLatin()
    }
  }
  flushCjk()
  flushLatin()
  return phrases.join(' AND ')
}

const fts = { available: false, mode: 'substring-fallback', detail: '', cjkSegmentationRequired: null, db: null }

try {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(':memory:')
  db.exec("CREATE VIRTUAL TABLE wiki_fts USING fts5(path UNINDEXED, body, tokenize='unicode61')")
  const insert = db.prepare('INSERT INTO wiki_fts(path, body) VALUES (?, ?)')
  for (const page of corpus) insert.run(page.corpusPath, segmentForIndex(page.content))
  fts.available = true
  fts.mode = 'sqlite-fts5'
  fts.detail = 'node:sqlite FTS5；索引按 index_text 风格逐字切分 CJK。'
  fts.db = db

  const probe = new DatabaseSync(':memory:')
  probe.exec("CREATE VIRTUAL TABLE unsegmented USING fts5(body, tokenize='unicode61')")
  probe.prepare('INSERT INTO unsegmented(body) VALUES (?)').run('机器学习是人工智能的分支')
  const unsegmentedHits = probe
    .prepare('SELECT body FROM unsegmented WHERE unsegmented MATCH ?')
    .all('机器学习').length
  fts.cjkSegmentationRequired = unsegmentedHits === 0
  probe.close()
} catch (error) {
  fts.detail = `FTS5 不可用，降级为子串匹配（LIKE 语义）：${
    error instanceof Error ? error.message : String(error)
  }`
}

const searchPage = (query) => {
  if (fts.available && fts.db) {
    try {
      const matcher = ftsQueryOf(query)
      if (!matcher) return []
      const rows = fts.db
        .prepare('SELECT path FROM wiki_fts WHERE wiki_fts MATCH ? ORDER BY path')
        .all(matcher)
      return rows.map((row) => row.path)
    } catch (error) {
      fts.detail = `查询失败，改用子串匹配：${error instanceof Error ? error.message : String(error)}`
      fts.available = false
      fts.mode = 'substring-fallback'
    }
  }
  const needle = query.toLowerCase()
  return corpus
    .filter((page) => page.content.toLowerCase().includes(needle))
    .map((page) => page.corpusPath)
}

const scopeAllows = (query, corpusPath) => {
  if (query.scope === 'library') return true
  if (query.scope === 'book') return corpusPath.startsWith(`books/${query.ownerId}/`)
  if (query.scope === 'domain') {
    if (corpusPath.startsWith(`domains/${query.ownerId}/`)) return true
    const bookId = /^books\/([^/]+)\//.exec(corpusPath)?.[1]
    return Boolean(bookId && domainMemberIds.has(bookId))
  }
  return false
}

const searchInScope = (query) => searchPage(query.query).filter((hit) => scopeAllows(query, hit))

// ---------------------------------------------------------------------------
// 变更单契约校验（镜像 knowledge_changes.rs 的 validate_op_payload）
// ---------------------------------------------------------------------------

const SCOPES = ['book', 'domain', 'library']
const validText = (value, max) =>
  typeof value === 'string' && value.trim() !== '' && [...value].length <= max && !value.includes('\0')
const validId = (value) => validText(value, 200)
const provenanceEmpty = (value) => {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}
const normalizeRelationKey = (value) =>
  [...String(value)].filter((char) => !/\s/.test(char)).join('').toLowerCase()

const validateBooks = (books, problems) => {
  if (!Array.isArray(books) || books.length > 50) problems.push('books 数量不合法')
  for (const book of books ?? []) {
    if (!validId(book.id)) problems.push(`书籍 id 不合法：${book.id}`)
    if (!['core', 'adjacent'].includes(book.role)) problems.push(`未知书单角色：${book.role}`)
    if (!(book.weight > 0 && book.weight <= 2) || !Number.isFinite(book.weight)) {
      problems.push(`书单权重越界：${book.weight}`)
    }
  }
}

const validateOpPayload = (op, problems) => {
  switch (op.op) {
    case 'domain.create':
      if (!validText(op.name, 120)) problems.push('领域名称不合法')
      if (typeof op.description === 'string' && [...op.description].length > 4000) {
        problems.push('领域描述过长')
      }
      if (op.rules !== undefined && op.rules !== null && typeof op.rules !== 'object') {
        problems.push('rules 必须是对象')
      }
      validateBooks(op.books, problems)
      break
    case 'domain.update': {
      if (!validId(op.domain)) problems.push('领域 id 不合法')
      if (!op.patch || typeof op.patch !== 'object' || Array.isArray(op.patch)) {
        problems.push('patch 必须是对象')
        break
      }
      const keys = Object.keys(op.patch)
      if (keys.length === 0) problems.push('patch 为空')
      for (const key of keys) {
        if (!['name', 'description', 'rules'].includes(key)) problems.push(`不允许修改字段：${key}`)
      }
      if (op.patch.name !== undefined && !validText(op.patch.name, 120)) problems.push('领域名称不合法')
      break
    }
    case 'domain.archive':
      if (!validId(op.domain)) problems.push('领域 id 不合法')
      break
    case 'domain.add_books':
      if (!validId(op.domain)) problems.push('领域 id 不合法')
      validateBooks(op.books, problems)
      break
    case 'domain.remove_books':
      if (!validId(op.domain)) problems.push('领域 id 不合法')
      if (!Array.isArray(op.bookIds) || op.bookIds.length === 0 || op.bookIds.length > 50) {
        problems.push('书单数量不合法')
      }
      for (const id of op.bookIds ?? []) if (!validId(id)) problems.push(`书籍 id 不合法：${id}`)
      break
    case 'domain.pin_concepts':
      if (!validId(op.domain)) problems.push('领域 id 不合法')
      if (!['pin', 'exclude', 'clear'].includes(op.mode)) problems.push(`未知概念取舍模式：${op.mode}`)
      if (!Array.isArray(op.entities) || op.entities.length > 200) problems.push('概念数量不合法')
      for (const id of op.entities ?? []) if (!validId(id)) problems.push(`概念 id 不合法：${id}`)
      break
    case 'topic.rename':
      if (!validId(op.topic)) problems.push('主题 id 不合法')
      if (!validText(op.title, 120)) problems.push('主题标题不合法')
      break
    case 'topic.merge':
      if (!Array.isArray(op.sourceTopics) || op.sourceTopics.length === 0 || op.sourceTopics.length > 20) {
        problems.push('待合并主题数量不合法')
      }
      if ((op.sourceTopics ?? []).includes(op.targetTopic)) problems.push('来源主题不能包含目标主题')
      if (!validId(op.targetTopic)) problems.push('目标主题 id 不合法')
      for (const id of op.sourceTopics ?? []) if (!validId(id)) problems.push(`主题 id 不合法：${id}`)
      break
    case 'entity.merge':
      if (!validId(op.source) || !validId(op.target) || op.source === op.target) {
        problems.push('实体合并参数不合法')
      }
      break
    case 'entity.split':
      if (!validId(op.entity) || !validText(op.newName, 120)) problems.push('实体拆分参数不合法')
      if ((op.aliases ?? []).length > 20 || (op.sources ?? []).length > 50 || (op.cards ?? []).length > 50) {
        problems.push('实体拆分载荷过大')
      }
      for (const id of op.cards ?? []) if (!validId(id)) problems.push(`概念卡 id 不合法：${id}`)
      break
    case 'entity.update':
      if (!validId(op.entity)) problems.push('实体 id 不合法')
      if (op.name === undefined && op.aliases === undefined && op.description === undefined) {
        problems.push('实体更新没有可修改字段')
      }
      if (op.name !== undefined && !validText(op.name, 120)) problems.push('实体名称不合法')
      break
    case 'relation.upsert': {
      if (!validId(op.src) || !validId(op.dst) || !validText(op.type, 60)) {
        problems.push('关系参数不合法')
      }
      if (String(op.type).includes('|')) problems.push('关系类型不能包含竖线')
      if (!normalizeRelationKey(op.type)) problems.push('关系类型不能为空')
      if (!(op.weight > 0 && op.weight <= 10) || !Number.isFinite(op.weight)) {
        problems.push(`关系权重必须在 (0, 10] 内：${op.weight}`)
      }
      if (provenanceEmpty(op.provenance)) problems.push('关系出处不能为空')
      break
    }
    case 'relation.delete':
      if (!validId(op.relationId)) problems.push('关系 id 不合法')
      break
    case 'page.update':
      if (!SCOPES.includes(op.scope)) problems.push(`未知 scope：${op.scope}`)
      if (!validId(op.ownerId) || !validText(op.path, 400)) problems.push('页面定位参数不合法')
      if ([...String(op.content)].length > 200000 || String(op.content).includes('\0')) {
        problems.push('页面正文过长或含非法字符')
      }
      if ([...String(op.baseHash)].length > 128) problems.push('页面基线不合法')
      break
    case 'concept_card.upsert':
      if (!validId(op.entity) || !validId(op.book) || !validText(op.definition, 4000)) {
        problems.push('概念卡参数不合法')
      }
      if ((op.points ?? []).length > 50 || (op.cfis ?? []).length > 100) {
        problems.push('概念卡载荷过大')
      }
      break
    case 'compile.start':
      if (!SCOPES.includes(op.scope)) problems.push(`未知 scope：${op.scope}`)
      if (op.scope === 'library') problems.push('v1 不支持整库编译')
      if (!validId(op.ownerId)) problems.push('编译范围 id 不合法')
      break
    default:
      problems.push(`未知 op：${op.op}`)
  }
  return problems
}

const requiresConfirmFor = (ops) =>
  ops.length >= rustConfirmCount || ops.some((op) => changesetsFixture.highRiskOps.includes(op.op))

const validateChangeSet = (changeset) => {
  const problems = []
  if (!validText(changeset.title, 200)) problems.push('title 不合法')
  if (!SCOPES.includes(changeset.scope)) problems.push(`未知 scope：${changeset.scope}`)
  if (!Array.isArray(changeset.ops) || changeset.ops.length === 0) problems.push('ops 为空')
  if (changeset.ops.length > rustMaxOps) problems.push(`ops 超过上限 ${rustMaxOps}`)
  for (const op of changeset.ops) validateOpPayload(op, problems)
  return { problems, requiresConfirm: requiresConfirmFor(changeset.ops) }
}

// ---------------------------------------------------------------------------
// 报告辅助
// ---------------------------------------------------------------------------

const contractNotes = []
const degradations = []

degradations.push({
  capability: 'sqlite-fts5',
  available: fts.available,
  mode: fts.mode,
  detail: fts.detail,
  cjkSegmentationRequired: fts.cjkSegmentationRequired,
})

if (!fts.available) {
  degradations.push({
    capability: 'search-eval',
    available: false,
    mode: 'substring-fallback',
    detail:
      'SQLite FTS5 不可用时，检索用例改用大小写不敏感的子串匹配（等价 LIKE 降级），只验证夹具结构与期望命中，不验证 bm25 排序。',
  })
}

// ===========================================================================
// Suite: fixture 结构
// ===========================================================================

const fixtureSuite = currentSuite('fixtures', '夹具结构')

// M-1/M-2/M-3：关系端点有效率、出处覆盖、每章关系产出。
const relationMetrics = (() => {
  let relations = 0
  let endpoints = 0
  let validEndpoints = 0
  let provenanced = 0
  let chapters = 0
  let chaptersWithRelations = 0
  let largeChaptersMissingRelation = 0
  for (const book of booksFixture.books) {
    for (const chapter of book.chapters) {
      chapters += 1
      const ids = new Set(chapter.concepts.map((concept) => concept.id))
      const list = chapter.relations ?? []
      if (list.length > 0) chaptersWithRelations += 1
      if (list.length === 0 && chapter.concepts.length >= 5) largeChaptersMissingRelation += 1
      for (const relation of list) {
        relations += 1
        endpoints += 2
        if (ids.has(relation.src)) validEndpoints += 1
        if (ids.has(relation.dst)) validEndpoints += 1
        if (Array.isArray(relation.provenanceCfis) && relation.provenanceCfis.length >= 1) {
          provenanced += 1
        }
      }
    }
  }
  return {
    chapters,
    relations,
    endpointRate: endpoints === 0 ? 0 : Number((validEndpoints / endpoints).toFixed(4)),
    provenanceRate: relations === 0 ? 0 : Number((provenanced / relations).toFixed(4)),
    chaptersWithRelations,
    largeChaptersMissingRelation,
  }
})()

await runCase(fixtureSuite, 'fixtures.relation-quality', '关系端点、出处与每章产出达标', () => {
  assertEqual(relationMetrics.relations > 0, true, 'relations.nonEmpty')
  assert(
    relationMetrics.endpointRate >= 0.95,
    'relations.endpointRate',
    `端点有效率 ${relationMetrics.endpointRate} < 0.95`,
  )
  assertEqual(relationMetrics.provenanceRate, 1, 'relations.provenanceRate')
  assertEqual(relationMetrics.largeChaptersMissingRelation, 0, 'relations.largeChapterMissing')
  assert(
    relationMetrics.chaptersWithRelations >= relationMetrics.chapters,
    'relations.chapterCoverage',
    `${relationMetrics.chaptersWithRelations}/${relationMetrics.chapters} 章有关系`,
  )
})


await runCase(fixtureSuite, 'fixtures.books', '三本书与两语种覆盖', () => {
  assertEqual(booksFixture.books.length, 3, 'books.count')
  const languages = booksFixture.books.map((book) => book.language)
  assertEqual(languages.filter((item) => item === 'zh').length, 2, 'books.zhCount')
  assertEqual(languages.filter((item) => item === 'en').length, 1, 'books.enCount')
  for (const book of booksFixture.books) {
    assert(book.chapters.length >= 2, 'books.minChapters', `${book.id} 只有 ${book.chapters.length} 章`)
    const ids = new Set()
    for (const chapter of book.chapters) {
      assert(!ids.has(chapter.id), 'books.uniqueChapterId', chapter.id)
      ids.add(chapter.id)
      assert(chapter.anchors.length >= 2, 'books.chapterAnchors', `${chapter.id} 锚点不足`)
      for (const concept of chapter.concepts) {
        assert(concept.sourceCfis.length >= 1, 'books.conceptCfi', `${book.id}/${concept.id}`)
        assert(concept.definition.trim() !== '', 'books.conceptDefinition', `${book.id}/${concept.id}`)
      }
      const chapterIds = new Set(chapter.concepts.map((concept) => concept.id))
      for (const relation of chapter.relations ?? []) {
        assert(chapterIds.has(relation.src), 'books.relationSrcInChapter', `${chapter.id}: ${relation.src}`)
        assert(chapterIds.has(relation.dst), 'books.relationDstInChapter', `${chapter.id}: ${relation.dst}`)
        assert(relation.src !== relation.dst, 'books.relationSelfLoop', `${chapter.id}`)
        assert(relation.provenanceCfis.length >= 1, 'books.relationProvenance', `${chapter.id}`)
        assert(relation.weight > 0 && relation.weight <= 1, 'books.relationWeight', `${chapter.id}`)
      }
    }
  }
})

await runCase(fixtureSuite, 'fixtures.shared-entities', '跨书共享实体', () => {
  const booksWith = (entityId) =>
    booksFixture.books
      .filter((book) =>
        book.chapters.some((chapter) => chapter.concepts.some((concept) => concept.id === entityId)),
      )
      .map((book) => book.id)
  const probability = booksWith('e-probability')
  assertEqual(probability.length, 2, 'shared.probabilityBooks')
  const overfitting = booksWith('e-overfitting')
  assertEqual(overfitting.length, 2, 'shared.overfittingBooks')
  assert(
    booksFixture.books.some((book) => book.crossBookCards && Object.keys(book.crossBookCards).length > 0),
    'shared.crossBookCards',
  )
})

await runCase(fixtureSuite, 'fixtures.alias-coverage', '别名覆盖', () => {
  const aliases = booksFixture.books.flatMap((book) =>
    book.chapters.flatMap((chapter) => chapter.concepts.flatMap((concept) => concept.aliases ?? [])),
  )
  assert(new Set(aliases).size >= 12, 'alias.count', `仅 ${new Set(aliases).size} 个别名`)
  const aliasQueries = queriesFixture.queries.filter((query) => query.tags.includes('alias'))
  assert(aliasQueries.length >= 8, 'alias.queryFixtures', `${aliasQueries.length} < 8`)
})

// ===========================================================================
// Suite: book wiki 契约
// ===========================================================================

const wikiSuite = currentSuite('wiki', '书级 wiki 契约与引用率')

await runCase(wikiSuite, 'wiki.sections', '三类页必备节与 front matter', () => {
  for (const { book, pages } of bookCorpora) {
    const index = pages.find((page) => page.kind === 'index')
    const chapters = pages.filter((page) => page.kind === 'chapter')
    const concepts = pages.filter((page) => page.kind === 'concept')
    assertEqual(chapters.length, book.chapters.length, 'wiki.chapterPages')
    assertEqual(concepts.length, new Set(book.chapters.flatMap((c) => c.concepts.map((x) => x.id))).size, 'wiki.conceptPages')
    for (const page of [index, ...chapters, ...concepts]) {
      const contract = K.checkPageContract(page.kind, page.content)
      assert(contract.ok, 'wiki.requiredSections', `${page.corpusPath} 缺 ${contract.missingSections.join('、')}`)
      assert(contract.hasFrontMatter, 'wiki.frontMatter', page.corpusPath)
      assert(K.isGeneratedPage(page.content), 'wiki.generatedMarker', page.corpusPath)
    }
    const indexSections = K.BOOK_INDEX_SECTIONS.filter((section) => index.content.includes(`## ${section}`))
    assertEqual(indexSections.length, K.BOOK_INDEX_SECTIONS.length, 'wiki.indexSections')
    const coreSection = index.content.split('## 核心概念')[1]?.split('\n## ')[0] ?? ''
    const coreLinks = (coreSection.match(/\]\(concepts\//g) ?? []).length
    assert(coreLinks <= K.BOOK_INDEX_CONCEPT_LIMIT, 'wiki.conceptLimit', `${coreLinks} 条`)
  }
})

await runCase(wikiSuite, 'wiki.cross-book', '跨书对照与单书空状态', () => {
  const probability = bookCorpus.find((page) => page.corpusPath === 'books/book_stats/concepts/e-probability.md')
  assert(probability.content.includes('Pattern Recognition Primer'), 'wiki.crossBookCard')
  assert(probability.content.includes('### 《'), 'wiki.crossBookHeading')
  const single = bookCorpus.find((page) => page.corpusPath === 'books/book_ml/concepts/e-loss.md')
  assert(single.content.includes('暂无其他书'), 'wiki.crossBookEmpty')
  assert(single.content.includes('状态：未测'), 'wiki.masteryEmpty')
  assert(!/状态：未测[\s\S]*置信度/.test(single.content), 'wiki.noFakeMastery')
})

await runCase(wikiSuite, 'wiki.citations', '出处覆盖率 100%', () => {
  const pages = bookCorpus.filter((page) => page.kind === 'concept' || page.kind === 'chapter')
  let cited = 0
  for (const page of pages) {
    const sourceSection = page.content.split('## 出处').at(-1) ?? page.content.split('## 原文出处').at(-1) ?? ''
    if (sourceSection.includes('epubcfi(')) cited += 1
  }
  assertEqual(cited, pages.length, 'wiki.citationCoverage')
  for (const { book, conceptIds, pages } of bookCorpora) {
    const pageIds = pages
      .filter((page) => page.kind === 'concept')
      .map((page) => page.path.replace(/^concepts\//, '').replace(/\.md$/, ''))
    const consistency = K.checkMachineViewConsistency(conceptIds, pageIds)
    assert(consistency.ok, 'wiki.machineView', `${book.id}: ${stableJson(consistency)}`)
  }
})

await runCase(wikiSuite, 'wiki.determinism', '页面生成确定性', () => {
  const again = booksFixture.books.map((book) => buildBookPages(book).pages)
  const first = bookCorpora.map((corpus) => corpus.pages)
  assertDeepEqual(
    again.map((pages) => pages.map((page) => [page.path, page.content])),
    first.map((pages) => pages.map((page) => [page.path, page.content])),
    'wiki.determinism',
  )
})

// ===========================================================================
// Suite: 书级思维导图
// ===========================================================================

const bookMindmapSuite = currentSuite('book-mindmap', '书级思维导图')

await runCase(bookMindmapSuite, 'book-mindmap.shape', '深度、截断与顺序', () => {
  const book = booksFixture.books[0]
  const input = {
    bookTitle: book.title,
    chapters: book.chapters.map((chapter) => ({
      idx: chapter.index,
      title: chapter.title,
      concepts: chapter.concepts.map((concept) => ({
        name: concept.name,
        importance: concept.importance,
        points: concept.points,
      })),
    })),
  }
  const markdown = K.buildBookMindmap(input)
  const h1 = markdown.split('\n').filter((line) => line.startsWith('# '))
  const h2 = markdown.split('\n').filter((line) => line.startsWith('## '))
  const h3 = markdown.split('\n').filter((line) => line.startsWith('### '))
  assertEqual(h1.length, 1, 'book-mindmap.root')
  assertEqual(h2.length, book.chapters.length, 'book-mindmap.chapters')
  assert(h3.length <= book.chapters.length * K.MINDMAP_CONCEPT_LIMIT, 'book-mindmap.conceptLimit')
  assertEqual(K.MINDMAP_DEPTH, 3, 'book-mindmap.depth')
  for (const section of markdown.split('### ').slice(1)) {
    const lines = section.split('\n')
    assert(lines.filter((line) => line.startsWith('- ')).length <= K.MINDMAP_POINT_LIMIT, 'book-mindmap.pointLimit')
  }
  const empty = K.buildBookMindmap({ bookTitle: '空书', chapters: [] })
  assertEqual(empty, '# 空书\n', 'book-mindmap.emptyFallback')
})

await runCase(bookMindmapSuite, 'book-mindmap.determinism', '两次生成字节一致', () => {
  const book = booksFixture.books[1]
  const input = {
    bookTitle: book.title,
    chapters: book.chapters
      .map((chapter) => ({
        idx: chapter.index,
        title: chapter.title,
        concepts: chapter.concepts.map((concept) => ({ name: concept.name, importance: concept.importance, points: concept.points })),
      }))
      .reverse(),
  }
  const first = K.buildBookMindmap(input)
  const second = K.buildBookMindmap(input)
  assertEqual(first, second, 'book-mindmap.determinism')
  assert(first.indexOf('## 监督学习') < first.indexOf('## 无监督学习'), 'book-mindmap.chapterOrder')
})

// ===========================================================================
// Suite: 领域主题计划
// ===========================================================================

const planSuite = currentSuite('topic-plan', '领域主题计划')

await runCase(planSuite, 'plan.shape', '主题数量与 pin/exclude', () => {
  assert(domainPlan.topics.length >= 4, 'plan.topicCount', `只有 ${domainPlan.topics.length} 个主题`)
  const assigned = new Set(domainPlan.topics.flatMap((topic) => topic.entityIds))
  assert(assigned.has('e-model-evaluation'), 'plan.pinMustAppear')
  assert(domainPlan.excludedEntityIds.includes('e-confusion-matrix'), 'plan.excludeListed')
  assert(!assigned.has('e-confusion-matrix'), 'plan.excludeAbsent')
  for (const topic of domainPlan.topics) {
    assert(topic.entityIds.length >= 2, 'plan.minEntities', topic.slug)
    assert(topic.slug.trim() !== '', 'plan.slug', topic.title)
  }
  assertEqual(new Set(domainPlan.topics.map((topic) => topic.slug)).size, domainPlan.topics.length, 'plan.uniqueSlug')
})

await runCase(planSuite, 'plan.determinism', '同输入与乱序输入结果一致', () => {
  const again = K.buildTopicPlan(domainInput.planInput)
  assertEqual(stableJson(again), stableJson(domainPlan), 'plan.determinism')
  const shuffled = {
    ...domainInput.planInput,
    entities: [...domainInput.planInput.entities].reverse(),
    relations: [...domainInput.planInput.relations].reverse(),
  }
  const shuffledPlan = K.buildTopicPlan(shuffled)
  assertEqual(stableJson(shuffledPlan.topics), stableJson(domainPlan.topics), 'plan.orderIndependent')
})

await runCase(planSuite, 'plan.stability', '上版主题复用时 Jaccard≥0.5', () => {
  const next = K.buildTopicPlan({ ...domainInput.planInput, previous: domainPlan.topics })
  assertEqual(next.topics.length, domainPlan.topics.length, 'plan.stabilityCount')
  for (const topic of next.topics) {
    const match = domainPlan.topics.find((previous) => previous.slug === topic.slug)
    assert(Boolean(match), 'plan.slugReused', topic.slug)
    assert(K.topicJaccard(topic, match) >= K.TOPIC_STABILITY_THRESHOLD, 'plan.jaccard', topic.slug)
  }
})

// ===========================================================================
// Suite: 领域页
// ===========================================================================

const domainPageSuite = currentSuite('domain-pages', '领域页与领域导图')

await runCase(domainPageSuite, 'domain.overview', '概览七节与排除生效', () => {
  for (const section of K.DOMAIN_INDEX_SECTIONS) {
    assert(domainIndexPage.content.includes(`## ${section}`), 'domain.overviewSections', section)
  }
  assert(domainIndexPage.content.includes('机器学习'), 'domain.overviewTitle')
  const coreSection = domainIndexPage.content.split('## 核心概念')[1]?.split('\n## ')[0] ?? ''
  assert(!coreSection.includes('entity:e-confusion-matrix'), 'domain.overviewExcluded')
  assert(coreSection.includes('entity:e-overfitting'), 'domain.overviewIncluded')
  const expectedConcepts = domainInput.entities.length - domainInput.excludedEntityIds.length
  assert(
    domainIndexPage.content.includes(`- 概念：${expectedConcepts}`),
    'domain.overviewConceptCount',
    String(expectedConcepts),
  )
  const again = K.synthesizeDomainOverview(domainOverviewParams)
  assertEqual(again.content, domainIndexPage.content, 'domain.overviewDeterministic')
  assertEqual(domainIndexPage.path, K.DOMAIN_INDEX_PATH, 'domain.overviewPath')
})

await runCase(domainPageSuite, 'domain.topics', '主题页引用率与降级', () => {
  assertEqual(domainCompile.pages.length, domainPlan.topics.length, 'domain.topicPages')
  const degraded = domainCompile.reports.filter((report) => report.degraded)
  assertEqual(degraded.length, 1, 'domain.degradedCount')
  assertEqual(degraded[0].degradedMarker, K.SYNTHESIS_DEGRADED_MARKER, 'domain.degradedMarker')
  for (const report of domainCompile.reports) {
    if (report.degraded) continue
    assertEqual(report.citationRate, 1, 'domain.citationRate', report.slug)
    assertEqual(report.acceptedCount, 1, 'domain.acceptedClaims', report.slug)
  }
  const page = domainCompile.pages[0]
  assert(page.content.startsWith('---\n'), 'domain.degradedFrontMatter')
  assert(page.path.startsWith('topics/') && page.path.endsWith('.md'), 'domain.topicPath', page.path)
})

await runCase(domainPageSuite, 'domain.comparison', '对照页四节与引用', () => {
  assertEqual(domainComparison.pages.length, 1, 'domain.comparisonCount')
  const page = domainComparison.pages[0]
  for (const section of ['左侧：过拟合', '右侧：正则化', '差异点', '证据与出处']) {
    assert(page.content.includes(section), 'domain.comparisonSections', section)
  }
  assert(page.content.includes('证据：'), 'domain.comparisonCitation')
  assert(
    page.content.includes(evidenceForEntity('e-overfitting', 'book_ml')) &&
      page.content.includes(evidenceForEntity('e-regularization', 'book_stats')),
    'domain.comparisonEvidenceIds',
  )
  assert(page.content.includes('过拟合是现象'), 'domain.comparisonRuleDifferences')
})

await runCase(domainPageSuite, 'domain.open-questions', '开放问题与缺失证据', () => {
  for (const section of K.DOMAIN_OPEN_QUESTION_SECTIONS) {
    assert(domainOpenQuestions.content.includes(`## ${section}`), 'domain.openQuestionSections', section)
  }
  assert(domainOpenQuestions.content.includes('缺少证据'), 'domain.missingEvidence')
  assert(domainOpenQuestions.content.includes('正则化强度'), 'domain.openQuestionList')
  assert(domainOpenQuestions.content.includes('- 冲突：2'), 'domain.conflictCount')
  assert(domainOpenQuestions.path === K.DOMAIN_OPEN_QUESTIONS_PATH, 'domain.openQuestionPath')
})

await runCase(domainPageSuite, 'domain.mindmap', '领域导图确定性与降级', () => {
  const again = buildDomainMindmapText()
  assertEqual(again, domainMindmapText, 'domain.mindmapDeterminism')
  assert(domainMindmapText.startsWith('# 机器学习\n'), 'domain.mindmapRoot')
  assertEqual(domainMindmapText.split('\n').filter((line) => line.startsWith('## ')).length, domainPlan.topics.length, 'domain.mindmapTopics')
  const deep = domainMindmapText.split('\n').filter((line) => line.startsWith('#### '))
  assert(deep.length > 0, 'domain.mindmapBookLevel')
  assert(!domainMindmapText.includes('##### '), 'domain.mindmapMaxDepth')
  const emptyTopic = K.buildDomainMindmap({
    domainTitle: '空领域',
    topics: [{ slug: 'empty', title: '空主题', entityIds: [] }],
  })
  assert(emptyTopic.includes(K.DOMAIN_MINDMAP_EMPTY_TOPIC), 'domain.mindmapEmptyTopic')
  assertEqual(K.DOMAIN_MINDMAP_DEPTH, 3, 'domain.mindmapDepthConstant')
  assert(domainMindmapText.split('\n').filter((line) => line.startsWith('### ')).length <= domainPlan.topics.length * K.DOMAIN_MINDMAP_ENTITY_LIMIT, 'domain.mindmapEntityLimit')
})

await runCase(domainPageSuite, 'domain.compile-determinism', '领域编译两次一致', async () => {
  const again = await K.compileDomainTopics({
    input: domainInput,
    port: synthesisPort,
    evidenceByTopic: topicEvidence,
  })
  assertEqual(
    stableJson(again.pages.map((page) => [page.path, page.content])),
    stableJson(domainCompile.pages.map((page) => [page.path, page.content])),
    'domain.compileDeterminism',
  )
})

// ===========================================================================
// Suite: 综合校验
// ===========================================================================

const synthesisSuite = currentSuite('synthesis', '论断校验与降级')

await runCase(synthesisSuite, 'synthesis.fabricated', '伪造证据被拒', () => {
  const evidence = [{ id: 'e-probability|book_stats|0', text: '概率描述不确定性。' }]
  const result = K.validateClaims(
    [
      { text: '概率是基础。', evidence: ['e-fake|book_ml|9'] },
      { text: '概率描述不确定性。', evidence: ['e-probability|book_stats|0'] },
    ],
    evidence,
  )
  assertEqual(result.droppedCount, 1, 'synthesis.fabricatedDropped')
  assertEqual(result.dropped[0].droppedReason, 'unknown_evidence', 'synthesis.dropReason')
  assertEqual(result.acceptedCount, 1, 'synthesis.acceptedKept')
})

await runCase(synthesisSuite, 'synthesis.numbers', '无来源数字被拒', () => {
  const evidence = [{ id: 'e-loss|book_ml|0', text: '平方损失对大误差更敏感。' }]
  const result = K.validateClaims(
    [
      { text: '平方损失在 95% 的场景更稳。', evidence: ['e-loss|book_ml|0'] },
      { text: '平方损失对大误差更敏感。', evidence: ['e-loss|book_ml|0'] },
    ],
    evidence,
  )
  assertEqual(result.dropped[0]?.droppedReason, 'number_without_source', 'synthesis.numberDropped')
  assertEqual(result.acceptedCount, 1, 'synthesis.numberAccepted')
})

await runCase(synthesisSuite, 'synthesis.citation', '主题页固定节与引用率', () => {
  const topic = { slug: 'probability', title: '概率' }
  const claims = [
    { text: '概率在成员书中都有定义。', evidence: ['e-probability|book_stats|0'], section: '共识' },
    { text: '没有证据的论断不应出现。', evidence: [], section: '共识' },
  ]
  const validated = K.validateClaims(claims, [{ id: 'e-probability|book_stats|0', text: '概率描述不确定性。' }])
  const page = K.renderTopicPage(topic, validated.accepted)
  for (const section of K.TOPIC_SECTIONS) {
    assert(page.includes(`## ${section}`), 'synthesis.topicSections', section)
  }
  assert(!page.includes('没有证据的论断'), 'synthesis.uncitedDropped')
  assertEqual(validated.citationRate, 1, 'synthesis.citationRate')
})

await runCase(synthesisSuite, 'synthesis.degrade', '证据缺失 >30% 触发清单页', () => {
  const page = K.degradeToEvidenceList(
    { slug: 'clustering', title: '聚类' },
    [
      { id: 'e-clustering|book_ml|2', text: '聚类按相似度分组。' },
      { id: 'e-kmeans|book_ml|2', text: 'k均值交替分配与更新。' },
      { id: 'e-missing-a|book_ml|9', missing: true },
      { id: 'e-missing-b|book_ml|9', missing: true },
    ],
  )
  assertEqual(page.degraded, true, 'synthesis.degradeFlag')
  assertEqual(page.degradedMarker, K.SYNTHESIS_DEGRADED_MARKER, 'synthesis.degradeMarker')
  assert(page.missingRatio > K.EVIDENCE_MISSING_THRESHOLD, 'synthesis.missingRatio')
  assert(page.markdown.includes(K.SYNTHESIS_DEGRADED_MARKER), 'synthesis.degradeFrontMatter')
  const safe = K.degradeToEvidenceList(
    { slug: 'safe', title: '安全' },
    [{ id: 'e-probability|book_stats|0', text: '概率描述不确定性。' }],
  )
  assertEqual(safe.degraded, false, 'synthesis.noFalseDegrade')
})

// ===========================================================================
// Suite: 实体合并歧义
// ===========================================================================

const entitySuite = currentSuite('entities', '实体合并与歧义判定')

await runCase(entitySuite, 'entities.alias-bridge', '别名桥接合并', () => {
  const result = K.mergeEntities([
    { localId: 'c1', name: '偏差方差权衡', type: 'concept', aliases: ['偏差-方差'], sourceCfis: ['a'], confidence: 0.9 },
    { localId: 'c2', name: 'bias-variance tradeoff', type: 'concept', aliases: ['偏差方差权衡'], sourceCfis: ['b'], confidence: 0.8 },
    { localId: 'c3', name: '概率', type: 'concept', sourceCfis: ['c'], confidence: 0.9 },
  ])
  assertEqual(result.entities.length, 2, 'entities.mergedCount')
  const merged = result.entities.find((entity) => entity.aliases.includes('偏差-方差'))
  assert(Boolean(merged), 'entities.aliasKept')
  assertEqual(result.mapping.get('c1'), result.mapping.get('c2'), 'entities.mappingSame')
  assertEqual(result.mapping.get('c1') === result.mapping.get('c3'), false, 'entities.mappingDistinct')
})

await runCase(entitySuite, 'entities.candidates', '相似实体对与阈值', () => {
  const base = K.mergeEntities([
    { localId: 'a', name: '偏差方差权衡', type: 'concept', sourceCfis: ['s1'], confidence: 0.9 },
    { localId: 'b', name: '偏差方差权衡法', type: 'concept', sourceCfis: ['s2'], confidence: 0.9 },
    { localId: 'c', name: '统计学家', type: 'person', sourceCfis: ['s3'], confidence: 0.9 },
  ])
  const pairs = K.similarEntityPairs(base.entities)
  assertEqual(pairs.length, 1, 'entities.pairCount')
  assert(pairs[0].similarity > 0.5, 'entities.similarity', String(pairs[0].similarity))

  const low = K.applyEntityMergeDecisions(base, [
    { leftId: pairs[0].leftId, rightId: pairs[0].rightId, same: true, confidence: 0.72 },
  ])
  assertEqual(low.entities.length, base.entities.length, 'entities.lowConfidenceKept')

  const high = K.applyEntityMergeDecisions(base, [
    { leftId: pairs[0].leftId, rightId: pairs[0].rightId, same: true, confidence: 0.9 },
  ])
  assertEqual(high.entities.length, base.entities.length - 1, 'entities.highConfidenceMerged')
})

await runCase(entitySuite, 'entities.normalize', '名称归一与关系规整', () => {
  assertEqual(K.normalizeEntityName('《机器学习》（第 2 版）'), K.normalizeEntityName('机器学习 第2版'), 'entities.nameNormalize')
  assertEqual(K.normalizeEntityName('Probability'), 'probability', 'entities.caseNormalize')
  assertEqual(K.normalizeRelationType('Depends On').preferred, false, 'entities.unknownTypeKept')
  assertEqual(K.normalizeRelationType(' 用 于 ').type, '应用', 'entities.synonymMapped')
  const merged = K.mergeRelations(
    [
      { srcLocalId: 'a', dstLocalId: 'b', type: '前置', provenanceCfis: ['x'] },
      { srcLocalId: 'a', dstLocalId: 'b', type: '前置', provenanceCfis: [] },
      { srcLocalId: 'a', dstLocalId: 'a', type: '前置', provenanceCfis: ['y'] },
      { srcLocalId: 'a', dstLocalId: 'missing', type: '前置', provenanceCfis: ['z'] },
    ],
    new Map([
      ['a', 'e-a'],
      ['b', 'e-b'],
    ]),
  )
  assertEqual(merged.relations.length, 1, 'entities.relationMerged')
  assertEqual(merged.discarded.missingProvenance, 1, 'entities.missingProvenance')
  assertEqual(merged.discarded.selfLoop, 1, 'entities.selfLoop')
  assertEqual(merged.discarded.unresolvedEndpoint, 1, 'entities.unresolvedEndpoint')
})

// ===========================================================================
// Suite: 抽取质量评测（真值来自 Agent 撰写书稿的章节双链）
// ===========================================================================

const extractionSuite = currentSuite('extraction', '概念/关系抽取打分器')

const goldRelations = extractionGold.relations
const goldConcepts = extractionGold.concepts
const goldMentions = extractionGold.mentions
const conceptNames = new Set(goldConcepts.map((item) => K.normalizeConceptKey(item.name)))
const perfectRelations = goldRelations.map((item) => ({
  src: item.src,
  dst: item.dst,
  type: item.type ?? '关联',
}))
const directedGold = goldRelations.filter((item) => item.direction === 'directed')
const typedGold = goldRelations.filter((item) => item.type !== null)

await runCase(extractionSuite, 'extraction.gold-shape', '真值集结构与口径', () => {
  assert(goldConcepts.length >= 60, 'gold.conceptCount', `只有 ${goldConcepts.length} 个概念`)
  assert(goldRelations.length >= 20, 'gold.relationCount', `只有 ${goldRelations.length} 条关系`)
  assert(typedGold.length >= 10, 'gold.typedCount', `只有 ${typedGold.length} 条可判类型`)
  assert(goldMentions.length > goldRelations.length, 'gold.mentionsSeparated')
  const studyMaterial = /题库|八股|速查|术语表|工具箱|思考题|习题/
  for (const item of [...goldRelations, ...goldMentions]) {
    assert(conceptNames.has(K.normalizeConceptKey(item.src)), 'gold.srcIsConcept', item.src)
    assert(conceptNames.has(K.normalizeConceptKey(item.dst)), 'gold.dstIsConcept', item.dst)
    assert(!studyMaterial.test(item.src + item.dst), 'gold.noStudyMaterial', `${item.src}/${item.dst}`)
    assert(
      K.normalizeConceptKey(item.src) !== K.normalizeConceptKey(item.dst),
      'gold.noSelfLoop',
      item.src,
    )
    assert(['directed', 'symmetric'].includes(item.direction), 'gold.direction', item.id)
  }
  // 同一对概念不能同时存在两个方向的有向真值。
  const directedPairs = new Map()
  for (const item of directedGold) {
    const left = K.normalizeConceptKey(item.src)
    const right = K.normalizeConceptKey(item.dst)
    const pair = left < right ? `${left}|${right}` : `${right}|${left}`
    const prior = directedPairs.get(pair)
    assert(prior === undefined || prior === `${left}|${right}`, 'gold.noContradiction', pair)
    directedPairs.set(pair, `${left}|${right}`)
  }
})

await runCase(extractionSuite, 'extraction.perfect', '真值自身打分满分', () => {
  const metrics = K.evaluateRelationExtraction(goldRelations, perfectRelations)
  assertEqual(metrics.matched, goldRelations.length, 'extraction.perfectMatched')
  assertEqual(metrics.precision, 1, 'extraction.perfectPrecision')
  assertEqual(metrics.recall, 1, 'extraction.perfectRecall')
  assertEqual(metrics.f1, 1, 'extraction.perfectF1')
  assertEqual(metrics.typeChecked, typedGold.length, 'extraction.perfectTypeChecked')
  assertEqual(metrics.typeAccuracy, 1, 'extraction.perfectTypeAccuracy')
  assertEqual(metrics.reversed, 0, 'extraction.perfectReversed')
  assertEqual(metrics.extra.length, 0, 'extraction.perfectNoExtra')
})

await runCase(extractionSuite, 'extraction.reversed', '有向关系写反被扣召回并单列', () => {
  const flipped = goldRelations.map((item) => ({
    src: item.dst,
    dst: item.src,
    type: item.type ?? '关联',
  }))
  const metrics = K.evaluateRelationExtraction(goldRelations, flipped)
  assertEqual(metrics.reversed, directedGold.length, 'extraction.reversedCount')
  assertEqual(
    metrics.matched,
    goldRelations.length - directedGold.length,
    'extraction.symmetricStillMatched',
  )
  assert(metrics.recall < 1, 'extraction.reversedRecallDrops', String(metrics.recall))
})

await runCase(extractionSuite, 'extraction.half-missed', '漏一半召回为 0.5', () => {
  const half = perfectRelations.filter((_, index) => index % 2 === 0)
  const metrics = K.evaluateRelationExtraction(goldRelations, half)
  assertEqual(metrics.precision, 1, 'extraction.halfPrecision')
  assertEqual(metrics.recall, half.length / goldRelations.length, 'extraction.halfRecall')
  assertEqual(metrics.missed.length, goldRelations.length - half.length, 'extraction.halfMissed')
})

await runCase(extractionSuite, 'extraction.wrong-type', '类型写错只扣类型准确率', () => {
  const wrongType = goldRelations.map((item) => ({
    src: item.src,
    dst: item.dst,
    type: item.type === '前置' ? '包含' : '前置',
  }))
  const metrics = K.evaluateRelationExtraction(goldRelations, wrongType)
  assertEqual(metrics.matched, goldRelations.length, 'extraction.wrongTypeExistence')
  assertEqual(metrics.typeCorrect, 0, 'extraction.wrongTypeCorrect')
  assertEqual(metrics.typeAccuracy, 0, 'extraction.wrongTypeAccuracy')
})

await runCase(extractionSuite, 'extraction.mentions-not-required', '裸引用不计入召回', () => {
  const mentionPredictions = goldMentions.map((item) => ({
    src: item.src,
    dst: item.dst,
    type: '关联',
  }))
  const pairOf = (item) => {
    const left = K.normalizeConceptKey(item.src)
    const right = K.normalizeConceptKey(item.dst)
    return left < right ? `${left}|${right}` : `${right}|${left}`
  }
  const orderedOf = (item) =>
    `${K.normalizeConceptKey(item.src)}|${K.normalizeConceptKey(item.dst)}`
  const mentionPairs = new Set(goldMentions.map(pairOf))
  const mentionOrdered = new Set(goldMentions.map(orderedOf))
  // 同一对概念可能既被别处裸引用、又在本章关系段落被断言。
  // 只预测裸引用时命中的恰好是这部分交集：对称真值看无序对，有向真值还要求方向一致。
  const overlap = goldRelations.filter((item) =>
    item.direction === 'symmetric'
      ? mentionPairs.has(pairOf(item))
      : mentionOrdered.has(orderedOf(item)),
  ).length
  const metrics = K.evaluateRelationExtraction(goldRelations, mentionPredictions)
  assertEqual(metrics.gold, goldRelations.length, 'extraction.mentionGoldUnchanged')
  assertEqual(metrics.matched, overlap, 'extraction.mentionOverlapOnly')
  assert(overlap < goldRelations.length, 'extraction.mentionNotFullCoverage', String(overlap))
  assert(metrics.recall < 1, 'extraction.mentionRecallBelowOne', String(metrics.recall))
  assert(metrics.extra.length > 0, 'extraction.mentionExtraCounted')
})

await runCase(extractionSuite, 'extraction.empty', '空预测全零且不产生 NaN', () => {
  const relations = K.evaluateRelationExtraction(goldRelations, [])
  const concepts = K.evaluateConceptExtraction(goldConcepts, [])
  for (const value of [relations.precision, relations.recall, relations.f1, relations.typeAccuracy]) {
    assert(Number.isFinite(value), 'extraction.emptyFinite', String(value))
  }
  assertEqual(relations.matched, 0, 'extraction.emptyRelationMatched')
  assertEqual(concepts.matched, 0, 'extraction.emptyConceptMatched')
  assertEqual(concepts.missed.length, goldConcepts.length, 'extraction.emptyConceptMissed')
})

await runCase(extractionSuite, 'extraction.concept-alias', '概念按章名与编码别名命中', () => {
  const perfect = K.evaluateConceptExtraction(goldConcepts, goldConcepts.map((item) => item.name))
  assertEqual(perfect.recall, 1, 'extraction.conceptPerfectRecall')
  assertEqual(perfect.precision, 1, 'extraction.conceptPerfectPrecision')
  const byCode = goldConcepts.filter((item) => item.aliases.some((alias) => /^L\d+-\d+$/.test(alias)))
  assert(byCode.length >= 20, 'extraction.conceptCodeCoverage', String(byCode.length))
  const codeNames = byCode.map((item) => item.aliases.find((alias) => /^L\d+-\d+$/.test(alias)))
  const metrics = K.evaluateConceptExtraction(goldConcepts, codeNames)
  assertEqual(metrics.matched, byCode.length, 'extraction.conceptCodeMatched')
})

await runCase(extractionSuite, 'extraction.determinism', '同输入两次打分一致', () => {
  const first = K.evaluateRelationExtraction(goldRelations, perfectRelations)
  const second = K.evaluateRelationExtraction(goldRelations, perfectRelations)
  assertEqual(stableJson(first), stableJson(second), 'extraction.determinism')
})

// ===========================================================================
// Suite: 变更单
// ===========================================================================

const changesetSuite = currentSuite('changesets', '变更单 op 集')

await runCase(changesetSuite, 'changesets.rust-contract', 'Rust op 白名单与高风险集合', () => {
  assertEqual(rustOpNames.length, 16, 'changesets.rustOpCount')
  assertEqual(rustHighRiskOps.length, 4, 'changesets.rustHighRiskCount')
  assertEqual(rustResolutionKinds.length, 5, 'changesets.rustResolutionCount')
  assertEqual(rustConfirmCount, 11, 'changesets.confirmCount')
  assertEqual(rustMaxOps, 50, 'changesets.maxOps')
  assertDeepEqual(changesetsFixture.highRiskOps.slice().sort(), rustHighRiskOps, 'changesets.highRiskMatch')
})

await runCase(changesetSuite, 'changesets.coverage', '20 组覆盖 16 类 op', () => {
  assertEqual(changesetsFixture.changesets.length, 20, 'changesets.count')
  const used = unique(changesetsFixture.changesets.flatMap((changeset) => changeset.ops.map((op) => op.op))).sort()
  assertDeepEqual(used, rustOpNames, 'changesets.opCoverage')
  const ids = changesetsFixture.changesets.map((changeset) => changeset.id)
  assertEqual(new Set(ids).size, ids.length, 'changesets.uniqueIds')
})

await runCase(changesetSuite, 'changesets.valid', '每组 op 通过 Rust 校验镜像', () => {
  for (const changeset of changesetsFixture.changesets) {
    const { problems, requiresConfirm } = validateChangeSet(changeset)
    assertEqual(problems.length, 0, `changesets.valid:${changeset.id}`)
    assertEqual(requiresConfirm, changeset.expect.requiresConfirm, `changesets.confirm:${changeset.id}`)
    assertEqual(changeset.ops.length, changeset.expect.opCount, `changesets.opCount:${changeset.id}`)
    assertEqual(
      changeset.ops.some((op) => changesetsFixture.highRiskOps.includes(op.op)),
      changeset.expect.highRisk,
      `changesets.highRisk:${changeset.id}`,
    )
  }
  const boundary = changesetsFixture.changesets.find((item) => item.id === 'cs19-boundary-ten')
  const batch = changesetsFixture.changesets.find((item) => item.id === 'cs20-batch-twelve')
  assertEqual(requiresConfirmFor(boundary.ops), false, 'changesets.boundaryTen')
  assertEqual(requiresConfirmFor(batch.ops), true, 'changesets.batchTwelve')
  assertEqual(batch.ops.length > rustConfirmCount, true, 'changesets.overEleven')
})

await runCase(changesetSuite, 'changesets.reject', '未知 op/scope 与上限被拒', () => {
  const problems = []
  validateOpPayload({ op: 'domain.delete', domain: 'd1' }, problems)
  assert(problems.some((item) => item.includes('未知 op')), 'changesets.rejectUnknownOp')
  const scopeProblems = []
  validateOpPayload({ op: 'compile.start', scope: 'library', ownerId: 'b1' }, scopeProblems)
  assert(scopeProblems.some((item) => item.includes('整库')), 'changesets.rejectLibraryCompile')
  const badWeight = []
  validateOpPayload(
    { op: 'relation.upsert', src: 'a', dst: 'b', type: '前置', weight: 0, provenance: ['x'] },
    badWeight,
  )
  assert(badWeight.length > 0, 'changesets.rejectZeroWeight')
  const tooMany = []
  validateOpPayload({ op: 'domain.pin_concepts', domain: 'd1', mode: 'pin', entities: Array.from({ length: 201 }, (_, i) => `e-${i}`) }, tooMany)
  assert(tooMany.some((item) => item.includes('概念数量不合法')), 'changesets.rejectEntityLimit')
})

// ===========================================================================
// Suite: 冲突
// ===========================================================================

const conflictSuite = currentSuite('conflicts', '冲突检测与解决夹具')

await runCase(conflictSuite, 'conflicts.coverage', '10 条覆盖五类冲突', () => {
  assertEqual(conflictsFixture.conflicts.length, 10, 'conflicts.count')
  const kinds = unique(conflictsFixture.conflicts.map((conflict) => conflict.kind)).sort()
  assertDeepEqual(
    kinds,
    ['alias_collision', 'attribution_mismatch', 'definition_divergence', 'entity_identity', 'relation_contradiction'],
    'conflicts.kinds',
  )
})

await runCase(conflictSuite, 'conflicts.fields', '左右两侧字段与严重度', () => {
  const required = {
    definition_divergence: ['entityId', 'bookId', 'definition'],
    relation_contradiction: ['src', 'dst', 'type'],
    attribution_mismatch: ['entityId', 'bookId', 'attributedTo'],
    alias_collision: ['entityId', 'field', 'term'],
    entity_identity: ['entityId', 'name'],
  }
  for (const conflict of conflictsFixture.conflicts) {
    assertEqual(
      conflict.severity,
      conflictsFixture.severityByKind[conflict.kind],
      `conflicts.severity:${conflict.id}`,
    )
    for (const side of ['left', 'right']) {
      for (const field of required[conflict.kind]) {
        assert(
          conflict[side][field] !== undefined && String(conflict[side][field]).trim() !== '',
          `conflicts.field:${conflict.id}`,
          `${side}.${field}`,
        )
      }
    }
    assert(conflict.expect.evidenceOnBothSides, `conflicts.evidence:${conflict.id}`)
  }
})

await runCase(conflictSuite, 'conflicts.detection-key', 'detection_key 与 Rust 公式一致', () => {
  for (const conflict of conflictsFixture.conflicts) {
    if (conflict.detectionKey === null) {
      assertEqual(conflict.kind === 'attribution_mismatch' || conflict.kind === 'entity_identity', true, `conflicts.keyGap:${conflict.id}`)
      continue
    }
    let key = null
    if (conflict.kind === 'definition_divergence') {
      const books = [conflict.left.bookId, conflict.right.bookId].sort()
      key = `definition_divergence|${conflict.scope}|${conflict.ownerId}|${conflict.subjectKey}|${books[0]}|${books[1]}`
    } else if (conflict.kind === 'relation_contradiction') {
      const pair = [conflict.left.src, conflict.left.dst].sort()
      key = `relation_contradiction|${conflict.scope}|${conflict.ownerId}|${conflict.left.type}|${pair[0]}|${pair[1]}`
    } else if (conflict.kind === 'alias_collision') {
      const ids = [conflict.left.entityId, conflict.right.entityId].sort()
      const term = [...conflict.subjectKey].filter((char) => /[\p{L}\p{N}]/u.test(char)).join('').toLowerCase()
      key = `alias_collision|${conflict.scope}|${conflict.ownerId}|${term}|${ids[0]}|${ids[1]}`
    }
    assert(Boolean(key), `conflicts.keyFormula:${conflict.id}`)
    assertEqual(sha256(key), conflict.detectionKey, `conflicts.detectionKey:${conflict.id}`)
  }
})

await runCase(conflictSuite, 'conflicts.resolution', '五种解决方式与状态', () => {
  const resolvedKinds = unique(conflictsFixture.conflicts.map((conflict) => conflict.expect.resolutionKind))
  for (const kind of resolvedKinds) {
    assert(rustResolutionKinds.includes(kind), 'conflicts.resolutionKind', kind)
  }
  assertEqual(resolvedKinds.length, 5, 'conflicts.allResolutionKinds')
  for (const conflict of conflictsFixture.conflicts) {
    const expected = conflict.expect.resolutionKind === 'dismiss' ? 'dismissed' : 'resolved'
    assertEqual(conflict.expect.statusAfter, expected, `conflicts.statusAfter:${conflict.id}`)
  }
  const alias = conflictsFixture.conflicts.find((conflict) => conflict.kind === 'alias_collision')
  assertEqual(conflictsFixture.severityByKind.alias_collision, 'medium', 'conflicts.aliasSeverityMirror')
  if (conflictsFixture.technicalDocSeverityByKind.alias_collision !== conflictsFixture.severityByKind.alias_collision) {
    contractNotes.push({
      area: 'conflicts.severity',
      detail:
        'TECHNICAL §11.1 标注 alias_collision 为 high，但 knowledge_changes.rs 实际写入 medium；夹具按代码取值。',
    })
  }
  if (conflictsFixture.technicalDocSeverityByKind.entity_identity !== conflictsFixture.severityByKind.entity_identity) {
    contractNotes.push({
      area: 'conflicts.severity',
      detail:
        'TECHNICAL §11.1 标注 entity_identity 为 low，但 knowledge_changes.rs 的合并笔记冲突写入 medium；夹具按代码取值。',
    })
  }
  if (alias) {
    const hasDetection = rustSource.includes('"attribution_mismatch"')
    contractNotes.push({
      area: 'conflicts.attribution_mismatch',
      detail: hasDetection
        ? 'attribution_mismatch 已出现在 Rust 源码中，请确认检测路径。'
        : 'attribution_mismatch 只在 db.rs CHECK 与 UI 类型里出现，Rust 尚无检测函数；夹具只校验契约形状，不声称已检出。',
    })
  }
})

// ===========================================================================
// Suite: 检索
// ===========================================================================

const searchSuite = currentSuite('search', '检索夹具与 FTS')

await runCase(searchSuite, 'search.structure', '50 条查询结构与覆盖', () => {
  const queries = queriesFixture.queries
  assertEqual(queries.length, 50, 'search.queryCount')
  const ids = queries.map((query) => query.id)
  assertEqual(new Set(ids).size, ids.length, 'search.uniqueIds')
  const validScopes = new Set(['library', 'book', 'domain'])
  for (const query of queries) {
    assert(validScopes.has(query.scope), 'search.scope', `${query.id}: ${query.scope}`)
    assert(query.query.trim() !== '', 'search.queryText', query.id)
    if (query.scope !== 'library') {
      assert(Boolean(query.ownerId), 'search.ownerId', query.id)
    }
    const expect = query.expect
    assert(
      expect.none === true || (expect.paths ?? []).length > 0 || (expect.prefixes ?? []).length > 0,
      'search.expectation',
      query.id,
    )
    for (const target of expect.paths ?? []) {
      assert(corpusByPath.has(target), 'search.expectedPathExists', `${query.id}: ${target}`)
    }
    for (const target of expect.notPaths ?? []) {
      assert(corpusByPath.has(target), 'search.notPathExists', `${query.id}: ${target}`)
    }
  }
  const zh = queries.filter((query) => query.tags.includes('zh')).length
  const alias = queries.filter((query) => query.tags.includes('alias')).length
  const cross = queries.filter((query) => query.tags.includes('cross-book')).length
  const domain = queries.filter((query) => query.tags.includes('domain')).length
  const none = queries.filter((query) => query.tags.includes('no-result')).length
  const isolation = queries.filter((query) => query.tags.includes('isolation')).length
  assert(zh >= 40, 'search.zhCoverage', `${zh} < 40`)
  assert(alias >= 8, 'search.aliasCoverage', `${alias} < 8`)
  assert(cross >= 8, 'search.crossBookCoverage', `${cross} < 8`)
  assert(domain >= 8, 'search.domainCoverage', `${domain} < 8`)
  assert(none >= 6, 'search.noResultCoverage', `${none} < 6`)
  assert(isolation >= 2, 'search.isolationCoverage', `${isolation} < 2`)
})

await runCase(searchSuite, 'search.fts-probe', 'FTS5 与中文切分探测', () => {
  if (!fts.available) {
    assert(fts.mode === 'substring-fallback', 'search.fallbackMode')
    degradations.push({
      capability: 'search-cjk',
      available: false,
      mode: 'substring-fallback',
      detail: '未执行 SQLite FTS5 用例；中文命中改由子串匹配证明夹具自洽。',
    })
    return
  }
  assertEqual(fts.cjkSegmentationRequired, true, 'search.cjkSegmentationRequired')
  assert(fts.detail.includes('FTS5'), 'search.ftsDetail')
})

for (const query of queriesFixture.queries) {
  await runCase(searchSuite, `search.${query.id}`, `${query.scope}：${query.query}`, () => {
    const scoped = searchInScope(query)
    const expect = query.expect
    if (expect.none === true) {
      assertEqual(scoped.length, 0, 'search.expectNone', scoped.join('、'))
      return
    }
    for (const target of expect.paths ?? []) {
      assert(scoped.includes(target), 'search.expectHit', `${target}；实际 ${scoped.slice(0, 6).join('、')}`)
    }
    for (const prefix of expect.prefixes ?? []) {
      assert(scoped.some((hit) => hit.startsWith(prefix)), 'search.expectPrefix', `${prefix}；实际 ${scoped.slice(0, 6).join('、')}`)
    }
    for (const target of expect.notPaths ?? []) {
      assert(!scoped.includes(target), 'search.notPath', target)
    }
  })
}

await runCase(searchSuite, 'search.bound', '防剧透上界', () => {
  const bound = { chapterIndex: 1, charStart: 100 }
  assertEqual(K.withinBound({ id: 'a', score: 1, chapterIndex: 0 }, bound), true, 'search.boundEarlierChapter')
  assertEqual(K.withinBound({ id: 'b', score: 1, chapterIndex: 2 }, bound), false, 'search.boundLaterChapter')
  assertEqual(K.withinBound({ id: 'c', score: 1 }, bound), false, 'search.boundNoPosition')
  assertEqual(K.withinBound({ id: 'd', score: 1, chapterIndex: 1, charStart: 50 }, bound), true, 'search.boundWithinChapter')
  assertEqual(
    K.filterByUpperBound(
      [
        { id: 'a', score: 1, chapterIndex: 0 },
        { id: 'b', score: 1, chapterIndex: 2 },
        { id: 'c', score: 1 },
      ],
      bound,
    ).length,
    1,
    'search.boundFilter',
  )
})

// ===========================================================================
// Suite: 变式题（混合回顾）覆盖
// ===========================================================================

const quizSuite = currentSuite('quiz', '变式题覆盖')

const mixedCandidates = [
  { questionId: 'q1', entityId: 'e-probability', chapterId: 'stats-ch01', bookId: 'book_stats', form: 'definition', weak: true, stemHash: 's1' },
  { questionId: 'q2', entityId: 'e-conditional-probability', chapterId: 'stats-ch01', bookId: 'book_stats', form: 'comparison', dueAt: 1000, stemHash: 's2' },
  { questionId: 'q3', entityId: 'e-bayes', chapterId: 'stats-ch01', bookId: 'book_stats', form: 'mechanism', lastWrong: 500, stemHash: 's3' },
  { questionId: 'q4', entityId: 'e-overfitting', chapterId: 'stats-ch02', bookId: 'book_stats', form: 'application', weak: true, stemHash: 's4' },
  { questionId: 'q5', entityId: 'e-regularization', chapterId: 'stats-ch02', bookId: 'book_stats', form: 'definition', dueAt: 1000, stemHash: 's5' },
  { questionId: 'q6', entityId: 'e-bias-variance', chapterId: 'stats-ch02', bookId: 'book_stats', form: 'counterexample', lastWrong: 800, stemHash: 's6' },
  { questionId: 'q7', entityId: 'e-cross-validation', chapterId: 'stats-ch03', bookId: 'book_stats', form: 'mechanism', weak: true, stemHash: 's7' },
  { questionId: 'q8', entityId: 'e-confusion-matrix', chapterId: 'stats-ch03', bookId: 'book_stats', form: 'comparison', dueAt: 1000, stemHash: 's8' },
  { questionId: 'q9', entityId: 'e-model-evaluation', chapterId: 'stats-ch03', bookId: 'book_stats', form: 'application', lastWrong: 200, stemHash: 's9' },
  { questionId: 'q10', entityId: 'e-probability', chapterId: 'stats-ch01', bookId: 'book_stats', form: 'mechanism', stemHash: 's10' },
  { questionId: 'q11', entityId: 'e-bayes', chapterId: 'ml-ch01', bookId: 'book_ml', form: 'definition', weak: true, stemHash: 's11' },
  { questionId: 'q12', entityId: 'e-loss', chapterId: 'ml-ch02', bookId: 'book_ml', form: 'application', weak: true, stemHash: 's12' }
]

await runCase(quizSuite, 'quiz.mixed', '五题跨章与约束', () => {
  const plan = mixed.planMixedReview(mixedCandidates, { now: 2000, count: 5, seed: 'k5', bookId: 'book_stats' })
  assertEqual(plan.bookId, 'book_stats', 'quiz.book')
  assertEqual(plan.questions.length, 5, 'quiz.count')
  assert(plan.chapters.length >= mixed.MIXED_REVIEW_MIN_CHAPTERS, 'quiz.chapters', plan.chapters.join('、'))
  const perEntity = countBy(plan.questions.map((pick) => pick.entityId))
  for (const [entityId, count] of Object.entries(perEntity)) {
    assert(count <= mixed.MIXED_REVIEW_MAX_PER_ENTITY, 'quiz.entityCap', `${entityId}=${count}`)
  }
  for (let index = 1; index < plan.questions.length; index += 1) {
    assert(
      plan.questions[index].chapterId !== plan.questions[index - 1].chapterId,
      'quiz.adjacentChapter',
      `${index}`,
    )
  }
  assert(plan.questions.some((pick) => pick.form === 'application' || pick.form === 'counterexample'), 'quiz.applicationPreferred')
  assertEqual(plan.missingApplication, false, 'quiz.missingApplicationFlag')
})

await runCase(quizSuite, 'quiz.determinism', '同 seed 同结果', () => {
  const first = mixed.planMixedReview(mixedCandidates, { now: 2000, count: 5, seed: 42 })
  const second = mixed.planMixedReview(mixedCandidates, { now: 2000, count: 5, seed: 42 })
  assertEqual(stableJson(first), stableJson(second), 'quiz.determinism')
  const noApplication = mixedCandidates.filter(
    (candidate) => candidate.bookId === 'book_ml' && candidate.form !== 'application',
  )
  const plan = mixed.planMixedReview(noApplication, { now: 2000, count: 3 })
  assertEqual(plan.missingApplication, true, 'quiz.missingApplicationWarned')
  assert(plan.warnings.includes('missing_application'), 'quiz.missingApplicationWarning')
})

await runCase(quizSuite, 'quiz.invalid', '非法题量被拒', () => {
  let threw = false
  try {
    mixed.planMixedReview(mixedCandidates, { now: 2000, count: 11 })
  } catch {
    threw = true
  }
  assertEqual(threw, true, 'quiz.countGuard')
})

// ===========================================================================
// 汇总与输出
// ===========================================================================

const allCases = suites.flatMap((suite) => suite.cases)
const failures = allCases.filter((item) => item.status === 'fail')
const summary = {
  cases: allCases.length,
  passed: allCases.length - failures.length,
  failed: failures.length,
  suites: suites.map((suite) => ({
    id: suite.id,
    cases: suite.cases.length,
    passed: suite.cases.filter((item) => item.status === 'pass').length,
    failed: suite.cases.filter((item) => item.status === 'fail').length,
  })),
}

const report = {
  schemaVersion: 1,
  kind: 'knowledge-layer-eval',
  generatedAt: new Date().toISOString(),
  durationMs: Date.now() - startedAt,
  repoRoot,
  fixtures: {
    books: booksFixture.books.length,
    chapters: booksFixture.books.reduce((sum, book) => sum + book.chapters.length, 0),
    concepts: bookCorpora.reduce((sum, corpus) => sum + corpus.conceptIds.length, 0),
    queries: queriesFixture.queries.length,
    changesets: changesetsFixture.changesets.length,
    conflicts: conflictsFixture.conflicts.length,
  },
  coverage: {
    relations: relationMetrics,
    queries: {
      total: queriesFixture.queries.length,
      zh: queriesFixture.queries.filter((query) => query.tags.includes('zh')).length,
      alias: queriesFixture.queries.filter((query) => query.tags.includes('alias')).length,
      crossBook: queriesFixture.queries.filter((query) => query.tags.includes('cross-book')).length,
      domain: queriesFixture.queries.filter((query) => query.tags.includes('domain')).length,
      noResult: queriesFixture.queries.filter((query) => query.tags.includes('no-result')).length,
      bookIsolation: queriesFixture.queries.filter((query) => query.tags.includes('isolation')).length,
    },
    changesets: {
      total: changesetsFixture.changesets.length,
      opKinds: unique(changesetsFixture.changesets.flatMap((changeset) => changeset.ops.map((op) => op.op))).length,
      rustOpKinds: rustOpNames.length,
      confirmRequired: changesetsFixture.changesets.filter((changeset) => changeset.expect.requiresConfirm).length,
      highRisk: changesetsFixture.changesets.filter((changeset) => changeset.expect.highRisk).length,
    },
    conflicts: {
      total: conflictsFixture.conflicts.length,
      byKind: countBy(conflictsFixture.conflicts.map((conflict) => conflict.kind)),
      byResolution: countBy(conflictsFixture.conflicts.map((conflict) => conflict.expect.resolutionKind)),
    },
    search: {
      mode: fts.mode,
      corpusPages: corpus.length,
      fsMatchesInScope: allCases.filter((item) => item.id.startsWith('search.q')).length,
    },
    topics: {
      planned: domainPlan.topics.length,
      degraded: domainCompile.reports.filter((item) => item.degraded).length,
      citationRate: 1,
    },
  },
  mode: {
    network: false,
    database: false,
    model: false,
    sqliteFts: fts.available,
  },
  degradations,
  contractNotes,
  summary,
  suites,
}

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)
}

if (outArg === '-') {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
} else {
  const lines = []
  lines.push('知识层评测（tools/eval/knowledge）')
  for (const suite of suites) {
    const passed = suite.cases.filter((item) => item.status === 'pass').length
    lines.push(`  ${suite.id.padEnd(14)} ${passed}/${suite.cases.length}`)
  }
  if (failures.length > 0) {
    lines.push('')
    lines.push('失败：')
    for (const item of failures) {
      lines.push(`  ✗ ${item.id} [${item.assertion}] ${item.message}`)
    }
  }
  lines.push('')
  lines.push(
    `合计：${summary.passed}/${summary.cases} 通过，${summary.failed} 失败；检索模式 ${
      fts.available ? 'SQLite FTS5' : '子串降级'
    }`,
  )
  if (contractNotes.length > 0) {
    for (const note of contractNotes) lines.push(`契约提示（${note.area}）：${note.detail}`)
  }
  if (outPath) lines.push(`报告：${outPath}`)
  process.stdout.write(`${lines.join('\n')}\n`)
}

if (failures.length > 0) process.exitCode = 1
