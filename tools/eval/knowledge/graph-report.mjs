#!/usr/bin/env node
/**
 * L0 概念图谱报告：给 framework/run.mjs 的 D 线提供可复现输入。
 *
 * 两条来源，算同一组指标：
 * - 书稿：buildL0Records 确定性生成记录，概念为节点、Related 边为边；
 * - sqlite：只读复算已落库图谱（作用域同 learning_graph_data）。
 *
 * 用法：
 *   node tools/eval/knowledge/graph-report.mjs --chapters all
 *   node tools/eval/knowledge/graph-report.mjs --book-dir <书目录> --chapters 19,42 --out <path>
 *   node tools/eval/knowledge/graph-report.mjs --db <sqlite> --book-id <id> --out <path>
 *   node tools/eval/knowledge/graph-report.mjs --self-test
 *   node tools/eval/knowledge/graph-report.mjs ... --compare <历史 report.json>
 *
 * 默认书目录取 GLOSSA_BOOK_CORPUS + 真值 source.bookDir；--chapters 缺省 all。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { buildL0Records, normalizeEntityName } from '../../../packages/knowledge/src/index.ts'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..')
const argv = process.argv.slice(2)

const arg = (name) => {
  const inline = argv.find((item) => item.startsWith(`--${name}=`))
  if (inline) return inline.slice(name.length + 3)
  const index = argv.indexOf(`--${name}`)
  return index === -1 ? null : (argv[index + 1] ?? null)
}

if (argv.includes('--help') || argv.includes('-h')) {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8')
  console.log(text.slice(text.indexOf(' * 用法'), text.indexOf(' */')))
  process.exit(0)
}

const round4 = (value) => Number(value.toFixed(4))
const round2 = (value) => Number(value.toFixed(2))

// ---------------------------------------------------------------------------
// 指标：节点 + 边 → 孤立率、连通块、度数分布
// ---------------------------------------------------------------------------

