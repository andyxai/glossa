#!/usr/bin/env node
/**
 * L1 关键点路径计时闸：逐章跑 runChapterL1，记录每阶段耗时与 token。
 *
 * 与应用同一条路径：L0 记录确定性生成 → 概念清单取 L0 产出（与 phase2
 * syncChapterL1Records 同口径）→ 关键点 / 关系 / 复核端口全部走正式网关。
 * 与 run-extraction.mjs 的分工：那个测旧概念链的抽取质量与耗时，这个只测
 * L1 骨架的单位成本，产物是 summary.json 供 efficiency.mjs 汇总。
 *
 * 用法：
 *   node tools/eval/knowledge/run-l1.mjs --chapters 19,42,43 --dry-run
 *   node tools/eval/knowledge/run-l1.mjs --chapters 19,42,43
 *   GLOSSA_MODEL=qwen3.8:27b-dflash2-nvfp4 node tools/eval/knowledge/run-l1.mjs --chapters 9
 *
 * 书稿与真值同 run-extraction：GLOSSA_BOOK_CORPUS + fixtures 真值，或 --book-dir。
 */
globalThis.window = { __TAURI_INTERNALS__: {}, onLine: true }

import fs from 'node:fs'
import path from 'node:path'

import { HttpClientGateway } from '../../../packages/assistant/src/index.ts'
import { aiCallPolicy } from '../../../apps/desktop/src/lib/ai-policy.ts'
import {
  DEFAULT_STAGE_BUDGETS,
  KEYPOINT_PROMPT_VERSION,
  SPAN_RELATION_PROMPT_VERSION,
  VERIFY_PROMPT_VERSION,
  buildL0Records,
  promptVersionFor,
  runChapterL1,
} from '../../../packages/knowledge/src/index.ts'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..')

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === name) return argv[index + 1]
    if (argv[index].startsWith(`${name}=`)) return argv[index].slice(name.length + 1)
  }
  return fallback
}
const has = (name) => argv.includes(name)

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const goldPath = path.resolve(argOf('--gold', path.join(here, 'fixtures', 'agent-book-extraction.json')))
const outDir = path.resolve(argOf('--out', path.join(repoRoot, 'runs', 'knowledge-layer', `${stamp}-l1`)))
const baseUrl = argOf('--base-url', 'http://127.0.0.1:11434/v1')
const model = process.env.GLOSSA_MODEL ?? 'qwen3.8:27b-dflash2-nvfp4'
const dryRun = has('--dry-run')

const budgets = {
  keyPoints: argOf('--key-points-budget', DEFAULT_STAGE_BUDGETS.keyPoints),
  relations: argOf('--relations-budget', DEFAULT_STAGE_BUDGETS.relations),
  verify: argOf('--verify-budget', DEFAULT_STAGE_BUDGETS.verify),
}

const gold = JSON.parse(fs.readFileSync(goldPath, 'utf8'))
const corpusRoot = process.env.GLOSSA_BOOK_CORPUS ?? ''
const bookDirArg = argOf('--book-dir', corpusRoot ? path.join(corpusRoot, gold.source.bookDir) : '')
if (!bookDirArg) {
  process.stderr.write('未指定书稿目录：设 GLOSSA_BOOK_CORPUS 指向书仓根目录，或用 --book-dir 指向该书的 markdown 目录。\n')
  process.exit(1)
}
const bookDir = path.resolve(bookDirArg)

