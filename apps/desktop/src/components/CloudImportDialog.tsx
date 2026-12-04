import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  cancelCloudJob,
  loadCloudStatus,
  onCloudJobProgress,
  openCloudLink,
  parseCloudShare,
  startCloudImport,
  type CloudImportRequest,
  type CloudJob,
  type CloudJobStage,
  type CloudStatus,
  type ParsedShare,
} from '../lib/cloud-api'
import {
  importProviderFor,
  isImportProviderRegistered,
  manualImportProviders,
  type ImportProviderHandle,
} from './importers'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'
import { useI18n } from '../lib/i18n'
import { CheckIcon, CloseIcon } from './icons'
import { DialogShell } from './ui'
import './cloud-import.css'

const STAGE_RANK: Record<CloudJobStage, number> = {
  resolving: 1,
  downloading: 2,
  ingesting: 3,
  done: 4,
  error: 4,
  cancelled: 4,
}

const messageOf = (error: unknown, fallback: string): string => {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return fallback
}

interface Props {
  onClose(): void
  /** 有书成功入库后通知外层刷新书库。 */
  onChanged(): void
  onImportError(name: string | null, message: string): boolean
}

/**
 * 网盘导入宿主：只负责链接识别、任务进度与错误展示。
 * 各接入方式的表单与动作由 import.provider 槽位里的插件自己提供。
 */
