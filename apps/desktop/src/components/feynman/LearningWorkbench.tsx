/**
 * 学习工作台：费曼讲述 / 苏格拉底引导。
 *
 * 讲述稿与对话都落在 learning_sessions；重启后能恢复未完成内容。
 * 评分由 AI 完成，但只有置信度达标才写掌握度证据；草稿永远先保存。
 */
import { FeatureHint, FeatureHintInfo, FeatureHintLine } from '../FeatureHint'
import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import { uiRegistry } from '@glossa/core'
import { BUILTIN_FEYNMAN_MODULE_ID } from '@glossa/plugins-system'
import {
  DIMENSION_LABELS,
  FEYNMAN_DIMENSIONS,
  FEYNMAN_PROMPT_VERSION,
  FEYNMAN_RUBRIC_VERSION,
  SOCRATIC_PROMPT_VERSION,
  compareFeynmanRuns,
  createSocraticState,
  snapshotFromReportStats,
  socraticEvidence,
  socraticTurn,
  type FeynmanComparison,
  type FeynmanDimension,
  type FeynmanScore,
  type SocraticState,
} from '../../services/learning/public.ts'
import { askFeynmanQuestion, askSocratic } from '../../services/learning/artifacts.ts'
import { scoreFeynman } from '../../services/learning/assessment.ts'
import { type QuizConceptMaterial } from '../../services/learning/quiz.ts'
import { listBooks, listEntities } from '../../lib/api'
import {
  appendTurn,
  createSession,
  getSession,
  listReports,
  recordEvidence,
  updateSession,
  type LearningSession,
} from '../../lib/learning-api'
import {
  forgetLearningDraft,
  readLearningDraftPointer,
  readRestorableFeynmanSession,
  rememberLearningDraft,
} from '../../lib/learning-draft-pointers'
import { translate, useI18n } from '../../lib/i18n'
import { frameUiTitle } from '../../lib/plugin-surfaces'
import { describeWorkbench, selectWorkbenchModule } from '../../lib/workbench-modules'
import { currentFormattingLocale } from '../../lib/language'
import { useOnline } from '../../lib/use-online'
import { appendFollowUp, lowestCoverageFollowUp } from './feynman-follow-up'
import { CloseIcon } from '../icons'
import { PluginFrame } from '../PluginFrame'
import './learning-workbench.css'

interface Props {
  bookId: string
  bookTitle: string
  concept: QuizConceptMaterial
  initialMode?: 'feynman' | 'socratic'
  initialSessionId?: string
  onRestoreUnavailable?(): void
  onClose(): void
}

type Mode = 'feynman' | 'socratic'
type Stage = { kind: 'closed' } | { kind: 'loading' } | { kind: 'open'; session: LearningSession }

const messageOf = (error: unknown): string =>
  error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : translate('发生了未知错误')

const coverageOf = (session: LearningSession): Record<string, number> => {
  const raw = session.coverage as Record<string, unknown>
  return Object.fromEntries(
    FEYNMAN_DIMENSIONS.map((dimension) => [
      dimension,
      typeof raw[dimension] === 'number' ? (raw[dimension] as number) : 0,
    ]),
  )
}

const socraticStateOf = (session: LearningSession): SocraticState => {
  const raw = (session.coverage as Record<string, unknown>)?.socratic
  if (raw && typeof raw === 'object') return raw as SocraticState
  return createSocraticState()
}

