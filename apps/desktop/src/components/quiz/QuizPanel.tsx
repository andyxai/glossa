/**
 * 检验面板：选择题五态、简答题 rubric 三栏、错题回原文与结束小结。
 *
 * 会话状态只在本组件内存里推进；每次作答立刻写库并生成证据。
 * 跳回原文时面板不卸载，题号、已答与草稿都会保留。
 */
import { FeatureHint, FeatureHintInfo, FeatureHintLine } from '../FeatureHint'
import { useMemo, useState } from 'react'
import {
  answerQuestion,
  CONFIDENCE_CHOICES,
  currentQuestion,
  finishQuizSession,
  goToQuestion,
  itemStatus,
  nextQuestion,
  skipCurrent,
  sourceAnchor,
  summarizeCalibration,
  summarizeQuiz,
  type QuizAnswerState,
  type QuizSession,
  type QuizSessionQuestion,
} from '../../services/learning/public.ts'
import { gradeShortAnswer } from '../../services/learning/assessment.ts'
import { useI18n } from '../../lib/i18n'
import { answerQuiz, finishQuiz, retireQuiz } from '../../lib/learning-api'
import { useOnline } from '../../lib/use-online'
import { choiceConfidenceFeedback, confidenceFeedbackText } from '../learning/confidence-feedback'
import { CloseIcon } from '../icons'
import { PanelHeader } from '../ui'
import './quiz.css'

interface Props {
  session: QuizSession
  reused?: boolean
  onGoToSource(cfi: string): void
  onFinish?(): void
  onClose(): void
}

const MODE_LABEL: Record<QuizSession['mode'], string> = {
  quiz: '检验',
  chapter_check: '章末关卡',
  review: '复习检验',
}

