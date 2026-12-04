#!/usr/bin/env node
/**
 * 知识骨架四线评测（技术方案 §10.1）：A 结构 / B 语义 / C 可追溯 / D 连通。
 *
 * 纯 Node、不连库、不调模型。每线给出 pass / fail / not-run：
 * - not-run 表示输入缺失（没有真实记录、没有题目导出、金标未填），不冒充通过；
 * - fail 只代表「已测项未达门槛」，报告里同时给实测值与门槛。
 *
 * 用法：
 *   node tools/eval/knowledge/framework/run.mjs \
 *     --records runs/knowledge-layer/20261116-l1/dry/records.json \
 *     --report runs/knowledge-layer/20261116-record-l0/report.json \
 *     --out runs/knowledge-framework/s6/report.json
 *   node tools/eval/knowledge/framework/run.mjs --help
 *
 * 参数：
 *   --records <path>    章节记录 JSON（数组，或 { records: [] }）；A 线必需
 *   --previous <path>   上一次同输入记录；提供才测 content_hash 稳定性
 *   --report <path>     L0 运行报告（含 summary.isolatedRate/maxComponent）；D 线输入
 *   --questions <path>  题目导出 JSON（[{id, recordId, recordVersion, keyPointId, sourceCfis}]）；C 线实测输入
 *   --gold <dir>        B 线金标目录（默认 framework/gold）
 *   --out <path|->      报告落点；默认 runs/knowledge-layer/<YYYYMMDD>-framework/report.json
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..', '..')

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8')
  console.log(text.slice(text.indexOf(' * 用法'), text.indexOf(' */')))
  process.exit(0)
}

const argv = process.argv.slice(2)
const arg = (name) => {
  const index = argv.indexOf(`--${name}`)
  if (index === -1) return null
  const inline = argv.find((item) => item.startsWith(`--${name}=`))
  return inline ? inline.slice(name.length + 3) : (argv[index + 1] ?? null)
}

const recordsPath = arg('records')
const previousPath = arg('previous')
const reportPath = arg('report')
const questionsPath = arg('questions')
const goldDir = arg('gold') ?? path.join(here, 'gold')
const outArg = arg('out')

const pad = (value) => String(value).padStart(2, '0')
const now = new Date()
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
const outPath =
  outArg === '-'
    ? null
    : path.resolve(outArg ?? path.join(repoRoot, 'runs', 'knowledge-layer', `${stamp}-framework`, 'report.json'))

const loadJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const asRecords = (raw) => (Array.isArray(raw) ? raw : (raw?.records ?? []))

const KEY_POINT_MIN = 3
const KEY_POINT_MAX = 8
const STRUCTURE_THRESHOLD = 1
const FIELD_THRESHOLD = 0.95
const BODY_PRECISION_THRESHOLD = 0.9
const OUTLINE_COVERAGE_THRESHOLD = 0.8
const ISOLATED_THRESHOLD = 0.25
const COMPONENT_SHARE_THRESHOLD = 0.25

const line = (status, data) => ({ status, ...data })

// ---------------------------------------------------------------------------
// A 结构完整：结构项必须 100%，字段项 ≥95%
// ---------------------------------------------------------------------------

