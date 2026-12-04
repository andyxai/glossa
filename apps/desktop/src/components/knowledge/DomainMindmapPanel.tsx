/**
 * 领域思维导图面板：选择领域 → 预览 markmap 兼容 Markdown → 复制 / 下载。
 * 投影规则在 packages/knowledge/src/domain-mindmap.ts（纯函数、确定性）。
 * 这里只做选择与导出，不引入新的渲染依赖。
 */
import { FeatureHint, FeatureHintLine } from '../FeatureHint'
import { useEffect, useMemo, useState } from 'react'
import { useI18n } from '../../lib/i18n'
// 二期包统一经组合根转出，组件不直接依赖 @glossa/knowledge。
import { buildDomainMindmap, type DomainMindmapTopicInput } from '../../services/knowledge/graph.ts'
import { PanelHeader } from '../ui'
import './knowledge-panels.css'

export interface DomainMindmapDomainInput {
  id: string
  title: string
  topics: readonly DomainMindmapTopicInput[]
  /** 实体 id → 名称；缺失时退回 id。 */
  entityNames?: Readonly<Record<string, string>>
  /** 书 id → 书名；缺失时退回 id。 */
  bookTitles?: Readonly<Record<string, string>>
}

export interface DomainMindmapPanelProps {
  /** 可选领域列表；每个领域带上已加载的 topics。 */
  domains: readonly DomainMindmapDomainInput[]
  initialDomainId?: string
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : '操作失败'

const safeFileName = (title: string): string => {
  const base = title
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .trim()
  return `${base || 'domain'}.mindmap.md`
}

const downloadMarkdown = (fileName: string, text: string): void => {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const DomainMindmapPanel = ({ domains, initialDomainId }: DomainMindmapPanelProps) => {
  const { t } = useI18n()
  const [selectedId, setSelectedId] = useState<string>(
    () => domains.find((domain) => domain.id === initialDomainId)?.id ?? domains[0]?.id ?? '',
  )
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle')
  const [error, setError] = useState<string | null>(null)

  // 领域列表变化后保持选择有效。
  useEffect(() => {
    if (domains.some((domain) => domain.id === selectedId)) return
    setSelectedId(
      domains.find((domain) => domain.id === initialDomainId)?.id ?? domains[0]?.id ?? '',
    )
  }, [domains, initialDomainId, selectedId])

  const selected = domains.find((domain) => domain.id === selectedId) ?? null

  // 换领域后清掉上一次的复制反馈与错误。
  useEffect(() => {
    setCopyState('idle')
    setError(null)
  }, [selectedId])

  const markdown = useMemo(() => {
    if (!selected) return ''
    return buildDomainMindmap({
      domainTitle: selected.title,
      topics: selected.topics,
      entityOf: (entityId) => selected.entityNames?.[entityId] ?? entityId,
      bookOf: (bookId) => selected.bookTitles?.[bookId] ?? bookId,
    })
  }, [selected])

  const copy = async () => {
    setError(null)
    setCopyState('idle')
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error(t('当前环境不支持剪贴板复制'))
      }
      await navigator.clipboard.writeText(markdown)
      setCopyState('copied')
    } catch (cause) {
      setError(t('复制失败：{message}', { message: messageOf(cause) }))
    }
  }

  const download = () => {
    if (!selected) return
    setError(null)
    try {
      downloadMarkdown(safeFileName(selected.title), markdown)
    } catch (cause) {
      setError(t('下载失败：{message}', { message: messageOf(cause) }))
    }
  }

  return (
    <section className="kpanel kmindmap" aria-label={t('领域思维导图')}>
      <PanelHeader
        title={
          <>
            <span className="kpanel-kicker">{t('领域思维导图')}</span>
            {t('按主题、实体与来源书展开')}
          </>
        }
      />
      <FeatureHintLine className="kpanel-note">
        {t('将领域的主题、概念和来源书整理成可复制的导图。')}
      </FeatureHintLine>

      {domains.length === 0 ? (
        <p className="kpanel-empty">{t('还没有可生成导图的领域')}</p>
      ) : (
        <>
          <div className="kmindmap-controls">
            <label className="kpanel-field is-grow">
              <span>{t('领域')}</span>
              <FeatureHint
                as="select"
                message={t('选择要展开主题与概念的领域。')}
                value={selectedId}
                onChange={(event) => setSelectedId(event.target.value)}
              >
                {domains.map((domain) => (
                  <option key={domain.id} value={domain.id}>
                    {domain.title}
                  </option>
                ))}
              </FeatureHint>
            </label>
            <div className="kmindmap-actions">
              <FeatureHint
                as="button"
                message={t('复制导图文本，方便粘贴到支持的工具。')}
                type="button"
                className="kpanel-secondary"
                disabled={!markdown}
                onClick={() => void copy()}
              >
                {copyState === 'copied' ? t('已复制') : t('复制 Markdown')}
              </FeatureHint>
              <FeatureHint
                as="button"
                message={t('将导图保存为 Markdown 文件。')}
                type="button"
                className="kpanel-primary"
                disabled={!markdown}
                onClick={download}
              >
                {t('下载 .md')}
              </FeatureHint>
            </div>
          </div>

          {selected && (
            <p className="kpanel-note">
              {t('{topics} 个主题 · 每个主题最多 8 个实体 · 每个实体最多 3 本书', {
                topics: selected.topics.length,
              })}
            </p>
          )}

          {error && (
            <p className="kpanel-error" role="alert">
              {error}
            </p>
          )}

          <pre className="kmindmap-preview" aria-label={t('导图 Markdown 预览')}>
            {markdown}
          </pre>

          <p className="kpanel-muted">
            {t(
              '导图是只读投影：主题按权重排序，实体按名称、来源书按书名截断，同一输入始终生成同一份 Markdown。',
            )}
          </p>
        </>
      )}
    </section>
  )
}
