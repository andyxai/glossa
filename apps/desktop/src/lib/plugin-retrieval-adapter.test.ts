import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeRankedList } from './plugin-retrieval-adapter.ts'

test('跨帧候选只保留可溯源字段并限制条数', () => {
  const list = normalizeRankedList(
    {
      hits: [
        { id: 'a', score: 1, chapterIndex: 0, charStart: 5, text: 'ok', evil: 'x' },
        { id: '', score: 1 },
        { id: 'b', score: 'high' },
        { id: 'c', score: 2, chapterIndex: '1' },
      ],
    },
    'plugin:demo',
  )
  assert.equal(list.source, 'plugin:demo')
  assert.deepEqual(list.hits, [
    {
      id: 'a',
      score: 1,
      bookId: undefined,
      chapterId: undefined,
      chapterIndex: 0,
      charStart: 5,
      cfi: undefined,
      text: 'ok',
    },
    {
      id: 'c',
      score: 2,
      bookId: undefined,
      chapterId: undefined,
      chapterIndex: undefined,
      charStart: undefined,
      cfi: undefined,
      text: undefined,
    },
  ])
})

test('非法返回降级为空列表', () => {
  assert.deepEqual(normalizeRankedList(null, 'fts').hits, [])
  assert.deepEqual(normalizeRankedList({ hits: 'nope' }, 'fts').hits, [])
})
