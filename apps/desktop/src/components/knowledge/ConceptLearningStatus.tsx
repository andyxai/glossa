import { events } from '@glossa/core'
import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import { currentFormattingLocale } from '../../lib/language'
import { listMastery, listReviewQueue } from '../../lib/learning-api'
import { readMasteryPages } from '../../lib/learning-mastery-pages'
import { isBookLearningEvent, learningRefresh } from '../../lib/learning-refresh'
import { loadLearningSettings } from '../../lib/settings'
import { STATE_LABELS } from '../learning/concept-graph-theme'
import {
  conceptLearningSnapshot,
  conceptLearningStatus,
  KNOWLEDGE_REVIEW_LIMIT,
  type ConceptLearningSnapshot,
} from './concept-learning-status'

export function useConceptLearningStatus(
  enabled: boolean,
  bookId: string,
  entityIds: ReadonlySet<string>,
) {
  const [result, setResult] = useState<{
    bookId: string
    snapshot: ConceptLearningSnapshot
  } | null>(null)
  const knownEntities = useRef(entityIds)
  knownEntities.current = entityIds
  useEffect(() => {
    if (!enabled) return
    const refresh = learningRefresh(
      async () => {
        const [mastery, review, paused] = await Promise.allSettled([
          readMasteryPages(listMastery, { bookId }),
          listReviewQueue(bookId, { includeFuture: true, limit: KNOWLEDGE_REVIEW_LIMIT }),
          loadLearningSettings().then((settings) => settings.review.paused),
        ])
        return conceptLearningSnapshot(mastery, review, paused, bookId)
      },
      (snapshot) => setResult({ bookId, snapshot }),
      () => setResult(null),
    )
    const subscriptions = ['mastery.changed', 'review.completed'].map((topic) =>
      events.subscribe(topic, (event) => {
        if (isBookLearningEvent(event, bookId, knownEntities.current)) refresh.schedule()
      }),
    )
    void refresh.readNow()
    return () => {
      refresh.dispose()
      for (const subscription of subscriptions) subscription.dispose()
    }
  }, [enabled, bookId])
  return enabled && result?.bookId === bookId ? result.snapshot : null
}

interface Props {
  entityId: string
  snapshot: ConceptLearningSnapshot | null
}

export function ConceptLearningStatus({ entityId, snapshot }: Props) {
  const { t } = useI18n()
  if (!snapshot) return null
  const { mastery, review, date } = conceptLearningStatus(snapshot, entityId, Date.now())
  const reviewText = {
    paused: () => t('回顾已暂停'),
    due: () => t('今天可回顾'),
    future: () =>
      t('{date} 回顾', {
        date: new Date(date as number).toLocaleDateString(currentFormattingLocale()),
      }),
    inactive: () => t('未在活跃回顾中'),
    unavailable: () => t('回顾状态暂不可用'),
  }
  return (
    <span className="knowledge-learning-status">
      <span>
        {mastery ? t(STATE_LABELS[mastery.state]) : t('掌握状态暂不可用')}
        {mastery &&
          mastery.state !== 'untested' &&
          typeof mastery.value === 'number' &&
          t(' · 掌握度 {score}', { score: Math.round(mastery.value) })}
      </span>
      <span>{reviewText[review]()}</span>
    </span>
  )
}
