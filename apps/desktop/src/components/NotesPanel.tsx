import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  ANNOTATION_COLORS,
  ANNOTATION_STYLES,
  annotationColorCss,
  isPageNote,
} from '../lib/annotations'
import { listExportTargets } from '../lib/export'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'
import type { Annotation, AnnotationColor, AnnotationPatch, AnnotationStyle } from '../lib/types'
import { useI18n } from '../lib/i18n'
import { CloseIcon, ExportIcon, ImportIcon } from './icons'
import { PanelHeader } from './ui'
import './notes.css'

interface Props {
  annotations: Annotation[]
  loadState: 'loading' | 'ready' | 'error'
  onRetry(): void | Promise<void>
  disabledReason?: string | null
  onGoTo(annotation: Annotation): void | Promise<void>
  onChange(id: string, patch: AnnotationPatch): void | Promise<void>
  onDelete(annotation: Annotation): void
  onExport(targetId: string): void | Promise<void>
  onImport(): void | Promise<void>
  onImportExternal(): void | Promise<void>
  transferBusy?: boolean
  onClose(): void
}

type ColorFilter = 'all' | AnnotationColor
type StyleFilter = 'all' | AnnotationStyle
type NoteFilter = 'all' | 'with' | 'without'

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const STYLE_LABELS: Record<AnnotationStyle, string> = ANNOTATION_STYLES.reduce(
  (labels, option) => {
    labels[option.value] = option.label
    return labels
  },
  {} as Record<AnnotationStyle, string>,
)

const COLOR_LABELS: Record<AnnotationColor, string> = ANNOTATION_COLORS.reduce(
  (labels, option) => {
    labels[option.value] = option.label
    return labels
  },
  {} as Record<AnnotationColor, string>,
)

const NOTE_OPTIONS: { value: NoteFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'with', label: '有批注' },
  { value: 'without', label: '无批注' },
]

const chapterLabel = (annotation: Annotation): string => annotation.chapter?.trim() || '未分章'

const noteText = (annotation: Annotation): string => annotation.note?.trim() || ''

const tagLabel = (annotation: Annotation): string =>
  isPageNote(annotation)
    ? '页笔记'
    : annotation.kind === 'excerpt'
      ? '摘录'
      : STYLE_LABELS[annotation.style]

interface Group {
  label: string
  minFraction: number
  items: Annotation[]
}