function evaluateStructure(records, previous) {
  const structureIssues = []
  let fieldTotal = 0
  let fieldHit = 0
  const counts = { total: records.length, complete: 0, partial: 0, skipped: 0, other: 0 }
  const contentHashes = new Map()

  for (const record of records) {
    const id = record?.id ?? record?.chapterId ?? '?'
    if (record?.status === 'complete') counts.complete += 1
    else if (record?.status === 'partial') counts.partial += 1
    else if (record?.status === 'skipped') counts.skipped += 1
    else counts.other += 1

    for (const key of ['id', 'bookId', 'chapterId', 'contentHash', 'sourceHash']) {
      if (typeof record?.[key] !== 'string' || record[key].trim() === '') {
        structureIssues.push(`${id}: 缺少 ${key}`)
      }
    }
    if (!Number.isInteger(record?.recordVersion) || record.recordVersion < 1) {
      structureIssues.push(`${id}: recordVersion 非法`)
    }
    const concepts = Array.isArray(record?.concepts) ? record.concepts : []
    concepts.forEach((concept, index) => {
      if (typeof concept?.entityId !== 'string' || concept.entityId.trim() === '') {
        structureIssues.push(`${id}: concepts[${index}] 缺少 entityId`)
      }
      if (!['core', 'support', 'mention'].includes(concept?.role)) {
        structureIssues.push(`${id}: concepts[${index}] role 非法`)
      }
    })
    const relations = Array.isArray(record?.relations) ? record.relations : []
    relations.forEach((relation, index) => {
      for (const key of ['srcLocalId', 'dstLocalId', 'type']) {
        if (typeof relation?.[key] !== 'string' || relation[key].trim() === '') {
          structureIssues.push(`${id}: relations[${index}] 缺少 ${key}`)
        }
      }
      const cfis = Array.isArray(relation?.provenanceCfis) ? relation.provenanceCfis : []
      if (cfis.length === 0) {
        structureIssues.push(`${id}: relations[${index}] 缺少证据锚点`)
      } else if (!cfis.every((cfi) => typeof cfi === 'string' && cfi.startsWith('epubcfi('))) {
        structureIssues.push(`${id}: relations[${index}] 证据锚点非 CFI`)
      }
    })

    if (record?.status !== 'complete') continue
    if (typeof record.contentHash === 'string') contentHashes.set(record.chapterId, record.contentHash)
    // 字段缺失只计字段命中率，不升级成结构错误：A 线允许 5% 字段缺口。
    fieldTotal += 1
    const thesis = typeof record.thesis === 'string' ? record.thesis.trim() : ''
    if (thesis !== '') fieldHit += 1

    const keyPoints = Array.isArray(record.keyPoints) ? record.keyPoints : []
    fieldTotal += 1
    if (keyPoints.length >= KEY_POINT_MIN && keyPoints.length <= KEY_POINT_MAX) fieldHit += 1

    for (const point of keyPoints) {
      fieldTotal += 1
      if (typeof point?.id === 'string' && typeof point?.text === 'string' && point.text.trim() !== '') {
        fieldHit += 1
      }
      fieldTotal += 1
      if (typeof point?.cfi === 'string' && point.cfi.startsWith('epubcfi(')) fieldHit += 1
    }
  }

  let hashStable = null
  let hashCompared = 0
  if (previous) {
    const prior = new Map()
    for (const record of asRecords(previous)) {
      if (record?.status === 'complete') prior.set(record.chapterId, record.contentHash)
    }
    hashStable = 0
    for (const [chapterId, hash] of contentHashes) {
      if (!prior.has(chapterId)) continue
      hashCompared += 1
      if (prior.get(chapterId) === hash) hashStable += 1
    }
  }

  const fieldRate = fieldTotal === 0 ? 1 : fieldHit / fieldTotal
  const pass = structureIssues.length === 0 && fieldRate >= FIELD_THRESHOLD
  const unmeasured = []
  if (hashStable === null) unmeasured.push('content_hash 稳定性（未提供 --previous）')
  if (hashStable !== null && hashCompared === 0) unmeasured.push('content_hash 稳定性（两批没有同章记录可比）')

  return line(pass ? 'pass' : 'fail', {
    measured: {
      chapters: counts,
      structureIssues: structureIssues.length,
      field: { hit: fieldHit, total: fieldTotal, rate: Number(fieldRate.toFixed(4)) },
      hash: { stable: hashStable, compared: hashCompared },
    },
    thresholds: { structure: STRUCTURE_THRESHOLD, field: FIELD_THRESHOLD },
    issues: structureIssues.slice(0, 20),
    unmeasured,
  })
}

// ---------------------------------------------------------------------------
// B 语义质量：body 关系精确率 + 关键点覆盖人工提纲（须人工金标）
// ---------------------------------------------------------------------------

const normalize = (text) =>
  String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')

const bigrams = (text) => {
  const value = normalize(text)
  const set = new Set()
  for (let index = 0; index < value.length - 1; index += 1) set.add(value.slice(index, index + 2))
  return set
}

const overlap = (left, right) => {
  const a = bigrams(left)
  const b = bigrams(right)
  if (a.size === 0 || b.size === 0) return 0
  let hit = 0
  for (const gram of a) if (b.has(gram)) hit += 1
  return hit / Math.min(a.size, b.size)
}