function graphMetrics(nodeIds, edges) {
  const adjacency = new Map()
  for (const id of nodeIds) adjacency.set(id, new Set())
  for (const [src, dst] of edges) {
    if (!adjacency.has(src) || !adjacency.has(dst) || src === dst) continue
    adjacency.get(src).add(dst)
    adjacency.get(dst).add(src)
  }

  const entities = adjacency.size
  let isolatedEntities = 0
  const degreeHistogram = {}
  for (const neighbors of adjacency.values()) {
    if (neighbors.size === 0) isolatedEntities += 1
    degreeHistogram[neighbors.size] = (degreeHistogram[neighbors.size] ?? 0) + 1
  }

  const seen = new Set()
  let components = 0
  let maxComponent = 0
  for (const start of adjacency.keys()) {
    if (seen.has(start)) continue
    components += 1
    let size = 0
    const stack = [start]
    seen.add(start)
    while (stack.length > 0) {
      const current = stack.pop()
      size += 1
      for (const next of adjacency.get(current)) {
        if (seen.has(next)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    maxComponent = Math.max(maxComponent, size)
  }

  return {
    entities,
    isolatedEntities,
    isolatedRate: entities === 0 ? 0 : round4(isolatedEntities / entities),
    components,
    maxComponent,
    maxComponentShare: entities === 0 ? 0 : round4(maxComponent / entities),
    degreeHistogram,
  }
}

// ---------------------------------------------------------------------------
// 书稿：章节加载 / 正文渲染 / 锚点合成照抄 run-l1.mjs
// ---------------------------------------------------------------------------

const normalizeKey = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’()（）[\]【】]/g, '')
    .replace(/[\s·:：\-—_/、，,。.!！?？;；+&*`\\]/g, '')

const renderBody = (raw, displayByKey) =>
  raw
    .replace(/^---\n[\s\S]*?\n---\n?/m, '')
    .replace(/^<!--[\s\S]*?-->\s*/m, '')
    .replace(/!\[\[[^\]]+\]\]/g, '')
    .replace(/\[\[([^\]]+)\]\]/g, (_whole, inner) => {
      const [targetRaw, alias] = inner.split('|')
      if (alias?.trim()) return alias.trim()
      const target = targetRaw.split('#')[0].trim()
      return displayByKey.get(normalizeKey(target)) ?? target
    })

/** markdown 无 CFI：按段落合成锚点，偏移真实。只影响溯源字符串长相。 */
const anchorSpansOf = (text) => {
  const spans = []
  const blocks = text.split(/\n{2,}/)
  let cursor = 0
  for (const block of blocks) {
    const start = text.indexOf(block, cursor)
    if (start < 0) continue
    const end = start + block.length
    cursor = end
    if (block.trim().length === 0) continue
    spans.push({
      cfi: `epubcfi(/6/${spans.length * 2 + 2}[md]!/4/${spans.length * 2 + 2}:0)`,
      start,
      end,
    })
  }
  return spans
}

function loadChapters(bookDir, gold) {
  const displayByKey = new Map()
  for (const concept of gold.concepts ?? []) {
    for (const alias of [concept.name, ...(concept.aliases ?? [])]) {
      const key = normalizeKey(alias)
      if (key && !displayByKey.has(key)) displayByKey.set(key, concept.name)
    }
  }

  return fs
    .readdirSync(bookDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((file) => {
      const raw = fs.readFileSync(path.join(bookDir, file), 'utf8').replace(/^\uFEFF/, '')
      const text = renderBody(raw, displayByKey).trim()
      const index = Number.parseInt(file.split('-')[0], 10) || 0
      const heading = /^#\s+(.+)$/m.exec(text)?.[1]?.trim()
      const title = heading || path.basename(file, '.md')
      const anchorSpans = anchorSpansOf(text)
      return {
        id: `ch:${index}`,
        index,
        title,
        text,
        anchors: anchorSpans.map((span) => span.cfi),
        anchorSpans,
      }
    })
}

/**
 * 关系端点只按 srcLocalId/dstLocalId 解析：
 * - chN:cM → 第 N 章 concepts[M-1]；
 * - chN:title → 第 N 章章标题 core 概念；
 * - 其余按名字找本章同名概念。
 */
function resolveEndpoint(record, recordByIndex, localId) {
  const conceptHit = /^ch(\d+):c(\d+)$/.exec(localId)
  if (conceptHit) {
    const target = recordByIndex.get(Number(conceptHit[1]))
    return target?.concepts[Number(conceptHit[2]) - 1]?.entityId
  }
  const titleHit = /^ch(\d+):title$/.exec(localId)
  if (titleHit) {
    const target = recordByIndex.get(Number(titleHit[1]))
    return target?.concepts.find((concept) => concept.source === 'chapter_title')?.entityId
  }
  const key = normalizeEntityName(localId)
  return record.concepts.find((concept) => normalizeEntityName(concept.name) === key)?.entityId
}

function reportFromBook({ bookDir, gold, wanted, bookId }) {
  const chapters = loadChapters(bookDir, gold)
  const selected = wanted.length === 0 ? chapters : chapters.filter((chapter) => wanted.includes(chapter.index))
  if (selected.length === 0) {
    throw new Error(`没有选中任何章节：${bookDir}（可用章号 ${chapters.map((item) => item.index).join(',')}）`)
  }

  // 关系端点会引用同批其他章，必须在同一批里建记录。
  const records = buildL0Records({ bookId, chapters: selected })
  const recordByIndex = new Map(selected.map((chapter, position) => [chapter.index, records[position]]))

  const nodeIds = []
  const edges = []
  const rows = []
  let conceptsTotal = 0
  for (const [position, record] of records.entries()) {
    conceptsTotal += record.concepts.length
    for (const concept of record.concepts) nodeIds.push(concept.entityId)

    let resolvedRelations = 0
    let unresolvedRelations = 0
    for (const relation of record.relations ?? []) {
      const src = resolveEndpoint(record, recordByIndex, relation.srcLocalId)
      const dst = resolveEndpoint(record, recordByIndex, relation.dstLocalId)
      if (!src || !dst) {
        unresolvedRelations += 1
        continue
      }
      edges.push([src, dst])
      resolvedRelations += 1
    }

    rows.push({
      chapter: selected[position].index,
      title: selected[position].title,
      status: record.status,
      concepts: record.concepts.length,
      relations: (record.relations ?? []).length,
      resolvedRelations,
      unresolvedRelations,
    })
  }

  const uniqueNodes = [...new Set(nodeIds)]
  const metrics = graphMetrics(uniqueNodes, edges)
  const relationsChapters = rows.filter((row) => row.resolvedRelations > 0).length
  return {
    dir: bookDir,
    source: 'book',
    summary: {
      dir: bookDir,
      chapters: rows.length,
      conceptsTotal,
      ...metrics,
      relations: edges.length,
      relationsChapters,
      edgesPerChapter: relationsChapters > 0 ? round2(edges.length / relationsChapters) : null,
    },
    rows,
  }
}

// ---------------------------------------------------------------------------
// sqlite：只读，作用域同 learning_graph_data
// ---------------------------------------------------------------------------

function reportFromDb({ dbPath, bookId }) {
  const sqlString = (value) => `'${String(value).replace(/'/g, "''")}'`
  const scope = bookId ? sqlString(bookId) : null
  const entityScope =
    scope === null
      ? '1=1'
      : `EXISTS (SELECT 1 FROM entity_sources s WHERE s.entity_id = e.id AND s.book_id = ${scope})`
  const readJson = (sql) => {
    const output = execFileSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    return output.trim() === '' ? [] : JSON.parse(output)
  }

  const entities = readJson(`SELECT e.id AS id FROM entities e WHERE ${entityScope}`)
  const nodeIds = entities.map((entity) => entity.id)
  const visible = new Set(nodeIds)

  // learning_graph_data 同款：编译期关系 + 记录关系（每章最新版本、记录可用），
  // 两端都要在可见集合里；(src,dst,type) 去重取最大权重。
  const relationScope = (column) => {
    if (scope === null) return '1=1'
    return `EXISTS (SELECT 1 FROM entity_sources s WHERE s.entity_id = r.${column} AND s.book_id = ${scope})`
  }
  const recordScope = scope === null ? '1=1' : `crr.book_id = ${scope}`
  const relationRows = readJson(
    `SELECT src, dst, type, weight FROM (
       SELECT r.src_entity_id AS src, r.dst_entity_id AS dst, r.type AS type, r.weight AS weight
         FROM relations r
        WHERE ${relationScope('src_entity_id')} AND ${relationScope('dst_entity_id')}
       UNION ALL
       SELECT crr.src_entity_id, crr.dst_entity_id, crr.type, crr.weight
         FROM chapter_record_relations crr
         JOIN chapter_records rec ON rec.id = crr.record_id
        WHERE ${recordScope}
          AND rec.status IN ('complete','partial')
          AND rec.record_version = (
               SELECT MAX(rv.record_version) FROM chapter_records rv
               WHERE rv.chapter_id = rec.chapter_id)
     )`,
  )
  const deduped = new Map()
  for (const row of relationRows) {
    if (!visible.has(row.src) || !visible.has(row.dst)) continue
    const key = `${row.src}\u0000${row.dst}\u0000${row.type}`
    const previous = deduped.get(key)
    if (!previous || Number(row.weight) > Number(previous.weight)) deduped.set(key, row)
  }
  const edges = [...deduped.values()].map((row) => [row.src, row.dst])
  const metrics = graphMetrics(nodeIds, edges)

  return {
    dir: dbPath,
    source: 'db',
    summary: {
      dir: dbPath,
      bookId: bookId ?? null,
      chapters: null,
      conceptsTotal: nodeIds.length,
      ...metrics,
      relations: edges.length,
      relationsChapters: null,
      edgesPerChapter: null,
    },
    rows: [],
  }
}

