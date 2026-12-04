import { useEffect, useState } from 'react'
import { isDesktop } from '../lib/api'
import {
  commitArtifactProposal,
  discardArtifactProposal,
  exportArtifact,
  listArtifactEvents,
  listArtifactProposals,
  listArtifacts,
  reviseArtifact,
  type Artifact,
  type ArtifactEvent,
  type ArtifactProposal,
} from '../lib/artifacts'
import { useI18n } from '../lib/i18n'

/**
 * 宿主侧的产物确认入口：插件只能提草稿，保存必须由用户在这里点击。
 * 已发布产物是宿主资产，展示走包内 fallback，不依赖插件仍启用。
 */

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

const previewOf = (text: string, limit = 320): string =>
  text.length > limit ? `${text.slice(0, limit)}…` : text

const REASON_LABELS: Record<string, string> = {
  chapter_replace: '章节替换',
  chunk_reindex: '切分重建',
  owner_replace: '来源替换',
}

const dateOf = (value: number): string =>
  new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

export const PluginArtifacts = () => {
  const { t } = useI18n()
  const [proposals, setProposals] = useState<ArtifactProposal[]>([])
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  const [history, setHistory] = useState<ArtifactEvent[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')

  const refresh = async () => {
    try {
      const [pending, saved] = await Promise.all([
        listArtifactProposals({ statuses: ['draft', 'commit_requested'] }),
        listArtifacts(50),
      ])
      setProposals(pending)
      setArtifacts(saved)
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  useEffect(() => {
    if (isDesktop()) void refresh()
  }, [])

  if (!isDesktop()) return null
  if (proposals.length === 0 && artifacts.length === 0) return null

  const commit = async (proposal: ArtifactProposal) => {
    setBusy(proposal.id)
    setError(null)
    try {
      await commitArtifactProposal(proposal)
      await refresh()
    } catch (cause) {
      setError(messageOf(cause))
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const discard = async (proposal: ArtifactProposal) => {
    setBusy(proposal.id)
    setError(null)
    try {
      await discardArtifactProposal(proposal.pluginId, proposal.id)
      await refresh()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const saveFile = async (artifact: Artifact) => {
    setBusy(artifact.id)
    setError(null)
    try {
      await exportArtifact(artifact)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const saveEdit = async (artifact: Artifact) => {
    setBusy(artifact.id)
    setError(null)
    try {
      await reviseArtifact(artifact, draft)
      setEditing(null)
      await refresh()
    } catch (cause) {
      setError(messageOf(cause))
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const toggleHistory = async (artifact: Artifact) => {
    if (historyFor === artifact.id) {
      setHistoryFor(null)
      return
    }
    setBusy(artifact.id)
    setError(null)
    try {
      setHistory(await listArtifactEvents({ artifactId: artifact.id, limit: 20 }))
      setHistoryFor(artifact.id)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const ownerText = (ownerKind: ArtifactProposal['ownerKind'], ownerId?: string | null) =>
    ownerId ? `${ownerKind} · ${ownerId}` : ownerKind

  return (
    <div className="settings-toggle-block plugin-artifacts">
      <div className="settings-toggle-head">
        <h4>{t('插件产物')}</h4>
        <span>
          {t('{pending} 份待确认 / 已保存 {saved} 份', {
            pending: proposals.length,
            saved: artifacts.length,
          })}
        </span>
      </div>
      <p className="settings-capabilities-note">
        {t(
          '插件生成的草稿只有经过你确认才会保存为产物；已保存内容由宿主保留，插件卸载后仍可阅读。',
        )}
      </p>
      {error && <p className="settings-capabilities-note plugin-artifacts-error">{error}</p>}
      {proposals.map((proposal) => (
        <div key={proposal.id} className="plugin-artifacts-card">
          <div className="plugin-artifacts-head">
            <strong>{proposal.title}</strong>
            <span className="settings-capability-source">
              {proposal.kind} · {proposal.pluginId}
            </span>
          </div>
          <small className="plugin-artifacts-meta">
            {ownerText(proposal.ownerKind, proposal.ownerId)}
            {' · '}
            {t('来源 {count} 条', { count: proposal.evidenceRefs.length })}
            {' · '}
            {proposal.status === 'commit_requested' ? t('插件请求保存') : t('插件草稿')}
          </small>
          <p className="plugin-artifacts-preview">{previewOf(proposal.fallback)}</p>
          <div className="plugin-artifacts-actions">
            <button
              type="button"
              className="plugin-artifacts-save"
              disabled={busy === proposal.id}
              onClick={() => void commit(proposal)}
            >
              {t('保存为产物')}
            </button>
            <button
              type="button"
              className="plugin-artifacts-discard"
              disabled={busy === proposal.id}
              onClick={() => void discard(proposal)}
            >
              {t('丢弃')}
            </button>
          </div>
        </div>
      ))}
      {artifacts.map((artifact) => {
        const open = expanded === artifact.id
        return (
          <div key={artifact.id} className="plugin-artifacts-card">
            <div className="plugin-artifacts-head">
              <strong>{artifact.title}</strong>
              <span className="settings-capability-source">
                {artifact.kind} · {artifact.pluginId}
              </span>
            </div>
            <small className="plugin-artifacts-meta">
              {ownerText(artifact.ownerKind, artifact.ownerId)}
              {' · '}
              {dateOf(artifact.createdAt)}
            </small>
            {artifact.freshness === 'stale' && (
              <small className="plugin-artifacts-meta plugin-artifacts-stale">
                {t('来源已更新，内容可能过期')}
              </small>
            )}
            {editing === artifact.id ? (
              <>
                <textarea
                  className="plugin-artifacts-editor"
                  aria-label={t('编辑产物内容')}
                  value={draft}
                  rows={6}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <div className="plugin-artifacts-actions">
                  <button
                    type="button"
                    className="plugin-artifacts-save"
                    disabled={busy === artifact.id}
                    onClick={() => void saveEdit(artifact)}
                  >
                    {t('保存修改')}
                  </button>
                  <button
                    type="button"
                    className="plugin-artifacts-discard"
                    disabled={busy === artifact.id}
                    onClick={() => setEditing(null)}
                  >
                    {t('取消')}
                  </button>
                </div>
              </>
            ) : (
              <>
                {open && <p className="plugin-artifacts-preview">{artifact.fallback}</p>}
                <div className="plugin-artifacts-actions">
                  <button
                    type="button"
                    className="plugin-artifacts-discard"
                    onClick={() => setExpanded(open ? null : artifact.id)}
                  >
                    {open ? t('收起') : t('阅读')}
                  </button>
                  <button
                    type="button"
                    className="plugin-artifacts-discard"
                    disabled={busy === artifact.id}
                    onClick={() => {
                      setEditing(artifact.id)
                      setDraft(artifact.fallback)
                      setError(null)
                    }}
                  >
                    {t('编辑')}
                  </button>
                  <button
                    type="button"
                    className="plugin-artifacts-discard"
                    disabled={busy === artifact.id}
                    onClick={() => void saveFile(artifact)}
                  >
                    {t('导出文件')}
                  </button>
                  <button
                    type="button"
                    className="plugin-artifacts-discard"
                    disabled={busy === artifact.id}
                    onClick={() => void toggleHistory(artifact)}
                  >
                    {historyFor === artifact.id ? t('收起记录') : t('变更记录')}
                  </button>
                </div>
              </>
            )}
            {historyFor === artifact.id && (
              <ul className="plugin-artifacts-history">
                {history.length === 0 && <li>{t('暂无记录')}</li>}
                {history.map((event) => (
                  <li key={event.seq}>
                    <span>
                      {event.event === 'committed'
                        ? t('保存')
                        : event.event === 'revised'
                          ? t('人工编辑')
                          : event.event === 'discarded'
                            ? t('草稿丢弃')
                            : t('因{reason}标记过期', {
                                reason:
                                  event.reason && REASON_LABELS[event.reason]
                                    ? t(REASON_LABELS[event.reason])
                                    : t('来源变更'),
                              })}
                    </span>
                    <small>{dateOf(event.at)}</small>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}