function readGold(file) {
  if (!fs.existsSync(file)) return null
  const raw = loadJson(file)
  // 草稿金标等同未填：未人工签收前不计分，避免 AI 起草的内容冒充人工标准。
  const draft = raw?.draft === true
  const chapters = Array.isArray(raw?.chapters) ? raw.chapters : []
  const filled = draft
    ? []
    : chapters.filter((chapter) =>
        Array.isArray(chapter?.relations)
          ? chapter.relations.length > 0
          : Array.isArray(chapter?.outline) && chapter.outline.length > 0,
      )
  return { raw, chapters, filled, draft }
}

function evaluateSemantics(records, goldPath) {
  const bodyGold = readGold(path.join(goldPath, 'body-relations-10ch.json'))
  const outlineGold = readGold(path.join(goldPath, 'keypoint-outlines-10ch.json'))
  const unmeasured = []
  const issues = []

  let precision = null
  let bodyJudged = null
  let bodyUnresolved = null
  if (!bodyGold || bodyGold.filled.length === 0) {
    unmeasured.push(
      bodyGold?.draft
        ? 'body 关系精确率（金标未填：body 金标为草稿，待人工签收）'
        : 'body 关系精确率（金标未填）',
    )
  } else if (!records) {
    unmeasured.push('body 关系精确率（未提供 --records）')
  } else {
    const byChapter = new Map(records.map((record) => [record.chapterId, record]))
    let judged = 0
    let matched = 0
    let unresolved = 0
    for (const goldChapter of bodyGold.filled) {
      const record = byChapter.get(goldChapter.chapter)
      if (!record) {
        issues.push(`金标第 ${goldChapter.chapter} 章没有记录`)
        continue
      }
      // 只按概念名/entityId 解析端点；`ch3:c1` 这类本地 id 在导出里没有名字，不能当名字判。
      // body 边端点是 ch{章序号}:c{概念序号}，与 concepts 数组顺序一一对应。
      const localIndex = (localId) => {
        const hit = /^ch\d+:c(\d+)$/.exec(localId)
        return hit ? Number(hit[1]) - 1 : null
      }
      const nameOf = (localId) => {
        const concept = (record.concepts ?? []).find(
          (item) => item.entityId === localId || item.name === localId,
        )
        if (concept) return concept.name
        const index = localIndex(localId)
        return index === null ? null : (record.concepts?.[index]?.name ?? null)
      }
      const gold = (goldChapter.relations ?? []).map((relation) => ({
        src: normalize(relation.src),
        dst: normalize(relation.dst),
        type: normalize(relation.type),
      }))
      for (const relation of record.relations ?? []) {
        // 只计正文 span 抽取的边；作者 Related 条目（authored）与无来源标注的老导出都不计入分母。
        if (relation.origin !== 'body') continue
        const src = nameOf(relation.srcLocalId)
        const dst = nameOf(relation.dstLocalId)
        if (!src || !dst) {
          unresolved += 1
          continue
        }
        judged += 1
        const hit = gold.some(
          (item) =>
            ((item.src === normalize(src) || item.src === normalize(dst)) &&
              (item.dst === normalize(dst) || item.dst === normalize(src))) &&
            item.type === normalize(relation.type),
        )
        if (hit) matched += 1
      }
    }
    precision = judged === 0 ? null : matched / judged
    if (precision === null) unmeasured.push('body 关系精确率（已填金标章没有可判关系的记录）')
    if (unresolved > 0) {
      unmeasured.push(`body 关系精确率（${unresolved} 条端点无法从导出解析成概念名，未计入分母）`)
    }
    bodyJudged = judged
    bodyUnresolved = unresolved
  }

  let coverage = null
  if (!outlineGold || outlineGold.filled.length === 0) {
    unmeasured.push('关键点覆盖人工提纲（金标未填）')
  } else if (!records) {
    unmeasured.push('关键点覆盖人工提纲（未提供 --records）')
  } else {
    const byChapter = new Map(records.map((record) => [record.chapterId, record]))
    let outlineTotal = 0
    let covered = 0
    for (const goldChapter of outlineGold.filled) {
      const record = byChapter.get(goldChapter.chapter)
      if (!record) {
        issues.push(`提纲第 ${goldChapter.chapter} 章没有记录`)
        continue
      }
      const points = (record.keyPoints ?? []).map((point) => point.text)
      for (const item of goldChapter.outline ?? []) {
        outlineTotal += 1
        if (points.some((text) => overlap(text, item) >= 0.5)) covered += 1
      }
    }
    coverage = outlineTotal === 0 ? null : covered / outlineTotal
  }

  const measured = precision !== null || coverage !== null
  const pass =
    (precision === null || precision >= BODY_PRECISION_THRESHOLD) &&
    (coverage === null || coverage >= OUTLINE_COVERAGE_THRESHOLD) &&
    issues.length === 0
  const status = measured ? (pass ? 'pass' : 'fail') : 'not-run'
  return line(status, {
    measured: {
      bodyPrecision: precision === null ? null : Number(precision.toFixed(4)),
      bodyJudged,
      bodyUnresolved,
      outlineCoverage: coverage === null ? null : Number(coverage.toFixed(4)),
    },
    thresholds: { bodyPrecision: BODY_PRECISION_THRESHOLD, outlineCoverage: OUTLINE_COVERAGE_THRESHOLD },
    issues,
    unmeasured,
  })
}

