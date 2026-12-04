import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHUNK_TARGET_MAX, CHUNK_TARGET_MIN, chunkHash, splitChapter } from './chunk.ts'
import {
  STABLE_PAGE_CHARS,
  STABLE_PAGE_VERSION,
  chapterPageSpans,
  stablePageAt,
  stablePageOf,
} from './stable-page.ts'
import { filterByUpperBound, retrievalStatus, rrfFuse, withinBound } from './retrieval.ts'

const sentence = (label: string): string => `${label.repeat(98)}。`

test('splitChapter 空文本不产块', () => {
  assert.deepEqual(splitChapter('   \n\n  '), [])
})

test('splitChapter 合并段落并落在目标区间', () => {
  const paragraph = (n: number) => sentence(`段${n}`)
  const text = [paragraph(1), paragraph(2), paragraph(3), paragraph(4)].join('\n\n')
  const chunks = splitChapter(text, 'c1')

  assert.equal(chunks.length, 2)
  assert.equal(chunks[0].chapterId, 'c1')
  assert.equal(chunks[0].ordinal, 0)
  for (const chunk of chunks) {
    const length = chunk.charEnd - chunk.charStart
    assert.ok(length >= CHUNK_TARGET_MIN, `块过短：${length}`)
    assert.ok(length <= CHUNK_TARGET_MAX + 80, `块过长：${length}`)
    assert.equal(chunk.text, text.slice(chunk.charStart, chunk.charEnd))
  }
  const overlap = chunks[0].charEnd - chunks[1].charStart
  assert.ok(overlap > 0, '相邻块应重叠')
  assert.ok(overlap <= Math.ceil(CHUNK_TARGET_MAX * 0.2), `重叠过大：${overlap}`)
})

test('splitChapter 超长段落按句读切开', () => {
  const text = Array.from({ length: 12 }, (_, i) => sentence(`句${i}`)).join('')
  const chunks = splitChapter(text)
  assert.ok(chunks.length >= 3)
  for (const chunk of chunks) {
    const length = chunk.charEnd - chunk.charStart
    // 尾段不足目标下限时会与相邻句合并，允许一次 min 的上浮
    assert.ok(length <= CHUNK_TARGET_MAX + CHUNK_TARGET_MIN, `块过长：${length}`)
  }
  const last = chunks[chunks.length - 1]
  assert.equal(last.charEnd, text.length)
  assert.ok(text.slice(last.charStart, last.charEnd).endsWith('。'))
})

test('splitChapter 同输入结果稳定且哈希可区分', () => {
  const text = `${sentence('甲')}\n\n${sentence('乙')}`
  const first = splitChapter(text, 'c1')
  const second = splitChapter(text, 'c1')
  assert.deepEqual(first, second)
  assert.equal(chunkHash('甲'.repeat(400)), chunkHash('甲'.repeat(400)))
  assert.notEqual(chunkHash('甲'.repeat(400)), chunkHash(`${'甲'.repeat(400)}乙`))
})

test('stablePage 按累计字符固定分页', () => {
  assert.equal(STABLE_PAGE_VERSION, 1)
  assert.equal(stablePageOf(0), 1)
  assert.equal(stablePageOf(STABLE_PAGE_CHARS - 1), 1)
  assert.equal(stablePageOf(STABLE_PAGE_CHARS), 2)
  assert.equal(stablePageAt(2500, 0), 3)
  assert.equal(stablePageAt(2500, 600), 4)
})

test('chapterPageSpans 跳过隐藏流且空章不推进', () => {
  const spans = chapterPageSpans([
    { chapterId: 'cover', charCount: 0 },
    { chapterId: 'ch1', charCount: 1200 },
    { chapterId: 'ad', charCount: 5000, hiddenFlow: true },
    { chapterId: 'ch2', charCount: 800 },
  ])
  assert.deepEqual(
    spans.map((span) => [span.chapterId, span.startPage, span.endPage, span.cumulativeStart]),
    [
      ['cover', 1, 1, 0],
      ['ch1', 1, 2, 0],
      ['ad', 2, 2, 1200],
      ['ch2', 2, 2, 1200],
    ],
  )
  assert.equal(spans[2].excluded, true)
})