export const NotesPanel = ({
  annotations,
  loadState,
  onRetry,
  disabledReason,
  onGoTo,
  onChange,
  onDelete,
  onExport,
  onImport,
  onImportExternal,
  transferBusy = false,
  onClose,
}: Props) => {
  const { t } = useI18n()
  const [colorFilter, setColorFilter] = useState<ColorFilter>('all')
  const [styleFilter, setStyleFilter] = useState<StyleFilter>('all')
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('all')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [exportTargets, setExportTargets] = useState(() => listExportTargets())
  const actionsBusy = transferBusy || loadState === 'loading'

  useEffect(() => {
    const update = () => setExportTargets(listExportTargets())
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, update)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, update)
  }, [])

  const panelRef = useRef<HTMLElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const editingIdRef = useRef<string | null>(null)
  const draftRef = useRef('')
  const baselineRef = useRef<string | null>(null)
  const timerRef = useRef<number | null>(null)
  const annotationsRef = useRef(annotations)
  const onChangeRef = useRef(onChange)

  annotationsRef.current = annotations
  onChangeRef.current = onChange

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
  }, [])

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const id = editingIdRef.current
    if (!id) return
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (!annotation) return

    const trimmed = draftRef.current.trim()
    const note = trimmed ? trimmed : null
    const baseline = (baselineRef.current ?? '').trim()
    if (note === (baseline ? baseline : null)) return

    baselineRef.current = note ?? ''
    void onChangeRef.current(id, {
      style: annotation.style,
      color: annotation.color,
      note,
    })
  }, [])

  const scheduleFlush = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      flush()
    }, 600)
  }, [flush])

  useEffect(() => {
    return () => {
      flush()
    }
  }, [flush])

  const handleClose = () => {
    flush()
    onClose()
  }

  const beginEdit = (annotation: Annotation) => {
    flush()
    editingIdRef.current = annotation.id
    draftRef.current = annotation.note ?? ''
    baselineRef.current = annotation.note ?? ''
    setEditingId(annotation.id)
    setDraft(annotation.note ?? '')
  }

  const finishEdit = () => {
    flush()
    editingIdRef.current = null
    baselineRef.current = null
    draftRef.current = ''
    setEditingId(null)
    setDraft('')
  }

  const groups = useMemo(() => {
    const filtered = annotations.filter((annotation) => {
      if (colorFilter !== 'all' && annotation.color !== colorFilter) return false
      if (
        styleFilter !== 'all' &&
        (annotation.kind !== 'highlight' || annotation.style !== styleFilter)
      ) {
        return false
      }
      if (noteFilter === 'with' && !noteText(annotation)) return false
      if (noteFilter === 'without' && noteText(annotation)) return false
      return true
    })

    const map = new Map<string, Group>()
    for (const annotation of filtered) {
      const label = chapterLabel(annotation)
      let group = map.get(label)
      if (!group) {
        group = { label, minFraction: annotation.fraction, items: [] }
        map.set(label, group)
      }
      group.items.push(annotation)
      group.minFraction = Math.min(group.minFraction, annotation.fraction)
    }

    const result = Array.from(map.values())
    for (const group of result) {
      group.items.sort(
        (left, right) => left.section - right.section || left.fraction - right.fraction,
      )
    }
    result.sort(
      (left, right) =>
        left.minFraction - right.minFraction || left.label.localeCompare(right.label, 'zh'),
    )
    return result
  }, [annotations, colorFilter, styleFilter, noteFilter])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      handleClose()
      return
    }
    if (event.key !== 'Tab') return

    const panel = panelRef.current
    if (!panel) return
    const focusables = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (element) => element.offsetParent !== null,
    )
    if (focusables.length === 0) {
      event.preventDefault()
      panel.focus()
      return
    }

    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = document.activeElement
    const outside = !(active instanceof Node) || !panel.contains(active)

    if (event.shiftKey) {
      if (active === first || active === panel || outside) {
        event.preventDefault()
        last.focus()
      }
    } else if (active === last || active === panel || outside) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div className="notes-layer" onKeyDown={handleKeyDown}>
      <button className="notes-backdrop" aria-label={t('关闭笔记')} onClick={handleClose} />
      <aside
        id="notes-panel"
        className="notes-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t('笔记')}
        tabIndex={-1}
        ref={panelRef}
      >
        <PanelHeader
          title={t('笔记')}
          actions={
            <button
              ref={closeRef}
              type="button"
              className="ui-icon-button"
              onClick={handleClose}
              aria-label={t('关闭笔记')}
              title={t('关闭笔记')}
            >
              <CloseIcon />
            </button>
          }
        />

        {disabledReason && (
          <p className="notes-banner" role="note">
            {disabledReason}
          </p>
        )}

        <div className="notes-transfer">
          <div
            className="notes-transfer-actions"
            role="group"
            aria-label={t('标注导出与导入')}
            aria-busy={actionsBusy || undefined}
          >
            {exportTargets.map((target) => (
              <button
                key={target.id}
                type="button"
                className="notes-transfer-btn"
                title={t('导出当前书籍标注为 {target} 文件', {
                  target: t(target.label),
                })}
                disabled={actionsBusy}
                onClick={() => void onExport(target.id)}
              >
                <ExportIcon width={16} height={16} />
                <span>{t('导出 {target}', { target: t(target.label) })}</span>
              </button>
            ))}
            <button
              type="button"
              className="notes-transfer-btn"
              title={t('从 JSON 备份文件导入标注')}
              disabled={actionsBusy}
              onClick={() => void onImport()}
            >
              <ImportIcon width={16} height={16} />
              <span>{t('导入 JSON')}</span>
            </button>
            <button
              type="button"
              className="notes-transfer-btn"
              title={t('从 Readwise、foliate 或微信读书导入标注')}
              disabled={actionsBusy}
              onClick={() => void onImportExternal()}
            >
              <ImportIcon width={16} height={16} />
              <span>{t('导入外部')}</span>
            </button>
          </div>
          <p className="notes-transfer-hint">
            {t('JSON 可回导；外部标注按原文重新定位；Readwise 不含类型与颜色')}
          </p>
        </div>

        <div className="notes-filters">
          <div className="notes-filter-row" role="group" aria-label={t('按颜色筛选')}>
            <span className="notes-filter-label">{t('颜色')}</span>
            <button
              type="button"
              className="notes-chip"
              aria-pressed={colorFilter === 'all'}
              onClick={() => setColorFilter('all')}
            >
              {t('全部')}
            </button>
            {ANNOTATION_COLORS.map((option) => (
              <button
                key={option.value}
                type="button"
                className="notes-chip notes-chip-color"
                aria-pressed={colorFilter === option.value}
                aria-label={t(option.label)}
                onClick={() => setColorFilter(option.value)}
              >
                <span
                  className="notes-chip-dot"
                  style={{ background: option.css }}
                  aria-hidden="true"
                />
                {t(COLOR_LABELS[option.value])}
              </button>
            ))}
          </div>

          <div className="notes-filter-row" role="group" aria-label={t('按样式筛选')}>
            <span className="notes-filter-label">{t('样式')}</span>
            <button
              type="button"
              className="notes-chip"
              aria-pressed={styleFilter === 'all'}
              onClick={() => setStyleFilter('all')}
            >
              {t('全部')}
            </button>
            {ANNOTATION_STYLES.map((option) => (
              <button
                key={option.value}
                type="button"
                className="notes-chip"
                aria-pressed={styleFilter === option.value}
                onClick={() => setStyleFilter(option.value)}
              >
                {t(option.label)}
              </button>
            ))}
          </div>

          <div className="notes-filter-row" role="group" aria-label={t('按批注筛选')}>
            <span className="notes-filter-label">{t('批注')}</span>
            {NOTE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className="notes-chip"
                aria-pressed={noteFilter === option.value}
                onClick={() => setNoteFilter(option.value)}
              >
                {t(option.label)}
              </button>
            ))}
          </div>
        </div>

        <div className="notes-scroll">
          {loadState === 'loading' && (
            <p className="notes-empty" role="status">
              {t('加载中…')}
            </p>
          )}
          {loadState === 'error' && (
            <div className="notes-empty notes-load-error">
              <span role="alert">{t('读取标注失败')}</span>
              <button
                type="button"
                className="notes-transfer-btn"
                disabled={transferBusy}
                onClick={() => void onRetry()}
              >
                {t('重试')}
              </button>
            </div>
          )}
          {groups.length === 0 ? (
            loadState === 'ready' && (
              <p className="notes-empty">
                {annotations.length > 0
                  ? t('没有符合筛选条件的标注。')
                  : t('还没有笔记。选中正文后可划线、写批注或摘录。')}
              </p>
            )
          ) : (
            <div className="notes-groups">
              {groups.map((group) => (
                <section className="notes-group" key={group.label}>
                  <h3 className="notes-group-head">
                    <span className="notes-group-title">
                      {group.label === '未分章' ? t('未分章') : group.label}
                    </span>
                    <span className="notes-group-count">
                      {t('{count} 条', { count: group.items.length })}
                    </span>
                  </h3>
                  <ul className="notes-list">
                    {group.items.map((annotation) => {
                      const editing = editingId === annotation.id
                      const preview = noteText(annotation)
                      return (
                        <li
                          className={`notes-item${editing ? ' is-editing' : ''}`}
                          key={annotation.id}
                        >
                          <span
                            className="notes-color"
                            style={{ background: annotationColorCss(annotation.color) }}
                            aria-hidden="true"
                          />
                          <div
                            className="notes-item-body"
                            onClick={(event) => {
                              const target = event.target as HTMLElement | null
                              if (
                                target?.closest(
                                  'button, textarea, .notes-editor, .notes-item-actions',
                                )
                              ) {
                                return
                              }
                              void onGoTo(annotation)
                            }}
                          >
                            <button
                              type="button"
                              className="notes-quote"
                              title={t('跳转到原文')}
                              onClick={() => void onGoTo(annotation)}
                            >
                              {annotation.quote}
                            </button>

                            {preview && !editing && (
                              <button
                                type="button"
                                className="notes-note-preview"
                                title={t('跳转到原文')}
                                onClick={() => void onGoTo(annotation)}
                              >
                                {preview}
                              </button>
                            )}

                            {editing && (
                              <div className="notes-editor">
                                <textarea
                                  className="notes-textarea"
                                  aria-label={t('批注内容')}
                                  placeholder={t('写下批注…')}
                                  value={draft}
                                  autoFocus
                                  onChange={(event) => {
                                    const value = event.target.value
                                    draftRef.current = value
                                    setDraft(value)
                                    scheduleFlush()
                                  }}
                                  onBlur={flush}
                                />
                                <div className="notes-editor-actions">
                                  <span className="notes-editor-hint">{t('失焦自动保存')}</span>
                                  <button
                                    type="button"
                                    className="notes-editor-done"
                                    onClick={finishEdit}
                                  >
                                    {t('完成')}
                                  </button>
                                </div>
                              </div>
                            )}

                            <div className="notes-item-meta">
                              <span
                                className={`notes-tag${
                                  annotation.kind === 'excerpt'
                                    ? ' is-excerpt'
                                    : ` is-${annotation.style}`
                                }`}
                              >
                                {t(tagLabel(annotation))}
                              </span>
                              <span className="notes-item-color">
                                {t(COLOR_LABELS[annotation.color])}
                              </span>
                              <span className="notes-item-actions">
                                {!editing && (
                                  <button
                                    type="button"
                                    className="notes-item-action"
                                    onClick={() => beginEdit(annotation)}
                                  >
                                    {t('编辑')}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="notes-item-action is-danger"
                                  onClick={() => onDelete(annotation)}
                                >
                                  {t('删除')}
                                </button>
                              </span>
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
