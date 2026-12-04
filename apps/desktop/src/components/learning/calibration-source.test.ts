import assert from 'node:assert/strict'
import test from 'node:test'
import type { QuizWrongRow } from '../../lib/learning-api.ts'
import { questionKey, recentWrongSource } from './retest-practice.ts'

const wrong = (questionId: string, answeredAt: number): QuizWrongRow => ({
  answerId: `answer-${questionId}`,
  questionId,
  bookId: 'book-a',
  entityId: null,
  stem: questionId,
  answeredAt,
  attribution: null,
  attributionNote: null,
  retestId: null,
})

test('uses the most recent wrong answer with a source from the same book', () => {
  const newest = wrong('newest', 300)
  const recent = wrong('recent', 200)
  const older = wrong('older', 100)
  const sources = new Map([
    [questionKey('book-b', newest.questionId), { sourceCfis: ['epubcfi(/8)'] }],
    [questionKey('book-a', newest.questionId), { sourceCfis: [' '] }],
    [questionKey('book-a', recent.questionId), { sourceCfis: ['', ' epubcfi(/6) '] }],
    [questionKey('book-a', older.questionId), { sourceCfis: ['epubcfi(/4)'] }],
  ])

  assert.deepEqual(recentWrongSource([newest, recent, older], sources), {
    row: recent,
    cfi: 'epubcfi(/6)',
  })
  assert.equal(recentWrongSource([newest], sources), null)
})