export const CloudImportDialog = ({ onClose, onChanged, onImportError }: Props) => {
  const { t } = useI18n()

  const [link, setLink] = useState('')
  const [parsed, setParsed] = useState<ParsedShare | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)
  const [status, setStatus] = useState<CloudStatus | null>(null)
  const [manualProvider, setManualProvider] = useState<ParsedShare['provider'] | null>(null)
  const [job, setJob] = useState<CloudJob | null>(null)
  const [request, setRequest] = useState<CloudImportRequest | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [providerVersion, setProviderVersion] = useState(0)
  const notifiedRef = useRef<string | null>(null)

  const activePlugin = useMemo(() => {
    void providerVersion
    if (parsed) return importProviderFor(parsed.provider)
    if (manualProvider) return importProviderFor(manualProvider)
    return undefined
  }, [parsed, manualProvider, providerVersion])

  const providersDisabled =
    parsed !== null && activePlugin === undefined && isImportProviderRegistered(parsed.provider)

  const running = job !== null && !['done', 'error', 'cancelled'].includes(job.stage)
  const keychainReady = status?.keychain !== false

  // 下载/写入进行中禁止关闭（Esc/遮罩/关闭按钮），与迁移前行为一致。
  const requestClose = useCallback(() => {
    if (!running) onClose()
  }, [running, onClose])

  useEffect(() => {
    const refresh = () => setProviderVersion((value) => value + 1)
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, refresh)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, refresh)
  }, [])

  useEffect(() => {
    let active = true
    loadCloudStatus()
      .then((value) => {
        if (active) setStatus(value)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let unlisten: (() => void) | undefined
    let active = true
    void onCloudJobProgress((update) => {
      setJob((current) => {
        if (current && current.id === update.id) {
          if (STAGE_RANK[current.stage] > STAGE_RANK[update.stage]) return current
          return update
        }
        return update
      })
    }).then((value) => {
      if (active) unlisten = value
      else value()
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    const text = link.trim()
    if (!text) {
      setParsed(null)
      setParseError(null)
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      parseCloudShare(text)
        .then((value) => {
          if (!active) return
          setParsed(value)
          setParseError(null)
        })
        .catch((cause) => {
          if (!active) return
          setParsed(null)
          setParseError(messageOf(cause, t('无法识别这条链接')))
        })
    }, 320)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [link, t])

  const applyStatus = useCallback((next: CloudStatus | null) => {
    if (next) setStatus(next)
  }, [])

  useEffect(() => {
    if (!job || notifiedRef.current === job.id) return
    if (job.stage === 'done' && job.bookId) {
      notifiedRef.current = job.id
      onChanged()
    } else if (job.stage === 'error' && job.error && onImportError(job.fileName, job.error)) {
      notifiedRef.current = job.id
    }
  }, [job, onChanged, onImportError])

  const start = useCallback(
    async (next: CloudImportRequest) => {
      setError(null)
      setJob(null)
      setRequest(next)
      try {
        const started = await startCloudImport(next)
        setJob((current) => {
          if (
            current &&
            current.id === started.id &&
            STAGE_RANK[current.stage] > STAGE_RANK[started.stage]
          ) {
            return current
          }
          if (current && current.id !== started.id) return current
          return started
        })
      } catch (cause) {
        setError(messageOf(cause, t('启动导入失败')))
        setRequest(null)
      }
    },
    [t],
  )

  const retry = () => {
    if (!request) return
    void start(request)
  }

  const cancel = async () => {
    if (!job) return
    try {
      await cancelCloudJob(job.id)
    } catch (cause) {
      setError(messageOf(cause, t('取消失败')))
    }
  }

  const handle: ImportProviderHandle = {
    parsed,
    status,
    keychainReady,
    busy,
    setBusy,
    setStatus: applyStatus,
    setError,
    start: (next) => void start(next),
  }

  const manuals = useMemo(() => {
    void providerVersion
    return manualImportProviders()
  }, [providerVersion])

  return (
    <DialogShell
      open
      onClose={requestClose}
      labelledBy="cloud-import-title"
      width="min(720px, 100%)"
    >
      <header className="cloud-import-head">
        <div>
          <h2 id="cloud-import-title">{t('从网盘导入')}</h2>
          <p>{t('粘贴分享链接，把个人网盘里的书加入书库。授权信息只保存在系统钥匙串。')}</p>
        </div>
        <button
          type="button"
          className="cloud-import-close"
          aria-label={t('关闭网盘导入')}
          data-autofocus
          onClick={onClose}
          disabled={running}
        >
          <CloseIcon />
        </button>
      </header>

      <div className="cloud-import-body">
        <label className="cloud-import-field">
          <span className="cloud-import-label">{t('分享链接')}</span>
          <textarea
            className="cloud-import-textarea"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder={t('例如 https://pan.baidu.com/s/… 或 https://drive.google.com/file/d/…')}
            rows={3}
            disabled={running}
          />
        </label>

        {parseError && (
          <p className="cloud-import-error" role="alert">
            {parseError}
          </p>
        )}

        {parsed && (
          <div className="cloud-import-detected">
            <div className="cloud-import-detected-head">
              <span className="cloud-import-chip">{parsed.providerLabel}</span>
              {parsed.kind === 'folder' && (
                <span className="cloud-import-chip is-warn">{t('文件夹')}</span>
              )}
              {parsed.fileName && (
                <span className="cloud-import-file" title={parsed.fileName}>
                  {parsed.fileName}
                </span>
              )}
            </div>
            {parsed.note && <p className="cloud-import-note">{parsed.note}</p>}
            {parsed.steps.length > 0 && (
              <ol className="cloud-import-steps">
                {parsed.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            )}
            {parsed.provider !== 'direct' && (
              <div className="cloud-import-actions">
                <button
                  type="button"
                  className="cloud-import-btn"
                  onClick={() => void openCloudLink(parsed.openUrl)}
                >
                  {t('打开链接')}
                </button>
              </div>
            )}
          </div>
        )}

        {providersDisabled && parsed && (
          <p className="cloud-import-warn" role="status">
            {t('「{name}」导入已在设置中关闭，启用后可继续使用。', {
              name: parsed.providerLabel,
            })}
          </p>
        )}

        {!parsed && !parseError && !manualProvider && manuals.length > 0 && (
          <div className="cloud-import-manual">
            <span>{t('也可以直接连接网盘：')}</span>
            {manuals.map((plugin) => (
              <button
                key={plugin.provider}
                type="button"
                className="cloud-import-btn"
                onClick={() => setManualProvider(plugin.provider)}
              >
                {t(plugin.label)}
              </button>
            ))}
          </div>
        )}

        {error && (
          <p className="cloud-import-error" role="alert">
            {error}
          </p>
        )}

        {!job && activePlugin && <activePlugin.Panel handle={handle} />}

        {job && (
          <JobCard
            job={job}
            onCancel={() => void cancel()}
            onRetry={retry}
            onDismiss={() => {
              setJob(null)
              setRequest(null)
              setError(null)
            }}
          />
        )}
      </div>

      <footer className="cloud-import-foot">
        <p>
          {t(
            '百度网盘只能读取应用的「我的应用数据」目录；Google Drive 需要你自己的 OAuth 客户端。Glossa 不上传、不转存文件。',
          )}
        </p>
        <button type="button" className="cloud-import-btn" onClick={onClose} disabled={running}>
          {job?.stage === 'done' ? t('完成') : t('关闭')}
        </button>
      </footer>
    </DialogShell>
  )
}

const JobCard = ({
  job,
  onCancel,
  onRetry,
  onDismiss,
}: {
  job: CloudJob
  onCancel(): void
  onRetry(): void
  onDismiss(): void
}) => {
  const { t } = useI18n()
  const total = job.total ?? 0
  const percent = total > 0 ? Math.min(100, Math.round((job.downloaded / total) * 100)) : 0
  const finished = ['done', 'error', 'cancelled'].includes(job.stage)

  return (
    <div className={`cloud-import-job is-${job.stage}`}>
      <div className="cloud-import-job-head">
        <span className="cloud-import-job-stage">{stageLabel(job.stage, t)}</span>
        {job.fileName && (
          <span className="cloud-import-file" title={job.fileName}>
            {job.fileName}
          </span>
        )}
      </div>
      {job.stage === 'downloading' && (
        <div
          className="cloud-import-progress"
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="cloud-import-job-message">{job.error || job.message}</p>
      {job.stage === 'done' && job.bookTitle && (
        <p className="cloud-import-ok">
          <CheckIcon width={14} height={14} />
          {t('《{title}》已加入书库', { title: job.bookTitle })}
        </p>
      )}
      <div className="cloud-import-actions">
        {!finished && (
          <button type="button" className="cloud-import-btn" onClick={onCancel}>
            {t('取消')}
          </button>
        )}
        {job.stage === 'error' && (
          <button type="button" className="cloud-import-btn primary" onClick={onRetry}>
            {t('重试')}
          </button>
        )}
        {finished && (
          <button type="button" className="cloud-import-btn" onClick={onDismiss}>
            {t('重新选择')}
          </button>
        )}
      </div>
    </div>
  )
}

const stageLabel = (stage: CloudJobStage, t: (key: string) => string): string => {
  switch (stage) {
    case 'resolving':
      return t('准备中')
    case 'downloading':
      return t('下载中')
    case 'ingesting':
      return t('写入书库')
    case 'done':
      return t('完成')
    case 'cancelled':
      return t('已取消')
    default:
      return t('失败')
  }
}
