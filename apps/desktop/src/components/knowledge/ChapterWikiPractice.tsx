import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { useI18n } from '../../lib/i18n'
import { FeatureHint } from '../FeatureHint'
import { messageOf } from './presentation.ts'

interface Props {
  concepts: ReactNode
  onPractice?: () => Promise<'started' | 'no-source'>
  onOpenSource?: () => void
  onOpenCompile?: () => void
}

export function ChapterWikiPractice({ concepts, onPractice, onOpenSource, onOpenCompile }: Props) {
  const { t } = useI18n()
  const conceptsId = useId()
  const recallId = useId()
  const [recallOpen, setRecallOpen] = useState(false)
  const [conceptsOpen, setConceptsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noSource, setNoSource] = useState(false)
  const pending = useRef(false)
  const recallInput = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (recallOpen) recallInput.current?.focus()
  }, [recallOpen])

  const practice = async () => {
    if (!onPractice || pending.current) return
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      setNoSource((await onPractice()) === 'no-source')
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return (
    <section className="knowledge-card" aria-label={t('章节自测')}>
      <div className="knowledge-sources">
        <FeatureHint
          as="button"
          type="button"
          className="knowledge-chip"
          message={t('打开回忆区，用自己的话写下本章要点。')}
          aria-expanded={recallOpen}
          aria-controls={recallId}
          onClick={() => setRecallOpen(!recallOpen)}
        >
          {t('先用一句话回忆')}
        </FeatureHint>
        <FeatureHint
          as="button"
          type="button"
          className="knowledge-chip"
          message={t('展开本章有概念卡的内容，核对定义和出处。')}
          aria-expanded={conceptsOpen}
          aria-controls={conceptsId}
          onClick={() => setConceptsOpen(!conceptsOpen)}
        >
          {t('看本章概念')}
        </FeatureHint>
        <FeatureHint
          as="button"
          type="button"
          className="knowledge-chip"
          message={t('用本章原文或标注出题，检验你的理解。')}
          disabled={!onPractice || busy}
          onClick={() => void practice()}
        >
          {busy ? t('出题中…') : t('自测本章')}
        </FeatureHint>
      </div>
      <div id={recallId} hidden={!recallOpen}>
        <FeatureHint
          as="textarea"
          message={t('写一句本章要点，方便接着核对概念。')}
          ref={recallInput}
          className="knowledge-recall"
          rows={2}
          aria-label={t('用一句话写下本章要点')}
          placeholder={t('用一句话写下本章要点')}
        />
      </div>
      <div id={conceptsId} hidden={!conceptsOpen}>
        {conceptsOpen &&
          (concepts ?? <p className="knowledge-note">{t('本章还没有可查看的概念卡。')}</p>)}
      </div>
      {error && (
        <p className="knowledge-warning" role="alert">
          {error}
        </p>
      )}
      {(!onPractice || noSource) && (
        <>
          <p className="knowledge-note" role="status">
            {t('本章缺少带出处的练习材料。可以回原文划线，或到编译页整理知识。')}
          </p>
          <div className="knowledge-sources">
            {onOpenSource && (
              <FeatureHint
                as="button"
                type="button"
                className="knowledge-chip"
                message={t('回到本章原文，可以划出要练的内容。')}
                onClick={onOpenSource}
              >
                {t('回本章原文')}
              </FeatureHint>
            )}
            {onOpenCompile && (
              <FeatureHint
                as="button"
                type="button"
                className="knowledge-chip"
                message={t('前往编译设置，可以预览要整理的章节。')}
                onClick={onOpenCompile}
              >
                {t('前往编译')}
              </FeatureHint>
            )}
          </div>
        </>
      )}
    </section>
  )
}
