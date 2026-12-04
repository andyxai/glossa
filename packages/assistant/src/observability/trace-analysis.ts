/**
 * 助手 trace 的确定性分析：解析导出 JSONL、按固定口径计算指标、聚类失败并生成候选提案。
 *
 * 这里是唯一实现；`tools/evolve/*.mjs` 只是 CLI 薄封装，界面也直接复用这些纯函数。
 * 不读文件、不连数据库、不调模型，便于在 Node 与 WebView 两侧跑同一套口径。
 */

export type TraceRecord = Record<string, unknown>

export interface TraceRunRow extends TraceRecord {
  id: string
  status?: string
}

export interface TraceEventRow extends TraceRecord {
  runId: string
  type: string
  seq?: number
  payload?: TraceRecord
  payload_json?: TraceRecord | string
}

export interface TraceFeedbackRow extends TraceRecord {
  run_id?: string
  runId?: string
  rating?: string
  reason?: string | null
  note?: string | null
}

export interface TraceExport {
  runs: TraceRunRow[]
  events: TraceEventRow[]
  feedback: TraceFeedbackRow[]
  manifest: TraceRecord | null
  badLines: number
}

export interface MetricValue {
  n: number
  /** 样本 < MIN_SAMPLES 时为 null，只给计数，避免小样本误判。 */
  value: number | null
}

export type TraceMetrics = ReturnType<typeof computeTraceMetrics>

export interface DiagnosisResult {
  metrics: TraceMetrics
  deltas: Record<string, { current: number; baseline: number; delta: number }>
  clusters: Array<{ errorCode: string; tool: string; count: number }>
  adjacentPairs: Array<{ pair: string; count: number }>
  candidates: Array<{ metric: string; face: string; hypothesis: string; observed: number }>
  proposals: Array<{
    hash: string
    face: string
    hypothesis: string
    evidence: { metric: string; observed: number }
    diff: string
    expectedMetric: string
    rollback: string
  }>
  skipped: Array<{
    metric: string
    face: string
    hypothesis: string
    observed: number
    hash: string
    reason: string
  }>
}

const MIN_SAMPLES = 30

/** 配置面；提案不得越过这些面（assistant-trace-and-evolution.md §8.4）。 */
export const CONFIG_FACES = [
  '系统提示规则',
  '工具描述',
  '上下文策略',
  '路由与超时',
  '工具合并/别名',
] as const

export function parseTraceExport(text: string): TraceExport {
  const runs = new Map<string, TraceRunRow>()
  const events: TraceEventRow[] = []
  const feedback: TraceFeedbackRow[] = []
  let manifest: TraceRecord | null = null
  let badLines = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj: TraceRecord
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        badLines += 1
        continue
      }
      obj = parsed as TraceRecord
    } catch {
      badLines += 1
      continue
    }
    if (!obj.type) {
      badLines += 1
      continue
    }
    if (obj.type === 'run' && typeof obj.id === 'string') {
      runs.set(obj.id, obj as TraceRunRow)
    } else if (obj.type === 'event' && typeof obj.runId === 'string') {
      // 信封 type 已被 'event' 占用，§3.2 的事件种类放在 eventType；归一化到 type 供下游读。
      events.push({
        ...obj,
        type: typeof obj.eventType === 'string' ? obj.eventType : 'event',
      } as TraceEventRow)
    } else if (obj.type === 'feedback' && typeof obj.run_id === 'string') {
      feedback.push(obj as TraceFeedbackRow)
    } else if (obj.type === 'manifest') {
      manifest = obj
    } else {
      badLines += 1
    }
  }
  return { runs: [...runs.values()], events, feedback, manifest, badLines }
}

export function groupEventsByRun(
  events: ReadonlyArray<TraceEventRow>,
): Map<string, TraceEventRow[]> {
  const byRun = new Map<string, TraceEventRow[]>()
  for (const event of events) {
    if (!event.runId) continue
    const list = byRun.get(event.runId)
    if (list) list.push(event)
    else byRun.set(event.runId, [event])
  }
  for (const list of byRun.values()) list.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  return byRun
}

