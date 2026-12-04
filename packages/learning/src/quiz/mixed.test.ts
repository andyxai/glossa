import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MIXED_REVIEW_DEFAULT_COUNT,
  planMixedReview,
  type MixedReviewCandidate,
  type MixedReviewOptions,
  type MixedReviewPick,
} from './mixed.ts'

const NOW = 1_000_000

const make = (
  id: number,
  chapter: number,
  entity: number,
  form: MixedReviewCandidate['form'] = 'definition',
  extra: Partial<MixedReviewCandidate> = {},
): MixedReviewCandidate => ({
  questionId: `q${id}`,
  entityId: `e${entity}`,
  chapterId: `c${chapter}`,
  bookId: 'b1',
  form,
  stemHash: `h${id}`,
  ...extra,
})

/** 15 题 / 4 章：2 道薄弱、1 道到期、1 道最近错题，其余未检验。 */
const library: MixedReviewCandidate[] = [
  make(1, 1, 1, 'definition', { weak: true }),
  make(2, 1, 2, 'mechanism', { dueAt: NOW - 1 }),
  make(3, 1, 3, 'application'),
  make(4, 2, 4),
  make(5, 2, 1, 'comparison', { lastWrong: NOW - 500 }),
  make(6, 2, 5, 'counterexample'),
  make(7, 3, 6),
  make(8, 3, 7, 'mechanism'),
  make(9, 3, 8, 'application'),
  make(10, 4, 9),
  make(11, 4, 10, 'comparison'),
  make(12, 4, 11, 'mechanism'),
  make(13, 1, 12),
  make(14, 2, 13),
  make(15, 4, 1),
]

const plan = (
  candidates: readonly MixedReviewCandidate[],
  options: Partial<MixedReviewOptions> = {},
) => planMixedReview(candidates, { now: NOW, ...options })

const chaptersOf = (picks: readonly MixedReviewPick[]) =>
  new Set(picks.map((pick) => pick.chapterId))

const assertConstraints = (picks: readonly MixedReviewPick[], expected: number): void => {
  assert.equal(picks.length, expected)
  assert.ok(chaptersOf(picks).size >= 3, '至少覆盖 3 个章节')
  const entityCounts = new Map<string, number>()
  for (const pick of picks) {
    entityCounts.set(pick.entityId, (entityCounts.get(pick.entityId) ?? 0) + 1)
  }
  for (const [entityId, count] of entityCounts) {
    assert.ok(count <= 2, `实体 ${entityId} 出现 ${count} 次`)
  }
  for (let index = 1; index < picks.length; index += 1) {
    assert.notEqual(
      picks[index].chapterId,
      picks[index - 1].chapterId,
      `第 ${index} 题与上一题同章`,
    )
  }
  assert.ok(
    picks.some((pick) => pick.form === 'application' || pick.form === 'counterexample'),
    '至少 1 道应用/反例题',
  )
  assert.equal(new Set(picks.map((pick) => pick.questionId)).size, picks.length)
  assert.equal(new Set(picks.map((pick) => pick.stemHash)).size, picks.length)
  assert.ok(picks.every((pick) => pick.bookId === 'b1'))
  const libraryIds = new Set(library.map((candidate) => candidate.questionId))
  assert.ok(picks.every((pick) => libraryIds.has(pick.questionId)))
}

test('20 个 seed 全部满足 §4.2 约束', () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const result = plan(library, { seed })
    assert.equal(result.requested, MIXED_REVIEW_DEFAULT_COUNT)
    assert.equal(result.bookId, 'b1')
    assert.equal(result.shortfall, null)
    assert.equal(result.missingApplication, false)
    assertConstraints(result.questions, MIXED_REVIEW_DEFAULT_COUNT)
  }
})

test('同一 seed 结果完全一致', () => {
  for (const seed of [1, 7, 42, 'glossa']) {
    assert.deepEqual(plan(library, { seed }), plan(library, { seed }))
  }
})

test('不同 seed 会补进不同的未检验题', () => {
  const seen = new Set<string>()
  for (let seed = 1; seed <= 20; seed += 1) {
    seen.add(
      plan(library, { seed })
        .questions.map((pick) => pick.questionId)
        .join(','),
    )
  }
  assert.ok(seen.size > 1, '20 个 seed 不应给出同一套题')
})

test('优先取薄弱 / 到期 / 最近错题', () => {
  const prioritized = ['q1', 'q2', 'q5']
  for (let seed = 1; seed <= 20; seed += 1) {
    const ids = new Set(plan(library, { seed }).questions.map((pick) => pick.questionId))
    for (const id of prioritized) assert.ok(ids.has(id), `seed ${seed} 漏了优先题 ${id}`)
  }
  const tiers = plan(library, { seed: 3 }).questions.map((pick) => pick.tier)
  assert.ok(tiers.includes('weak') || tiers.includes('recent_wrong'))
})