// ---------------------------------------------------------------------------
// C 可追溯：题目 → 记录 → 关键点 → CFI
// ---------------------------------------------------------------------------

function checkChain(question, recordIndex) {
  if (!question?.recordId) return 'legacy'
  const record = recordIndex.get(question.recordId)
  if (!record) return 'record_missing'
  if (!['complete', 'partial'].includes(record.status)) return 'record_stale'
  if (
    Number.isInteger(question.recordVersion) &&
    Number.isInteger(record.recordVersion) &&
    record.recordVersion > question.recordVersion
  ) {
    return 'version_advanced'
  }
  if (!question.keyPointId) return 'key_point_missing'
  const point = (record.keyPoints ?? []).find((item) => item.id === question.keyPointId)
  if (!point) return 'key_point_missing'
  if (point.cfi && !(question.sourceCfis ?? []).includes(point.cfi)) return 'cfi_not_anchored'
  return 'ok'
}

function detectorCases(record) {
  const base = {
    recordId: record.id,
    recordVersion: record.recordVersion,
    keyPointId: record.keyPoints[0].id,
    sourceCfis: [record.keyPoints[0].cfi],
  }
  const liveIndex = new Map([[record.id, record]])
  const staleIndex = new Map([[record.id, { ...record, status: 'stale' }]])
  return [
    { name: 'ok', question: { ...base }, index: liveIndex, expect: 'ok' },
    { name: 'legacy', question: { ...base, recordId: null }, index: liveIndex, expect: 'legacy' },
    {
      name: 'record_missing',
      question: { ...base, recordId: 'missing@9' },
      index: liveIndex,
      expect: 'record_missing',
    },
    {
      name: 'record_stale',
      question: { ...base, sourceCfis: [record.keyPoints[0].cfi] },
      index: staleIndex,
      expect: 'record_stale',
    },
    {
      name: 'version_advanced',
      question: { ...base, recordVersion: record.recordVersion - 1 },
      index: liveIndex,
      expect: 'version_advanced',
    },
    {
      name: 'key_point_missing',
      question: { ...base, keyPointId: 'kp:missing' },
      index: liveIndex,
      expect: 'key_point_missing',
    },
    {
      name: 'cfi_not_anchored',
      question: { ...base, sourceCfis: ['epubcfi(/0)'] },
      index: liveIndex,
      expect: 'cfi_not_anchored',
    },
  ]
}

function evaluateTraceability(records, questions) {
  const unmeasured = []
  const issues = []
  let detector = null
  if (records && records.length > 0) {
    const sample = records.find(
      (record) => record.status === 'complete' && record.keyPoints?.some((point) => point.cfi),
    )
    if (sample) {
      const cases = detectorCases(sample)
      detector = { total: cases.length, hit: 0, misses: [] }
      for (const item of cases) {
        const got = checkChain(item.question, item.index)
        if (got === item.expect) detector.hit += 1
        else detector.misses.push(`${item.name}: 期望 ${item.expect}，实得 ${got}`)
      }
    } else {
      unmeasured.push('C 检测器自测（没有带 cfi 关键点的 complete 记录）')
    }
  } else {
    unmeasured.push('C 检测器自测（未提供 --records）')
  }

  let chain = null
  if (!questions) {
    unmeasured.push('题目链实测（未提供 --questions 导出）')
  } else if (!records) {
    unmeasured.push('题目链实测（未提供 --records）')
  } else {
    const index = new Map(records.map((record) => [record.id, record]))
    let linked = 0
    let ok = 0
    let legacy = 0
    for (const question of questions) {
      const state = checkChain(question, index)
      if (state === 'legacy') {
        legacy += 1
        continue
      }
      linked += 1
      if (state === 'ok') ok += 1
      else issues.push(`${question.id}: ${state}`)
    }
    chain = { linked, ok, legacy }
  }

  const detectorPass = detector ? detector.hit === detector.total : null
  const chainPass = chain ? chain.linked === chain.ok : null
  const measured = detectorPass !== null || chainPass !== null
  const pass = (detectorPass ?? true) && (chainPass ?? true) && issues.length === 0
  const status = !measured ? 'not-run' : pass ? 'pass' : 'fail'
  return line(status, {
    measured: {
      detector,
      chain,
    },
    thresholds: { chain: 1 },
    issues: issues.slice(0, 20),
    unmeasured,
  })
}

