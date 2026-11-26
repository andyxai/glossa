/**
 * 知识冲突面板：按 scope/owner 列出 open 冲突，逐条选择解决方式。
 * 解决方式取值与 Rust `knowledge_changes.rs` 的 RESOLUTION_KINDS 保持一致；
 * 列表与解决都直接走 IPC，错误展示在界面上，不静默吞掉。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import {
  listKnowledgeConflicts,
  resolveKnowledgeConflict,
  type ConflictRow,
  type KnowledgeScope,
} from '../../lib/knowledge-api'
import { PanelHeader } from '../ui'
import './knowledge-panels.css'

/** 与 Rust `RESOLUTION_KINDS` 一一对应。 */
export const CONFLICT_RESOLUTION_KINDS = [
  'prefer_source',
  'merge_entities',
  'mark_scope',
  'dismiss',
  'edit_card',
] as const

export type ConflictResolutionKind = (typeof CONFLICT_RESOLUTION_KINDS)[number]

export const CONFLICT_RESOLUTION_LABELS: Record<ConflictResolutionKind, string> = {
  prefer_source: '采用来源版本',
  merge_entities: '合并实体',
  mark_scope: '限定适用范围',
  dismiss: '忽略',
  edit_card: '手动改概念卡',
}

const SCOPE_LABELS: Record<KnowledgeScope, string> = {
  book: '当前书',
  domain: '当前领域',
  library: '全库',
}

const KIND_LABELS: Record<ConflictRow['kind'], string> = {
  definition_divergence: '定义分歧',
  relation_contradiction: '关系矛盾',
  attribution_mismatch: '归属不一致',
  alias_collision: '别名冲突',
  entity_identity: '实体同一性',
}

const SEVERITY_LABELS: Record<ConflictRow['severity'], string> = {
  low: '低',
  medium: '中',
  high: '高',
}

export interface ConflictsPanelProps {
  scope: KnowledgeScope
  ownerId?: string | null
  /** 解决成功后的回调；列表仍会自行刷新。 */
  onResolved?(conflict: ConflictRow): void
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '冲突操作失败'

interface SideView {
  text: string
  parsed: boolean
}

/** JSON 能解析就格式化，解析失败按原文展示。 */
const sideView = (raw: string): SideView => {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return { text: '（空）', parsed: false }
  try {
    const value: unknown = JSON.parse(trimmed)
    return { text: JSON.stringify(value, null, 2) ?? trimmed, parsed: true }
  } catch {
    return { text: raw, parsed: false }
  }
}

const formatDetectedAt = (millis: number): string => {
  const date = new Date(millis)
  return Number.isNaN(date.getTime()) ? String(millis) : date.toLocaleString()
}

export const ConflictsPanel = ({ scope, ownerId, onResolved }: ConflictsPanelProps) => {
  const { t } = useI18n()
  const [rows, setRows] = useState<ConflictRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [choices, setChoices] = useState<Record<string, ConflictResolutionKind | ''>>({})
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)
  const requestRef = useRef(0)

