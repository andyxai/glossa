import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, Cpu, HardDrive, Loader, X } from 'lucide-react'
import { useI18n } from '../../lib/i18n'
import { formatModelSize, pickLocalModel, type LocalModelChoice } from '../../lib/ollama-models'
import {
  detectOllama,
  loadOllamaInstallInfo,
  loadSystemResources,
  runOllamaSetup,
  type OllamaInstallInfo,
  type OllamaSetupStage,
  type OllamaStatus,
  type PullProgress,
  type SystemResources,
} from '../../services/ai/ollama'
import './ai-onboarding.css'

interface Props {
  onDone: (mode: 'local' | 'cloud' | 'skip') => void
  onOpenSettings: () => void
}

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : fallback

export const AiOnboarding = ({ onDone, onOpenSettings }: Props) => {
  const { t } = useI18n()
  const titleId = useId()
  const [resources, setResources] = useState<SystemResources | null>(null)
  const [installInfo, setInstallInfo] = useState<OllamaInstallInfo | null>(null)
  const [status, setStatus] = useState<OllamaStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState<OllamaSetupStage | null>(null)
  const [progress, setProgress] = useState<PullProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const cancelRef = useRef<AbortController | null>(null)

  useEffect(() => {
    let disposed = false
    void Promise.all([loadSystemResources(), loadOllamaInstallInfo()])
      .then(([nextResources, nextInfo]) => {
        if (disposed) return
        setResources(nextResources)
        setInstallInfo(nextInfo)
      })
      .catch(() => {
        // 读取本机配置失败时仍允许检测/安装 Ollama
      })
    void detectOllama().then((next) => {
      if (disposed) return
      setStatus(next)
      setChecking(false)
    })
    return () => {
      disposed = true
      cancelRef.current?.abort()
    }
  }, [])

  const installed = status?.models ?? []
  const choice = resources
    ? pickLocalModel(
        {
          totalMemoryBytes: resources.totalMemoryBytes,
          freeDiskBytes: resources.freeDiskBytes,
        },
        installed,
      )
    : installed.length > 0
      ? // 读不到硬件信息时至少复用已装好的模型，不盲目推荐下载
        pickLocalModel({ totalMemoryBytes: Number.MAX_SAFE_INTEGER, freeDiskBytes: 0 }, installed)
      : null

  const copyCommand = async () => {
    if (!installInfo) return
    try {
      await navigator.clipboard.writeText(installInfo.command)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1_800)
    } catch {
      setCopied(false)
    }
  }

  const stageLabel = (current: OllamaSetupStage | null, target?: LocalModelChoice | null) => {
    switch (current) {
      case 'checking':
        return t('正在检测本机环境…')
      case 'starting':
        return t('正在启动本地服务…')
      case 'installing':
        return t('正在安装 Ollama…')
      case 'downloading':
        return t('正在下载 {model}…', { model: target?.label ?? '' })
      case 'enabling':
        return t('正在写入配置…')
      default:
        return ''
    }
  }

  const start = async () => {
    if (!choice || busy) return
    const controller = new AbortController()
    cancelRef.current = controller
    setBusy(true)
    setError(null)
    setProgress(null)
    setStage('checking')
    try {
      await runOllamaSetup({
        model: choice.id,
        signal: controller.signal,
        onStage: setStage,
        onProgress: setProgress,
      })
      onDone('local')
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(messageOf(cause, t('本地模型没有配置成功，请稍后重试。')))
      }
    } finally {
      cancelRef.current = null
      setBusy(false)
      setStage(null)
      setProgress(null)
    }
  }

  const percent =
    progress?.total && progress.completed !== undefined
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : null

  const primaryLabel = () => {
    if (checking) return t('正在检测…')
    if (busy) return stageLabel(stage, choice)
    if (!choice) return t('无法推荐模型')
    if (!status?.running) return choice.installed ? t('启动并启用') : t('安装并启用')
    if (choice.installed) return t('启用本地模型')
    return t('下载并启用（{size}）', {
      size: formatModelSize(choice.sizeBytes),
    })
  }

  return createPortal(
    <div className="dialog-layer ai-onboarding-layer">
      <div className="dialog-backdrop" />
      <div
        className="dialog-panel ai-onboarding"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <button
          type="button"
          className="ai-onboarding-close"
          aria-label={t('稍后再说')}
          disabled={busy}
          onClick={() => onDone('skip')}
        >
          <X size={18} aria-hidden />
        </button>

        <div className="ai-onboarding-body">
          <header className="ai-onboarding-header">
            <p className="ai-onboarding-eyebrow">{t('本地优先')}</p>
            <h2 id={titleId}>{t('让 AI 读懂你的书')}</h2>
            <p>
              {t('摘要、问答和出题都可以在本机运行；暂时不用也不影响阅读，之后可在设置里开启。')}
            </p>
          </header>

          <section className="ai-onboarding-resources" aria-label={t('本机配置')}>
            <div>
              <Cpu size={17} aria-hidden />
              <span>{t('内存')}</span>
              <strong>{resources ? formatModelSize(resources.totalMemoryBytes) : '—'}</strong>
            </div>
            <div>
              <HardDrive size={17} aria-hidden />
              <span>{t('可用磁盘')}</span>
              <strong>{resources ? formatModelSize(resources.freeDiskBytes) : '—'}</strong>
            </div>
          </section>

          <section className="ai-onboarding-section">
            <h3>Ollama</h3>
            {checking ? (
              <p className="ai-onboarding-muted">
                <Loader size={14} className="ai-onboarding-spin" aria-hidden />
                {t('正在检测…')}
              </p>
            ) : status?.running ? (
              <p className="ai-onboarding-ok">
                <Check size={16} aria-hidden />
                {status.version
                  ? t('已连接 Ollama {version}', { version: status.version })
                  : t('已连接 Ollama')}
                <span>{t('{count} 个模型', { count: status.models.length })}</span>
              </p>
            ) : (
              <p className="ai-onboarding-muted">
                {t('还没有运行本机服务，点下面的按钮会自动安装并启动。')}
              </p>
            )}
          </section>

          <section className="ai-onboarding-section">
            <h3>{t('推荐模型')}</h3>
            {choice ? (
              <>
                <p className="ai-onboarding-hint">
                  {choice.installed
                    ? t('本机已有适合的模型，直接用这个，不再下载。')
                    : t('按你的内存和磁盘算过，装这一个就够。')}
                </p>
                <div className="ai-onboarding-model">
                  <span className="ai-onboarding-model-text">
                    <span className="ai-onboarding-model-name">
                      {choice.label}
                      {choice.installed ? (
                        <em className="ai-onboarding-badge is-installed">{t('已安装')}</em>
                      ) : (
                        <em className="ai-onboarding-badge">{t('推荐')}</em>
                      )}
                    </span>
                    <small>
                      {formatModelSize(choice.sizeBytes)}
                      {choice.note ? ` · ${t(choice.note)}` : ''}
                    </small>
                  </span>
                </div>
              </>
            ) : resources ? (
              <p className="ai-onboarding-warn">
                {t('内存或磁盘空间不足，建议改用在线模型服务商。')}
              </p>
            ) : (
              <p className="ai-onboarding-muted">{t('读取本机配置失败，可改用在线模型服务商。')}</p>
            )}
          </section>

          {busy && (
            <section className="ai-onboarding-progress" aria-live="polite">
              <div className="ai-onboarding-progress-row">
                <div>
                  <span>{stageLabel(stage, choice)}</span>
                  <span>{percent !== null ? `${percent}%` : ''}</span>
                </div>
                <div className="ai-onboarding-bar">
                  <span style={{ width: `${percent ?? 4}%` }} />
                </div>
              </div>
              {stage === 'downloading' && (
                <button
                  type="button"
                  className="ai-onboarding-cancel"
                  onClick={() => cancelRef.current?.abort()}
                >
                  {t('取消下载')}
                </button>
              )}
            </section>
          )}

          {error && (
            <div className="dialog-error" role="alert">
              <p>{error}</p>
              {installInfo && !status?.running && (
                <>
                  <p className="ai-onboarding-hint">{t('也可以复制命令到终端手动安装：')}</p>
                  <div className="ai-onboarding-command">
                    <code>{installInfo.command}</code>
                    <button
                      type="button"
                      className="dialog-button ai-onboarding-copy"
                      onClick={() => void copyCommand()}
                    >
                      <Copy size={13} aria-hidden />
                      {copied ? t('已复制') : t('复制命令')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <footer className="ai-onboarding-footer">
          <button
            type="button"
            className="ai-onboarding-skip"
            disabled={busy}
            onClick={() => onDone('skip')}
          >
            {t('跳过，先当阅读器')}
          </button>
          <div className="ai-onboarding-actions">
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={onOpenSettings}
            >
              {t('使用在线模型')}
            </button>
            <button
              type="button"
              className="dialog-button primary"
              disabled={busy || checking || !choice}
              onClick={() => void start()}
            >
              {primaryLabel()}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