// ---------------------------------------------------------------------------
// D 结构连通：孤立率、最大连通块占比、每章平均边数
// ---------------------------------------------------------------------------

function evaluateConnectivity(report) {
  const summary = report?.summary ?? report
  const concepts = Number(summary?.conceptsTotal ?? summary?.entities ?? 0)
  const isolatedRate = Number(summary?.isolatedRate ?? NaN)
  const maxComponent = Number(summary?.maxComponent ?? NaN)
  if (!Number.isFinite(isolatedRate) || !Number.isFinite(maxComponent) || concepts === 0) {
    return line('not-run', {
      measured: {},
      thresholds: { isolatedRate: ISOLATED_THRESHOLD, maxComponentShare: COMPONENT_SHARE_THRESHOLD },
      issues: [],
      unmeasured: ['D 线输入（需 L0 报告的 summary.conceptsTotal/isolatedRate/maxComponent）'],
    })
  }
  const share = maxComponent / concepts
  const edgesPerChapter =
    Number(summary?.relationsChapters) > 0
      ? Number(summary.relations) / Number(summary.relationsChapters)
      : null
  const issues = []
  if (isolatedRate > ISOLATED_THRESHOLD) {
    issues.push(`孤立率 ${(isolatedRate * 100).toFixed(1)}% > ${ISOLATED_THRESHOLD * 100}%`)
  }
  if (share < COMPONENT_SHARE_THRESHOLD) {
    issues.push(
      `最大连通块占比 ${(share * 100).toFixed(1)}% < ${COMPONENT_SHARE_THRESHOLD * 100}%`,
    )
  }
  return line(issues.length === 0 ? 'pass' : 'fail', {
    measured: {
      concepts,
      isolatedRate: Number(isolatedRate.toFixed(4)),
      maxComponent,
      maxComponentShare: Number(share.toFixed(4)),
      relations: Number(summary?.relations ?? 0),
      relationsChapters: Number(summary?.relationsChapters ?? 0),
      edgesPerChapter: edgesPerChapter === null ? null : Number(edgesPerChapter.toFixed(2)),
    },
    thresholds: { isolatedRate: ISOLATED_THRESHOLD, maxComponentShare: COMPONENT_SHARE_THRESHOLD },
    issues,
    unmeasured: ['D 线只看结构，不评语义正确性（§10.1）'],
  })
}

// ---------------------------------------------------------------------------
// 自测：合成最小样本，证明四条线的判定方向都还立得住
// ---------------------------------------------------------------------------

