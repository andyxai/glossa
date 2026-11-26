import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import type { ConceptCard } from '../../lib/types'
import {
  readConceptPassage,
  requestConceptAid,
  type ConceptAidCache,
  type ConceptAidKind,
  type ConceptAidResult,
  type ConceptPassage,
} from '../../services/knowledge/concept-aid.ts'
import { FeatureHint } from '../FeatureHint'
import { messageOf } from './presentation.ts'

interface Props {
  card: ConceptCard
  cache: ConceptAidCache
  annotatedPassage: ConceptPassage | null
  previewSource?: boolean
}

export function ConceptAid({ card, cache, annotatedPassage, previewSource = false }: Props) {
  const { t } = useI18n()
  const [passage, setPassage] = useState<ConceptPassage | null>(null)
  const [pending, setPending] = useState<ConceptAidKind | null>(null)
  const [results, setResults] = useState<Partial<Record<ConceptAidKind, ConceptAidResult>>>({})
  const [error, setError] = useState<string | null>(null)
  const readingSource = useRef<Promise<ConceptPassage | null> | null>(null)
  const requesting = useRef(false)
  const source = passage ?? annotatedPassage

  const readSource = useCallback(() => (readingSource.current ??= readConceptPassage(card)), [card])

  useEffect(() => {
    if (!previewSource || annotatedPassage) return
    let active = true
    void readSource().then((original) => {
      if (active) setPassage(original)
    })
    return () => {
      active = false
    }
  }, [previewSource, annotatedPassage, readSource])

  const request = async (kind: ConceptAidKind) => {
    if (requesting.current || results[kind]) return
    requesting.current = true
    setPending(kind)
    setError(null)
    try {
      const original = source ?? (await readSource())
      setPassage(original)
      const result = await requestConceptAid(cache, card, kind, original)
      setResults((current) => ({ ...current, [kind]: result }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      requesting.current = false
      setPending(null)
    }
  }

  return (
    <>
      {source && (
        <p className="knowledge-note">{t('原文摘录：{quote}', { quote: source.quote })}</p>
      )}
      <div className="knowledge-sources">
        <FeatureHint
          as="button"
          type="button"
          className="knowledge-chip"
          message={t('用一句通俗的话重述定义，帮你理解概念。')}
          disabled={pending !== null || Boolean(results.explanation)}
          onClick={() => void request('explanation')}
        >
          {t('一句话解释')}
        </FeatureHint>
        <FeatureHint
          as="button"
          type="button"
          className="knowledge-chip"
          message={t('用日常例子说明概念，并指出类比的边界。')}
          disabled={pending !== null || Boolean(results.analogy)}
          onClick={() => void request('analogy')}
        >
          {t('看个类比')}
        </FeatureHint>
      </div>
      {pending && (
        <p className="knowledge-note" role="status">
          {t('正在生成…')}
        </p>
      )}
      {error && (
        <p className="knowledge-warning" role="alert">
          {error}
        </p>
      )}
      {results.explanation && (
        <div role="status">
          <p className="knowledge-note">{t('AI 根据概念卡和可用出处生成')}</p>
          <p className="knowledge-concept-def">{results.explanation.text}</p>
        </div>
      )}
      {results.analogy && (
        <div role="status">
          <p className="knowledge-note">{t('AI 根据概念卡和可用出处生成')}</p>
          <p className="knowledge-concept-def">{results.analogy.text}</p>
          <p className="knowledge-note">
            {t('适用边界：{boundary}', { boundary: results.analogy.boundary ?? '' })}
          </p>
        </div>
      )}
    </>
  )
}