// ---------------------------------------------------------------------------
// 自测：合成图断言三项指标
// ---------------------------------------------------------------------------

function selfTest() {
  const cases = []
  const check = (name, actual, expected) => cases.push({ name, ok: actual === expected, actual, expected })

  const empty = graphMetrics([], [])
  check('空图 isolatedRate', empty.isolatedRate, 0)
  check('空图 maxComponentShare', empty.maxComponentShare, 0)
  check('空图 components', empty.components, 0)

  const isolated = graphMetrics(['a', 'b', 'c', 'd'], [])
  check('全孤立 isolatedRate', isolated.isolatedRate, 1)
  check('全孤立 maxComponentShare', isolated.maxComponentShare, 0.25)
  check('全孤立 components', isolated.components, 4)

  const chain = graphMetrics(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'd']])
  check('单链 isolatedRate', chain.isolatedRate, 0)
  check('单链 maxComponentShare', chain.maxComponentShare, 1)
  check('单链 components', chain.components, 1)

  const clusters = graphMetrics(
    ['a', 'b', 'c', 'd', 'e'],
    [['a', 'b'], ['c', 'd'], ['d', 'e']],
  )
  check('两簇 isolatedRate', clusters.isolatedRate, 0)
  check('两簇 maxComponentShare', clusters.maxComponentShare, 0.6)
  check('两簇 components', clusters.components, 2)

  const failed = cases.filter((item) => !item.ok)
  for (const item of cases) {
    console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}（期望 ${item.expected}，实得 ${item.actual}）`)
  }
  console.log(`自测 ${cases.length - failed.length}/${cases.length} 通过`)
  process.exit(failed.length === 0 ? 0 : 1)
}

if (argv.includes('--self-test')) selfTest()

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

const goldPath = path.resolve(arg('gold') ?? path.join(here, 'fixtures', 'agent-book-extraction.json'))
const gold = JSON.parse(fs.readFileSync(goldPath, 'utf8'))
const wanted = (arg('chapters') ?? 'all')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0)

const dbPath = arg('db')
let report
if (dbPath) {
  if (!fs.existsSync(dbPath)) throw new Error(`数据库不存在：${dbPath}`)
  report = reportFromDb({ dbPath: path.resolve(dbPath), bookId: arg('book-id') })
} else {
  const bookDirArg =
    arg('book-dir') ??
    (process.env.GLOSSA_BOOK_CORPUS ? path.join(process.env.GLOSSA_BOOK_CORPUS, gold.source.bookDir) : '')
  if (!bookDirArg) {
    throw new Error('未指定书稿目录：设 GLOSSA_BOOK_CORPUS 指向书仓根，或用 --book-dir 指向该书的 markdown 目录。')
  }
  report = reportFromBook({
    bookDir: path.resolve(bookDirArg),
    gold,
    wanted,
    bookId: arg('book-id') ?? 'graph-report',
  })
}

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const outPath = path.resolve(
  arg('out') ?? path.join(repoRoot, 'runs', 'knowledge-layer', `${stamp}-graph-report`, 'report.json'),
)
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`)

