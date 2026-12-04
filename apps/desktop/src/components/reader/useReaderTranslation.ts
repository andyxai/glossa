import { type OpenedBook } from '@glossa/reader'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useCallback, useEffect, useRef } from 'react'
import { type SelectionInfo } from '../../lib/annotations'
import type { translate } from '../../lib/i18n/catalog'
import { sameLanguage } from '../../lib/language'
import {
  injectTranslation,
  removeTranslation,
  translationParagraphs,
} from '../../lib/translation-dom'
import type { Book } from '../../lib/types'
import {
  type ChapterTranslationStatus,
  type EngineChoice,
  type TranslationResult,
  type TranslationSettings,
  TranslationError,
  engineLabel,
  ensureTranslationRequestAvailable,
  hashText,
  loadCachedParagraphTranslation,
  loadTranslationSettings,
  resolveTranslationEngine,
  resolveTranslationMode,
  selectionTranslationInstruction,
  setChapterTranslationStatus,
  translateParagraph,
  translateParagraphs,
  translationDefaults,
} from '../../services/translation'
import {
  loadAiSettings,
  sourceAllowedOnPlatform,
  type AiSourceId,
} from '../../services/ai/settings.ts'
import { sourceDestination, sourceIdentity, sourceIsLocal } from '../../services/ai/sources.ts'
import {
  type InlineTranslation,
  type LookupState,
  type TranslationJobState,
  type TranslationState,
} from './contracts.ts'
import { blockSource, isFoliateTextFormat, paragraphKey } from './helpers.ts'

interface ReaderTranslationContext {
  translationMemoryRef: RefObject<Map<number, Map<string, InlineTranslation>>>
  docsRef: RefObject<Map<number, Document>>
  selectionTimerRef: RefObject<number | null>
  translationSessionRef: RefObject<number>
  book: Book
  translationTarget: string
  setSelection: Dispatch<SetStateAction<SelectionInfo | null>>
  setLookup: Dispatch<SetStateAction<LookupState | null>>
  setTranslation: Dispatch<SetStateAction<TranslationState | null>>
  t: typeof translate
  translation: TranslationState | null
  showToast: (message: string, action?: { label: string; run: () => void }) => void
  onChapterTranslationSetup: (section: 'settings.language' | 'settings.ai', message: string) => void
  translationJobRef: RefObject<AbortController | null>
  format: string
  openedRef: RefObject<OpenedBook | null>
  readingSectionRef: RefObject<{ index: number; chapter: string | null } | null>
  setTranslationJob: Dispatch<SetStateAction<TranslationJobState | null>>
}

