import { FeatureHint } from './FeatureHint'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type PointerEvent as ReactPointerEvent,
  type SVGProps,
} from 'react'
import { ANNOTATION_COLORS, ANNOTATION_STYLES, type SelectionInfo } from '../lib/annotations'
import { useAndroidBack } from '../hooks/use-android-back'
import { ExternalLink } from 'lucide-react'
import type { AnnotationColor, AnnotationKind, AnnotationStyle } from '../lib/types'
import { useI18n } from '../lib/i18n'
import type { SelectionActionView } from '../lib/ui-slots'
import {
  AssistantIcon,
  BookmarkPlusIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  DictionaryIcon,
  ExplainIcon,
  HighlighterIcon,
  LanguagesIcon,
  NotesIcon,
  QuizIcon,
  QuoteIcon,
} from './icons'
import { MoreIcon } from './library-icons'
import './annotation-toolbar.css'

export interface AnnotationDraft {
  kind: AnnotationKind
  style: AnnotationStyle
  color: AnnotationColor
  note: string | null
}

export interface SelectionLearningFeedback {
  message: string
  pending?: boolean
  confirm?: () => void
}

interface Props {
  selection: SelectionInfo
  busy?: boolean
  onCreate(draft: AnnotationDraft): Promise<boolean>
  onCopy(text: string): void | Promise<void>
  /** 由 selection.toolbar 挂载点解析出的动作，按 order 排列。 */
  actions?: SelectionActionView[]
  learningFeedback?: SelectionLearningFeedback
  onDismissLearningFeedback?(): void
  /** 框选没有可复制的正文，也没有独立的摘录语义。 */
  copyable?: boolean
  excerptable?: boolean
  separateFromSystemSelection?: boolean
  onSearchWeb?(): void
  onAskExternal?(): void
  onLookupExternal?(): void
  onSavePassage?(): void
  onReadAloud?(): void
  onClose(): void
}

const EDGE = 8
const GAP = 10

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>

/** 内置划词动作改用图标；插件自定义动作仍回退为文字按钮。 */
const ACTION_ICONS: Record<string, IconComponent> = {
  'action.lookup': DictionaryIcon,
  'action.ask': AssistantIcon,
  'action.translate': LanguagesIcon,
  'action.summary': NotesIcon,
  'action.quiz': QuizIcon,
  'action.explain': ExplainIcon,
  'action.remember': BookmarkPlusIcon,
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max)