export const FeynmanWorkbench = ({
  bookId,
  bookTitle,
  concept,
  initialMode = 'feynman',
  initialSessionId,
  onRestoreUnavailable,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const online = useOnline()
  const [mode, setMode] = useState<Mode>(initialMode)
  const [sessions, setSessions] = useState<Partial<Record<Mode, LearningSession>>>({})
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })
  const [pendingRestore, setPendingRestore] = useState<LearningSession | null>(null)
  const [draft, setDraft] = useState('')
  const [question, setQuestion] = useState('')
  const [asked, setAsked] = useState<string[]>([])
  const [socratic, setSocratic] = useState<SocraticState>(() => createSocraticState())
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [score, setScore] = useState<FeynmanScore | null>(null)
  const [comparison, setComparison] = useState<FeynmanComparison | null>(null)
  const [evidenceWritten, setEvidenceWritten] = useState(false)
  const [outputPath, setOutputPath] = useState<string | null>(null)
  const [evidenceNote, setEvidenceNote] = useState<string | null>(null)
  const draftRef = useRef(draft)
  const savedDraft = useRef({ id: '', text: '' })
  const queuedDraft = useRef<{ id: string; text: string } | null>(null)
  const draftWrites = useRef<Promise<unknown>>(Promise.resolve())
  const addingFollowUp = useRef(false)
  const nextFeynmanSession = useRef<{ previousId: string; session: LearningSession } | null>(null)
  const draftInput = useRef<HTMLTextAreaElement>(null)
  const focusDraft = useRef(false)
  draftRef.current = draft
  const sessionRef = useRef<LearningSession | null>(null)
  sessionRef.current = stage.kind === 'open' ? stage.session : null

  const loadDraft = (session: LearningSession) => {
    savedDraft.current = { id: session.id, text: session.draft }
    setDraft(session.draft)
    setSocratic(socraticStateOf(session))
    setScore(
      session.kind === 'feynman' && session.status === 'completed'
        ? ((session.coverage as { score?: FeynmanScore })?.score ?? null)
        : null,
    )
    setOutputPath(session.outputPath)
    const assistantQuestions = session.turns
      .filter((turn) => turn.role === 'assistant')
      .map((turn) => turn.content)
    setAsked(assistantQuestions)
  }

  const openSession = (session: LearningSession, remember = true) => {
    setSessions((current) => ({ ...current, [session.kind]: session }))
    setStage({ kind: 'open', session })
    loadDraft(session)
    if (remember) rememberLearningDraft(session)
  }

  const saveDraft = useCallback((session: LearningSession, text: string) => {
    const latest = queuedDraft.current ?? savedDraft.current
    if (latest.id === session.id && latest.text === text) return draftWrites.current
    const next = { id: session.id, text }
    queuedDraft.current = next
    draftWrites.current = draftWrites.current
      .then(() => updateSession({ sessionId: session.id, draft: text, status: 'active' }))
      .then(() => {
        if (sessionRef.current?.id === session.id) savedDraft.current = next
      })
      .catch(() => undefined)
      .finally(() => {
        if (queuedDraft.current === next) queuedDraft.current = null
      })
    return draftWrites.current
  }, [])

  const flushDraft = useCallback(() => {
    const session = sessionRef.current
    if (session?.kind !== 'feynman' || session.status === 'completed') return draftWrites.current
    return saveDraft(session, draftRef.current)
  }, [saveDraft])

  const close = useCallback(() => {
    if (addingFollowUp.current || (initialSessionId && busy)) return
    if (initialSessionId) void flushDraft().then(onClose)
    else onClose()
  }, [busy, flushDraft, initialSessionId, onClose])

  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        if (initialSessionId) {
          const session = await readRestorableFeynmanSession(
            { id: initialSessionId, bookId, entityId: concept.entityId },
            { getSession, listBooks, listEntities },
          )
          if (disposed) return
          if (session) {
            setMode('feynman')
            openSession(session, false)
          } else {
            ;(onRestoreUnavailable ?? onClose)()
          }
          return
        }
        const previousId = readLearningDraftPointer(bookId, concept.entityId)
        if (previousId) {
          const previous = await getSession(previousId)
          if (!disposed && previous && previous.status !== 'completed') {
            setPendingRestore(previous)
            setStage({ kind: 'closed' })
            return
          }
        }
        if (!disposed) setStage({ kind: 'closed' })
      } catch (cause) {
        if (!disposed) {
          if (initialSessionId) {
            ;(onRestoreUnavailable ?? onClose)()
            return
          }
          setError(messageOf(cause))
          setStage({ kind: 'closed' })
        }
      }
    })()
    return () => {
      disposed = true
    }
    // 只在打开工作台时探测一次上次会话
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const startSession = useCallback(
    async (nextMode: Mode) => {
      setBusy(true)
      setError(null)
      try {
        const created = await createSession({
          kind: nextMode,
          bookId,
          entityId: concept.entityId,
          rubricVersion: nextMode === 'feynman' ? FEYNMAN_RUBRIC_VERSION : 1,
          promptVersion: nextMode === 'feynman' ? FEYNMAN_PROMPT_VERSION : SOCRATIC_PROMPT_VERSION,
        })
        setScore(null)
        setComparison(null)
        setEvidenceWritten(false)
        setOutputPath(null)
        setEvidenceNote(null)
        setDraft('')
        setQuestion('')
        setAsked([])
        setSocratic(createSocraticState())
        openSession(created)
      } catch (cause) {
        setError(messageOf(cause))
      } finally {
        setBusy(false)
      }
    },
    [bookId, concept.entityId],
  )

  // 自动保存：讲述/推理输入停顿 700ms 后落库；切换或关闭时再补一次。
  useEffect(() => {
    if (stage.kind !== 'open' || stage.session.status === 'completed') return
    if (mode === 'feynman' && busy) return
    const session = stage.session
    const timer = setTimeout(() => {
      if (mode === 'feynman') {
        void saveDraft(session, draft)
      } else {
        void updateSession({
          sessionId: session.id,
          status: 'active',
          coverage: { socratic },
        }).catch(() => undefined)
      }
    }, 700)
    return () => clearTimeout(timer)
  }, [busy, draft, socratic, mode, saveDraft, stage])

  useEffect(
    () => () => {
      void flushDraft()
    },
    [flushDraft],
  )

  useEffect(() => {
    if (!busy && focusDraft.current) {
      focusDraft.current = false
      draftInput.current?.focus()
    }
  }, [busy])

  const restore = () => {
    if (!pendingRestore) return
    setMode(pendingRestore.kind)
    openSession(pendingRestore)
    setPendingRestore(null)
  }

  const discardPrevious = () => {
    setPendingRestore(null)
    if (pendingRestore) forgetLearningDraft(bookId, concept.entityId, pendingRestore)
  }

  const addFollowUp = async (followUp: string) => {
    if (stage.kind !== 'open' || busy || addingFollowUp.current) return
    const session = stage.session
    const nextDraft = appendFollowUp(draft, followUp, t('【补充】'))
    if (session.status !== 'completed') {
      setDraft(nextDraft)
      setQuestion('')
      return
    }

    addingFollowUp.current = true
    setBusy(true)
    setError(null)
    try {
      const pending = nextFeynmanSession.current
      const next =
        pending?.previousId === session.id
          ? pending.session
          : await createSession({
              kind: 'feynman',
              bookId,
              entityId: concept.entityId,
              rubricVersion: FEYNMAN_RUBRIC_VERSION,
              promptVersion: FEYNMAN_PROMPT_VERSION,
            })
      nextFeynmanSession.current = { previousId: session.id, session: next }
      const saved = await updateSession({ sessionId: next.id, draft: nextDraft, status: 'active' })
      nextFeynmanSession.current = null
      openSession(saved)
      setQuestion('')
      setComparison(null)
      setEvidenceWritten(false)
      focusDraft.current = true
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      addingFollowUp.current = false
      setBusy(false)
    }
  }

  const askFollowUp = async () => {
    if (!online) {
      setError(t('离线状态下不能调用 AI 追问；草稿会保留，联网后再试。'))
      return
    }
    if (!draft.trim()) {
      setError(t('先写下你的讲述，再让 AI 追问'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const next = await askFeynmanQuestion({
        bookTitle,
        conceptName: concept.name,
        definition: concept.definition,
        points: concept.points,
        draft,
        asked,
      })
      setQuestion(next)
      setAsked((current) => [...current, next])
      if (stage.kind === 'open') {
        await appendTurn({ sessionId: stage.session.id, role: 'assistant', content: next }).catch(
          () => undefined,
        )
      }
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const previousComparison = async (
    outputPath: string,
    current: FeynmanScore,
  ): Promise<FeynmanComparison | null> => {
    try {
      const reports = await listReports(bookId)
      const previous = reports
        .filter(
          (row) =>
            row.kind === 'feynman' &&
            row.stats.entityId === concept.entityId &&
            row.path !== outputPath,
        )
        .sort((a, b) => b.createdAt - a.createdAt)[0]
      if (!previous) return null
      return compareFeynmanRuns(snapshotFromReportStats(previous.stats), {
        coverage: current.coverage,
        gaps: current.gaps,
        createdAt: Date.now(),
      })
    } catch {
      // 对比是附加信息；读失败不影响本次评分结果
      return null
    }
  }

  const submitScore = async () => {
    if (stage.kind !== 'open') return
    if (!online) {
      setError(t('离线状态下不能调用 AI 评分；草稿会保留，联网后再试。'))
      return
    }
    if (!draft.trim()) {
      setError(t('讲述稿为空，不能评分'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await draftWrites.current
      const outcome = await scoreFeynman({
        sessionId: stage.session.id,
        bookId,
        bookTitle,
        entityId: concept.entityId,
        conceptName: concept.name,
        definition: concept.definition,
        points: concept.points,
        draft,
      })
      setScore(outcome.score)
      setEvidenceWritten(outcome.evidenceWritten)
      setOutputPath(outcome.outputPath)
      const completed: LearningSession = {
        ...stage.session,
        status: 'completed',
        draft,
        outputPath: outcome.outputPath,
        coverage: { ...outcome.score.coverage, score: outcome.score },
      }
      savedDraft.current = { id: completed.id, text: draft }
      setStage({ kind: 'open', session: completed })
      setSessions((current) => ({ ...current, feynman: completed }))
      setComparison(await previousComparison(outcome.outputPath, outcome.score))
      const refreshed = await getSession(stage.session.id)
      if (refreshed) {
        savedDraft.current = { id: refreshed.id, text: refreshed.draft }
        setStage({ kind: 'open', session: refreshed })
        setSessions((current) => ({ ...current, feynman: refreshed }))
      }
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const socraticAsk = async (kind: 'reply' | 'stuck' | 'ask_direct') => {
    if (stage.kind !== 'open') return
    if (!online) {
      setError(t('离线状态下不能继续苏格拉底对话；输入会保留，联网后再试。'))
      return
    }
    const content = input.trim()
    if (kind === 'reply' && !content) {
      setError(t('先写下你的想法，或者点「卡住了」'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const turn = socraticTurn(socratic, { kind, content: content || undefined })
      setSocratic(turn.state)
      if (stage.session.id) {
        if (content) {
          await appendTurn({
            sessionId: stage.session.id,
            role: 'user',
            content,
          }).catch(() => undefined)
        }
      }
      const reply = await askSocratic({
        bookTitle,
        conceptName: concept.name,
        definition: concept.definition,
        points: concept.points,
        state: turn.state,
        userInput: content || undefined,
      })
      await appendTurn({
        sessionId: stage.session.id,
        role: 'assistant',
        content: reply,
      }).catch(() => undefined)
      const refreshed = await getSession(stage.session.id)
      if (refreshed) {
        setStage({ kind: 'open', session: refreshed })
        setSessions((current) => ({ ...current, socratic: refreshed }))
      }
      setQuestion(reply)
      setAsked((current) => [...current, reply])
      setInput('')
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const confirmSocratic = async (confirmed: boolean) => {
    if (stage.kind !== 'open') return
    const evidence = socraticEvidence(socratic, confirmed)
    if (!confirmed) {
      setEvidenceNote(t('这次推理没有记入掌握度。'))
      return
    }
    if (!evidence) {
      setEvidenceNote(t('还没有形成可记录的推理，先完成一两轮回答。'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await recordEvidence({
        entityId: concept.entityId,
        bookId,
        kind: 'socratic',
        polarity: evidence.polarity,
        confidence: evidence.confidence,
        sourceType: 'socratic',
        sourceId: stage.session.id,
        idempotencyKey: `socratic:${stage.session.id}`,
      })
      await updateSession({
        sessionId: stage.session.id,
        status: 'completed',
        draft: socratic.reasoning.join('\n\n'),
      }).catch(() => undefined)
      setEvidenceNote(t('已记入掌握度。'))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const switchMode = (next: Mode) => {
    if (next === mode || stage.kind === 'loading' || busy) return
    void flushDraft()
    setMode(next)
    setError(null)
    setQuestion('')
    const existing = sessions[next]
    if (existing) {
      openSession(existing)
      return
    }
    setStage({ kind: 'closed' })
  }

  const session = stage.kind === 'open' ? stage.session : null
  const coverage = session ? coverageOf(session) : null
  const followUp = score ? lowestCoverageFollowUp(score.coverage) : null
  const followUpQuestion = followUp ? t(followUp.question, { name: concept.name }) : ''

  return (
    <div className="workbench-layer" role="dialog" aria-label={t('学习工作台')} aria-modal="true">
      <div className="workbench">
        <header className="workbench-head">
          <div className="workbench-title">
            <FeatureHint
              as="button"
              message={t('讲给没读过的人听，检查哪里还讲不清。')}
              type="button"
              className="workbench-mode"
              disabled={busy}
              aria-pressed={mode === 'feynman'}
              onClick={() => switchMode('feynman')}
            >
              {t('费曼讲述')}
            </FeatureHint>
            <FeatureHint
              as="button"
              message={t('跟着短轮次追问，一步步说清你的推理。')}
              type="button"
              className="workbench-mode"
              disabled={busy}
              aria-pressed={mode === 'socratic'}
              onClick={() => switchMode('socratic')}
            >
              {t('苏格拉底')}
            </FeatureHint>
            <span className="workbench-concept">{concept.name}</span>
          </div>
          <FeatureHint
            as="button"
            message={t('收起工作台，之后还能继续已保存的练习。')}
            type="button"
            className="icon-button"
            aria-label={t('关闭工作台')}
            disabled={addingFollowUp.current || (!!initialSessionId && busy)}
            onClick={close}
          >
            <CloseIcon />
          </FeatureHint>
        </header>
        <FeatureHintLine className="workbench-mode-hint">
          {mode === 'feynman'
            ? t('用自己的话讲清这个概念，再检查讲漏了哪里。')
            : t('先写你的想法，再用最多三轮追问梳理推理。')}
        </FeatureHintLine>

        {stage.kind === 'loading' ? (
          <p className="workbench-note" role="status">
            {t('正在读取讲述…')}
          </p>
        ) : pendingRestore ? (
          <div className="workbench-restore">
            <h2>
              {t('找到上次未完成的{kind}', {
                kind: mode === 'feynman' ? t('讲述') : t('对话'),
              })}
            </h2>
            <p>
              {t('上次保存于 {time}', {
                time: new Date(pendingRestore.updatedAt).toLocaleString(currentFormattingLocale()),
              })}
              {pendingRestore.draft
                ? t('，已写 {count} 字', { count: pendingRestore.draft.trim().length })
                : ''}
              {t('。恢复后会继续用同一份记录，不会自动发起新的 AI 请求。')}
            </p>
            <div className="workbench-actions">
              <FeatureHint
                as="button"
                message={t('载入上次保存的内容，从原处继续。')}
                type="button"
                className="quiz-primary"
                onClick={restore}
              >
                {t('恢复')}
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('为当前概念新开一轮练习。')}
                type="button"
                className="quiz-secondary"
                onClick={discardPrevious}
              >
                {t('重新开始')}
              </FeatureHint>
            </div>
          </div>
        ) : !session ? (
          <div className="workbench-empty">
            <h2>{t(mode === 'feynman' ? '讲给我听' : '一步步问出来')}</h2>
            <FeatureHint
              as="button"
              message={
                mode === 'feynman'
                  ? t('开一份讲述稿，写下你自己的理解。')
                  : t('开始记录你的推理，逐轮回答问题。')
              }
              type="button"
              className="quiz-primary"
              disabled={busy}
              onClick={() => void startSession(mode)}
            >
              {busy ? t('创建中…') : mode === 'feynman' ? t('开始讲述') : t('开始引导')}
            </FeatureHint>
            {error && <p className="quiz-error">{error}</p>}
          </div>
        ) : (
          <div className="workbench-body">
            <section
              className="workbench-stage"
              aria-label={mode === 'feynman' ? t('讲述稿') : t('对话')}
            >
              <div className="workbench-concept-card">
                <h3>{concept.name}</h3>
                {concept.definition && <p>{concept.definition}</p>}
                {concept.points.length > 0 && (
                  <ul>
                    {concept.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                )}
              </div>

              {mode === 'feynman' ? (
                <>
                  <FeatureHint
                    as="textarea"
                    ref={draftInput}
                    message={t('当作在教一个陌生人，写下你会怎么讲。')}
                    className="workbench-draft"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    placeholder={t('想象你在给一个没读过这本书的人讲这个概念……')}
                    disabled={session.status === 'completed' || busy}
                    aria-label={t('费曼讲述稿')}
                  />
                  <div className="workbench-meta">
                    <span>{t('{count} 字', { count: draft.trim().length })}</span>
                    <span>{t('自动保存')}</span>
                  </div>
                  <div className="workbench-actions">
                    <FeatureHint
                      as="button"
                      message={t('针对讲得最不清楚的一点得到一个问题。')}
                      type="button"
                      className="quiz-secondary"
                      disabled={busy || session.status === 'completed' || !online}
                      onClick={() => void askFollowUp()}
                    >
                      {busy ? t('思考中…') : t('让 AI 追问')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('按五个角度检查讲述，并保存报告。')}
                      type="button"
                      className="quiz-primary"
                      disabled={busy || session.status === 'completed' || !online}
                      onClick={() => void submitScore()}
                    >
                      {busy ? t('评分中…') : t('完成讲述并评分')}
                    </FeatureHint>
                  </div>
                  {score && (
                    <div className="workbench-score">
                      <h3>
                        {t('五维覆盖')}
                        <FeatureHintInfo
                          feature={t('五维覆盖')}
                          message={t('从五个角度找出讲清的部分和下次可补的内容。')}
                        />
                      </h3>
                      <div className="workbench-dims">
                        {FEYNMAN_DIMENSIONS.map((dimension: FeynmanDimension) => (
                          <FeatureHint
                            as="div"
                            message={t(
                              {
                                definition: '看你有没有用自己的话说清它是什么。',
                                mechanism: '看你有没有讲清它为什么或怎样起作用。',
                                boundary: '看你有没有讲清它在哪些条件下适用。',
                                counterexample: '看你能不能指出一个这个解释不适用的例子。',
                                connection: '看你有没有说明它与其他概念有什么联系。',
                              }[dimension],
                            )}
                            key={dimension}
                            className="workbench-dim"
                          >
                            <span>{t(DIMENSION_LABELS[dimension])}</span>
                            <div
                              className="workbench-bar"
                              role="img"
                              aria-label={t('{dimension} {score} 分', {
                                dimension: t(DIMENSION_LABELS[dimension]),
                                score: Math.round(score.coverage[dimension]),
                              })}
                            >
                              <i
                                style={{
                                  width: `${Math.max(0, Math.min(100, score.coverage[dimension]))}%`,
                                }}
                              />
                            </div>
                            <b>{Math.round(score.coverage[dimension])}</b>
                          </FeatureHint>
                        ))}
                      </div>
                      {followUp && (
                        <div className="workbench-question">
                          <h4>
                            {t('补讲：{dimension}', {
                              dimension: t(DIMENSION_LABELS[followUp.dimension]),
                            })}
                          </h4>
                          <p>{followUpQuestion}</p>
                          <FeatureHint
                            as="button"
                            message={t('把最需要补讲的问题带进下一份讲述稿。')}
                            type="button"
                            className="quiz-link"
                            disabled={busy}
                            onClick={() => void addFollowUp(followUpQuestion)}
                          >
                            {t('把这个追问补进讲述')}
                          </FeatureHint>
                        </div>
                      )}
                      <p className="workbench-note">
                        {t('评分置信度 {confidence}；', {
                          confidence: score.confidence.toFixed(2),
                        })}
                        {evidenceWritten
                          ? t('已写入掌握度证据。')
                          : t('置信度不足，本次只保存报告，不更新掌握度。')}
                        {outputPath ? t(' 报告已保存到 {path}。', { path: outputPath }) : ''}
                      </p>
                      {score.gaps.length > 0 && (
                        <div className="workbench-gaps">
                          <h4>{t('漏洞清单')}</h4>
                          <ul>
                            {score.gaps.map((gap) => (
                              <li key={gap}>{gap}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {score.quotes.length > 0 && (
                        <div className="workbench-quotes">
                          <h4>{t('你的原话')}</h4>
                          {score.quotes.map((quote) => (
                            <blockquote key={`${quote.dimension}-${quote.text}`}>
                              {quote.text}
                              <cite>{t(DIMENSION_LABELS[quote.dimension])}</cite>
                            </blockquote>
                          ))}
                        </div>
                      )}
                      {comparison && (
                        <div className="workbench-compare">
                          <FeatureHint
                            as="h4"
                            message={t('对照两次讲述，查看补上和新发现的漏洞。')}
                          >
                            {t('和上次比')}
                            <small>
                              {t('上次讲述于 {date}', {
                                date: new Date(comparison.previousAt).toLocaleDateString(
                                  currentFormattingLocale(),
                                ),
                              })}
                            </small>
                          </FeatureHint>
                          <p>{comparison.headline}</p>
                          {comparison.improved.length > 0 && (
                            <ul>
                              {comparison.improved.map((row) => (
                                <li key={row.dimension}>
                                  {t('{dimension}：{before} → {after}（+{delta}）', {
                                    dimension: t(DIMENSION_LABELS[row.dimension]),
                                    before: Math.round(row.before),
                                    after: Math.round(row.after),
                                    delta: Math.round(row.delta),
                                  })}
                                </li>
                              ))}
                            </ul>
                          )}
                          {comparison.regressed.length > 0 && (
                            <ul>
                              {comparison.regressed.map((row) => (
                                <li key={row.dimension}>
                                  {t('{dimension}：{before} → {after}（{delta}）', {
                                    dimension: t(DIMENSION_LABELS[row.dimension]),
                                    before: Math.round(row.before),
                                    after: Math.round(row.after),
                                    delta: Math.round(row.delta),
                                  })}
                                </li>
                              ))}
                            </ul>
                          )}
                          {comparison.resolvedGaps.length > 0 && (
                            <p>
                              {t('补上的漏洞：{gaps}', {
                                gaps: comparison.resolvedGaps.join('；'),
                              })}
                            </p>
                          )}
                          {comparison.newGaps.length > 0 && (
                            <p>
                              {t('这次新暴露：{gaps}', { gaps: comparison.newGaps.join('；') })}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="workbench-dialog" role="log" aria-live="polite">
                  <div
                    className="workbench-rounds"
                    aria-label={t('已进行 {round} 轮，最多 {max} 轮', {
                      round: socratic.round,
                      max: socratic.maxRounds,
                    })}
                  >
                    {Array.from({ length: socratic.maxRounds }, (_, index) => (
                      <span
                        key={index}
                        className={`workbench-round ${index < socratic.round ? 'is-used' : ''}`}
                      />
                    ))}
                    {socratic.status === 'concluded' && (
                      <span className="workbench-round-label">{t('已到轮次上限')}</span>
                    )}
                  </div>
                  {session.turns.length === 0 && (
                    <p className="workbench-note">{t('先自己想一想，再从第一轮回答开始。')}</p>
                  )}
                  {session.turns.map((turn) => (
                    <p key={turn.id} className={`workbench-turn workbench-turn-${turn.role}`}>
                      {turn.content}
                    </p>
                  ))}
                  <FeatureHint
                    as="textarea"
                    message={t('写下你为什么这么想，下一轮会接着追问。')}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    placeholder={t('写下你的推理；卡住也可以点下面的按钮。')}
                    disabled={busy || socratic.status === 'answered'}
                    aria-label={t('这一轮的回答')}
                  />
                  <div className="workbench-actions">
                    <FeatureHint
                      as="button"
                      message={t('发送本轮想法，得到下一步问题或结论。')}
                      type="button"
                      className="quiz-primary"
                      disabled={busy || socratic.status === 'answered' || !online}
                      onClick={() => void socraticAsk('reply')}
                    >
                      {busy ? t('思考中…') : t('回答这一轮')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('先拿一个提示，再继续自己推理。')}
                      type="button"
                      className="quiz-secondary"
                      disabled={busy || socratic.status === 'answered' || !online}
                      onClick={() => void socraticAsk('stuck')}
                    >
                      {t('卡住了')}
                    </FeatureHint>
                    <FeatureHint
                      as="button"
                      message={t('结束逐轮推理，直接查看解释。')}
                      type="button"
                      className="quiz-secondary"
                      disabled={busy || socratic.status === 'answered' || !online}
                      onClick={() => void socraticAsk('ask_direct')}
                    >
                      {t('直接告诉我')}
                    </FeatureHint>
                  </div>
                  {(socratic.status === 'concluded' || socratic.status === 'answered') && (
                    <div className="workbench-confirm">
                      <p>{t('这段推理要记入掌握度吗？只有你确认才会写入。')}</p>
                      <div className="workbench-actions">
                        <FeatureHint
                          as="button"
                          message={t('把这段有效推理作为掌握度依据保存。')}
                          type="button"
                          className="quiz-primary"
                          disabled={busy}
                          onClick={() => void confirmSocratic(true)}
                        >
                          {t('记入掌握度')}
                        </FeatureHint>
                        <FeatureHint
                          as="button"
                          message={t('结束这轮对话，保留已有掌握度记录。')}
                          type="button"
                          className="quiz-secondary"
                          disabled={busy}
                          onClick={() => void confirmSocratic(false)}
                        >
                          {t('不记')}
                        </FeatureHint>
                      </div>
                    </div>
                  )}
                  {evidenceNote && <p className="workbench-note">{evidenceNote}</p>}
                </div>
              )}

              {!online && (
                <p className="quiz-warning">
                  {t('离线状态下 AI 追问与评分不可用；草稿和对话仍会保存。')}
                </p>
              )}
              {error && <p className="quiz-error">{error}</p>}
            </section>

            <aside className="workbench-side" aria-label={t('追问')}>
              <h3>
                {t(mode === 'feynman' ? '追问' : '提示')}
                <FeatureHintInfo
                  feature={t(mode === 'feynman' ? '追问' : '提示')}
                  message={t('找一个问题继续想，补上讲述或推理的漏洞。')}
                />
              </h3>
              {mode === 'feynman' ? (
                <>
                  {question && !score ? (
                    <div className="workbench-question">
                      <p>{question}</p>
                      <FeatureHint
                        as="button"
                        message={t('把问题加到稿尾，方便你补上一段解释。')}
                        type="button"
                        className="quiz-link"
                        disabled={busy || session.status === 'completed'}
                        onClick={() => void addFollowUp(question)}
                      >
                        {t('把这个追问补进讲述')}
                      </FeatureHint>
                    </div>
                  ) : !score ? (
                    <p className="workbench-note">
                      {t('点「让 AI 追问」会挑最薄弱的一维问一个问题，不直接给答案。')}
                    </p>
                  ) : null}
                  {coverage && (
                    <ul className="workbench-check">
                      {FEYNMAN_DIMENSIONS.map((dimension) => (
                        <FeatureHint
                          as="li"
                          key={dimension}
                          message={t(
                            {
                              definition: '看你有没有用自己的话说清它是什么。',
                              mechanism: '看你有没有讲清它为什么或怎样起作用。',
                              boundary: '看你有没有讲清它在哪些条件下适用。',
                              counterexample: '看你能不能指出一个这个解释不适用的例子。',
                              connection: '看你有没有说明它与其他概念有什么联系。',
                            }[dimension],
                          )}
                        >
                          <span>{t(DIMENSION_LABELS[dimension])}</span>
                          <b>{Math.round(coverage[dimension] ?? 0)}</b>
                        </FeatureHint>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <>
                  <p className="workbench-note">
                    {t('第 {round} 轮 / 共 {max} 轮。 到上限后会直接给出完整答案。', {
                      round: Math.min(socratic.round + 1, socratic.maxRounds),
                      max: socratic.maxRounds,
                    })}
                  </p>
                  {question && (
                    <div className="workbench-question">
                      <p>{question}</p>
                    </div>
                  )}
                </>
              )}
              <p className="workbench-note workbench-side-footnote">
                {t('讲述稿与对话会随输入自动保存；关闭或重启后可以恢复。')}
              </p>
            </aside>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 阅读器入口只认 learning.workbench 槽位：内置费曼是 host 模块，
 * 第三方业务模块以 frame 入口登记；有多个时宿主提供模块切换。
 */
export const LearningWorkbench = (props: Props) => {
  const { t } = useI18n()
  const modules = describeWorkbench(uiRegistry.listEnabledOrdered<unknown>('learning.workbench'))
  const [selected, setSelected] = useState<string | null>(null)
  const activeId = selectWorkbenchModule(modules, BUILTIN_FEYNMAN_MODULE_ID, selected)
  const active = modules.find((module) => module.id === activeId)
  const canRestore =
    !props.initialSessionId ||
    modules.some((module) => module.id === BUILTIN_FEYNMAN_MODULE_ID && module.kind === 'host')
  useEffect(() => {
    if (!canRestore) (props.onRestoreUnavailable ?? props.onClose)()
  }, [canRestore, props.onClose, props.onRestoreUnavailable])
  if (!canRestore) return null
  if (!active) {
    return <div className="quiz-error">{translate('发生了未知错误')}</div>
  }
  return (
    <>
      {modules.length > 1 && (
        <div
          className="workbench-module-switch"
          role="tablist"
          aria-label={translate('学习工作台模块')}
        >
          {modules.map((module) => (
            <FeatureHint
              as="button"
              message={t('切换当前概念使用的学习工具。')}
              key={module.id}
              type="button"
              role="tab"
              aria-selected={module.id === active.id}
              className={module.id === active.id ? 'is-active' : undefined}
              onClick={() => setSelected(module.id)}
            >
              {module.kind === 'frame' ? frameUiTitle(module.frame) : translate(module.title)}
            </FeatureHint>
          ))}
        </div>
      )}
      {active.kind === 'host' ? (
        (() => {
          const Render = active.module.render as ComponentType<Props>
          return <Render {...props} />
        })()
      ) : (
        <div
          className="workbench-layer"
          role="dialog"
          aria-label={translate('学习工作台')}
          aria-modal="true"
        >
          <div className="workbench workbench-plugin">
            <header className="workbench-head">
              <div className="workbench-title">
                <strong className="workbench-plugin-title">{translate(active.title)}</strong>
                <span className="workbench-concept">{props.concept.name}</span>
              </div>
              <FeatureHint
                as="button"
                message={t('收起工作台，之后还能继续已保存的练习。')}
                type="button"
                className="icon-button"
                aria-label={translate('关闭工作台')}
                onClick={props.onClose}
              >
                <CloseIcon />
              </FeatureHint>
            </header>
            <div className="workbench-plugin-body">
              <PluginFrame
                contribution={active.frame}
                scope={{ kind: 'book', target: props.bookId }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
