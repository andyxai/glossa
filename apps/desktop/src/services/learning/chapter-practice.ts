import { setChapterCheck as saveChapterCheck } from '../../lib/learning-api'
import type { Book } from '../../lib/types'
import { startQuizRun } from './quiz.ts'
import { buildChapterQuizMaterial } from './quiz-material.ts'

export async function startChapterPractice(
  book: Book,
  chapter: { chapterId: string; chapterIndex: number; label: string },
) {
  const material = await buildChapterQuizMaterial({ ...chapter, book, chapterLabel: chapter.label })
  const run = await startQuizRun(material, { mode: 'chapter_check' })
  await saveChapterCheck({
    bookId: book.id,
    chapterId: chapter.chapterId,
    attemptId: run.attemptId,
    status: 'shown',
  })
  return { ...run, chapterCheckId: chapter.chapterId }
}

export const completeChapterPractice = (bookId: string, chapterId: string, attemptId: string) =>
  saveChapterCheck({ bookId, chapterId, attemptId, status: 'completed' })