export const AnnotationToolbar = ({
  selection,
  busy = false,
  onCreate,
  onCopy,
  actions = [],
  learningFeedback,
  onDismissLearningFeedback,
  copyable = true,
  excerptable = true,
  separateFromSystemSelection = false,
  onSearchWeb,
  onAskExternal,
  onLookupExternal,
  onSavePassage,
  onReadAloud,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const [style, setStyle] = useState<AnnotationStyle>('highlight')
  const [color, setColor] = useState<AnnotationColor>('yellow')
  const [noteOpen, setNoteOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const compact = separateFromSystemSelection
  const primaryActions = compact
    ? ['action.translate', 'action.ask'].flatMap((id) =>
        actions.filter((action) => action.id === id),
      )
    : []
  const hasMore =
    compact || onSearchWeb || onAskExternal || onLookupExternal || onSavePassage || onReadAloud
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const firstColorRef = useRef<HTMLButtonElement | null>(null)
  const noteRef = useRef<HTMLTextAreaElement | null>(null)

  useAndroidBack('panel', () => {
    if (noteOpen && !busy) {
      setNoteOpen(false)
      return true
    }
    if (!moreOpen) return false
    setMoreOpen(false)
    return true
  })

  useLayoutEffect(() => {
    const element = toolbarRef.current
    if (!element) return
    const measured = element.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight

    let left = selection.rect.left + selection.rect.width / 2 - measured.width / 2
    const above = selection.rect.top - measured.height - GAP
    const below = selection.rect.bottom + GAP
    const bottomEdge = Math.max(EDGE, viewportHeight - measured.height - EDGE)
    // Android also shows a floating text menu at the selection. Keep our actions by a screen edge.
    const top =
      separateFromSystemSelection && !noteOpen
        ? below <= bottomEdge
          ? bottomEdge
          : EDGE
        : clamp(above >= EDGE ? above : below, EDGE, bottomEdge)

    left = clamp(left, EDGE, Math.max(EDGE, viewportWidth - measured.width - EDGE))

    setPosition((current) =>
      current && Math.abs(current.left - left) < 0.5 && Math.abs(current.top - top) < 0.5
        ? current
        : { left, top },
    )
  }, [
    selection,
    noteOpen,
    noteError,
    moreOpen,
    separateFromSystemSelection,
    learningFeedback,
    actions.length,
  ])

  useEffect(() => {
    firstColorRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (noteOpen) noteRef.current?.focus({ preventScroll: true })
  }, [noteOpen])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (!busy) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [busy, onClose])

  const keepSelection = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    if (target?.closest('textarea, input')) return
    // 阻止按钮抢焦点，避免 iframe 内的选区被清空
    event.preventDefault()
  }

  const createMark = () => {
    if (busy) return
    void onCreate({ kind: 'highlight', style, color, note: null })
  }

  const createExcerpt = () => {
    if (busy) return
    void onCreate({ kind: 'excerpt', style, color, note: null })
  }

  const copyQuote = () => {
    if (busy) return
    void onCopy(selection.quote)
  }

  const saveNote = async () => {
    if (busy) return
    setNoteError(false)
    const trimmed = note.trim()
    const saved = await onCreate({ kind: 'highlight', style, color, note: trimmed || null })
    if (!saved) {
      setNoteError(true)
      return
    }
    setNoteOpen(false)
    setNote('')
  }

  const toggleNote = () => {
    if (busy) return
    setNoteOpen((open) => !open)
  }

  const renderAction = (action: SelectionActionView, labelled = false) => {
    const Icon = ACTION_ICONS[action.id]
    const label = t(action.label)
    const title = t(action.title ?? action.label)
    const remember = action.id === 'action.remember'
    const hint =
      action.id === 'action.quiz'
        ? t('用选中原文出题，检查读懂了多少。')
        : action.id === 'action.explain'
          ? t('用自己的话讲选区对应的概念，找出遗漏。')
          : remember
            ? t('把选中原文对应的本书概念加入回顾。')
            : undefined
    if (Icon) {
      return (
        <FeatureHint
          as="button"
          message={hint}
          key={action.id}
          type="button"
          className={
            labelled ? 'annotation-action annotation-reading-action' : 'annotation-icon-button'
          }
          onClick={action.onRun}
          disabled={busy || action.disabled || (remember && learningFeedback?.pending)}
          aria-disabled={action.disabled || undefined}
          aria-label={label}
          title={hint ? undefined : title}
        >
          <Icon width={17} height={17} />
          {labelled && label}
        </FeatureHint>
      )
    }
    return (
      <button
        key={action.id}
        type="button"
        className="annotation-action"
        onClick={action.onRun}
        disabled={busy || action.disabled}
        aria-disabled={action.disabled || undefined}
        title={title}
      >
        {label}
      </button>
    )
  }

  const markAction = (
    <button
      type="button"
      className="annotation-apply"
      onClick={createMark}
      disabled={busy}
      title={t('用当前样式和颜色标记选中文字')}
    >
      <HighlighterIcon width={15} height={15} />
      {t('标记')}
    </button>
  )

  const markOptions = (
    <div className="annotation-row">
      <div className="annotation-styles" role="group" aria-label={t('标注样式')}>
        {ANNOTATION_STYLES.map((option) => (
          <button
            key={option.value}
            type="button"
            className="annotation-style"
            aria-pressed={style === option.value}
            onClick={() => setStyle(option.value)}
          >
            {t(option.label)}
          </button>
        ))}
      </div>

      <span className="annotation-separator" aria-hidden="true" />

      <div className="annotation-colors" role="group" aria-label={t('标注颜色')}>
        {ANNOTATION_COLORS.map((option, index) => (
          <button
            key={option.value}
            ref={index === 0 ? firstColorRef : undefined}
            type="button"
            className="annotation-color"
            aria-label={t(option.label)}
            title={t(option.label)}
            aria-pressed={color === option.value}
            onClick={() => setColor(option.value)}
          >
            <span className="annotation-color-dot" style={{ background: option.css }}>
              {color === option.value && <CheckIcon width={12} height={12} strokeWidth={2.6} />}
            </span>
          </button>
        ))}
      </div>
    </div>
  )

  const secondaryActions = (
    <div className="annotation-actions" role="group" aria-label={t('选中文字动作')}>
      <button
        type="button"
        className={
          compact ? 'annotation-action annotation-reading-action' : 'annotation-icon-button'
        }
        onClick={toggleNote}
        disabled={busy}
        aria-expanded={noteOpen}
        aria-label={t('批注')}
        title={t('为选中文字写批注')}
      >
        <NotesIcon width={17} height={17} />
        {compact && t('批注')}
      </button>
      {excerptable && (
        <FeatureHint
          as="button"
          message={t('保存选中的文字，方便你以后回看。')}
          type="button"
          className={
            compact ? 'annotation-action annotation-reading-action' : 'annotation-icon-button'
          }
          onClick={createExcerpt}
          disabled={busy}
          aria-label={t('摘录')}
        >
          <QuoteIcon width={17} height={17} />
          {compact && t('摘录')}
        </FeatureHint>
      )}
      {copyable && (
        <button
          type="button"
          className={
            compact ? 'annotation-action annotation-reading-action' : 'annotation-icon-button'
          }
          onClick={copyQuote}
          disabled={busy}
          aria-label={t('复制')}
          title={t('复制选中文字')}
        >
          <CopyIcon width={17} height={17} />
          {compact && t('复制')}
        </button>
      )}
      {actions
        .filter((action) => !primaryActions.includes(action))
        .map((action) => renderAction(action, compact))}
    </div>
  )

  return (
    <div
      ref={toolbarRef}
      className={compact ? 'annotation-toolbar annotation-toolbar-compact' : 'annotation-toolbar'}
      role="toolbar"
      aria-label={t('标注工具条')}
      style={{
        left: position?.left ?? selection.rect.left,
        top: position?.top ?? selection.rect.top,
        visibility: position ? 'visible' : 'hidden',
      }}
      onPointerDown={keepSelection}
    >
      {(!compact || moreOpen) && markOptions}

      {noteOpen && (
        <div className="annotation-note">
          <textarea
            ref={noteRef}
            className="annotation-note-input"
            aria-label={t('批注内容')}
            placeholder={t('写下批注…')}
            value={note}
            readOnly={busy}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault()
                void saveNote()
              }
            }}
          />
          {noteError && (
            <p className="annotation-note-error" role="alert">
              {t('保存标注失败')}
            </p>
          )}
          <div className="annotation-note-actions">
            <button
              type="button"
              className="annotation-action"
              disabled={busy}
              onClick={() => {
                setNoteOpen(false)
                setNote('')
                setNoteError(false)
              }}
            >
              {t('取消')}
            </button>
            <button
              type="button"
              className="annotation-action is-primary"
              onClick={() => void saveNote()}
              disabled={busy}
            >
              {t('保存')}
            </button>
          </div>
        </div>
      )}

      <div className="annotation-row annotation-row-actions">
        {compact ? (
          <div className="annotation-primary-actions">
            {markAction}
            {primaryActions.map((action) => renderAction(action, true))}
            {onAskExternal && (
              <button
                type="button"
                className="annotation-action annotation-reading-action"
                onClick={onAskExternal}
                disabled={busy}
              >
                <ExternalLink size={16} aria-hidden="true" />
                {t('问外部 AI')}
              </button>
            )}
          </div>
        ) : (
          <>
            {markAction}
            <span className="annotation-separator" aria-hidden="true" />
            {secondaryActions}
          </>
        )}

        {hasMore && (
          <button
            type="button"
            className={compact ? 'annotation-icon-button' : 'annotation-action'}
            aria-label={compact ? t('更多操作') : undefined}
            aria-expanded={moreOpen}
            disabled={busy}
            onClick={() => setMoreOpen((open) => !open)}
          >
            {compact ? <MoreIcon width={17} height={17} /> : t('更多操作')}
          </button>
        )}

        <button
          type="button"
          className="annotation-close"
          aria-label={t('关闭标注工具条')}
          title={t('关闭标注工具条')}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {learningFeedback && (
        <div className="annotation-learning-feedback">
          <p role="status" dir="auto">
            {learningFeedback.message}
          </p>
          {learningFeedback.confirm && (
            <div className="annotation-row">
              <button
                type="button"
                className="annotation-action"
                onClick={onDismissLearningFeedback}
              >
                {t('取消')}
              </button>
              <button
                type="button"
                className="annotation-action is-primary"
                disabled={busy}
                onClick={learningFeedback.confirm}
              >
                {t('确认记住')}
              </button>
            </div>
          )}
        </div>
      )}
      {moreOpen && hasMore && (
        <div className="annotation-row annotation-more-actions">
          {compact && secondaryActions}
          {onReadAloud && (
            <button
              type="button"
              className="annotation-action"
              onClick={onReadAloud}
              disabled={busy}
            >
              {t('朗读选区')}
            </button>
          )}
          {onSavePassage && (
            <button
              type="button"
              className="annotation-action"
              onClick={onSavePassage}
              disabled={busy}
            >
              {t('收藏词句')}
            </button>
          )}
          {onSearchWeb && (
            <button
              type="button"
              className="annotation-action"
              onClick={onSearchWeb}
              disabled={busy}
            >
              {t('网页搜索')}
            </button>
          )}
          {!compact && onAskExternal && (
            <button
              type="button"
              className="annotation-action"
              onClick={onAskExternal}
              disabled={busy}
            >
              {t('去其他 App 提问')}
            </button>
          )}
          {onLookupExternal && (
            <button
              type="button"
              className="annotation-action"
              onClick={onLookupExternal}
              disabled={busy}
            >
              {t('用其他词典打开')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