const summary = report.summary
console.log(`图谱来源 ${report.source}：${summary.dir}`)
console.log(
  [
    `章节 ${summary.chapters ?? 'n/a'}`,
    `概念 ${summary.conceptsTotal}`,
    `实体 ${summary.entities}`,
    `孤立 ${summary.isolatedEntities}（${(summary.isolatedRate * 100).toFixed(2)}%）`,
    `连通块 ${summary.components}`,
    `最大块 ${summary.maxComponent}（${(summary.maxComponentShare * 100).toFixed(2)}%）`,
    `关系 ${summary.relations}（${summary.relationsChapters ?? 'n/a'} 章）`,
  ].join('　'),
)
console.log(`报告：${outPath}`)

// 与历史 summary 对照；只比公共字段，缺项标 n/a。
const comparePath = arg('compare')
if (comparePath) {
  const historical = JSON.parse(fs.readFileSync(path.resolve(comparePath), 'utf8')).summary ?? {}
  const keys = [
    'chapters',
    'conceptsTotal',
    'entities',
    'isolatedEntities',
    'isolatedRate',
    'components',
    'maxComponent',
    'maxComponentShare',
    'relations',
    'relationsChapters',
  ]
  let mismatches = 0
  console.log(`\n对照 ${comparePath}`)
  for (const key of keys) {
    const now = summary[key]
    const before = historical[key]
    const same = JSON.stringify(now) === JSON.stringify(before) && now !== undefined
    if (!same) mismatches += 1
    console.log(`${same ? 'same' : 'DIFF'} ${key}: now=${now ?? 'n/a'} history=${before ?? 'n/a'}`)
  }
  console.log(mismatches === 0 ? '全部一致' : `${mismatches} 项不一致`)
}