export function useReaderTranslation({
  translationMemoryRef,
  docsRef,
  selectionTimerRef,
  translationSessionRef,
  book,
  translationTarget,
  setSelection,
  setLookup,
  setTranslation,
  t,
  translation,
  showToast,
  onChapterTranslationSetup,
  translationJobRef,
  format,
  openedRef,
  readingSectionRef,
  setTranslationJob,
}: ReaderTranslationContext) {
  const paragraphRequestRef = useRef<{ controller: AbortController; session: number } | null>(null)
  const abortParagraphRequest = useCallback(() => {
    const request = paragraphRequestRef.current
    paragraphRequestRef.current = null
    request?.controller.abort()
  }, [])

  const translationOpen = translation !== null
  useEffect(() => {
    // Reader 也会在打开其他面板时清空气泡并使会话失效。
    const request = paragraphRequestRef.current
    if (!translationOpen && request && request.session !== translationSessionRef.current) {
      abortParagraphRequest()
    }
  }, [translationOpen, translationSessionRef, abortParagraphRequest])

  useEffect(
    () => () => {
      if (!paragraphRequestRef.current) return
      translationSessionRef.current += 1
      abortParagraphRequest()
    },
    [translationSessionRef, abortParagraphRequest],
  )

  const rememberTranslation = useCallback(
    (section: number, paragraph: string, entry: InlineTranslation) => {
      const memory = translationMemoryRef.current
      const sectionMemory = memory.get(section) ?? new Map<string, InlineTranslation>()
      sectionMemory.set(paragraph, entry)
      memory.set(section, sectionMemory)
    },
    [],
  )

  const applyInline = useCallback(
    (state: TranslationState, enabled: boolean) => {
      const result = state.result
      if (!result) return
      const doc = docsRef.current.get(state.selection.section)
      if (!doc) return
      const source = blockSource(state.selection)
      const paragraph = paragraphKey(state.selection, source)
      const entry: InlineTranslation = {
        key: hashText(paragraph),
        blockText: source,
        ordinal: state.selection.blockOrdinal ?? null,
        text: result.text,
        lang: result.targetLang,
        label: result.label,
      }
      if (enabled) {
        injectTranslation(doc, entry)
        rememberTranslation(state.selection.section, paragraph, entry)
      } else {
        removeTranslation(doc, entry.key)
        translationMemoryRef.current.get(state.selection.section)?.delete(paragraph)
      }
    },
    [rememberTranslation],
  )

  const openTranslation = useCallback(
    (info: SelectionInfo, options: { source?: AiSourceId | null; approval?: string } = {}) => {
      if (!blockSource(info)) return
      // 与查词一样：双击后紧随的选区防抖不能把工具条重新顶出来
      if (selectionTimerRef.current !== null) {
        window.clearTimeout(selectionTimerRef.current)
        selectionTimerRef.current = null
      }
      const session = translationSessionRef.current + 1
      translationSessionRef.current = session
      abortParagraphRequest()
      const controller = new AbortController()
      paragraphRequestRef.current = { controller, session }
      const source = blockSource(info)
      const initialMode = resolveTranslationMode({
        text: source,
        bookLanguage: book.language,
        targetLang: translationTarget,
      })
      setSelection(null)
      setLookup(null)
      setTranslation({
        selection: info,
        mode: initialMode,
        loading: true,
        error: null,
        errorCode: null,
        engine: null,
        result: null,
        streamingText: '',
        inline: false,
        source: options.source,
      })

      void (async () => {
        try {
          const [settings, ai] = await Promise.all([
            loadTranslationSettings(book.id).catch(translationDefaults),
            loadAiSettings(),
          ])
          const preferred =
            options.source === null ? null : (options.source ?? ai.assistant.sources?.translate)
          const selected = sourceAllowedOnPlatform(preferred, ai) ? preferred : null
          const resolution = await resolveTranslationEngine(settings, {
            ai,
            selected,
            forSelection: true,
          })
          if (translationSessionRef.current !== session) return
          if (!resolution.ok || !resolution.engine) {
            setTranslation((current) =>
              current
                ? {
                    ...current,
                    loading: false,
                    source: selected,
                    error:
                      resolution.message ??
                      t(initialMode === 'explain' ? '释义不可用' : '翻译不可用'),
                    errorCode: resolution.code ?? 'engine_failed',
                  }
                : current,
            )
            return
          }
          const engine = resolution.engine
          const mode = resolveTranslationMode({
            text: source,
            bookLanguage: book.language,
            targetLang: settings.targetLang,
          })
          const input = {
            bookId: book.id,
            sectionIndex: info.section,
            paragraphId: paragraphKey(info, source),
            sourceHash: hashText(source),
            text: source,
            engine,
            glossary: settings.glossary,
            mode,
            ai,
            signal: controller.signal,
          }
          let cached: TranslationResult | null = null
          let authorizedIdentity: string | undefined
          const resolvedSource: AiSourceId =
            selected ?? (engine.cli ? `cli:${engine.cli}` : `provider:${engine.providerId}`)
          if (!sourceIsLocal(resolvedSource, ai)) {
            const instruction = selectionTranslationInstruction(engine, settings.glossary, mode)
            authorizedIdentity = sourceIdentity(resolvedSource, ai)
            const snapshot = JSON.stringify([
              resolvedSource,
              source,
              instruction,
              authorizedIdentity,
            ])
            if (options.approval !== snapshot) {
              cached = await loadCachedParagraphTranslation(input)
              if (translationSessionRef.current !== session) return
              if (!cached) {
                await ensureTranslationRequestAvailable(engine, ai)
                if (translationSessionRef.current !== session) return
                setTranslation((current) =>
                  current
                    ? {
                        ...current,
                        engine,
                        mode,
                        source: selected,
                        loading: false,
                        approval: {
                          snapshot,
                          destination: sourceDestination(resolvedSource),
                          text: source,
                          instruction,
                        },
                      }
                    : current,
                )
                return
              }
            }
          }
          setTranslation((current) =>
            current ? { ...current, engine, mode, source: selected } : current,
          )
          const result =
            cached ??
            (await translateParagraph({
              ...input,
              authorizedIdentity,
              onDelta: (delta) => {
                if (translationSessionRef.current !== session) return
                setTranslation((current) =>
                  current ? { ...current, streamingText: current.streamingText + delta } : current,
                )
              },
            }))
          if (translationSessionRef.current !== session) return
          setTranslation((current) =>
            current
              ? {
                  ...current,
                  loading: false,
                  result,
                  streamingText: '',
                  error: null,
                  errorCode: null,
                }
              : current,
          )
        } catch (cause) {
          if (translationSessionRef.current !== session) return
          const code = cause instanceof TranslationError ? cause.code : 'engine_failed'
          const message =
            cause instanceof Error
              ? cause.message
              : t(initialMode === 'explain' ? '释义失败，请稍后重试' : '翻译失败，请稍后重试')
          setTranslation((current) =>
            current ? { ...current, loading: false, error: message, errorCode: code } : current,
          )
        } finally {
          if (paragraphRequestRef.current?.controller === controller) {
            paragraphRequestRef.current = null
          }
        }
      })()
    },
    [book.id, book.language, translationTarget, abortParagraphRequest],
  )

  const closeTranslation = useCallback(() => {
    translationSessionRef.current += 1
    abortParagraphRequest()
    setTranslation(null)
  }, [abortParagraphRequest])

  const toggleTranslationInline = useCallback(() => {
    if (!translation?.result) return
    const next = !translation.inline
    applyInline(translation, next)
    setTranslation((current) => (current ? { ...current, inline: next } : current))
  }, [translation, applyInline])

  const resolveEngineForJob = useCallback(async (): Promise<{
    engine: EngineChoice
    settings: TranslationSettings
  } | null> => {
    const settings = await loadTranslationSettings(book.id).catch(translationDefaults)
    if (sameLanguage(book.language, settings.targetLang)) {
      onChapterTranslationSetup(
        'settings.language',
        t('原文与目标语言相同，请先选择其他翻译语言。'),
      )
      return null
    }
    const resolution = await resolveTranslationEngine(settings).catch(() => null)
    if (!resolution) {
      showToast(t('翻译失败，请稍后重试'))
      return null
    }
    if (!resolution.ok || !resolution.engine) {
      const message = resolution.message ?? t('翻译不可用')
      if (resolution.code === 'engine_unavailable')
        onChapterTranslationSetup('settings.ai', message)
      else showToast(message)
      return null
    }
    return { engine: resolution.engine, settings }
  }, [book.id, book.language, onChapterTranslationSetup, showToast, t])

  const checkChapterTranslation = useCallback(
    async () => Boolean(await resolveEngineForJob()),
    [resolveEngineForJob],
  )

  const cancelTranslationJob = useCallback(() => {
    translationJobRef.current?.abort()
  }, [])

  const runTranslationJob = useCallback(
    async (scope: 'section' | 'book', onlySection?: number) => {
      if (!isFoliateTextFormat(format)) {
        showToast(t('整章翻译目前仅支持重排电子书'))
        return
      }
      if (translationJobRef.current) {
        showToast(t('已有翻译任务在进行'))
        return
      }
      const opened = openedRef.current
      const sections: Array<{ linear?: string; createDocument?: () => Promise<Document> }> =
        Array.isArray(opened?.book?.sections) ? opened.book.sections : []
      if (!opened || sections.length === 0) {
        showToast(t('书籍尚未就绪'))
        return
      }

      const targets: number[] = []
      if (scope === 'book') {
        sections.forEach((section, index) => {
          if (section?.linear !== 'no') targets.push(index)
        })
      } else {
        const index = onlySection ?? readingSectionRef.current?.index
        if (typeof index !== 'number' || index < 0 || index >= sections.length) {
          showToast(t('无法确定当前章节'))
          return
        }
        targets.push(index)
      }
      if (targets.length === 0) {
        showToast(t('没有可翻译的章节'))
        return
      }

      const resolved = await resolveEngineForJob()
      if (!resolved || translationJobRef.current) return

      const controller = new AbortController()
      translationJobRef.current = controller
      const job: TranslationJobState = {
        scope,
        status: 'running',
        sectionIndex: targets[0],
        sectionsDone: 0,
        sectionsTotal: targets.length,
        paragraphsDone: 0,
        paragraphsTotal: 0,
        failed: 0,
        cached: 0,
        error: null,
      }
      const publish = () => setTranslationJob({ ...job })
      publish()

      let translatedTotal = 0
      let cachedTotal = 0
      let failedTotal = 0
      let errorMessage: string | null = null
      let setupRequired = false

      for (const index of targets) {
        if (controller.signal.aborted) break
        job.sectionIndex = index
        job.paragraphsDone = 0
        job.paragraphsTotal = 0
        publish()

        let doc = docsRef.current.get(index) ?? null
        if (!doc) {
          try {
            doc = (await sections[index]?.createDocument?.()) ?? null
          } catch {
            doc = null
          }
        }
        if (controller.signal.aborted) break
        if (!doc) {
          failedTotal += 1
          job.sectionsDone += 1
          job.failed = failedTotal
          publish()
          continue
        }

        const paragraphs = translationParagraphs(doc)
        job.paragraphsTotal = paragraphs.length
        publish()
        if (paragraphs.length === 0) {
          job.sectionsDone += 1
          publish()
          continue
        }

        const paragraphByOrdinal = new Map(
          paragraphs.map((paragraph) => [paragraph.ordinal, paragraph]),
        )
        const failedBase = failedTotal
        const cachedBase = cachedTotal
        const summary = await translateParagraphs({
          bookId: book.id,
          sectionIndex: index,
          paragraphs: paragraphs.map((paragraph) => ({
            id: `${index}:${paragraph.ordinal}`,
            text: paragraph.text,
          })),
          engine: resolved.engine,
          glossary: resolved.settings.glossary,
          signal: controller.signal,
          onTranslation: (result) => {
            const liveDoc = docsRef.current.get(index)
            if (!liveDoc || controller.signal.aborted) return
            const ordinal = Number(result.id.slice(result.id.indexOf(':') + 1))
            const paragraph = paragraphByOrdinal.get(ordinal)
            if (!paragraph) return
            const entry: InlineTranslation = {
              key: hashText(result.id),
              blockText: paragraph.text,
              ordinal,
              text: result.text,
              lang: resolved.engine.targetLang,
              label: result.cached ? t('本机缓存') : engineLabel(resolved.engine),
            }
            if (injectTranslation(liveDoc, entry)) {
              rememberTranslation(index, result.id, entry)
            }
          },
          onProgress: (progress) => {
            job.paragraphsDone = progress.done
            job.paragraphsTotal = progress.total
            job.failed = failedBase + progress.failed
            job.cached = cachedBase + progress.cached
            publish()
          },
        })

        translatedTotal += summary.translated
        cachedTotal += summary.cached
        failedTotal = failedBase + summary.failed
        if (!errorMessage && summary.error) errorMessage = summary.error
        setupRequired = summary.setupRequired === true
        const stopped = summary.aborted || controller.signal.aborted
        if (!stopped) {
          job.paragraphsDone = summary.total
          job.paragraphsTotal = summary.total
        }
        job.failed = failedTotal
        job.cached = cachedTotal
        if (!stopped) job.sectionsDone += 1

        const completed = summary.translated + summary.cached
        const chapterStatus: ChapterTranslationStatus | null =
          summary.failed === 0 && summary.total > 0 && completed >= summary.total
            ? 'complete'
            : completed > 0
              ? 'partial'
              : null
        if (chapterStatus) {
          await setChapterTranslationStatus({
            bookId: book.id,
            sectionIndex: index,
            engine: resolved.engine,
            glossary: resolved.settings.glossary,
            status: chapterStatus,
          })
        }
        publish()
        if (summary.aborted || controller.signal.aborted || setupRequired) break
      }

      if (translationJobRef.current === controller) translationJobRef.current = null
      const aborted = controller.signal.aborted
      job.status = aborted ? 'cancelled' : failedTotal > 0 ? 'error' : 'done'
      job.error = aborted ? null : errorMessage
      job.failed = failedTotal
      job.cached = cachedTotal
      publish()

      const scopeLabel = scope === 'book' ? t('全文翻译') : t('本章翻译')
      if (aborted) {
        showToast(t('{scope}已取消，已译部分保留在缓存', { scope: scopeLabel }))
      } else if (setupRequired && errorMessage) {
        onChapterTranslationSetup('settings.ai', errorMessage)
      } else if (failedTotal > 0) {
        showToast(
          errorMessage
            ? t('{scope}完成，{count} 段失败：{detail}', {
                scope: scopeLabel,
                count: failedTotal,
                detail: errorMessage,
              })
            : t('{scope}完成，{count} 段失败', { scope: scopeLabel, count: failedTotal }),
        )
      } else {
        showToast(
          t('{scope}完成：新译 {translated} 段，复用缓存 {cached} 段', {
            scope: scopeLabel,
            translated: translatedTotal,
            cached: cachedTotal,
          }),
        )
      }
    },
    [
      book.id,
      format,
      onChapterTranslationSetup,
      rememberTranslation,
      resolveEngineForJob,
      showToast,
      t,
    ],
  )
  return {
    closeTranslation,
    runTranslationJob,
    openTranslation,
    toggleTranslationInline,
    cancelTranslationJob,
    checkChapterTranslation,
  }
}