test('同一实体最多 2 题，即便候选充足', () => {
  const sameEntity = Array.from({ length: 6 }, (_, index) => make(index + 1, (index % 3) + 1, 99))
  const result = plan(sameEntity, { seed: 5 })
  assert.equal(result.questions.length, 2)
  assert.equal(result.questions.filter((pick) => pick.entityId === 'e99').length, 2)
  assert.ok(result.shortfall)
  assert.ok(result.shortfall.reasons.includes('entity_cap'))
})

test('候选不足 5 题时返回实际数量并说明 shortfall', () => {
  const thin = [make(1, 1, 1), make(2, 2, 2), make(3, 3, 3)]
  const result = plan(thin, { seed: 2 })
  assert.equal(result.questions.length, 3)
  assert.equal(result.available, 3)
  assert.equal(result.requested, 5)
  assert.ok(result.shortfall)
  assert.equal(result.shortfall.missing, 2)
  assert.equal(result.shortfall.selected, 3)
  assert.ok(result.shortfall.reasons.includes('not_enough_candidates'))
  assert.ok(result.shortfall.message.includes('3'))
  assert.equal(new Set(result.questions.map((pick) => pick.questionId)).size, 3)
})

test('没有应用 / 反例题时明示 missingApplication，不造假', () => {
  const plain = [
    make(1, 1, 1),
    make(2, 1, 2, 'mechanism'),
    make(3, 2, 3),
    make(4, 2, 4, 'comparison'),
    make(5, 3, 5),
    make(6, 3, 6, 'mechanism'),
    make(7, 4, 7),
    make(8, 4, 8),
  ]
  const result = plan(plain, { seed: 9 })
  assert.equal(result.questions.length, 5)
  assert.equal(result.missingApplication, true)
  assert.ok(result.warnings.includes('missing_application'))
  assert.ok(
    result.questions.every((pick) => pick.form !== 'application' && pick.form !== 'counterexample'),
  )
})

test('单章候选会被裁剪，不硬凑相邻同章', () => {
  const oneChapter = Array.from({ length: 5 }, (_, index) => make(index + 1, 1, index + 1))
  const result = plan(oneChapter, { seed: 4 })
  assert.equal(result.questions.length, 1)
  assert.ok(result.shortfall)
  assert.ok(result.shortfall.reasons.includes('adjacent_chapter'))
  assert.equal(result.questions[0].chapterId, 'c1')
})

test('只在一本书内混合；缺省选候选最多的书', () => {
  const b1 = [make(1, 1, 1), make(2, 2, 2), make(3, 3, 3)]
  const b2 = Array.from({ length: 6 }, (_, index) =>
    make(10 + index, (index % 3) + 1, 10 + index, 'definition', { bookId: 'b2' }),
  )
  const both = [...b1, ...b2]

  const defaulted = plan(both, { seed: 6 })
  assert.equal(defaulted.bookId, 'b2')
  assert.ok(defaulted.questions.every((pick) => pick.bookId === 'b2'))

  const explicit = plan(both, { seed: 6, bookId: 'b1' })
  assert.equal(explicit.bookId, 'b1')
  assert.equal(explicit.questions.length, 3)
  assert.ok(explicit.questions.every((pick) => pick.bookId === 'b1'))
})

test('题量可配置', () => {
  const result = plan(library, { seed: 8, count: 3 })
  assert.equal(result.requested, 3)
  assert.equal(result.questions.length, 3)
  assert.equal(chaptersOf(result.questions).size, 3)
  assert.equal(result.shortfall, null)
})

test('题干重复的候选只留一条', () => {
  const duplicated = [
    make(1, 1, 1),
    { ...make(2, 1, 2), stemHash: 'h1' },
    make(3, 2, 3),
    make(4, 2, 4),
    make(5, 3, 5),
    make(6, 3, 6),
    make(7, 4, 7),
  ]
  const result = plan(duplicated, { seed: 11 })
  const stems = result.questions.map((pick) => pick.stemHash)
  assert.equal(result.available, 6)
  assert.equal(new Set(stems).size, stems.length)
})

test('非法题量与缺失时间直接报错', () => {
  assert.throws(() => plan(library, { count: 0 }))
  assert.throws(() => planMixedReview(library, { now: Number.NaN }))
  assert.throws(() => planMixedReview(library, { now: 0 }))
})