const normalizeKey = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’()（）[\]【】]/g, '')
    .replace(/[\s·:：\-—_/、，,。.!！?？;；+&*`\\]/g, '')

const displayByKey = new Map()
for (const concept of gold.concepts) {
  for (const alias of [concept.name, ...(concept.aliases ?? [])]) {
    const key = normalizeKey(alias)
    if (key && !displayByKey.has(key)) displayByKey.set(key, concept.name)
  }
}

const wanted = argOf('--chapters', '')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0)

const selected = gold.concepts
  .filter((concept) => (wanted.length === 0 ? true : wanted.includes(concept.order)))
  .sort((left, right) => left.order - right.order)
if (selected.length === 0) {
  process.stderr.write(`没有选中任何章节。真值章号：${gold.concepts.map((c) => c.order).join(',')}\n`)
  process.exit(1)
}

const renderBody = (raw) =>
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

const chapters = selected.map((concept) => {
  const raw = fs.readFileSync(path.join(bookDir, concept.sourceFile), 'utf8')
  const text = renderBody(raw).trim()
  const anchorSpans = anchorSpansOf(text)
  return {
    id: `ch:${concept.order}`,
    index: concept.order,
    title: concept.name,
    text,
    anchors: anchorSpans.map((span) => span.cfi),
    anchorSpans,
    sourceFile: concept.sourceFile,
  }
})

const bookId = argOf('--book-id', 'agent-book')
const drafts = buildL0Records({ bookId, chapters })
const siblingList = chapters.map((chapter) => ({ index: chapter.index, title: chapter.title }))

const provider = { id: 'ollama-local', kind: 'openai', baseUrl, model, noKey: true }
const gatewayFor = (task) => {
  const policy = aiCallPolicy(task, { baseUrl })
  return new HttpClientGateway(provider, {
    fetch: (input, init) => fetch(input, init),
    thinking: policy.thinking,
    timeoutMs: policy.timeoutMs,
    firstTokenTimeoutMs: policy.firstTokenTimeoutMs,
    idleTimeoutMs: policy.idleTimeoutMs,
    getKey: async () => null,
    isOnline: () => true,
  })
}

const calls = []

/** 与 phase2 的 L1 抽取端口同口径：stage 映射、思考档关断规则一致。 */
async function extractPort(request) {
  const started = Date.now()
  let text = ''
  let usage = null
  let firstTextMs = null
  let lastTextMs = null
  const label = `${request.stage}-ch${request.chapter.index}`
  const entry = {
    stage: request.stage,
    chapter: request.chapter.index,
    chars: request.chapter.text.length,
    promptChars: request.system.length + request.user.length,
    budget: request.budget,
    ms: 0,
    firstTextMs: null,
    lastTextMs: null,
    usage: null,
    outputChars: 0,
  }
  const record = (error) => {
    entry.ms = Date.now() - started
    entry.firstTextMs = firstTextMs
    entry.lastTextMs = lastTextMs
    entry.usage = usage
    entry.outputChars = text.length
    if (error) entry.error = String(error?.message ?? error)
    calls.push(entry)
    process.stdout.write(
      `  ${label} ${entry.ms}ms 首字${firstTextMs ?? '无'}ms 出${entry.outputChars}字` +
        `${error ? ` 失败：${entry.error}` : ''}\n`,
    )
  }
  try {
    for await (const chunk of gatewayFor('compile').stream({
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      tools: [],
      signal: request.signal ?? new AbortController().signal,
      task: 'compile',
      // 与 phase2 backfill 适配层一致：预算 off 才显式关思考，其余继承任务默认。
      ...(request.budget === 'off' ? { thinking: false } : {}),
      trace: { chapterId: request.chapter.id, stage: request.stage, segment: 0 },
    })) {
      if (chunk.type === 'text') {
        if (firstTextMs === null) firstTextMs = Date.now() - started
        lastTextMs = Date.now() - started
        text += chunk.text
      }
      if (chunk.type === 'usage') {
        usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens }
      }
    }
  } catch (error) {
    record(error)
    throw error
  }
  record()
  return text
}

const expectedPrompt = promptVersionFor(
  `${KEYPOINT_PROMPT_VERSION}/${SPAN_RELATION_PROMPT_VERSION}/${VERIFY_PROMPT_VERSION}`,
  budgets,
)

const plan = {
  kind: 'l1-efficiency-plan',
  model,
  baseUrl,
  bookDir,
  budgets,
  promptVersion: expectedPrompt,
  book: { id: bookId, gold: path.relative(repoRoot, goldPath) },
  chapters: chapters.map((chapter) => ({
    index: chapter.index,
    title: chapter.title,
    chars: chapter.text.length,
    sourceFile: chapter.sourceFile,
  })),
  shortcuts: [
    '锚点为 markdown 段落合成的 cfi 形状字符串，偏移真实；非 epub DOM 生成的真 CFI。',
    '概念清单取 L0 记录产出，与 phase2 syncChapterL1Records 同口径；未做实体归一。',
    '章标题用真值净名，关系端点可解析性与应用内略有差异。',
  ],
}

fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)

process.stdout.write(
  [
    `模型 ${model} @ ${baseUrl}　预算 ${JSON.stringify(budgets)}`,
    `章节 ${chapters.length} 个：${chapters.map((c) => `${c.index}·${c.title}(${c.text.length}字)`).join('、')}`,
    `产物 ${outDir}`,
  ].join('\n') + '\n',
)

if (dryRun) {
  process.stdout.write('--dry-run：只输出计划，未调用模型。\n')
  process.exit(0)
}

const chapterRows = []
for (const [position, chapter] of chapters.entries()) {
  const draft = drafts[position]
  const concepts = draft.concepts.map((concept, index) => ({
    localId: `ch${chapter.index}:c${index + 1}`,
    name: concept.name,
    type: concept.entityId.startsWith('term:') ? 'term' : 'concept',
    aliases: [],
    definition: '',
    points: [],
    sourceCfis: concept.firstCfi ? [concept.firstCfi] : [],
    confidence: concept.weight,
  }))
  const callsBefore = calls.length
  const started = Date.now()
  const outcome = await runChapterL1(
    {
      bookId,
      chapter,
      siblings: siblingList,
      concepts,
      coreCount: concepts.length,
      recordVersion: draft.recordVersion,
      budgets,
      model,
    },
    { extract: extractPort },
  )
  const ms = Date.now() - started
  const stageMs = {}
  for (const call of calls.slice(callsBefore)) {
    stageMs[call.stage] = (stageMs[call.stage] ?? 0) + call.ms
  }
  chapterRows.push({
    index: chapter.index,
    title: chapter.title,
    chars: chapter.text.length,
    ms,
    stageMs,
    calls: outcome.calls,
    skipped: outcome.skipped,
    status: outcome.record.status,
    keyPoints: outcome.record.keyPoints.length,
    relations: outcome.record.relations.length,
    coveredSections: outcome.record.coverage.coveredSections,
    sections: outcome.record.structure.length,
    error: outcome.error ?? null,
    verifyError: outcome.verifyError ?? null,
  })
  process.stdout.write(
    `章 ${chapter.index}·${chapter.title} ${chapter.text.length}字 ${(ms / 1000).toFixed(1)}s ` +
      `关键点${outcome.record.keyPoints.length} 关系${outcome.record.relations.length} 状态${outcome.record.status}` +
      `${outcome.error ? ` 失败：${outcome.error}` : ''}\n`,
  )
}

const totalChars = chapterRows.reduce((sum, row) => sum + row.chars, 0)
const totalMs = chapterRows.reduce((sum, row) => sum + row.ms, 0)
const stageTotals = {}
for (const call of calls) {
  stageTotals[call.stage] = (stageTotals[call.stage] ?? 0) + call.ms
}
const summary = {
  schemaVersion: 1,
  kind: 'l1-efficiency-run',
  generatedAt: new Date().toISOString(),
  model,
  baseUrl,
  budgets,
  promptVersion: expectedPrompt,
  totals: {
    chapters: chapterRows.length,
    chars: totalChars,
    ms: totalMs,
    calls: calls.length,
    msPerKiloChar: totalChars === 0 ? null : totalMs / (totalChars / 1000),
    stageMs: stageTotals,
  },
  chapters: chapterRows,
  calls,
  plan,
}

fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)

process.stdout.write(
  [
    '',
    `合计 ${chapterRows.length} 章 ${totalChars}字 ${calls.length} 次调用 ${(totalMs / 1000).toFixed(1)}s`,
    `单位成本 ${summary.totals.msPerKiloChar === null ? 'n/a' : `${summary.totals.msPerKiloChar.toFixed(1)}ms/千字`}` +
      `，每章均 ${(totalMs / Math.max(1, chapterRows.length) / 1000).toFixed(1)}s`,
    `阶段耗时 ${Object.entries(stageTotals)
      .map(([stage, ms]) => `${stage} ${(ms / 1000).toFixed(1)}s`)
      .join('、')}`,
    `摘要 ${path.join(outDir, 'summary.json')}`,
    '用 node tools/eval/knowledge/efficiency.mjs --l1 该目录 汇总成表。',
  ].join('\n') + '\n',
)
