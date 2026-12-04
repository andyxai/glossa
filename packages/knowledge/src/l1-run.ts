/**
 * L1 编排：关键点优先 → 定向补关系 → 覆盖回记录（§5.2）。
 *
 * 与 pipeline.ts 的分段抽概念不同，这里每章固定 2 次调用（章级预筛可降到 0 次），
 * 章节长度只影响窗口选择。端口只收一个 `extract`，测试与本地 mock 不必起模型。
 */
import {
  DEFAULT_STAGE_BUDGETS,
  KEYPOINT_PROMPT_VERSION,
  SPAN_RELATION_PROMPT_VERSION,
  VERIFY_PROMPT_VERSION,
  buildKeyPointPrompt,
  buildSpanRelationPrompt,
  buildVerifyPrompt,
  chapterWindows,
  parseKeyPointOutput,
  parseSpanRelationOutput,
  parseVerifyOutput,
  promptVersionFor,
  relationStageDecision,
  relationWindows,
  verifySample,
  type L1KeyPointResult,
  type L1SpanRelationResult,
  type L1VerifyItem,
  type L1VerifyResult,
  type ReasoningBudget,
  type StageBudgets,
} from './l1.ts'
import { buildL0Record, withContentHash } from './record.ts'
import type { ChapterRecordDraft, RecordCoverage, RecordKeyPoint } from './record.ts'
import type { RelationDraftInput } from './entities.ts'
import type { ChapterSibling, CompileChapter, ConceptCandidate } from './pipeline.ts'

export interface L1ExtractRequest {
  stage: 'keyPoints' | 'relations' | 'verify'
  chapter: CompileChapter
  system: string
  user: string
  /** 该阶段的思考档；provider 不支持时由调用方退化为提示词约束。 */
  budget: ReasoningBudget
  signal?: AbortSignal
}

export type L1ExtractPort = (request: L1ExtractRequest) => Promise<string | unknown>

export interface L1RunInput {
  bookId: string
  chapter: CompileChapter
  siblings?: readonly ChapterSibling[]
  sharedNames?: readonly string[]
  /** 用于关系清单的本章概念（localId 可带 `ch{index}:` 前缀）。 */
  concepts: readonly ConceptCandidate[]
  /** role=core 的概念数；缺省按传入清单全量计，由调用方按需收紧。 */
  coreCount?: number
  recordVersion?: number
  budgets?: StageBudgets
  model?: string
}

export interface L1RunPorts {
  extract: L1ExtractPort
  signal?: AbortSignal
}

