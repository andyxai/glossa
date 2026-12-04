import { useEffect, useRef } from 'react'
import { useI18n } from '../../lib/i18n'
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { firstTodayAction, type TodayStatus, type TodayStep } from './today-learning-plan'

const titles: Record<TodayStep, string> = {
  review: '到期回顾',
  weak: '最薄弱概念',
  draft: '未完成讲述',
}

const empty: Record<TodayStep, string> = {
  review: '今天没有到期的回顾',
  weak: '暂无可看的薄弱概念',
  draft: '没有可继续的讲述',
}

const unavailable: Record<TodayStep, string> = {
  review: '到期回顾暂不可用',
  weak: '薄弱概念暂不可用',
  draft: '这份讲述暂时无法恢复',
}

interface Props {
  steps: Array<{ id: TodayStep; status: TodayStatus; name?: string }>
  reviewing: boolean
  viewingWeak: boolean
  busy: boolean
  focusRevision: number
  onReview(): void
  onWeak(): void
  onContinue(): void
  onDraft(): void
}

export function TodayLearningPlan({
  steps,
  reviewing,
  viewingWeak,
  busy,
  focusRevision,
  onReview,
  onWeak,
  onContinue,
  onDraft,
}: Props) {
  const { t } = useI18n()
  const next = viewingWeak ? 'weak' : firstTodayAction(steps)
  const heading = useRef<HTMLHeadingElement>(null)
  const actionButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusRevision > 0) (actionButton.current ?? heading.current)?.focus()
  }, [focusRevision])
  const actions = {
    review: {
      label: reviewing ? '继续回顾' : '开始回顾',
      hint: '从当前范围内已到期的概念开始回顾。',
      run: onReview,
    },
    weak: viewingWeak
      ? { label: '下一步', hint: '看完这项后，继续今天的下一项。', run: onContinue }
      : { label: '看薄弱概念', hint: '查看一个薄弱概念的判断依据和原文。', run: onWeak },
    draft: {
      label: '继续讲述',
      hint: '打开上次保存的讲述，从原稿继续。',
      run: onDraft,
    },
  }
  const statusOf = (id: TodayStep, status: TodayStatus, name?: string) => {
    switch (status) {
      case 'loading':
        return t('正在读取今天的学习安排')
      case 'unavailable':
        return t(unavailable[id])
      case 'empty':
        return t(empty[id])
      case 'paused':
        return t('已暂停')
      case 'done':
        return id === 'review' && name ? name : t(id === 'weak' ? '已查看' : '已完成')
      case 'ready':
        return name ?? ''
    }
  }

  return (
    <section className="learning-review-card learning-today-plan" aria-label={t('今日学习')}>
      <h2 ref={heading} tabIndex={-1}>
        {t('今日学习')}
      </h2>
      <FeatureHintLine className="learning-note">
        {t('先做已到期的回顾，再处理薄弱概念和草稿。')}
      </FeatureHintLine>
      <ol>
        {steps.map(({ id, status, name }) => {
          const action = actions[id]
          const description = statusOf(id, status, name)
          return (
            <li key={id}>
              <strong>{t(titles[id])}</strong>
              {description && (
                <span className="learning-note" role="status">
                  {description}
                </span>
              )}
              {next === id && (
                <FeatureHint
                  as="button"
                  type="button"
                  ref={actionButton}
                  className="learning-primary"
                  message={t(action.hint)}
                  disabled={busy}
                  onClick={action.run}
                >
                  {t(action.label)}
                </FeatureHint>
              )}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