const payloadOf = (event: TraceEventRow): TraceRecord => {
  const raw = event.payload ?? event.payload_json
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as TraceRecord
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as TraceRecord
      }
    } catch {
      return {}
    }
  }
  return {}
}

const numberField = (row: TraceRecord, key: string): number => {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

const ratio = (num: number, den: number): MetricValue => ({
  n: den,
  value: den >= MIN_SAMPLES ? num / den : null,
})

/** 线性插值分位（numpy 默认 / R type-7）：idx=(n-1)*q，向上下取整加权。 */
const percentile = (values: ReadonlyArray<unknown>, q: number): MetricValue => {
  const arr = values
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .sort((a, b) => a - b)
  if (arr.length < MIN_SAMPLES) return { n: arr.length, value: null }
  const idx = (arr.length - 1) * q
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  const frac = idx - lo
  return { n: arr.length, value: arr[lo] * (1 - frac) + arr[hi] * frac }
}

/**
 * 指标口径固定见 assistant-trace-and-evolution.md §7。
 * 样本 <30 的窗口只给计数不给比率/分位（value=null）。
 */
export function computeTraceMetrics(
  runs: ReadonlyArray<TraceRunRow>,
  events: ReadonlyArray<TraceEventRow>,
  feedback: ReadonlyArray<TraceFeedbackRow>,
) {
  const byRun = groupEventsByRun(events)
  const statusCounts: Record<string, number> = {}
  for (const run of runs) {
    const status = typeof run.status === 'string' ? run.status : 'unknown'
    statusCounts[status] = (statusCounts[status] ?? 0) + 1
  }

  const nonInterrupted = runs.filter((run) => run.status !== 'interrupted')
  const completed = runs.filter((run) => run.status === 'completed')
  const interrupted = runs.filter((run) => run.status === 'interrupted')
  const recallRuns = runs.filter((run) => numberField(run, 'needs_recall') === 1)

  let toolCalls = 0
  let toolErrors = 0
  let redundant = 0
  let approvalDecided = 0
  let approvalRejected = 0
  const runsWithFailedTool = new Set<string>()
  const runsWithBudgetSkip = new Set<string>()
  for (const run of runs) {
    const list = byRun.get(run.id) ?? []
    const seen = new Map<string, number>()
    for (const event of list) {
      const payload = payloadOf(event)
      if (event.type === 'tool.started') {
        toolCalls += 1
        const key = `${String(payload.name ?? '')}|${String(payload.argsHash ?? '')}`
        seen.set(key, (seen.get(key) ?? 0) + 1)
      } else if (event.type === 'tool.finished') {
        if (payload.ok === false) {
          toolErrors += 1
          runsWithFailedTool.add(run.id)
        }
      } else if (event.type === 'tool.skipped') {
        if (payload.reason === 'budget') runsWithBudgetSkip.add(run.id)
      } else if (event.type === 'approval.decided') {
        approvalDecided += 1
        if (payload.outcome === 'rejected') approvalRejected += 1
      }
    }
    for (const count of seen.values()) redundant += Math.max(0, count - 1)
  }

  const failedToolRuns = runs.filter((run) => runsWithFailedTool.has(run.id))
  const selfHealed = failedToolRuns.filter((run) => run.status === 'completed')
  const expanded = recallRuns.filter((run) => numberField(run, 'recall_expanded') === 1)
  const repaired = recallRuns.filter((run) => numberField(run, 'repair_count') > 0)
  const repairYield = repaired.filter((run) => numberField(run, 'citation_count') > 0)
  const noEvidence = recallRuns.filter((run) => numberField(run, 'no_evidence') === 1)
  const emptyRecall = recallRuns.filter((run) => numberField(run, 'recall_final_passages') === 0)
  const citedRuns = recallRuns.filter((run) => numberField(run, 'recall_final_passages') > 0)
  const citationSum = citedRuns.reduce((sum, run) => sum + numberField(run, 'citation_count'), 0)
  const passageSum = citedRuns.reduce(
    (sum, run) => sum + numberField(run, 'recall_final_passages'),
    0,
  )

  const down = feedback.filter((row) => row.rating === 'down')
  const downvoteReasons: Record<string, number> = {}
  let downvoteNotes = 0
  for (const row of down) {
    const reason =
      typeof row.reason === 'string' && row.reason.trim() ? row.reason.trim() : 'unspecified'
    downvoteReasons[reason] = (downvoteReasons[reason] ?? 0) + 1
    if (typeof row.note === 'string' && row.note.trim()) downvoteNotes += 1
  }

  const windowDistribution: Record<string, number> = {}
  for (const run of recallRuns) {
    const window =
      typeof run.recall_final_window === 'string' && run.recall_final_window
        ? run.recall_final_window
        : 'unknown'
    windowDistribution[window] = (windowDistribution[window] ?? 0) + 1
  }

  return {
    sample: { runs: runs.length, events: events.length, feedback: feedback.length },
    statusCounts,
    successRate: ratio(completed.length, nonInterrupted.length),
    interruptRate: ratio(interrupted.length, runs.length),
    toolErrorRate: ratio(toolErrors, toolCalls),
    selfHealRate: ratio(selfHealed.length, failedToolRuns.length),
    redundancyRate: ratio(redundant, toolCalls),
    approvalRejectRate: ratio(approvalRejected, approvalDecided),
    contextChars: percentile(
      runs.map((run) => run.context_chars),
      0.5,
    ),
    contextCharsP95: percentile(
      runs.map((run) => run.context_chars),
      0.95,
    ),
    emptyRecallRate: ratio(emptyRecall.length, recallRuns.length),
    expandTriggerRate: ratio(expanded.length, recallRuns.length),
    repairTriggerRate: ratio(repaired.length, recallRuns.length),
    repairYieldRate: ratio(repairYield.length, repaired.length),
    noEvidenceRate: ratio(noEvidence.length, recallRuns.length),
    recallMs: percentile(
      recallRuns.map((run) => run.recall_ms),
      0.5,
    ),
    recallMsP95: percentile(
      recallRuns.map((run) => run.recall_ms),
      0.95,
    ),
    recallChars: percentile(
      recallRuns.map((run) => run.recall_chars),
      0.5,
    ),
    recallCharsP95: percentile(
      recallRuns.map((run) => run.recall_chars),
      0.95,
    ),
    windowDistribution,
    budgetHitRate: ratio(runsWithBudgetSkip.size, runs.length),
    costCny: percentile(
      runs.map((run) => run.cost_cny),
      0.5,
    ),
    costCnyP95: percentile(
      runs.map((run) => run.cost_cny),
      0.95,
    ),
    durationMs: percentile(
      runs.map((run) => run.duration_ms),
      0.5,
    ),
    durationMsP95: percentile(
      runs.map((run) => run.duration_ms),
      0.95,
    ),
    citationRetention: {
      n: citedRuns.length,
      value: citedRuns.length >= MIN_SAMPLES && passageSum > 0 ? citationSum / passageSum : null,
    },
    downvoteRate: ratio(down.length, feedback.length),
    downvoteReasons,
    downvoteNotes,
  }
}

export function diffMetrics(
  current: Record<string, unknown>,
  baseline: Record<string, unknown> | undefined,
): Record<string, { current: number; baseline: number; delta: number }> {
  if (!baseline) return {}
  const deltas: Record<string, { current: number; baseline: number; delta: number }> = {}
  for (const [key, currentValue] of Object.entries(current)) {
    const baseValue = baseline[key]
    if (
      currentValue &&
      baseValue &&
      typeof currentValue === 'object' &&
      typeof baseValue === 'object'
    ) {
      const cur = (currentValue as { value?: unknown }).value
      const base = (baseValue as { value?: unknown }).value
      if (typeof cur === 'number' && typeof base === 'number') {
        deltas[key] = { current: cur, baseline: base, delta: cur - base }
      }
    }
  }
  return deltas
}

export function clusterFailures(
  runs: ReadonlyArray<TraceRunRow>,
  events: ReadonlyArray<TraceEventRow>,
): Array<{ errorCode: string; tool: string; count: number }> {
  const runById = new Map(runs.map((run) => [run.id, run]))
  const clusters = new Map<string, number>()
  for (const event of events) {
    if (event.type !== 'tool.finished') continue
    const payload = payloadOf(event)
    if (payload.ok !== false) continue
    const run = runById.get(event.runId)
    const runCode = typeof run?.error_code === 'string' ? run.error_code : undefined
    const payloadCode = typeof payload.code === 'string' ? payload.code : undefined
    const code = runCode ?? payloadCode ?? '-'
    const tool = typeof payload.name === 'string' ? payload.name : '-'
    const key = `${code}|${tool}`
    clusters.set(key, (clusters.get(key) ?? 0) + 1)
  }
  return [...clusters.entries()]
    .map(([key, count]) => {
      const [errorCode, tool] = key.split('|')
      return { errorCode, tool, count }
    })
    .sort((a, b) => b.count - a.count)
}

export function adjacentToolPairs(
  runs: ReadonlyArray<TraceRunRow>,
  events: ReadonlyArray<TraceEventRow>,
): Array<{ pair: string; count: number }> {
  const byRun = groupEventsByRun(events)
  const pairs = new Map<string, number>()
  for (const run of runs) {
    const names = (byRun.get(run.id) ?? [])
      .filter((event) => event.type === 'tool.started')
      .map((event) => String(payloadOf(event).name ?? ''))
    for (let i = 0; i + 1 < names.length; i += 1) {
      const pair = `${names[i]} -> ${names[i + 1]}`
      pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
    }
  }
  return [...pairs.entries()]
    .map(([pair, count]) => ({ pair, count }))
    .sort((a, b) => b.count - a.count)
}

/**
 * 纯 JS 的稳定短哈希，只用于界面内展示/去重。
 * CLI 与决策日志仍传 sha256 版本，确保历史提案哈希不变。
 */
export function fallbackProposalHash(face: string, hypothesis: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (const byte of new TextEncoder().encode(`${face}|${hypothesis}`)) {
    hash = ((hash ^ BigInt(byte)) * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

export type ProposalHash = (face: string, hypothesis: string) => string

// 阈值见 §8.3。value=null（样本<30）的指标不触发告警。
export function findCandidates(
  metrics: TraceMetrics,
  deltas: Record<string, { current: number; baseline: number; delta: number }>,
): Array<{ metric: string; face: string; hypothesis: string; observed: number }> {
  const candidates: Array<{
    metric: string
    face: string
    hypothesis: string
    observed: number
  }> = []
  const push = (metric: string, face: string, hypothesis: string, observed: number) => {
    candidates.push({ metric, face, hypothesis, observed })
  }
  const value = (metric: unknown): number | null => {
    if (!metric || typeof metric !== 'object') return null
    const current = (metric as { value?: unknown }).value
    return typeof current === 'number' ? current : null
  }
  const toolErr = value(metrics.toolErrorRate)
  if (toolErr !== null && toolErr >= 0.05) {
    push('toolErrorRate', '工具描述', '补一句「何时不要用」并澄清入参，降低误用', toolErr)
  }
  const selfHeal = value(metrics.selfHealRate)
  if (selfHeal !== null && selfHeal < 0.6) {
    push('selfHealRate', '系统提示规则', '增加一条「工具失败后先读错误再重试或换路」规则', selfHeal)
  }
  const redundancy = value(metrics.redundancyRate)
  if (redundancy !== null && redundancy >= 0.2) {
    push('redundancyRate', '工具合并/别名', '按门槛合并同参重复调用的工具或加别名', redundancy)
  }
  const budget = value(metrics.budgetHitRate)
  if (budget !== null && budget >= 0.05) {
    push('budgetHitRate', '路由与超时', '放宽单轮预算或把高频任务路由到快模型', budget)
  }
  const p95Delta = deltas.durationMsP95
  if (p95Delta && p95Delta.baseline > 0 && p95Delta.delta / p95Delta.baseline >= 0.3) {
    push('durationMsP95', '路由与超时', '把慢任务分档到快模型或下调超时重试', p95Delta.current)
  }
  const down = value(metrics.downvoteRate)
  if (down !== null && down >= 0.1) {
    push('downvoteRate', '上下文策略', '提高检索 top-k / facts 条数以补上下文', down)
  }
  return candidates
}

export function buildProposals(
  candidates: ReadonlyArray<{ metric: string; face: string; hypothesis: string; observed: number }>,
  rejected: ReadonlySet<string>,
  hashProposal: ProposalHash = fallbackProposalHash,
): Pick<DiagnosisResult, 'proposals' | 'skipped'> {
  const seen = new Set<string>()
  const proposals: DiagnosisResult['proposals'] = []
  const skipped: DiagnosisResult['skipped'] = []
  for (const candidate of candidates) {
    if (!(CONFIG_FACES as readonly string[]).includes(candidate.face)) continue
    const hash = hashProposal(candidate.face, candidate.hypothesis)
    if (rejected.has(hash) || seen.has(hash)) {
      skipped.push({
        ...candidate,
        hash,
        reason: rejected.has(hash) ? 'rejected-before' : 'duplicate',
      })
      continue
    }
    seen.add(hash)
    proposals.push({
      hash,
      face: candidate.face,
      hypothesis: candidate.hypothesis,
      evidence: { metric: candidate.metric, observed: candidate.observed },
      diff: '（草稿：仅提示/描述/常量精确 diff，待人工填写）',
      expectedMetric: candidate.metric,
      rollback: '切回上一 prompt_version',
    })
  }
  return { proposals, skipped }
}

/** 从决策日志中提取 16 位提案哈希；日志不存在时由 CLI 传空 Set。 */
export function rejectedHashes(text: string): Set<string> {
  return new Set([...text.matchAll(/\b([0-9a-f]{16})\b/g)].map((match) => match[1]))
}

export function diagnoseTrace(
  data: Pick<TraceExport, 'runs' | 'events' | 'feedback'>,
  baseline: { metrics?: Record<string, unknown> } | null | undefined,
  rejected: ReadonlySet<string> = new Set(),
  hashProposal: ProposalHash = fallbackProposalHash,
): DiagnosisResult {
  const metrics = computeTraceMetrics(data.runs, data.events, data.feedback)
  const deltas = diffMetrics(metrics, baseline?.metrics)
  const candidates = findCandidates(metrics, deltas)
  const { proposals, skipped } = buildProposals(candidates, rejected, hashProposal)
  return {
    metrics,
    deltas,
    clusters: clusterFailures(data.runs, data.events),
    adjacentPairs: adjacentToolPairs(data.runs, data.events),
    candidates,
    proposals,
    skipped,
  }
}

export function diagnosisMarkdown(result: DiagnosisResult): string {
  const lines = ['# 诊断摘要', '']
  lines.push(
    `样本：run ${result.metrics.sample.runs} / event ${result.metrics.sample.events} / feedback ${result.metrics.sample.feedback}`,
  )
  lines.push('', '## 超阈候选')
  if (result.candidates.length === 0) {
    lines.push('（无；样本<30 的指标只计数不告警）')
  }
  for (const candidate of result.candidates) {
    lines.push(
      `- ${candidate.metric} = ${candidate.observed} → 面「${candidate.face}」：${candidate.hypothesis}`,
    )
  }
  lines.push('', '## 失败聚类')
  for (const cluster of result.clusters.slice(0, 10)) {
    lines.push(`- ${cluster.errorCode} / ${cluster.tool} × ${cluster.count}`)
  }
  lines.push('', '## 提案（仅配置面，待人批）')
  for (const proposal of result.proposals) {
    lines.push(`- [${proposal.hash}] ${proposal.face}：${proposal.hypothesis}`)
  }
  for (const skipped of result.skipped) {
    lines.push(`- （跳过 ${skipped.reason}）${skipped.face}：${skipped.hypothesis}`)
  }
  return lines.join('\n')
}

/** 兼容原 CLI 的命名。 */
export const summaryMarkdown = diagnosisMarkdown
