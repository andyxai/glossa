import { useEffect, useState, type ReactNode } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { isDesktopShell } from '../../lib/api'
import { platformProfile } from '../../lib/platform-profile.ts'
import { useI18n } from '../../lib/i18n'
import {
  AI_CLIS,
  AI_SOURCE_TASKS,
  AI_SOURCES_CHANGED,
  CLI_NAMES,
  pickAiProvider,
  sourceAllowedOnPlatform,
  type AiAssistantSetting,
  type AiCli,
  type AiSettings,
  type AiSourceTask,
} from '../../services/ai/settings.ts'
import {
  detectAiCli,
  sourceDestination,
  sourceOptions,
  type CliInstallation,
} from '../../services/ai/sources.ts'
import { AiSourceSelect } from '../AiSourceSelect.tsx'
import { ChevronRightIcon } from '../icons'

const TASK_LABELS = { qa: '助手问答', translate: '选段翻译', summary: '知识点总结' } as const

export function AiSourcesSettings({
  settings,
  savedSettings,
  defaultProvider,
  disabled,
  showCli,
  onChange,
  saveCliPaths,
  children,
}: {
  settings: AiSettings
  savedSettings: AiSettings
  defaultProvider: ReactNode
  disabled: boolean
  showCli: boolean
  onChange: (assistant: AiAssistantSetting) => void
  saveCliPaths: (paths: NonNullable<AiAssistantSetting['cliPaths']>) => Promise<void>
  children: (cliSettings: ReactNode) => ReactNode
}) {
  const { t } = useI18n()
  const [cli, setCli] = useState<CliInstallation[] | null>(null)
  const [scanning, setScanning] = useState(false)
  const [failed, setFailed] = useState(false)
  const profile = platformProfile()
  const desktop = isDesktopShell() && profile.aiSources.includes('cli')

  useEffect(() => {
    if (!desktop) return
    let active = true
    void detectAiCli().then(
      (items) => {
        if (active) setCli(items)
      },
      () => {
        if (active) setFailed(true)
      },
    )
    return () => {
      active = false
    }
  }, [desktop])

  const scan = async () => {
    setScanning(true)
    setFailed(false)
    try {
      setCli(await detectAiCli(true))
      window.dispatchEvent(new Event(AI_SOURCES_CHANGED))
    } catch {
      setFailed(true)
    } finally {
      setScanning(false)
    }
  }

  const chooseExecutable = async (cli: AiCli, clear = false) => {
    try {
      const paths = { ...settings.assistant.cliPaths }
      if (clear) delete paths[cli]
      else {
        const path = await open({ multiple: false, directory: false })
        if (typeof path !== 'string') return
        paths[cli] = path
      }
      await saveCliPaths(paths)
      await scan()
    } catch {
      setFailed(true)
    }
  }

  const options = sourceOptions(settings, cli ?? [])
  const savedOptions = sourceOptions(savedSettings, cli ?? [])
  const savedDefault = pickAiProvider(savedSettings)
  const effectiveSource = (task: AiSourceTask) => {
    const selected = savedSettings.assistant.sources?.[task]
    if (selected && sourceAllowedOnPlatform(selected, savedSettings)) {
      const option = savedOptions.find((item) => item.id === selected)
      const name = option?.label ?? sourceDestination(selected)
      if (
        (option && !option.disabled) ||
        (cli === null && !failed && selected.startsWith('cli:'))
      ) {
        return name
      }
      return `${name} · ${t('所选来源不可用')}`
    }
    if (!savedDefault) return t('尚未配置 AI 服务')
    const override = task === 'qa' ? savedSettings.assistant.model : undefined
    return `${savedDefault.id} · ${override ?? savedDefault.provider.model}`
  }
  return (
    <>
      <section className="settings-ai-block ai-task-settings">
        <header className="ai-section-heading">
          <h3 className="ai-section-title">{t('任务默认来源')}</h3>
          <p className="settings-ai-note">
            {t('选择「沿用默认 AI 服务」时，任务会跟随下方的默认服务商。')}
          </p>
        </header>
        <div className="ai-task-list">
          {AI_SOURCE_TASKS.filter((task) => profile.aiTasks.includes(task)).map((task) => (
            <label key={task} className="ai-field ai-task-row">
              <span className="ai-task-info">
                <strong>{t(TASK_LABELS[task])}</strong>
                <small className="ai-source-effective">
                  {t('当前使用：{source}', { source: effectiveSource(task) })}
                </small>
              </span>
              <AiSourceSelect
                label={t(TASK_LABELS[task])}
                value={
                  sourceAllowedOnPlatform(settings.assistant.sources?.[task], settings)
                    ? settings.assistant.sources?.[task]
                    : undefined
                }
                options={options}
                disabled={disabled}
                onChange={(source) => {
                  const sources = { ...settings.assistant.sources }
                  if (source) sources[task] = source
                  else delete sources[task]
                  onChange({ ...settings.assistant, sources })
                }}
              />
            </label>
          ))}
        </div>
        <div className="ai-source-default">
          {defaultProvider}
          <label className="ai-toggle">
            <input
              type="checkbox"
              checked={settings.assistant.localOnly === true}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...settings.assistant, localOnly: event.currentTarget.checked })
              }
            />
            {t('禁用在线 AI 调用')}
          </label>
        </div>
      </section>
      {children(
        desktop && showCli && (
          <details className="ai-cli-settings ai-disclosure">
            <summary>
              <ChevronRightIcon width={16} height={16} aria-hidden="true" />
              {t('本机 CLI')}
            </summary>
            <div className="ai-disclosure-body">
              <p className="settings-ai-note">
                {t('先在终端配置 CLI。在线调用前可以预览将要发送的内容。')}
              </p>
              <dl className="ai-cli-list">
                {AI_CLIS.map((name) => {
                  const item = cli?.find((candidate) => candidate.cli === name)
                  const configuredPath = settings.assistant.cliPaths?.[name]
                  return (
                    <div className="ai-cli-item" key={name}>
                      <dt className="ai-cli-name">
                        <strong>{CLI_NAMES[name]}</strong>
                        <span>{item ? (item.version ?? t('版本待验证')) : t('未检测到')}</span>
                      </dt>
                      {(item || configuredPath) && (
                        <dd>
                          <code className="ai-cli-path">{item?.path ?? configuredPath}</code>
                        </dd>
                      )}
                      <dd className="ai-actions ai-actions-start">
                        <button
                          type="button"
                          className="dialog-button"
                          disabled={disabled || scanning}
                          onClick={() => void chooseExecutable(name)}
                        >
                          {t('选择可执行文件')}
                        </button>
                        {configuredPath && (
                          <button
                            type="button"
                            className="dialog-button"
                            disabled={disabled || scanning}
                            onClick={() => void chooseExecutable(name, true)}
                          >
                            {t('恢复自动检测')}
                          </button>
                        )}
                      </dd>
                    </div>
                  )
                })}
              </dl>
              {failed && (
                <p className="settings-ai-note" role="status">
                  {t('CLI 检测失败')}
                </p>
              )}
              <div className="ai-actions">
                <button
                  type="button"
                  className="dialog-button"
                  disabled={disabled || scanning}
                  onClick={() => void scan()}
                >
                  {t(scanning ? '正在检测' : '重新检测 CLI')}
                </button>
              </div>
            </div>
          </details>
        ),
      )}
    </>
  )
}