  const refresh = useCallback(async () => {
    const ticket = ++requestRef.current
    setLoading(true)
    try {
      const next = await listKnowledgeConflicts({
        scope,
        ownerId: ownerId ?? undefined,
        status: 'open',
      })
      if (ticket !== requestRef.current) return
      setRows(next)
      setError(null)
    } catch (cause) {
      if (ticket !== requestRef.current) return
      setError(messageOf(cause))
    } finally {
      if (ticket === requestRef.current) setLoading(false)
    }
  }, [scope, ownerId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const resolve = async (id: string) => {
    const kind = choices[id]
    if (!kind) return
    setPendingId(id)
    setRowError(null)
    try {
      const updated = await resolveKnowledgeConflict({
        id,
        resolutionJson: JSON.stringify({ kind }),
      })
      setRows((current) => current.filter((row) => row.id !== id))
      setChoices((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
      onResolved?.(updated)
      await refresh()
    } catch (cause) {
      setRowError({ id, message: messageOf(cause) })
    } finally {
      setPendingId(null)
    }
  }

  return (
    <section className="kpanel kconf" aria-label={t('知识冲突')} aria-busy={loading}>
      <PanelHeader
        title={
          <>
            <span className="kpanel-kicker">{t('知识冲突')}</span>
            {t('待处理冲突')}
          </>
        }
        actions={
          <FeatureHint
            as="button"
            message={t('重新读取还没处理的冲突。')}
            type="button"
            className="kpanel-secondary"
            onClick={() => void refresh()}
            disabled={loading}
          >
            {t('刷新')}
          </FeatureHint>
        }
      />
      <FeatureHintLine className="kpanel-note">
        {t('对照两条说法，选好处理方式后应用。')}
      </FeatureHintLine>

      <p className="kpanel-note">
        {t('范围：{scope} · {owner}', {
          scope: t(SCOPE_LABELS[scope]),
          owner: ownerId?.trim() || t('全部'),
        })}
      </p>

      {error && (
        <p className="kpanel-error" role="alert">
          {t('冲突读取失败：{message}', { message: error })}
        </p>
      )}

      {loading && rows.length === 0 ? (
        <p className="kpanel-muted">{t('正在读取冲突…')}</p>
      ) : rows.length === 0 ? (
        <p className="kpanel-empty">{t('当前没有待处理冲突')}</p>
      ) : (
        <ul className="kconf-list">
          {rows.map((row) => {
            const left = sideView(row.leftJson)
            const right = sideView(row.rightJson)
            const pending = pendingId === row.id
            const currentError = rowError?.id === row.id ? rowError.message : null
            return (
              <li key={row.id} className="kconf-item">
                <div className="kconf-item-head">
                  <div className="kconf-badges">
                    <span className="kconf-badge kconf-badge-kind">
                      {t(KIND_LABELS[row.kind] ?? row.kind)}
                    </span>
                    <span className={`kconf-badge kconf-badge-${row.severity}`}>
                      {t('严重度 {level}', {
                        level: t(SEVERITY_LABELS[row.severity] ?? row.severity),
                      })}
                    </span>
                  </div>
                  <p className="kpanel-muted">
                    {t('检出时间：{time}', { time: formatDetectedAt(row.detectedAt) })}
                  </p>
                </div>

                <p className="kconf-subject">{row.subjectKey}</p>

                <div className="kconf-sides">
                  <div className="kconf-side">
                    <p className="kconf-side-label">
                      {t('左侧')}
                      {!left.parsed && <span className="kconf-side-hint">{t('原文')}</span>}
                    </p>
                    <pre>{left.text}</pre>
                  </div>
                  <div className="kconf-side">
                    <p className="kconf-side-label">
                      {t('右侧')}
                      {!right.parsed && <span className="kconf-side-hint">{t('原文')}</span>}
                    </p>
                    <pre>{right.text}</pre>
                  </div>
                </div>

                <div className="kconf-resolve">
                  <label className="kpanel-field">
                    <span>{t('解决方式')}</span>
                    <FeatureHint
                      as="select"
                      message={t('选择如何记录这两条说法的处理结果。')}
                      value={choices[row.id] ?? ''}
                      disabled={pending}
                      onChange={(event) =>
                        setChoices((current) => ({
                          ...current,
                          [row.id]: event.target.value as ConflictResolutionKind | '',
                        }))
                      }
                    >
                      <option value="">{t('请选择')}</option>
                      {CONFLICT_RESOLUTION_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {t(CONFLICT_RESOLUTION_LABELS[kind])}
                        </option>
                      ))}
                    </FeatureHint>
                  </label>
                  <FeatureHint
                    as="button"
                    message={t('保存处理选择，并将该条从待处理列表移出。')}
                    type="button"
                    className="kpanel-primary"
                    disabled={!choices[row.id] || pending}
                    onClick={() => void resolve(row.id)}
                  >
                    {pending ? t('处理中…') : t('应用')}
                  </FeatureHint>
                </div>

                {currentError && (
                  <p className="kpanel-error" role="alert">
                    {t('解决失败：{message}', { message: currentError })}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
