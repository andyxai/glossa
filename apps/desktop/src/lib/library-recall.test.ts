import assert from 'node:assert/strict'
import test from 'node:test'
import { recallLibraryPassages } from './library-recall.ts'
import type { LibrarySearchHit } from './types.ts'

const hit = (overrides: Partial<LibrarySearchHit>): LibrarySearchHit => ({
  kind: 'chapter',
  bookId: 'book-1',
  bookTitle: '微观经济学',
  title: '第一章',
  snippet: '正文',
  cfi: 'epubcfi(/6/2!/4/2)',
  chapterId: 'chapter-1',
  path: null,
  score: 1,
  stablePage: null,
  ...overrides,
})

test('整句命中足够时不再拆词，书名命中被丢弃', async () => {
  const calls: string[] = []
  const passages = await recallLibraryPassages('对比两本书', 3, async (needle) => {
    calls.push(needle)
    return [
      hit({ kind: 'book', bookId: 'book-2', path: null }),
      hit({ kind: 'wiki', path: 'concepts/a.md', title: 'A' }),
      hit({ kind: 'annotation', title: '标注' }),
      hit({ kind: 'chapter', title: '章节', score: 5 }),
    ]
  })
  assert.deepEqual(calls, ['对比两本书'])
  assert.equal(passages.length, 3)
  assert.equal(passages[0].id, 'wiki:book-1:concepts/a.md')
  assert.equal(passages[1].text, '正文')
})

test('同一份内容只保留最高分命中', async () => {
  const passages = await recallLibraryPassages('过拟合', 8, async () => [
    hit({ kind: 'wiki', path: 'concepts/overfit.md', score: 2, snippet: '低分' }),
    hit({ kind: 'wiki', path: 'concepts/overfit.md', score: 9, snippet: '高分' }),
  ])
  assert.equal(passages.length, 1)
  assert.equal(passages[0].text, '高分')
})

test('标注没有章节 ID 时仍保留原书 CFI', async () => {
  const cfi = 'epubcfi(/6/2!/4/2:17)'
  const passages = await recallLibraryPassages('标注内容', 1, async () => [
    hit({ kind: 'annotation', title: '标注', chapterId: null, cfi }),
  ])

  assert.equal(passages[0].bookId, 'book-1')
  assert.equal(passages[0].chapterId, undefined)
  assert.equal(passages[0].cfi, cfi)
})

test('整句 0 命中时按关键词补查，结果按概念页优先排序并截断', async () => {
  const calls: string[] = []
  const passages = await recallLibraryPassages('过拟合的解决办法', 2, async (needle) => {
    calls.push(needle)
    if (needle === '过拟合的解决办法') return []
    if (needle === '过拟') {
      return [hit({ kind: 'chapter', title: '原文片段', snippet: '原文' })]
    }
    if (needle === '拟合') {
      return [
        hit({
          kind: 'note',
          title: '我的笔记',
          snippet: '笔记',
          score: 3,
          cfi: null,
          chapterId: null,
        }),
      ]
    }
    return []
  })
  assert.equal(calls[0], '过拟合的解决办法')
  assert.ok(calls.includes('过拟'))
  assert.ok(calls.includes('拟合'))
  assert.equal(passages.length, 2)
  assert.equal(passages[0].id, 'source:book-1:我的笔记')
  assert.equal(passages[1].id, 'chapter:book-1:chapter-1')
})

test('检索失败降级为空结果，不抛出', async () => {
  const warn = console.warn
  console.warn = () => {}
  try {
    const passages = await recallLibraryPassages('系统', 4, async () => {
      throw new Error('IPC 断开')
    })
    assert.deepEqual(passages, [])
  } finally {
    console.warn = warn
  }
})

test('limit 收敛到 1..8', async () => {
  const requested: number[] = []
  const many = Array.from({ length: 12 }, (_, index) =>
    hit({
      kind: 'annotation',
      title: `标注 ${index}`,
      score: index,
      cfi: null,
      chapterId: null,
    }),
  )
  await recallLibraryPassages('标注', 99, async (_needle, limit) => {
    requested.push(limit)
    return many
  })
  assert.deepEqual(requested, [8])
  await recallLibraryPassages('标注', 0, async (_needle, limit) => {
    requested.push(limit)
    return many
  })
  assert.deepEqual(requested, [8, 1])
})
