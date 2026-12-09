import { useI18n } from '../../lib/i18n'
import { useState, useRef, useEffect } from 'react'
import {
  type SystemResources,
  type OllamaStatus,
  type LocalAiSettings,
  type OllamaSetupStage,
  type PullProgress,
  loadSystemResources,
  detectOllama,
  prepareOllamaRuntime,
  loadLocalAiSettings,
  runOllamaSetup,
  saveLocalAiSettings,
} from '../../services/ai/ollama'
import { pickLocalModel, formatModelSize } from '../../lib/ollama-models'
import { isDesktop } from '../../lib/api'
import { messageOf } from './contracts.tsx'
import { FormSelect } from '../ui/FormSelect'

interface LocalModelOption {
  id: string
  label: string
  sizeBytes: number
  installed: boolean
}

export const LocalModelCard = ({
  onChanged,
  onStatusChange,
}: {
  onChanged: () => Promise<void>
  onStatusChange(status: OllamaStatus): void
}) => {
  const { t } = useI18n()
  const [resources, setResources] = useState<SystemResources | null>(null)
  const [status, setStatus] = useState<OllamaStatus | null>(null)
  const [local, setLocal] = useState<LocalAiSettings>({ autoStart: true })
  const [selected, setSelected] = useState('')
  const [stage, setStage] = useState<OllamaSetupStage | null>(null)
  const [progress, setProgress] = useState<PullProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const cancelRef = useRef<AbortController | null>(null)
  const busy = stage !== null

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [nextResources, nextStatus, settings] = await Promise.all([
          loadSystemResources(),
          detectOllama(),
          loadLocalAiSettings(),
        ])
        if (cancelled) return
        setResources(nextResources)
        setStatus(nextStatus)
        setLocal(settings)
        const installed = nextStatus.models.some((model) => model.name === settings.model)
        const largestInstalled = [...nextStatus.models]
          .filter(
            (model) => model.capabilities.length === 0 || model.capabilities.includes('completion'),
          )
          .sort((a, b) => b.size - a.size)[0]
        const preferred = installed
          ? settings.model
          : nextResources
            ? pickLocalModel(
                {
                  totalMemoryBytes: nextResources.totalMemoryBytes,
                  freeDiskBytes: nextResources.freeDiskBytes,
                },
                nextStatus.models,
              )?.id
            : largestInstalled?.name
        if (preferred) setSelected(preferred)
      } catch (cause) {
        if (!cancelled) setError(messageOf(cause))
      }
    })()
    return () => {
      cancelled = true
      cancelRef.current?.abort()
    }
  }, [])

  if (!isDesktop()) return null

  const installedModels = (status?.models ?? [])
    .filter((model) => model.capabilities.length === 0 || model.capabilities.includes('completion'))
    .sort((a, b) => b.size - a.size)
  const recommended = resources
    ? pickLocalModel(
        {
          totalMemoryBytes: resources.totalMemoryBytes,
          freeDiskBytes: resources.freeDiskBytes,
        },
        status?.models ?? [],
      )
    : null
  const options: LocalModelOption[] = installedModels.map((model) => ({
    id: model.name,
    label: model.name,
    sizeBytes: model.size,
    installed: true,
  }))
  if (recommended && !options.some((option) => option.id === recommended.id)) {
    options.push({
      id: recommended.id,
      label: recommended.label,
      sizeBytes: recommended.sizeBytes,
      installed: false,
    })
  }

  const current = options.find((option) => option.id === selected)

  const stageText = () => {
    switch (stage) {
      case 'checking':
        return t('正在检测本机环境…')
      case 'starting':
        return t('正在启动本地服务…')
      case 'installing':
        return t('正在安装 Ollama…')
      case 'downloading':
        return t('正在下载 {model}…', { model: current?.label ?? selected })
      case 'enabling':
        return t('正在写入配置…')
      default:
        return ''
    }
  }

  const percent =
    progress?.total && progress.completed !== undefined
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : null

  const enable = async () => {
    if (!selected || busy) return
    const controller = new AbortController()
    cancelRef.current = controller
    setStage('checking')
    setError(null)
    setNotice(null)
    setProgress(null)
    try {
      await runOllamaSetup({
        model: selected,
        signal: controller.signal,
        onStage: setStage,
        onProgress: setProgress,
      })
      const [nextStatus, nextLocal] = await Promise.all([detectOllama(), loadLocalAiSettings()])
      setStatus(nextStatus)
      setLocal(nextLocal)
      setNotice(t('已启用本地模型：{model}', { model: selected }))
      await onChanged()
    } catch (cause) {
      if (!controller.signal.aborted) setError(messageOf(cause))
    } finally {
      cancelRef.current = null
      setStage(null)
      setProgress(null)
    }
  }

  const refresh = async () => {
    setError(null)
    setNotice(null)
    try {
      const next = await detectOllama()
      setStatus(next)
      onStatusChange(next)
      const nextModels = next.models
        .filter(
          (model) => model.capabilities.length === 0 || model.capabilities.includes('completion'),
        )
        .sort((a, b) => b.size - a.size)
      if (!nextModels.some((model) => model.name === selected)) {
        const best = nextModels[0]
        if (best) setSelected(best.name)
      }
      setNotice(
        next.running
          ? t('已重新检测本机 Ollama，共 {count} 个模型。', { count: nextModels.length })
          : t('未检测到本机 Ollama 服务。'),
      )
    } catch (cause) {
      setError(messageOf(cause))
    }
  }

  const prepareRunner = async () => {
    setStage('checking')
    setError(null)
    setNotice(null)
    try {
      const { status: next } = await prepareOllamaRuntime(undefined, setStage)
      setStatus(next)
      onStatusChange(next)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setStage(null)
    }
  }

  const updateAutoStart = async (autoStart: boolean) => {
    const previous = local
    const next = { ...local, autoStart }
    setLocal(next)
    setError(null)
    setNotice(null)
    try {
      await saveLocalAiSettings(next)
      setNotice(
        autoStart
          ? t('已开启：打开应用时自动拉起 Ollama。')
          : t('已关闭：打开应用时不再自动拉起 Ollama。'),
      )
    } catch (cause) {
      setLocal(previous)
      setError(messageOf(cause))
    }
  }

  return (
    <div className="settings-ai-block ai-runner-card">
      <div className="ai-runner-heading">
        <h4>Ollama</h4>
        {status && (
          <span className={status.running ? 'is-running' : undefined}>
            {t(status.running ? '运行中' : '未检测到')}
          </span>
        )}
      </div>
      {status?.running && (
        <p className="settings-ai-note">
          {status.version
            ? t('已连接本机 Ollama（{version}），共 {count} 个对话模型。', {
                version: status.version,
                count: installedModels.length,
              })
            : t('已连接本机 Ollama，共 {count} 个对话模型。', {
                count: installedModels.length,
              })}
        </p>
      )}
      {options.length > 0 ? (
        <label className="ai-field">
          <span>{t('使用模型')}</span>
          <FormSelect
            value={selected}
            disabled={busy}
            onChange={(event) => setSelected(event.target.value)}
          >
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {`${option.label} · ${formatModelSize(option.sizeBytes)} · ${
                  option.installed ? t('已安装') : t('需下载')
                }`}
              </option>
            ))}
          </FormSelect>
        </label>
      ) : status?.running ? (
        <p className="settings-ai-note">{t('暂无可推荐的本地模型，可改用在线模型服务商。')}</p>
      ) : null}
      <label className="ai-toggle">
        <input
          type="checkbox"
          checked={local.autoStart}
          disabled={busy}
          onChange={(event) => void updateAutoStart(event.target.checked)}
        />
        {t('随应用自动启动 Ollama 服务')}
      </label>
      {busy && (
        <div className="settings-ai-local-progress" aria-live="polite">
          <div className="settings-ai-bar">
            <span style={{ width: `${percent ?? 4}%` }} />
          </div>
          <div className="settings-ai-local-status">
            <span>{stageText()}</span>
            {stage === 'downloading' && (
              <button type="button" onClick={() => cancelRef.current?.abort()}>
                {t('取消下载')}
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="settings-ai-note" role="status">
          {notice}
        </p>
      )}
      <div className="ai-actions">
        {status && !status.running && (
          <button
            type="button"
            className={options.length > 0 ? 'dialog-button' : 'dialog-button primary'}
            disabled={busy}
            onClick={() => void prepareRunner()}
          >
            {t('安装或启动 Ollama')}
          </button>
        )}
        {options.length > 0 && (
          <button
            type="button"
            className="dialog-button primary"
            disabled={busy || !selected}
            onClick={() => void enable()}
          >
            {busy ? t('正在配置…') : current?.installed ? t('连接并设为默认') : t('下载并启用')}
          </button>
        )}
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => void refresh()}
        >
          {t('重新检测本地模型')}
        </button>
      </div>
    </div>
  )
}