test('rrfFuse 合并多路并保持确定性', () => {
  const fused = rrfFuse([
    {
      source: 'fts',
      hits: [
        { id: 'a', score: 9 },
        { id: 'b', score: 5 },
      ],
    },
    {
      source: 'vector',
      hits: [
        { id: 'b', score: 0.9 },
        { id: 'c', score: 0.8 },
      ],
    },
  ])
  assert.deepEqual(
    fused.map((hit) => hit.id),
    ['b', 'a', 'c'],
  )
  assert.deepEqual(fused[0].sources, ['fts', 'vector'])
  assert.ok(fused[0].score > fused[1].score)
  assert.deepEqual(
    rrfFuse([
      {
        source: 'fts',
        hits: [
          { id: 'x', score: 1 },
          { id: 'y', score: 1 },
        ],
      },
    ]).map((hit) => hit.id),
    ['x', 'y'],
  )
})

test('rrfFuse 同来源重复命中只计一次并压缩排名', () => {
  const fused = rrfFuse([
    {
      source: 'p',
      hits: [
        { id: 'a', score: 1 },
        { id: 'a', score: 1 },
        { id: 'b', score: 1 },
      ],
    },
  ])
  const a = fused.find((hit) => hit.id === 'a')
  const b = fused.find((hit) => hit.id === 'b')
  assert.ok(a && b)
  assert.equal(a.score, 1 / 61)
  assert.equal(b.score, 1 / 62)
  assert.deepEqual(a.sources, ['p'])

  const cross = rrfFuse([
    { source: 'p', hits: [{ id: 'x', score: 1 }] },
    { source: 'q', hits: [{ id: 'x', score: 1 }] },
  ])
  assert.equal(cross[0].score, 1 / 61 + 1 / 61)
  assert.deepEqual(cross[0].sources, ['p', 'q'])
})

test('防剧透上界按章与章内偏移过滤', () => {
  const bound = { chapterIndex: 2, charStart: 500 }
  assert.equal(withinBound({ id: 'a', score: 1, chapterIndex: 1, charStart: 9999 }, bound), true)
  assert.equal(withinBound({ id: 'b', score: 1, chapterIndex: 2, charStart: 499 }, bound), true)
  assert.equal(withinBound({ id: 'c', score: 1, chapterIndex: 2, charStart: 500 }, bound), false)
  assert.equal(withinBound({ id: 'd', score: 1, chapterIndex: 3, charStart: 0 }, bound), false)
  assert.equal(withinBound({ id: 'e', score: 1 }, bound), false)
  assert.equal(
    filterByUpperBound(
      [
        { id: 'a', score: 1, chapterIndex: 0 },
        { id: 'b', score: 1, chapterIndex: 5 },
      ],
      { chapterIndex: 3 },
    ).length,
    1,
  )
})

test('retrievalStatus 覆盖未建、过期与降级', () => {
  const base = {
    chunkCount: 10,
    indexedChunks: 10,
    splitVersion: 1,
    expectedSplitVersion: 1,
    modelReady: true,
    vectorReady: true,
  }
  assert.deepEqual(retrievalStatus(base), { state: 'ready', vectorEnabled: true })
  assert.equal(retrievalStatus({ ...base, chunkCount: 0 }).state, 'not_indexed')
  assert.equal(retrievalStatus({ ...base, splitVersion: 2 }).state, 'stale_index')
  const degraded = retrievalStatus({ ...base, modelReady: false })
  assert.equal(degraded.state, 'degraded')
  assert.equal(degraded.vectorEnabled, false)
  assert.ok(degraded.reason)
  assert.equal(retrievalStatus({ ...base, indexedChunks: 3 }).state, 'degraded')
})