export interface L1RunResult {
  record: ChapterRecordDraft
  keyPoints: L1KeyPointResult | null
  relations: L1SpanRelationResult | null
  verify: L1VerifyResult | null
  calls: number
  /** 预筛章只做 L0，不进模型。 */
  skipped: boolean
  error?: string
  /** 复核阶段失败（fail-open，不影响记录状态）。 */
  verifyError?: string
}

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export async function runChapterL1(input: L1RunInput, ports: L1RunPorts): Promise<L1RunResult> {
  const budgets = input.budgets ?? DEFAULT_STAGE_BUDGETS
  const signal = ports.signal
  const base = buildL0Record({
    bookId: input.bookId,
    chapter: input.chapter,
    siblings: input.siblings,
    sharedNames: input.sharedNames,
    recordVersion: input.recordVersion,
  })
  if (base.status === 'skipped') {
    return {
      record: base,
      keyPoints: null,
      relations: null,
      verify: null,
      calls: 0,
      skipped: true,
    }
  }
  const windows = chapterWindows(input.chapter)
  if (windows.length === 0) {
    return {
      record: base,
      keyPoints: null,
      relations: null,
      verify: null,
      calls: 0,
      skipped: false,
      error: 'no_windows',
    }
  }

  let calls = 0
  let thesis = base.thesis
  let thesisCfi = base.thesisCfi
  let keyPoints = base.keyPoints
  let coveredSections = base.coverage.coveredSections
  // 来源只做归类标注（B 线只计 body），不进 content_hash：指纹覆盖正文可复现内容，来源是同一内容的归类。
  let recordRelations: RelationDraftInput[] = base.relations.map((relation) => ({
    ...relation,
    origin: 'authored' as const,
  }))
  const missing = new Set(base.coverage.missing)
  let error: string | undefined
  let keyPointResult: L1KeyPointResult | null = null
  let relationResult: L1SpanRelationResult | null = null

  const keyPointPrompt = buildKeyPointPrompt(input.chapter, input.concepts, windows)
  try {
    const raw = await ports.extract({
      stage: 'keyPoints',
      chapter: input.chapter,
      system: keyPointPrompt.system,
      user: keyPointPrompt.user,
      budget: budgets.keyPoints,
      signal,
    })
    calls += 1
    keyPointResult = parseKeyPointOutput(raw, input.chapter, windows)
    if (keyPointResult.thesis) thesis = keyPointResult.thesis
    if (keyPointResult.thesisCfi) thesisCfi = keyPointResult.thesisCfi
    if (keyPointResult.keyPoints.length >= 3) {
      keyPoints = keyPointResult.keyPoints.map((item): RecordKeyPoint => ({
        id: item.id,
        text: item.text,
        kind: item.kind,
        origin: 'body',
        section: item.section,
        ...(item.cfi ? { cfi: item.cfi } : {}),
      }))
    }
    coveredSections = keyPointResult.coveredSections
  } catch (cause) {
    calls += 1
    error = `key_points:${reasonOf(cause)}`
  }

  const decision = relationStageDecision(input.coreCount ?? input.concepts.length)
  let relationStageRan = false
  let relationInput: ReturnType<typeof relationWindows> = []
  if (!decision.run) {
    missing.delete('relations')
    missing.add('relations_optional')
  } else if (keyPointResult) {
    relationInput = relationWindows(input.chapter, keyPointResult.keyPoints)
    if (relationInput.length === 0) {
      missing.add('relations')
    } else {
      const relationPrompt = buildSpanRelationPrompt(input.chapter, input.concepts, relationInput)
      try {
        const raw = await ports.extract({
          stage: 'relations',
          chapter: input.chapter,
          system: relationPrompt.system,
          user: relationPrompt.user,
          budget: budgets.relations,
          signal,
        })
        calls += 1
        relationStageRan = true
        relationResult = parseSpanRelationOutput(raw, input.chapter, input.concepts, relationInput)
      } catch (cause) {
        calls += 1
        missing.add('relations')
        error = `${error ? `${error}; ` : ''}relations:${reasonOf(cause)}`
      }
    }
  }

  // 复核：关键点 + 两端 span 原文，低置信全查、高置信抽检（§5.4）。被拒边丢弃留 reason。
  let verifyResult: L1VerifyResult | null = null
  let verifyError: string | undefined
  if (relationResult && relationResult.relations.length > 0) {
    const sampled = verifySample(relationResult.relations)
    if (sampled.length > 0) {
      const names = new Map<string, string>()
      for (const concept of input.concepts) {
        names.set(concept.localId, concept.name)
        names.set(concept.localId.replace(/^ch\d+:/i, '').replace(/^s\d+:/i, ''), concept.name)
      }
      const keyPointBySection = new Map<string, string>()
      for (const item of keyPointResult?.keyPoints ?? []) {
        if (!keyPointBySection.has(item.section)) keyPointBySection.set(item.section, item.text)
      }
      const sectionOfSpan = new Map<string, string>()
      for (const window of relationInput) {
        for (const span of window.spans) sectionOfSpan.set(span.id, window.title)
      }
      const items: L1VerifyItem[] = sampled.map((relation, index) => {
        const section = sectionOfSpan.get(relation.spanId) ?? ''
        const keyPoint = section ? keyPointBySection.get(section) : undefined
        return {
          id: `v${index + 1}`,
          srcName: names.get(relation.srcLocalId) ?? relation.srcLocalId,
          dstName: names.get(relation.dstLocalId) ?? relation.dstLocalId,
          type: relation.type,
          ...(keyPoint ? { keyPoint } : {}),
          evidence: relation.evidence,
        }
      })
      const verifyPrompt = buildVerifyPrompt(input.chapter, items)
      try {
        const raw = await ports.extract({
          stage: 'verify',
          chapter: input.chapter,
          system: verifyPrompt.system,
          user: verifyPrompt.user,
          budget: budgets.verify,
          signal,
        })
        calls += 1
        verifyResult = parseVerifyOutput(
          raw,
          items.map((item) => item.id),
        )
        const byId = new Map(items.map((item, index) => [item.id, sampled[index]]))
        const rejected: typeof relationResult.relations = []
        for (const verdict of verifyResult.verdicts) {
          if (verdict.ok) continue
          const relation = byId.get(verdict.id)
          if (!relation) continue
          rejected.push(relation)
          relationResult.dropped.push({
            reason: 'verify_rejected',
            detail: verdict.reason ?? `${relation.srcLocalId}->${relation.dstLocalId}`,
          })
        }
        if (rejected.length > 0) {
          relationResult.relations = relationResult.relations.filter(
            (relation) => !rejected.includes(relation),
          )
        }
      } catch (cause) {
        calls += 1
        // 复核是可抽样阶段，失败时保留关系（fail-open），不影响记录状态。
        verifyError = reasonOf(cause)
      }
    }
  }
  if (relationResult) {
    recordRelations = [
      ...recordRelations,
      ...relationResult.relations.map((relation) => ({ ...relation, origin: 'body' as const })),
    ]
  }

  if (relationStageRan && relationResult && relationResult.relations.length === 0) {
    missing.add('relations')
  }
  if (recordRelations.length > 0) missing.delete('relations')
  if (thesis) missing.delete('thesis')
  if (keyPoints.length >= 3) missing.delete('key_points')

  const status: ChapterRecordDraft['status'] =
    error || !thesis || keyPoints.length < 3 ? 'partial' : 'complete'
  const coverage: RecordCoverage = {
    ...base.coverage,
    coveredSections,
    keyPoints: keyPoints.length,
    relations: recordRelations.length,
    missing: [...missing].sort(),
  }
  const { contentHash: _ignored, ...rest } = base
  const record = withContentHash({
    ...rest,
    status,
    promptVersion: promptVersionFor(
      `${KEYPOINT_PROMPT_VERSION}/${SPAN_RELATION_PROMPT_VERSION}/${VERIFY_PROMPT_VERSION}`,
      budgets,
    ),
    model: input.model ?? null,
    thesis,
    thesisCfi,
    keyPoints,
    relations: recordRelations,
    coverage,
  })
  return {
    record,
    keyPoints: keyPointResult,
    relations: relationResult,
    verify: verifyResult,
    calls,
    skipped: false,
    ...(error ? { error } : {}),
    ...(verifyError ? { verifyError } : {}),
  }
}
