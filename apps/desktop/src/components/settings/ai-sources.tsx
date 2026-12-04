import { useEffect, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { isDesktopShell } from '../../lib/api'
import { platformProfile } from '../../lib/platform-profile.ts'
import { useI18n } from '../../lib/i18n'
import {
  AI_CLIS,
  AI_SOURCE_TASKS,
  AI_SOURCES_CHANGED,
  CLI_NAMES,
  sourceAllowedOnPlatform,
  type AiAssistantSetting,
  type AiCli,
  type AiSettings,
} from '../../services/ai/settings.ts'
import { detectAiCli, sourceOptions, type CliInstallation } from '../../services/ai/sources.ts'
import { AiSourceSelect } from '../AiSourceSelect.tsx'

const TASK_LABELS = { qa: '助手问答', translate: '选段翻译', summary: '知识点总结' } as const

export function AiSourcesSettings({
  settings,
  save,
}: {
  settings: AiSettings
  save: (assistant: AiAssistantSetting) => Promise<void>
}) {
  const { t } = useI18n()
  const [cli, setCli] = useState<CliInstallation[]>([])
  const [scanning, setScanning] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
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

  const update = async (assistant: AiAssistantSetting) => {
    setSaving(true)
    try {
      await save(assistant)
    } finally {
      setSaving(false)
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
      await update({ ...settings.assistant, cliPaths: paths })
      await scan()
    } catch {
      setFailed(true)
    }
  }

  const options = sourceOptions(settings, cli)
  return (
    <>
      <div className="settings-ai-block">
        <h4>{t('任务默认来源')}</h4>
        <div className="ai-grid">
          {AI_SOURCE_TASKS.filter((task) => profile.aiTasks.includes(task)).map((task) => (
            <label key={task} className="ai-field">
              <span>{t(TASK_LABELS[task])}</span>
              <AiSourceSelect
                label={t(TASK_LABELS[task])}
                value={
                  sourceAllowedOnPlatform(settings.assistant.sources?.[task], settings)
                    ? settings.assistant.sources?.[task]
                    : undefined
                }
                options={options}
                disabled={saving}
                onChange={(source) => {
                  const sources = { ...settings.assistant.sources }
                  if (source) sources[task] = source
                  else delete sources[task]
                  void update({ ...settings.assistant, sources })
                }}
              />
            </label>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={settings.assistant.localOnly === true}
            disabled={saving}
            onChange={(event) =>
              void update({ ...settings.assistant, localOnly: event.currentTarget.checked })
            }
          />
          {t('禁用在线 AI 调用')}
        </label>
      </div>
      {desktop && (
        <div className="settings-ai-block">
          <h4>{t('本机 CLI')}</h4>
          <p className="settings-ai-note">
            {t('先在终端配置 CLI。在线调用前可以预览将要发送的内容。')}
          </p>
          <dl className="settings-ai-note">
            {AI_CLIS.map((name) => {
              const item = cli.find((candidate) => candidate.cli === name)
              const configuredPath = settings.assistant.cliPaths?.[name]
              return (
                <div className="ai-provider" key={name}>
                  <dt>
                    {CLI_NAMES[name]} · {item ? (item.version ?? t('版本待验证')) : t('未检测到')}
                  </dt>
                  {(item || configuredPath) && (
                    <dd>
                      <code className="ai-cli-path">{item?.path ?? configuredPath}</code>
                    </dd>
                  )}
                  <dd>
                    <button
                      type="button"
                      className="dialog-button"
                      disabled={saving || scanning}
                      onClick={() => void chooseExecutable(name)}
                    >
                      {t('选择可执行文件')}
                    </button>
                    {configuredPath && (
                      <button
                        type="button"
                        className="dialog-button"
                        disabled={saving || scanning}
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
          {cli.length === 0 && (
            <p role="status">{t(failed ? 'CLI 检测失败' : '未检测到受支持的 CLI')}</p>
          )}
          <button
            type="button"
            className="dialog-button"
            disabled={scanning}
            onClick={() => void scan()}
          >
            {t(scanning ? '正在检测' : '重新检测 CLI')}
          </button>
        </div>
      )}
    </>
  )
}
