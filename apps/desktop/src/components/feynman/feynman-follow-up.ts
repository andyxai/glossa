import {
  FEYNMAN_DIMENSIONS,
  type FeynmanDimension,
  type FeynmanScore,
} from '../../services/learning/public.ts'

const QUESTIONS: Record<FeynmanDimension, string> = {
  definition: '你会怎样用一句自己的话解释「{name}」？',
  mechanism: '「{name}」为什么成立？试着讲清其中一步是怎样带来下一步的。',
  boundary: '「{name}」在什么条件下不成立？指出一个必需的条件。',
  counterexample: '举一个看似符合「{name}」的反例，说明它哪里不符合。',
  connection: '选一个你已懂的概念，说明它与「{name}」有什么联系。',
}

export const lowestCoverageFollowUp = (coverage: Partial<FeynmanScore['coverage']>) => {
  // Ties keep rubric order. A dimension missing from an older score counts as uncovered.
  const dimension = FEYNMAN_DIMENSIONS.reduce((lowest, candidate) =>
    (coverage[candidate] ?? 0) < (coverage[lowest] ?? 0) ? candidate : lowest,
  )
  return { dimension, question: QUESTIONS[dimension] }
}

export const appendFollowUp = (draft: string, question: string, heading: string): string => {
  const text = draft.trimEnd()
  const supplement = `${heading}\n${question}\n`
  return text ? `${text}\n\n${supplement}` : supplement
}
