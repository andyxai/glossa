import type { QuizQuestionRow, QuizWrongRow, RetestItemRow } from '../../lib/learning-api'

export type PracticeQuestion = NonNullable<RetestItemRow['question']>
export type QuestionLookup = Map<string, QuizQuestionRow>

export const practiceKey = (item: RetestItemRow): string =>
  JSON.stringify([item.id, item.question?.id, item.lastAnsweredAt])

export const questionKey = (bookId: string, questionId: string): string =>
  JSON.stringify([bookId, questionId])

export const recentWrongSource = (
  wrong: readonly QuizWrongRow[],
  questions: ReadonlyMap<string, Pick<QuizQuestionRow, 'sourceCfis'>>,
) => {
  for (const row of wrong) {
    const question = questions.get(questionKey(row.bookId, row.questionId))
    const cfi = question?.sourceCfis.find((anchor) => anchor.trim())?.trim()
    if (cfi) return { row, cfi }
  }
  return null
}

export type RetestPractice =
  | { kind: 'choice'; options: string[]; answerIndex: number; explanation: string | null }
  | { kind: 'recall'; reference: string[] }

export function retestPractice(
  question: PracticeQuestion | null,
  original?: QuizQuestionRow,
): RetestPractice | null {
  if (!question?.stem.trim()) return null
  if (question.type === 'single_choice') {
    const { options, answerIndex, explanation } = question
    if (
      !options ||
      options.length < 2 ||
      options.some((option) => !option.trim()) ||
      answerIndex === null ||
      !Number.isInteger(answerIndex) ||
      answerIndex < 0 ||
      answerIndex >= options.length
    )
      return null
    return { kind: 'choice', options, answerIndex, explanation }
  }
  const rubric =
    original?.id === question.id && original.type === question.type ? original.rubric : null
  const reference = [
    ...new Set(
      [question.explanation ?? '', ...(rubric ?? [])].map((part) => part.trim()).filter(Boolean),
    ),
  ]
  return reference.length ? { kind: 'recall', reference } : null
}
