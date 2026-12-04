import { calibrationVerdict, type ReviewRating } from '../../services/learning/public.ts'

type Feedback = 'over' | 'under' | 'correct' | 'incorrect' | 'remembered' | 'forgot' | 'hazy'

export const choiceConfidenceFeedback = (
  predicted: number | null | undefined,
  correct: boolean,
): Feedback | null => {
  if (predicted == null || !Number.isFinite(predicted)) return null
  const verdict = calibrationVerdict(predicted, correct)
  return verdict === 'accurate' ? (correct ? 'correct' : 'incorrect') : verdict
}

export const reviewConfidenceFeedback = (
  predicted: number | null,
  rating: ReviewRating,
): Feedback => {
  if (rating === 'hazy') return 'hazy'
  const feedback = choiceConfidenceFeedback(predicted, rating === 'remembered')
  return feedback === 'over' || feedback === 'under' ? feedback : rating
}

export const confidenceFeedbackText = (feedback: Feedback, t: (source: string) => string) => {
  switch (feedback) {
    case 'over':
      return t('这次高估了把握。看一遍依据，再用自己的话说一遍。')
    case 'under':
      return t('这次低估了把握。核对自己答对的理由。')
    case 'correct':
      return t('这次答对了，记住你用到的依据。')
    case 'incorrect':
      return t('这次答错了，核对遗漏的要点。')
    case 'remembered':
      return t('这次想起来了，记住帮你回想起来的线索。')
    case 'forgot':
      return t('这次没想起来，回看一个关键要点。')
    case 'hazy':
      return t('这次回想有点模糊。挑一个没想清的要点，再说一遍。')
  }
}