function selfTest() {
  const record = {
    id: 'c1@1',
    bookId: 'b1',
    chapterId: 'c1',
    recordVersion: 1,
    status: 'complete',
    contentHash: 'h1',
    sourceHash: 's1',
    thesis: '机会成本是放弃的最高价值选项。',
    keyPoints: [
      { id: 'kp:c1:1', text: '资源稀缺', cfi: 'epubcfi(/6/4!/4/2/1:0)' },
      { id: 'kp:c1:2', text: '选择有代价', cfi: 'epubcfi(/6/4!/4/2/1:20)' },
      { id: 'kp:c1:3', text: '成本可比较', cfi: 'epubcfi(/6/4!/4/2/1:40)' },
    ],
    concepts: [{ name: '机会成本', role: 'core', entityId: 'concept:机会成本' }],
    relations: [],
  }
  const cases = []
  const check = (name, ok, detail = '') => cases.push({ name, ok, detail })

  const structure = evaluateStructure([record], null)
  check('A 合格记录 pass', structure.status === 'pass', structure.status)

  const noThesis = evaluateStructure([{ ...record, thesis: null }], null)
  check('A 缺 thesis 只掉字段命中率、不升级结构错误', noThesis.measured.structureIssues === 0)

  const badRole = evaluateStructure(
    [{ ...record, concepts: [{ name: '机会成本', role: 'core2', entityId: 'x' }] }],
    null,
  )
  check('A 非法 role 记结构错误', badRole.status === 'fail' && badRole.measured.structureIssues > 0)

  const badCfi = evaluateStructure(
    [{ ...record, keyPoints: record.keyPoints.map((point, index) => (index === 0 ? { ...point, cfi: null } : point)) }],
    null,
  )
  check('A 关键点缺 cfi 掉字段命中率', badCfi.measured.field.rate < 1)

  const chain = evaluateTraceability([record], null)
  check('C 检测器 7 例全中', chain.measured.detector?.hit === chain.measured.detector?.total)

  const dPass = evaluateConnectivity({
    summary: { conceptsTotal: 100, isolatedRate: 0.1, maxComponent: 50, relations: 40, relationsChapters: 10 },
  })
  check('D 阈值内 pass', dPass.status === 'pass')
  const dFail = evaluateConnectivity({
    summary: { conceptsTotal: 100, isolatedRate: 0.85, maxComponent: 11, relations: 4, relationsChapters: 4 },
  })
  check('D 超阈值 fail', dFail.status === 'fail')
  check('D 缺输入 not-run', evaluateConnectivity({}).status === 'not-run')

  const emptyGold = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'framework-gold-'))
  const bEmpty = evaluateSemantics([record], emptyGold)
  check('B 无金标 not-run', bEmpty.status === 'not-run', bEmpty.status)

  const draftGold = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'framework-gold-'))
  fs.writeFileSync(
    path.join(draftGold, 'body-relations-10ch.json'),
    JSON.stringify({
      draft: true,
      draftNote: 'AI 起草，待人工签收',
      chapters: [
        { chapter: 'c1', relations: [{ src: '机会成本', dst: '稀缺', type: '前置', quote: '资源稀缺' }] },
      ],
    }),
  )
  const bDraft = evaluateSemantics([record], draftGold)
  check(
    'B 草稿金标视为未填',
    bDraft.status === 'not-run' &&
      bDraft.unmeasured.some((note) => note.includes('body 金标为草稿，待人工签收')),
    bDraft.status,
  )

  const originGold = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'framework-gold-'))
  fs.writeFileSync(
    path.join(originGold, 'body-relations-10ch.json'),
    JSON.stringify({
      chapters: [{ chapter: 'c1', relations: [{ src: '机会成本', dst: '稀缺', type: '前置' }] }],
    }),
  )
  const originRecord = {
    ...record,
    concepts: [
      { name: '机会成本', role: 'core', entityId: 'concept:机会成本' },
      { name: '稀缺', role: 'support', entityId: 'concept:稀缺' },
      { name: '选择代价', role: 'support', entityId: 'concept:选择代价' },
    ],
    relations: [
      // authored 边命中金标也不能进分母。
      {
        srcLocalId: '机会成本',
        dstLocalId: '稀缺',
        type: '前置',
        origin: 'authored',
        provenanceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
      },
      // 无 origin 的老导出同样不计入。
      {
        srcLocalId: '选择代价',
        dstLocalId: '机会成本',
        type: '因果',
        provenanceCfis: ['epubcfi(/6/4!/4/2/1:40)'],
      },
      // 只有这条 body 边进分母，且不命中金标。
      {
        srcLocalId: '机会成本',
        dstLocalId: '选择代价',
        type: '因果',
        origin: 'body',
        provenanceCfis: ['epubcfi(/6/4!/4/2/1:20)'],
      },
    ],
  }
  const bOrigin = evaluateSemantics([originRecord], originGold)
  check(
    'B authored 边不进 body 分母',
    bOrigin.measured.bodyJudged === 1 && bOrigin.measured.bodyPrecision === 0,
    JSON.stringify(bOrigin.measured),
  )

  // body 边端点是 ch{c}:c{m}：必须按 concepts[m-1] 解析成名字后计分。
  const localGold = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-b-local-'))
  fs.writeFileSync(
    path.join(localGold, 'body-relations-10ch.json'),
    JSON.stringify({
      chapters: [{ chapter: 'c1', relations: [{ src: '机会成本', dst: '稀缺', type: '前置' }] }],
    }),
  )
  const localRecord = {
    ...originRecord,
    relations: [
      {
        srcLocalId: 'ch1:c1',
        dstLocalId: 'ch1:c2',
        type: '前置',
        origin: 'body',
        provenanceCfis: ['epubcfi(/6/4!/4/2/1:0)'],
      },
    ],
  }
  const bLocal = evaluateSemantics([localRecord], localGold)
  check(
    'B body 边的 chN:cM 端点按概念顺序解析',
    bLocal.measured.bodyJudged === 1 &&
      bLocal.measured.bodyPrecision === 1 &&
      bLocal.measured.bodyUnresolved === 0,
    JSON.stringify(bLocal.measured),
  )

  const failed = cases.filter((item) => !item.ok)
  for (const item of cases) {
    console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name}${item.detail && !item.ok ? `（${item.detail}）` : ''}`)
  }
  console.log(`自测 ${cases.length - failed.length}/${cases.length} 通过`)
  process.exit(failed.length === 0 ? 0 : 1)
}

if (process.argv.includes('--self-test')) selfTest()

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

const records = recordsPath ? asRecords(loadJson(recordsPath)) : null
const previous = previousPath ? loadJson(previousPath) : null
const questions = questionsPath ? loadJson(questionsPath) : null
const l0Report = reportPath ? loadJson(reportPath) : null

const lines = {
  A: records
    ? evaluateStructure(records, previous)
    : line('not-run', { measured: {}, thresholds: {}, issues: [], unmeasured: ['未提供 --records'] }),
  B: evaluateSemantics(records, goldDir),
  C: evaluateTraceability(records, questions),
  D: l0Report
    ? evaluateConnectivity(l0Report)
    : line('not-run', {
        measured: {},
        thresholds: {},
        issues: [],
        unmeasured: ['未提供 --report（L0 报告）'],
      }),
}

const rel = (file) => (file ? path.relative(repoRoot, path.resolve(file)) : null)
lines.A.source = rel(recordsPath)
lines.B.source = { gold: rel(goldDir), records: rel(recordsPath) }
lines.C.source = { detector: rel(recordsPath), chain: rel(questionsPath) }
lines.D.source = rel(reportPath)

// A/C 与 D 可能来自不同运行目录（记录导出与图谱报告不是同一批产物）；如实标注，不假装同源。
const runDirOf = (file) => (file ? path.basename(path.dirname(path.resolve(file))) : null)
const warnings = []
if (recordsPath && reportPath && runDirOf(recordsPath) !== runDirOf(reportPath)) {
  warnings.push(
    `A/C 记录来自 ${runDirOf(recordsPath)}，D 报告来自 ${runDirOf(reportPath)}：两线不是同一批产物，verdict 仅代表各自实测。`,
  )
}

const statuses = Object.values(lines).map((item) => item.status)
const verdict = statuses.includes('fail')
  ? 'fail'
  : statuses.every((status) => status === 'pass')
    ? 'pass'
    : 'partial'

const report = {
  generatedAt: new Date().toISOString(),
  inputs: {
    records: recordsPath ? path.relative(repoRoot, path.resolve(recordsPath)) : null,
    previous: previousPath ? path.relative(repoRoot, path.resolve(previousPath)) : null,
    questions: questionsPath ? path.relative(repoRoot, path.resolve(questionsPath)) : null,
    l0Report: reportPath ? path.relative(repoRoot, path.resolve(reportPath)) : null,
    gold: path.relative(repoRoot, path.resolve(goldDir)),
  },
  lines,
  warnings,
  verdict,
}

const text = JSON.stringify(report, null, 2)
if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, `${text}\n`)
}

for (const [id, item] of Object.entries(lines)) {
  const label = { A: '结构', B: '语义', C: '可追溯', D: '连通' }[id]
  console.log(`[${id} ${label}] ${item.status}`)
  if (item.issues?.length) item.issues.forEach((issue) => console.log(`  - ${issue}`))
  if (item.unmeasured?.length) item.unmeasured.forEach((note) => console.log(`  · ${note}`))
}
for (const note of warnings) console.log(`! ${note}`)
console.log(`verdict: ${verdict}`)
if (outPath) console.log(`报告：${path.relative(repoRoot, outPath)}`)
process.exit(verdict === 'fail' ? 1 : 0)
