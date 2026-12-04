import { useState } from 'react'
import type { RetestItemRow } from '../../lib/learning-api'
import { useI18n } from '../../lib/i18n'
import { FeatureHint } from '../FeatureHint'
import type { RetestPractice } from './retest-practice'

export interface RetestResult {
  correct: boolean
  message: string
}

interface Props {
  item: RetestItemRow
  practice: RetestPractice | null
  result?: RetestResult
  busy: boolean
  loading: boolean
  onReview(): void
  onAnswer(correct: boolean): void
}

export function RetestPracticeCard({
  item,
  practice,
  result,
  busy,
  loading,
  onReview,
  onAnswer,
}: Props) {
  const { t } = useI18n()
  const [selected, setSelected] = useState<number | null>(null)
  const [revealed, setRevealed] = useState(false)
  const question = item.question

  return (
    <li className="learning-quality-item">
      <div className="learning-quality-main">
        <strong>{item.name}</strong>
        {question && question.id === item.sourceQuestionId && (
          <span className="learning-muted">{t('原题回顾')}</span>
        )}
        {question && <p className="learning-quality-stem">{question.stem}</p>}
        {!practice ? (
          loading ? (
            <p className="learning-note" role="status">
              {t('正在读取复测参考…')}
            </p>
          ) : (
            <>
              <p className="learning-note">{t('没有可核对的复测题，可以回到普通回顾。')}</p>
              <div className="learning-quality-actions">
                <FeatureHint
                  as="button"
                  type="button"
                  className="learning-link"
                  message={t('转到今日回顾，按原有安排练习到期概念。')}
                  onClick={onReview}
                >
                  {t('去普通回顾')}
                </FeatureHint>
              </div>
            </>
          )
        ) : practice.kind === 'choice' ? (
          <>
            <ol className="learning-quality-options learning-retest-options" type="A">
              {practice.options.map((option, index) => (
                <li key={index}>
                  <FeatureHint
                    as="button"
                    type="button"
                    className={`learning-chip ${selected === index ? 'is-active' : ''}`}
                    message={t('选定这个选项，提交后会看到正确答案。')}
                    aria-pressed={selected === index}
                    disabled={busy || !!result}
                    onClick={() => setSelected(index)}
                  >
                    {option}
                  </FeatureHint>
                </li>
              ))}
            </ol>
            {result ? (
              <div className="learning-answer">
                <h4>{t('参考答案')}</h4>
                <p>{practice.options[practice.answerIndex]}</p>
                {practice.explanation && <p>{practice.explanation}</p>}
              </div>
            ) : (
              <FeatureHint
                as="button"
                type="button"
                className="learning-action"
                message={t('保存这次选择，随后揭示正确答案与解析。')}
                disabled={busy || selected === null}
                onClick={() => {
                  if (selected !== null) onAnswer(selected === practice.answerIndex)
                }}
              >
                {t('提交答案')}
              </FeatureHint>
            )}
          </>
        ) : revealed || result ? (
          <>
            <div className="learning-answer">
              <h4>{t('参考答案')}</h4>
              {practice.reference.map((part, index) => (
                <p key={index}>{part}</p>
              ))}
            </div>
            {!result && (
              <div className="learning-quality-actions">
                <FeatureHint
                  as="button"
                  message={t('记一次答对，连续两次答对就结束此项。')}
                  type="button"
                  className="learning-action"
                  disabled={busy}
                  onClick={() => onAnswer(true)}
                >
                  {t('答对')}
                </FeatureHint>
                <FeatureHint
                  as="button"
                  message={t('记录这次没答对，两天后再练这个考点。')}
                  type="button"
                  className="learning-action"
                  disabled={busy}
                  onClick={() => onAnswer(false)}
                >
                  {t('答错')}
                </FeatureHint>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="learning-note">{t('先用自己的话回想，再对照参考答案自评。')}</p>
            <FeatureHint
              as="button"
              type="button"
              className="learning-action"
              message={t('翻开复测参考答案，核对后可以自评。')}
              onClick={() => setRevealed(true)}
            >
              {t('显示答案')}
            </FeatureHint>
          </>
        )}
        {result ? (
          <p className="learning-note" role="status">
            <strong>{t(result.correct ? '答对' : '答错')}</strong>
            {' · '}
            {result.message}
          </p>
        ) : (
          <span className="learning-muted">
            {t('已连续答对 {count} 次', { count: item.streak })}
          </span>
        )}
      </div>
    </li>
  )
}
