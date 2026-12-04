#!/usr/bin/env node
/**
 * 效率汇总：把一次或多次运行的计时数据压成「每章 / 每阶段 / 每千字」三张账。
 *
 * 输入三种来源，可同时给：
 *   --l1 <dir>        run-l1.mjs 的产物目录（summary.json，L1 关键点路径）
 *   --report <dir>    run-extraction.mjs 的产物目录（report.json，旧概念链）
 *   --db <sqlite>     应用库（runtime_traces 阶段归因 + compile_events 阶段时间线）
 *
 * 口径提醒：旧链 calls[] 里一次失败重试各算一条；耗时按墙钟累加，
 * 单位成本用「选中章节字符数」做分母，不外推到全书除非给 --book-chars。
 *
 * 用法：
 *   node tools/eval/knowledge/efficiency.mjs --l1 runs/knowledge-layer/20261116-l1
 *   node tools/eval/knowledge/efficiency.mjs --report runs/knowledge-layer/20261116-ch42-43-55-qwen
 *   node tools/eval/knowledge/efficiency.mjs --db "$HOME/Library/Application Support/com.glossa.reader/glossa.sqlite3"
 *   node tools/eval/knowledge/efficiency.mjs --l1 <dir> --book-chars 379326 --json out.json
 */
import fs from 'node:fs'
import path from 'node:path'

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

const l1Dir = argOf('--l1', '')
const reportDir = argOf('--report', '')
const dbPath = argOf('--db', '')
const jsonOut = argOf('--json', '')
const bookChars = Number(argOf('--book-chars', '0')) || 0
const bookChapters = Number(argOf('--book-chapters', '0')) || 0

if (!l1Dir && !reportDir && !dbPath) {
  process.stderr.write('至少给一个来源：--l1 <dir> / --report <dir> / --db <sqlite>\n')
  process.exit(1)
}