const TYPE_LABEL: Record<QuizSessionQuestion['type'], string> = {
  single_choice: '四选一',
  short_answer: '简答',
  summary: '总结',
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '发生了未知错误'

const selfRatingScore = (rating: 'clear' | 'hazy' | 'lost'): number =>
  rating === 'clear' ? 0.9 : rating === 'hazy' ? 0.5 : 0.1

export const QuizPanel = ({
  session: initial,
  reused = false,
  onGoToSource,
  onFinish,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const online = useOnline()
  const [session, setSession] = useState(initial)
  const [pick, setPick] = useState<Record<string, number>>({})
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [grades, setGrades] = useState<
    Record<string, { hits: string[]; missed: string[]; extra: string[]; confidence: number }>
  >({})
  const [rating, setRating] = useState<Record<string, 'clear' | 'hazy' | 'lost'>>({})
  const [predicted, setPredicted] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retired, setRetired] = useState<string[]>([])
  const [summaryOpen, setSummaryOpen] = useState(false)

  const question = currentQuestion(session)
  const summary = useMemo(() => summarizeQuiz(session), [session])
  const calibration = useMemo(() => {
    const samples = session.questions.flatMap((item) => {
      const guess = predicted[item.id]
      const answer = session.answers[item.id]
      if (guess === undefined || !answer || typeof answer.correct !== 'boolean') return []
      return [{ predicted: guess, correct: answer.correct }]
    })
    return summarizeCalibration(samples)
  }, [session.questions, session.answers, predicted])
  const status = question ? itemStatus(session, question.id) : 'unanswered'
  const answered = question ? Boolean(session.answers[question.id]) : false
  const correct = question ? session.answers[question.id]?.correct : undefined
  const feedback =
    question?.type === 'single_choice' && typeof correct === 'boolean'
      ? choiceConfidenceFeedback(predicted[question.id], correct)
      : null
  const hasChapterSummary = session.questions.some((item) => item.type === 'summary')
  const isChapterSummary = session.mode === 'chapter_check' && question?.type === 'summary'
  /**
   * 章末首题是总结时，提交或跳过之前不放行后续选择题，
   * 连进度点也不让跳转，避免提前看到题干与选项。
   */
  const chapterSummaryGate = isChapterSummary && status === 'unanswered'

  const setAnswer = (questionId: string, answer: QuizAnswerState) => {
    setSession((current) => answerQuestion(current, questionId, answer, Date.now()))
  }

  const submitChoice = async (chosen: number) => {
    if (!question || busy || answered) return
    const correct = chosen === question.answerIndex
    const predictedConfidence = predicted[question.id]
    setBusy(true)
    setError(null)
    try {
      await answerQuiz({
        attemptId: session.attemptId,
        questionId: question.id,
        response: { answerIndex: chosen },
        correct,
        ...(predictedConfidence !== undefined ? { predictedConfidence } : {}),
      })
      setPick((current) => ({ ...current, [question.id]: chosen }))
      setAnswer(question.id, {
        response: { answerIndex: chosen },
        correct,
        answeredAt: Date.now(),
      })
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const autoGrade = async (rubric: string[]) => {
    if (!question || busy) return
    if (!online) {
      setError(t('离线状态下不能调用 AI 评分；可以等联网后重试，或跳过这道题。'))
      return
    }
    const answer = drafts[question.id]?.trim() ?? ''
    if (!answer) {
      setError(t('先写下你的回答再评分'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const grade = await gradeShortAnswer({ stem: question.stem, rubric, answer })
      setGrades((current) => ({ ...current, [question.id]: grade }))
    } catch (cause) {
      setError(t('{message}。可以重试，或先跳过这道题。', { message: messageOf(cause) }))
    } finally {
      setBusy(false)
    }
  }

  const submitShort = async (rubric: string[]) => {
    if (!question || busy || answered) return
    const answer = drafts[question.id]?.trim() ?? ''
    if (!answer) {
      setError(t('先写下你的回答再提交'))
      return
    }
    const grade = grades[question.id]
    const chosenRating = rating[question.id]
    if (rubric.length > 0 && !grade) {
      setError(t('评分结果还没回来'))
      return
    }
    if (rubric.length === 0 && !chosenRating) {
      setError(t('先选一个自评档位'))
      return
    }
    const hits = grade?.hits ?? []
    const score =
      rubric.length > 0 ? hits.length / rubric.length : selfRatingScore(chosenRating ?? 'hazy')
    const confidence = grade?.confidence ?? 0.5
    const correct = score >= 0.6
    setBusy(true)
    setError(null)
    try {
      await answerQuiz({
        attemptId: session.attemptId,
        questionId: question.id,
        response: { text: answer },
        correct,
        score,
        confidence,
        rubric: grade ?? { selfRating: chosenRating },
      })
      setAnswer(question.id, {
        response: { text: answer },
        correct,
        score,
        confidence,
        rubric: grade,
        answeredAt: Date.now(),
      })
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 章末总结：一次点击完成评分与提交，成功后自动进入选择题。
   * 评分仍走现有 summary rubric；离线时提交不可用，可「跳过总结」继续。
   */
  const submitChapterSummary = async (rubric: string[]) => {
    if (!question || busy || answered) return
    const answer = drafts[question.id]?.trim() ?? ''
    if (!answer) {
      setError(t('先写下本章总结再提交'))
      return
    }
    const chosenRating = rating[question.id]
    if (rubric.length === 0 && !chosenRating) {
      setError(t('先选一个自评档位'))
      return
    }
    if (rubric.length > 0 && !grades[question.id] && !online) {
      setError(t('离线状态下不能调用 AI 评分；可以等联网后重试，或跳过总结。'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      let grade = grades[question.id]
      if (rubric.length > 0 && !grade) {
        const fetched = await gradeShortAnswer({ stem: question.stem, rubric, answer })
        grade = fetched
        setGrades((current) => ({ ...current, [question.id]: fetched }))
      }
      const hits = grade?.hits ?? []
      const score =
        rubric.length > 0 ? hits.length / rubric.length : selfRatingScore(chosenRating ?? 'hazy')
      const confidence = grade?.confidence ?? 0.5
      const correct = score >= 0.6
      await answerQuiz({
        attemptId: session.attemptId,
        questionId: question.id,
        response: { text: answer },
        correct,
        score,
        confidence,
        rubric: grade ?? { selfRating: chosenRating },
      })
      setSession((current) =>
        nextQuestion(
          answerQuestion(
            current,
            question.id,
            {
              response: { text: answer },
              correct,
              score,
              confidence,
              rubric: grade,
              answeredAt: Date.now(),
            },
            Date.now(),
          ),
        ),
      )
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const moveToHit = (item: string) => {
    if (!question) return
    setGrades((current) => {
      const grade = current[question.id]
      if (!grade) return current
      return {
        ...current,
        [question.id]: {
          ...grade,
          hits: [...grade.hits, item],
          missed: grade.missed.filter((entry) => entry !== item),
        },
      }
    })
  }

  const skip = () => {
    if (!question) return
    setSession((current) => skipCurrent(current, Date.now()))
    setError(null)
  }

  const retire = async () => {
    if (!question || busy) return
    setBusy(true)
    try {
      await retireQuiz(question.id)
      setRetired((current) => [...current, question.id])
      setSession((current) => skipCurrent(current, Date.now()))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const finish = async () => {
    setBusy(true)
    setError(null)
    try {
      await finishQuiz(session.attemptId)
      setSession((current) => finishQuizSession(current, Date.now()))
      setSummaryOpen(true)
      onFinish?.()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const goto = (index: number) => {
    setSession((current) => goToQuestion(current, index))
    setError(null)
  }

  const firstWrong = summary.firstWrongIndex >= 0 ? summary.firstWrongIndex : null

  return (
    <section className="quiz-panel" role="dialog" aria-label={t('阅读检验')} aria-modal="false">
      <PanelHeader
        title={
          <>
            <span className="quiz-kicker">
              {t(MODE_LABEL[session.mode])}
              {reused ? t(' · 复用缓存题') : ''}
            </span>
            {t('检验一下')}
          </>
        }
        actions={
          <FeatureHint
            as="button"
            message={t('收起当前检验，已提交的答案会保留。')}
            type="button"
            className="ui-icon-button"
            aria-label={t('关闭检验')}
            onClick={onClose}
          >
            <CloseIcon />
          </FeatureHint>
        }
      />

      <div className="quiz-progress" aria-label={t('答题进度')}>
        {session.questions.map((item, index) => {
          const state = itemStatus(session, item.id)
          return (
            <FeatureHint
              as="button"
              message={t('完成或跳过章节总结后，可用进度点切换题目。')}
              key={item.id}
              type="button"
              className={`quiz-dot quiz-dot-${state} ${index === session.index ? 'is-current' : ''}`}
              aria-label={t('第 {index} 题，{state}', {
                index: index + 1,
                state: t(
                  state === 'unanswered'
                    ? '未答'
                    : state === 'correct'
                      ? '正确'
                      : state === 'incorrect'
                        ? '错误'
                        : '已跳过',
                ),
              })}
              aria-current={index === session.index ? 'step' : undefined}
              disabled={chapterSummaryGate && index > session.index}
              onClick={() => goto(index)}
            >
              {index + 1}
            </FeatureHint>
          )
        })}
        <span className="quiz-progress-text">
          {Math.min(session.index + 1, session.questions.length)} / {session.questions.length}
        </span>
      </div>

      {session.mode === 'chapter_check' && !hasChapterSummary && (
        <p className="quiz-warning">{t('本次无总结题')}</p>
      )}

      {summaryOpen ? (
        <div className="quiz-summary">
          <h3>{t('本次小结')}</h3>
          <FeatureHintLine className="quiz-note">
            {t('查看答题结果，并回到错题对应的原文。')}
          </FeatureHintLine>
          <ul>
            <li>{t('答对 {count} 题', { count: summary.correct })}</li>
            <li>{t('答错 {count} 题', { count: summary.incorrect })}</li>
            <li>{t('跳过 {count} 题', { count: summary.skipped })}</li>
            <li>{t('未答 {count} 题', { count: summary.unanswered })}</li>
          </ul>
          <p className="quiz-note">
            {t('错题与跳过都不会被扣分；下次复习由掌握度和复习队列决定。')}
          </p>
          {calibration.samples > 0 && (
            <p className="quiz-note">
              {t('把握度：高估 {high} 次 · 低估 {low} 次 · 基本准 {accurate} 次', {
                high: calibration.overconfident,
                low: calibration.underconfident,
                accurate: calibration.accurate,
              })}
              {calibration.insufficient ? t('（样本不足 5 条，暂不下结论）') : ''}
            </p>
          )}
          <div className="quiz-actions">
            {firstWrong !== null && (
              <FeatureHint
                as="button"
                message={t('回到错题的出处，核对自己漏看了什么。')}
                type="button"
                className="quiz-primary"
                onClick={() => {
                  const target = session.questions[firstWrong]
                  const cfi = target ? sourceAnchor(target) : null
                  if (cfi) onGoToSource(cfi)
                }}
              >
                {t('回原文看看')}
              </FeatureHint>
            )}
            <FeatureHint
              as="button"
              message={t('收起小结，回到阅读。')}
              type="button"
              className="quiz-secondary"
              onClick={onClose}
            >
              {t('结束')}
            </FeatureHint>
          </div>
        </div>
      ) : question ? (
        <div className="quiz-body">
          <div className="quiz-question-head">
            <span className={`quiz-pill quiz-pill-${status}`}>
              {status === 'unanswered'
                ? pick[question.id] !== undefined
                  ? t('已选')
                  : t('未答')
                : status === 'correct'
                  ? t('正确')
                  : status === 'incorrect'
                    ? t('错误')
                    : t('已跳过')}
            </span>
            <span className="quiz-type">{t(TYPE_LABEL[question.type])}</span>
            {reused && <span className="quiz-type">{t('缓存')}</span>}
          </div>
          <p className="quiz-stem">{question.stem}</p>
          <FeatureHintLine className="quiz-note">
            {t('试着自己作答，完成后再核对解析和出处。')}
          </FeatureHintLine>

          {question.type === 'single_choice' ? (
            <div className="quiz-options" role="radiogroup" aria-label={t('选项')}>
              {(question.options ?? []).map((option, index) => {
                const chosen = pick[question.id] === index
                const isAnswer = question.answerIndex === index
                const reveal = answered
                return (
                  <FeatureHint
                    as="button"
                    message={t('先选一个答案，提交后再看对错。')}
                    key={option}
                    type="button"
                    role="radio"
                    aria-checked={chosen}
                    className={[
                      'quiz-option',
                      chosen ? 'is-picked' : '',
                      reveal && isAnswer ? 'is-correct' : '',
                      reveal && chosen && !isAnswer ? 'is-wrong' : '',
                      reveal && !isAnswer && !chosen ? 'is-dim' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={answered || busy}
                    onClick={() => setPick((current) => ({ ...current, [question.id]: index }))}
                  >
                    <span className="quiz-option-key">{String.fromCharCode(65 + index)}</span>
                    <span>{option}</span>
                  </FeatureHint>
                )
              })}
              {!answered && (
                <>
                  <div className="quiz-rating" role="group" aria-label={t('预测把握度')}>
                    {CONFIDENCE_CHOICES.map((choice) => (
                      <FeatureHint
                        as="button"
                        message={t(
                          {
                            '0.9': '记录你答前认为自己很可能答对。',
                            '0.6': '记录你答前觉得会一点，但还拿不准。',
                            '0.3': '记录你答前主要靠猜，之后可对照结果。',
                          }[choice.bucket],
                        )}
                        key={choice.bucket}
                        type="button"
                        className={`quiz-rating-button ${
                          predicted[question.id] === choice.value ? 'is-active' : ''
                        }`}
                        disabled={busy}
                        onClick={() =>
                          setPredicted((current) => ({ ...current, [question.id]: choice.value }))
                        }
                      >
                        {t(choice.label)}
                      </FeatureHint>
                    ))}
                  </div>
                  <FeatureHint
                    as="button"
                    message={t('记录选择并揭示答案和解析。')}
                    type="button"
                    className="quiz-primary"
                    disabled={pick[question.id] === undefined || busy}
                    onClick={() => {
                      const chosen = pick[question.id]
                      if (chosen !== undefined) void submitChoice(chosen)
                    }}
                  >
                    {busy ? t('提交中…') : t('提交答案')}
                  </FeatureHint>
                </>
              )}
            </div>
          ) : (
            <div className="quiz-short">
              <FeatureHint
                as="textarea"
                message={t('用自己的话写下回想的要点。')}
                value={drafts[question.id] ?? ''}
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [question.id]: event.target.value }))
                }
                placeholder={
                  isChapterSummary
                    ? t('合上书，用一句话总结本章。')
                    : t('用自己的话回答；不用复述原文。')
                }
                rows={5}
                disabled={answered || busy}
              />
              {(question.rubric ?? []).length === 0 ? (
                <div className="quiz-rating" role="group" aria-label={t('自评')}>
                  {(
                    [
                      ['clear', '说清了'],
                      ['hazy', '有点模糊'],
                      ['lost', '没讲清'],
                    ] as const
                  ).map(([value, label]) => (
                    <FeatureHint
                      as="button"
                      message={t(
                        {
                          clear: '记录你认为自己已讲清要点。',
                          hazy: '记录你还有些要点讲不确定。',
                          lost: '记录你暂时还没讲清这些要点。',
                        }[value],
                      )}
                      key={value}
                      type="button"
                      className={`quiz-rating-button ${rating[question.id] === value ? 'is-active' : ''}`}
                      disabled={answered || busy}
                      onClick={() => setRating((current) => ({ ...current, [question.id]: value }))}
                    >
                      {t(label)}
                    </FeatureHint>
                  ))}
                </div>
              ) : grades[question.id] ? (
                <div className="quiz-rubric">
                  <h3 className="quiz-rubric-heading">
                    {t('评分结果')}{' '}
                    <FeatureHintInfo
                      feature={t('评分结果')}
                      message={t('这里列出说对的、漏掉的和多说的内容。')}
                    />
                  </h3>
                  <div className="quiz-rubric-column quiz-rubric-hit">
                    <h4>{t('命中')}</h4>
                    <ul>
                      {grades[question.id].hits.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                      {grades[question.id].hits.length === 0 && (
                        <li className="quiz-empty">{t('无')}</li>
                      )}
                    </ul>
                  </div>
                  <div className="quiz-rubric-column quiz-rubric-miss">
                    <h4>{t('遗漏')}</h4>
                    <ul>
                      {grades[question.id].missed.map((item) => (
                        <li key={item}>
                          <span>{item}</span>
                          <FeatureHint
                            as="button"
                            message={t('把这条遗漏移到命中，确认提交时保存。')}
                            type="button"
                            className="quiz-link"
                            disabled={answered}
                            onClick={() => moveToHit(item)}
                          >
                            {t('我认为这条也算')}
                          </FeatureHint>
                        </li>
                      ))}
                      {grades[question.id].missed.length === 0 && (
                        <li className="quiz-empty">{t('无')}</li>
                      )}
                    </ul>
                  </div>
                  <div className="quiz-rubric-column quiz-rubric-extra">
                    <h4>{t('多余')}</h4>
                    <ul>
                      {grades[question.id].extra.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                      {grades[question.id].extra.length === 0 && (
                        <li className="quiz-empty">{t('无')}</li>
                      )}
                    </ul>
                  </div>
                  {grades[question.id].confidence < 0.4 && (
                    <p className="quiz-warning">
                      {t('评分置信度不足，这次作答只留记录，不会更新掌握度。')}
                    </p>
                  )}
                </div>
              ) : null}

              {!answered && isChapterSummary ? (
                <div className="quiz-actions">
                  <FeatureHint
                    as="button"
                    message={t('保存本章总结，完成后继续做选择题。')}
                    type="button"
                    className="quiz-primary"
                    disabled={busy || (!online && (question.rubric ?? []).length > 0)}
                    onClick={() => void submitChapterSummary(question.rubric ?? [])}
                  >
                    {busy ? t('评分中…') : t('提交总结')}
                  </FeatureHint>
                  {!online && (question.rubric ?? []).length > 0 && (
                    <p className="quiz-note">
                      {t('离线状态下不能调用 AI 评分；可以等联网后重试，或跳过总结。')}
                    </p>
                  )}
                </div>
              ) : !answered ? (
                <div className="quiz-actions">
                  {(question.rubric ?? []).length > 0 && !grades[question.id] && (
                    <FeatureHint
                      as="button"
                      message={t('将简答与参考要点对照，找出缺漏。')}
                      type="button"
                      className="quiz-primary"
                      disabled={busy || !online}
                      onClick={() => void autoGrade(question.rubric ?? [])}
                    >
                      {busy ? t('评分中…') : online ? t('评分') : t('离线不可评分')}
                    </FeatureHint>
                  )}
                  {(question.rubric ?? []).length === 0 || grades[question.id] ? (
                    <FeatureHint
                      as="button"
                      message={t('保存当前答案及评分结果。')}
                      type="button"
                      className="quiz-primary"
                      disabled={busy}
                      onClick={() => void submitShort(question.rubric ?? [])}
                    >
                      {t('确认提交')}
                    </FeatureHint>
                  ) : null}
                  {grades[question.id] && (
                    <FeatureHint
                      as="button"
                      message={t('清除当前评分，修改后可以再评。')}
                      type="button"
                      className="quiz-secondary"
                      disabled={busy}
                      onClick={() =>
                        setGrades((current) => {
                          const next = { ...current }
                          delete next[question.id]
                          return next
                        })
                      }
                    >
                      {t('重新评分')}
                    </FeatureHint>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {answered && question.explanation && (
            <div className="quiz-explanation">
              <h4>{t('解析')}</h4>
              <p>{question.explanation}</p>
            </div>
          )}

          {feedback && (
            <p className="quiz-note" role="status">
              {confidenceFeedbackText(feedback, t)}
            </p>
          )}

          {answered && status === 'incorrect' && (
            <FeatureHint
              as="button"
              message={t('回到错题的出处，核对自己漏看了什么。')}
              type="button"
              className="quiz-primary quiz-back"
              onClick={() => {
                const cfi = sourceAnchor(question)
                if (cfi) onGoToSource(cfi)
              }}
            >
              {t('回原文看看')}
            </FeatureHint>
          )}

          {error && <p className="quiz-error">{error}</p>}
          {!online && (
            <p className="quiz-warning">{t('离线状态下只能作答选择题或自评；AI 评分需联网。')}</p>
          )}

          <div className="quiz-footer">
            <div className="quiz-source">
              <FeatureHint
                as="button"
                message={t('回到出这道题所依据的原文。')}
                type="button"
                className="quiz-link"
                onClick={() => {
                  const cfi = sourceAnchor(question)
                  if (cfi) onGoToSource(cfi)
                }}
              >
                {t('查看来源')}
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('停用这道题，让它以后不再被复用。')}
                type="button"
                className="quiz-link quiz-link-danger"
                disabled={busy || retired.includes(question.id)}
                onClick={() => void retire()}
              >
                {t('这题出得不对')}
              </FeatureHint>
            </div>
            <div className="quiz-nav">
              <FeatureHint
                as="button"
                message={t('跳过这一题，继续后面的检验。')}
                type="button"
                className="quiz-secondary"
                disabled={busy || answered}
                onClick={skip}
              >
                {isChapterSummary ? t('跳过总结') : t('跳过')}
              </FeatureHint>
              {chapterSummaryGate ? null : session.index >= session.questions.length - 1 ? (
                <FeatureHint
                  as="button"
                  message={t('提交本次检验，查看本次小结。')}
                  type="button"
                  className="quiz-primary"
                  disabled={busy}
                  onClick={() => void finish()}
                >
                  {t('完成')}
                </FeatureHint>
              ) : (
                <FeatureHint
                  as="button"
                  message={t('进入后面一题，继续检验。')}
                  type="button"
                  className="quiz-primary"
                  disabled={busy}
                  onClick={() => setSession((current) => nextQuestion(current))}
                >
                  {t('下一题')}
                </FeatureHint>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
