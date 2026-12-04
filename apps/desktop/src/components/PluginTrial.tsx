import { useMemo, useState } from 'react'
import type { CatalogEntry } from '@glossa/core'
import type { ManifestTool } from '@glossa/plugin-api'
import { useI18n } from '../lib/i18n'
import { buildTrialInput, runPluginTrial } from '../lib/plugin-trial'
import { userPluginCatalog } from '../lib/user-plugins'

/**
 * 用户插件的「试运行」入口：折叠在功能目录行内，展开后编辑一份
 * JSON 入参并走与助手相同的执行桥真实调用一次能力。
 * 内置能力、停用插件或清单里找不到工具时什么都不渲染。
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const messageOf = (error: unknown): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return String(error)
}

const manifestToolOf = (
  plugin: ReturnType<typeof userPluginCatalog>[number],
  toolId: string,
): ManifestTool | undefined => {
  const tools = plugin.manifest.contributes?.tools
  if (!Array.isArray(tools)) return undefined
  return tools.find((tool) => isRecord(tool) && tool.id === toolId) as ManifestTool | undefined
}

interface TrialOutput {
  ms: number
  text: string
}

export const PluginTrial = ({ entry }: { entry: CatalogEntry }) => {
  const { t } = useI18n()
  const plugin = useMemo(
    () =>
      entry.origin === 'user'
        ? userPluginCatalog().find((item) => item.id === entry.pluginId)
        : undefined,
    [entry.origin, entry.pluginId],
  )
  const tool = useMemo(
    () => (plugin ? manifestToolOf(plugin, entry.toolId) : undefined),
    [plugin, entry.toolId],
  )
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [output, setOutput] = useState<TrialOutput | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (!plugin || !plugin.active || !tool) return null

  const skeleton = (): string => JSON.stringify(buildTrialInput(tool.inputSchema), null, 2)

  const expand = () => {
    setDraft(skeleton())
    setOutput(null)
    setError(null)
    setOpen(true)
  }

  const collapse = () => {
    setOpen(false)
    setOutput(null)
    setError(null)
  }

  const clear = () => {
    setDraft(skeleton())
    setOutput(null)
    setError(null)
  }

  const execute = async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(draft)
    } catch (cause) {
      setOutput(null)
      setError(t('JSON 解析失败：{message}', { message: messageOf(cause) }))
      return
    }
    if (!isRecord(parsed)) {
      setOutput(null)
      setError(t('入参必须是 JSON 对象'))
      return
    }
    setBusy(true)
    setOutput(null)
    setError(null)
    try {
      const result = await runPluginTrial({
        pluginId: entry.pluginId,
        toolId: entry.toolId,
        input: parsed,
      })
      if (result.ok) {
        const text = JSON.stringify(result.data, null, 2) ?? String(result.data)
        setOutput({ ms: result.ms, text: text.slice(0, 4000) })
      } else {
        setError(result.error)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`plugin-trial-scope${open ? ' is-open' : ''}`}>
      {!open ? (
        <button type="button" className="dialog-button plugin-trial-trigger" onClick={expand}>
          {t('试运行')}
        </button>
      ) : (
        <div className="plugin-trial-panel">
          <p className="settings-capabilities-note">{t('试运行等同用户手动触发，不写学习资产')}</p>
          {(tool.sideEffects ?? 'none') !== 'none' && (
            <p className="plugin-trial-warning">{t('会修改数据')}</p>
          )}
          <label className="plugin-trial-field">
            <span>{t('入参（JSON）')}</span>
            <textarea
              className="plugin-trial-input"
              value={draft}
              disabled={busy}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <div className="plugin-trial-actions">
            <button
              type="button"
              className="dialog-button primary"
              disabled={busy}
              onClick={() => void execute()}
            >
              {busy ? t('执行中…') : t('执行')}
            </button>
            <button type="button" className="dialog-button" disabled={busy} onClick={clear}>
              {t('清空')}
            </button>
            <button type="button" className="dialog-button" disabled={busy} onClick={collapse}>
              {t('收起')}
            </button>
          </div>
          {output && (
            <div className="plugin-trial-result">
              <p className="plugin-trial-meta">{t('耗时 {ms} ms', { ms: output.ms })}</p>
              <pre className="plugin-trial-output">{output.text}</pre>
            </div>
          )}
          {error && (
            <div className="dialog-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
