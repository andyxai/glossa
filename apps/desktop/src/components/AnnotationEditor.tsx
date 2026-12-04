import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ANNOTATION_COLORS,
  ANNOTATION_STYLES,
  annotationColorCss,
  isPageNote,
} from '../lib/annotations'
import type { Annotation, AnnotationColor, AnnotationPatch, AnnotationStyle } from '../lib/types'
import { useI18n } from '../lib/i18n'
import { CloseIcon } from './icons'
import './annotation-editor.css'

interface Props {
  annotation: Annotation
  busy?: boolean
  onSave(patch: AnnotationPatch): Promise<boolean>
  onDelete(annotation: Annotation): void | Promise<void>
  onClose(): void
}

const AUTOSAVE_DELAY = 450

interface NoteDraft {
  style: AnnotationStyle
  color: AnnotationColor
  note: string
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export const AnnotationEditor = ({
  annotation,
  busy = false,
  onSave,
  onDelete,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const [draft, setDraft] = useState<NoteDraft>(() => ({
    style: annotation.style,
    color: annotation.color,
    note: annotation.note ?? '',
  }))
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const dialogRef = useRef<HTMLDivElement | null>(null)
  const noteRef = useRef<HTMLTextAreaElement | null>(null)
  const draftRef = useRef(draft)
  const savedRef = useRef({ ...draft, note: draft.note.trim() })
  const timerRef = useRef<number | null>(null)
  const queueRef = useRef(Promise.resolve(true))
  const saveRef = useRef(onSave)
  saveRef.current = onSave

  const cancelTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const enqueueSave = (current: NoteDraft) => {
    const next = { ...current, note: current.note.trim() }
    setSaveState('saving')
    const request = queueRef.current
      .then(async () => {
        // 到队首才比较已保存内容，覆盖「上一笔还在写，此时又改回原值」的情况。
        const saved = savedRef.current
        if (next.style === saved.style && next.color === saved.color && next.note === saved.note) {
          return true
        }
        if (!(await saveRef.current({ ...next, note: next.note || null }))) return false
        savedRef.current = next
        return true
      })
      .catch(() => false)
    queueRef.current = request
    void request.then((ok) => {
      if (queueRef.current === request && draftRef.current === current) {
        setSaveState(ok ? 'saved' : 'error')
      }
    })
    return request
  }

  const changeDraft = (patch: Partial<NoteDraft>) => {
    const next = { ...draftRef.current, ...patch }
    draftRef.current = next
    setDraft(next)
    setSaveState('idle')
    cancelTimer()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      void enqueueSave(next)
    }, AUTOSAVE_DELAY)
  }

  useEffect(() => {
    noteRef.current?.focus({ preventScroll: true })
    const length = noteRef.current?.value.length ?? 0
    noteRef.current?.setSelectionRange(length, length)
  }, [])

  useEffect(() => cancelTimer, [])

  const save = () => {
    if (busy) return
    cancelTimer()
    const current = draftRef.current
    const request = enqueueSave(current)
    void request.then((ok) => {
      if (ok && queueRef.current === request && draftRef.current === current) onClose()
    })
  }

  const requestClose = () => {
    if (saveState === 'error') onClose()
    else save()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      save()
      return
    }
    if (event.key !== 'Tab') return

    const dialog = dialogRef.current
    if (!dialog) return
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.offsetParent !== null,
    )
    if (focusables.length === 0) {
      event.preventDefault()
      dialog.focus()
      return
    }

    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    const outside = !(active instanceof Node) || !dialog.contains(active)

    if (event.shiftKey) {
      if (active === first || active === dialog || outside) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === dialog || outside) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="annotation-editor-layer" onKeyDown={handleKeyDown}>
      <button
        className="annotation-editor-backdrop"
        aria-label={t('关闭批注编辑')}
        onClick={requestClose}
      />
      <div
        className="annotation-editor"
        role="dialog"
        aria-modal="true"
        aria-label={t('编辑标注')}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="annotation-editor-head">
          <h2>
            {isPageNote(annotation)
              ? t('页笔记')
              : annotation.kind === 'excerpt'
                ? t('编辑摘录')
                : t('编辑标注')}
          </h2>
          <button
            type="button"
            className="annotation-editor-close"
            aria-label={t('关闭批注编辑')}
            title={t('关闭')}
            onClick={requestClose}
          >
            <CloseIcon />
          </button>
        </div>

        <blockquote className="annotation-editor-quote">{annotation.quote}</blockquote>

        {annotation.kind === 'highlight' && (
          <>
            <div className="annotation-editor-row" role="group" aria-label={t('标注样式')}>
              <span className="annotation-editor-label">{t('样式')}</span>
              {ANNOTATION_STYLES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="annotation-editor-chip"
                  aria-pressed={draft.style === option.value}
                  onClick={() => changeDraft({ style: option.value })}
                >
                  {t(option.label)}
                </button>
              ))}
            </div>

            <div className="annotation-editor-row" role="group" aria-label={t('标注颜色')}>
              <span className="annotation-editor-label">{t('颜色')}</span>
              {ANNOTATION_COLORS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="annotation-editor-color"
                  aria-label={t(option.label)}
                  title={t(option.label)}
                  aria-pressed={draft.color === option.value}
                  onClick={() => changeDraft({ color: option.value })}
                >
                  <span
                    className="annotation-editor-dot"
                    style={{ background: annotationColorCss(option.value) }}
                  />
                </button>
              ))}
            </div>
          </>
        )}

        <textarea
          ref={noteRef}
          className="annotation-editor-note"
          aria-label={t('批注内容')}
          placeholder={t('写下批注…')}
          value={draft.note}
          onChange={(event) => changeDraft({ note: event.target.value })}
        />

        <div className="annotation-editor-actions">
          <button
            type="button"
            className="annotation-editor-delete"
            disabled={busy}
            onClick={() => void onDelete(annotation)}
          >
            {t('删除')}
          </button>
          <span
            className={`annotation-editor-hint${saveState === 'error' ? ' is-error' : ''}`}
            aria-live="polite"
          >
            {saveState === 'error'
              ? t('批注保存失败')
              : saveState === 'saving'
                ? t('保存中…')
                : saveState === 'saved'
                  ? t('已自动保存')
                  : t('⌘/Ctrl + Enter 保存')}
          </span>
          <button type="button" className="annotation-editor-cancel" onClick={requestClose}>
            {t('取消')}
          </button>
          <button type="button" className="annotation-editor-save" disabled={busy} onClick={save}>
            {t('保存')}
          </button>
        </div>
      </div>
    </div>
  )
}