const round = (value) => Math.round(value)
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`
const perKilo = (ms, chars) => (chars > 0 ? `${(ms / (chars / 1000)).toFixed(1)}ms/千字` : 'n/a')
const num = (value) => (Number.isFinite(value) ? Number(value).toLocaleString('en-US') : '—')

const percentile = (values, p) => {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

const sections = []
const aggregate = { generatedAt: new Date().toISOString(), sources: [] }

// ---------------------------------------------------------------------------
// L1：summary.json 自带每章与每阶段
// ---------------------------------------------------------------------------
if (l1Dir) {
  const file = fs.statSync(l1Dir).isDirectory() ? path.join(l1Dir, 'summary.json') : l1Dir
  const summary = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (summary.kind !== 'l1-efficiency-run') {
    process.stderr.write(`${file} 不是 l1-efficiency-run 产物，跳过。\n`)
  } else {
    const chapters = summary.chapters
    const rows = chapters.map((row) => ({
      index: row.index,
      title: row.title,
      chars: row.chars,
      ms: row.ms,
      calls: row.calls,
      keyPoints: row.keyPoints,
      relations: row.relations,
      status: row.status,
      stages: row.stageMs,
      ...(row.error ? { error: row.error } : {}),
      ...(row.verifyError ? { verifyError: row.verifyError } : {}),
    }))
    const stageMs = summary.totals.stageMs
    const stageCalls = summary.calls.reduce((acc, call) => {
      acc[call.stage] = (acc[call.stage] ?? 0) + 1
      return acc
    }, {})
    sections.push({
      kind: 'l1',
      title: `L1 关键点路径（${summary.model}，预算 ${JSON.stringify(summary.budgets)}）`,
      dir: path.relative(repoRoot, path.dirname(file)),
      rows,
      stageMs,
      stageCalls,
      totals: {
        chapters: chapters.length,
        chars: summary.totals.chars,
        ms: summary.totals.ms,
        calls: summary.totals.calls,
        msPerKiloChar: summary.totals.msPerKiloChar,
        perChapterMs: chapters.length > 0 ? summary.totals.ms / chapters.length : null,
        failed: chapters.filter((row) => row.error).length,
      },
    })
    aggregate.sources.push({ kind: 'l1', dir: path.relative(repoRoot, path.dirname(file)), ...sections.at(-1).totals })
  }
}

// ---------------------------------------------------------------------------
// 旧概念链：report.json 的 calls[]
// ---------------------------------------------------------------------------
if (reportDir) {
  const file = path.join(reportDir, 'report.json')
  const report = JSON.parse(fs.readFileSync(file, 'utf8'))
  const planChars = new Map((report.plan?.chapters ?? []).map((chapter) => [chapter.index, chapter.chars]))
  const byChapter = new Map()
  for (const call of report.calls ?? []) {
    const row = byChapter.get(call.chapter) ?? {
      index: call.chapter,
      chars: planChars.get(call.chapter) ?? 0,
      ms: 0,
      calls: 0,
      failures: 0,
      stages: {},
      tokensIn: 0,
      tokensOut: 0,
    }
    row.ms += call.ms ?? 0
    row.calls += 1
    if (call.error) row.failures += 1
    row.stages[call.stage] = (row.stages[call.stage] ?? 0) + (call.ms ?? 0)
    row.tokensIn += call.usage?.inputTokens ?? 0
    row.tokensOut += call.usage?.outputTokens ?? 0
    byChapter.set(call.chapter, row)
  }
  const rows = [...byChapter.values()].sort((left, right) => left.index - right.index)
  const stageMs = {}
  const stageCalls = {}
  for (const call of report.calls ?? []) {
    stageMs[call.stage] = (stageMs[call.stage] ?? 0) + (call.ms ?? 0)
    stageCalls[call.stage] = (stageCalls[call.stage] ?? 0) + 1
  }
  const chars = rows.reduce((sum, row) => sum + row.chars, 0)
  const ms = (report.calls ?? []).reduce((sum, call) => sum + (call.ms ?? 0), 0)
  sections.push({
    kind: 'report',
    title: `旧概念链（${report.plan?.model ?? '?'}，深度 ${report.plan?.depth ?? '?'}）`,
    dir: path.relative(repoRoot, reportDir),
    rows,
    stageMs,
    stageCalls,
    totals: {
      chapters: rows.length,
      chars,
      ms,
      calls: (report.calls ?? []).length,
      msPerKiloChar: chars > 0 ? ms / (chars / 1000) : null,
      perChapterMs: rows.length > 0 ? ms / rows.length : null,
      failed: (report.calls ?? []).filter((call) => call.error).length,
    },
  })
  aggregate.sources.push({ kind: 'report', dir: path.relative(repoRoot, reportDir), ...sections.at(-1).totals })
}

// ---------------------------------------------------------------------------
// 应用库：runtime_traces 归因 + compile_events 阶段时间线
// ---------------------------------------------------------------------------
if (dbPath) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const columns = db.prepare('PRAGMA table_info(runtime_traces)').all().map((row) => row.name)
  const hasAttribution = columns.includes('chapter_id') && columns.includes('stage')
  const hasEvents = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='compile_events'")
    .get()
  const traceRows = hasAttribution
    ? db
        .prepare(
          `SELECT kind, stage, chapter_id, status, duration_ms, input_tokens, output_tokens, created_at
           FROM runtime_traces ORDER BY created_at DESC LIMIT 2000`,
        )
        .all()
    : []
  const eventJobs = hasEvents
    ? db.prepare('SELECT DISTINCT job_id FROM compile_events ORDER BY job_id DESC LIMIT 20').all()
    : []
  const byStage = new Map()
  for (const row of traceRows) {
    const key = `${row.kind}|${row.stage ?? '（无阶段）'}`
    const bucket = byStage.get(key) ?? { kind: row.kind, stage: row.stage ?? null, count: 0, failed: 0, durations: [], tokensIn: 0, tokensOut: 0, chapters: new Set() }
    bucket.count += 1
    if (row.status !== 'ok') bucket.failed += 1
    if (row.duration_ms != null) bucket.durations.push(row.duration_ms)
    bucket.tokensIn += row.input_tokens ?? 0
    bucket.tokensOut += row.output_tokens ?? 0
    if (row.chapter_id) bucket.chapters.add(row.chapter_id)
    byStage.set(key, bucket)
  }
  const stageRows = [...byStage.values()].map((bucket) => ({
    kind: bucket.kind,
    stage: bucket.stage,
    count: bucket.count,
    failed: bucket.failed,
    chapters: bucket.chapters.size,
    p50: percentile(bucket.durations, 50),
    p90: percentile(bucket.durations, 90),
    totalMs: bucket.durations.reduce((sum, value) => sum + value, 0),
    tokensIn: bucket.tokensIn,
    tokensOut: bucket.tokensOut,
  }))
  const timelines = []
  for (const { job_id: jobId } of eventJobs) {
    const events = db
      .prepare('SELECT stage, status, progress, at FROM compile_events WHERE job_id = ? ORDER BY at, id')
      .all(jobId)
    const stages = []
    for (const [index, event] of events.entries()) {
      const next = events[index + 1]
      stages.push({
        stage: event.stage,
        status: event.status,
        progress: event.progress,
        at: event.at,
        ms: next ? next.at - event.at : null,
      })
    }
    timelines.push({ jobId, stages })
  }
  db.close()
  sections.push({
    kind: 'db',
    title: `应用库（${path.basename(path.dirname(dbPath))}）`,
    dir: dbPath,
    attribution: hasAttribution,
    hasEvents: Boolean(hasEvents),
    stageRows,
    timelines,
    totals: {
      traces: traceRows.length,
      jobs: timelines.length,
    },
  })
  aggregate.sources.push({ kind: 'db', path: dbPath, traces: traceRows.length, jobs: timelines.length })
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
for (const section of sections) {
  if (section.kind === 'db') {
    process.stdout.write(`\n## ${section.title}\n`)
    if (!section.attribution) {
      process.stdout.write('  库还是旧 schema：runtime_traces 无 chapter_id/stage 列，AI 调用无法按阶段归因。\n')
    }
    if (!section.hasEvents) process.stdout.write('  库还是旧 schema：无 compile_events，编译没有阶段时间线。\n')
    if (section.stageRows.length > 0) {
      process.stdout.write('  kind   阶段        次数  失败  章数  P50      P90      合计     token 入/出\n')
      const order = (row) => ['ai', 'plugin', 'retrieval', 'eval'].indexOf(row.kind)
      for (const row of [...section.stageRows].sort((left, right) => order(left) - order(right) || String(left.stage).localeCompare(String(right.stage)))) {
        process.stdout.write(
          `  ${row.kind.padEnd(6)} ${String(row.stage ?? '—').padEnd(11)} ${String(row.count).padStart(4)} ` +
            `${String(row.failed).padStart(4)} ${String(row.chapters).padStart(4)} ` +
            `${String(row.p50 == null ? '—' : round(row.p50)).padStart(7)} ${String(row.p90 == null ? '—' : round(row.p90)).padStart(8)} ` +
            `${seconds(row.totalMs).padStart(8)}  ${num(row.tokensIn)}/${num(row.tokensOut)}\n`,
        )
      }
    }
    for (const timeline of section.timelines.slice(0, 5)) {
      process.stdout.write(`  任务 ${timeline.jobId}\n`)
      for (const stage of timeline.stages) {
        process.stdout.write(
          `    ${stage.stage.padEnd(10)} ${stage.status.padEnd(10)} ${String(Math.round(stage.progress * 100)).padStart(3)}% ` +
            `${stage.ms == null ? '（末条）' : seconds(stage.ms)}\n`,
        )
      }
    }
    continue
  }

  const { totals } = section
  process.stdout.write(`\n## ${section.title}\n  来源 ${section.dir}\n`)
  const showTokens = section.kind === 'report'
  process.stdout.write(
    '  章   字      耗时    调用  阶段明细' + (showTokens ? '                     token 入/出' : '') + '\n',
  )
  for (const row of section.rows) {
    const stages = Object.entries(row.stages ?? {})
      .map(([stage, ms]) => `${stage} ${seconds(ms)}`)
      .join('、')
    const status = row.error ? ' 失败' : row.status ? ` ${row.status}` : ''
    process.stdout.write(
      `  ${String(row.index).padStart(2)}  ${String(num(row.chars)).padStart(7)} ${seconds(row.ms).padStart(8)} ` +
        `${String(row.calls).padStart(4)}  ${stages}${status}` +
        (showTokens ? `   ${num(row.tokensIn)}/${num(row.tokensOut)}` : '') +
        '\n',
    )
  }
  process.stdout.write(
    `  合计 ${totals.chapters} 章 ${num(totals.chars)} 字 ${seconds(totals.ms)} ${totals.calls} 次调用` +
      `${totals.failed ? `（失败 ${totals.failed} 次）` : ''}\n` +
      `  阶段 ${Object.entries(section.stageMs)
        .map(([stage, ms]) => `${stage} ${seconds(ms)}×${section.stageCalls[stage] ?? 0}`)
        .join('、')}\n` +
      `  单位 ${perKilo(totals.ms, totals.chars)}，每章均 ${totals.perChapterMs == null ? 'n/a' : seconds(totals.perChapterMs)}\n`,
  )
  if (bookChars > 0 && totals.msPerKiloChar != null) {
    const projected = (totals.msPerKiloChar * bookChars) / 1000
    process.stdout.write(`  全书投影 ${num(bookChars)} 字 → ${(projected / 3600000).toFixed(1)} 小时（同一单位成本，不含并发与失败重试）\n`)
  }
  if (bookChapters > 0 && totals.perChapterMs != null) {
    const projected = (totals.perChapterMs * bookChapters) / 3600000
    process.stdout.write(`  全书投影 ${bookChapters} 章 → ${projected.toFixed(1)} 小时（每章均耗时，不含失败重试）\n`)
  }
}

if (jsonOut) {
  const withRows = { ...aggregate, sections }
  fs.writeFileSync(path.resolve(jsonOut), `${JSON.stringify(withRows, null, 2)}\n`)
  process.stdout.write(`\n汇总 JSON ${path.resolve(jsonOut)}\n`)
}
