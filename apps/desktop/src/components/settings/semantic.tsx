import { useI18n } from '../../lib/i18n'
import { useState, useRef, useEffect } from 'react'
import {
  type EmbeddingStatus,
  type EmbeddingProgress,
  loadEmbeddingStatus,
  onEmbeddingProgress,
  downloadEmbeddingModel,
  setEmbeddingEnabled,
  indexEmbeddingBook,
  deleteEmbeddingModel,
  type EmbeddingProvider,
  OLLAMA_EMBEDDING_MODEL,
  setEmbeddingProvider,
  formatBytes,
  cancelEmbeddingJob,
} from '../../lib/embedding'
import {
  type RerankStatus,
  type RerankProgress,
  loadRerankStatus,
  onRerankProgress,
  downloadRerankModel,
  deleteRerankModel,
  RERANK_MODEL_ID,
  cancelRerankDownload,
} from '../../lib/rerank'
import { pullOllamaModel } from '../../services/ai/ollama'
import { formatModelSize } from '../../lib/ollama-models'
import { messageOf } from './contracts.tsx'

const progressRatio = (done: number, total: number): number =>
  total > 0 ? Math.min(100, Math.max(0, Math.round((done / total) * 100))) : 0

export const SemanticSection = () => {
  const { t } = useI18n()
  const [status, setStatus] = useState<EmbeddingStatus | null>(null)
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState<EmbeddingProgress | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [pull, setPull] = useState<{ status: string; percent: number | null } | null>(null)
  const pullAbort = useRef<AbortController | null>(null)
  const [rerank, setRerank] = useState<RerankStatus | null>(null)
  const [rerankConsent, setRerankConsent] = useState(false)
  const [rerankProgress, setRerankProgress] = useState<RerankProgress | null>(null)
  const [rerankConfirm, setRerankConfirm] = useState(false)

  const refresh = async () => {
    const loaded = await loadEmbeddingStatus()
    setStatus(loaded)
    return loaded
  }

  const refreshRerank = async () => {
    const loaded = await loadRerankStatus()
    setRerank(loaded)
    return loaded
  }

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void (async () => {
      const stop = await onEmbeddingProgress((payload) => {
        if (cancelled) return
        setProgress(payload)
        if (
          payload.phase === 'download-done' ||
          payload.phase === 'index-done' ||
          payload.phase === 'index-cancelled'
        ) {
          void refresh()
        }
      })
      if (cancelled) {
        stop()
        return
      }
      unlisten = stop
      await refresh()
    })()
    return () => {
      cancelled = true
      unlisten?.()
      pullAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | undefined
    void (async () => {
      const stop = await onRerankProgress((payload) => {
        if (cancelled) return
        setRerankProgress(payload)
        if (payload.phase === 'download-done') void refreshRerank()
      })
      if (cancelled) {
        stop()
        return
      }
      unlisten = stop
      await refreshRerank()
    })()
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [])

  const downloading = Boolean(status?.downloading) || progress?.phase === 'download'
  const indexing = Boolean(status?.indexing) || progress?.phase === 'index'
  const rerankDownloading = Boolean(rerank?.downloading) || rerankProgress?.phase === 'download'

  useEffect(() => {
    if (!downloading && !indexing && !rerankDownloading) return
    const timer = window.setInterval(() => {
      void refresh()
      if (rerankDownloading) void refreshRerank()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [downloading, indexing, rerankDownloading])

  const run = async (key: string, action: () => Promise<string>) => {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const message = await action()
      setNotice(message)
      await refresh()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const startDownload = () =>
    run('download', async () => {
      if (!consent) throw new Error(t('请先勾选同意下载模型'))
      await downloadEmbeddingModel()
      return t('模型下载完成。开启语义检索后，新打开的书籍会在后台补齐向量。')
    })

  const toggle = () =>
    run('toggle', async () => {
      if (!status) throw new Error(t('尚未读取到模型状态'))
      const next = !status.enabled
      if (next && !status.installed) {
        throw new Error(
          status.provider === 'ollama'
            ? t('请先在 Ollama 中下载模型 {model}', { model: status.modelId })
            : t('请先下载语义检索模型'),
        )
      }
      await setEmbeddingEnabled(next, status.consent)
      return next
        ? t('已启用语义检索。')
        : t('已关闭语义检索，关键词检索不受影响；向量索引会保留。')
    })

  const indexLibrary = () =>
    run('index', async () => {
      const count = await indexEmbeddingBook(null)
      return count > 0 ? t('已补齐 {count} 个段落的向量。', { count }) : t('所有段落都已有向量。')
    })

  const remove = () =>
    run('delete', async () => {
      await deleteEmbeddingModel()
      setConfirmDelete(false)
      setProgress(null)
      return status?.provider === 'ollama'
        ? t('已清空向量并关闭语义检索；Ollama 中的模型仍然保留。')
        : t('已删除本地模型并清空向量，语义检索回到关闭状态。')
    })

  const switchProvider = (next: EmbeddingProvider) => {
    if (!status || status.provider === next) return
    const models = status.ollamaModels
    const fallback = models.some((item) => item.name === OLLAMA_EMBEDDING_MODEL)
      ? OLLAMA_EMBEDDING_MODEL
      : models[0]?.name
    void run('provider', async () => {
      await setEmbeddingProvider(next, next === 'ollama' ? fallback : undefined)
      return t('已切换向量来源；旧向量已作废，请重新补齐语义索引。')
    })
  }

  const selectOllamaModel = (name: string) => {
    if (!status || status.provider !== 'ollama' || name === status.modelId) return
    void run('model', async () => {
      await setEmbeddingProvider('ollama', name)
      return t('已切换向量来源；旧向量已作废，请重新补齐语义索引。')
    })
  }

  const startRerankDownload = () =>
    run('rerank-download', async () => {
      if (!rerankConsent) throw new Error(t('请先勾选同意下载重排模型'))
      await downloadRerankModel()
      await refreshRerank()
      return t('重排模型已就绪：之后的书内检索会先用关键词与向量召回候选，再由本机模型重新排序。')
    })

  const removeRerank = () =>
    run('rerank-delete', async () => {
      await deleteRerankModel()
      setRerankConfirm(false)
      setRerankProgress(null)
      await refreshRerank()
      return t('已删除重排模型，检索回到按召回分数直接返回。')
    })

  const pullSelectedModel = (name: string) => {
    pullAbort.current?.abort()
    const controller = new AbortController()
    pullAbort.current = controller
    setPull({ status: t('正在连接 Ollama…'), percent: null })
    setError(null)
    setNotice(null)
    void (async () => {
      try {
        await pullOllamaModel(name, {
          signal: controller.signal,
          onProgress: (payload) => {
            const percent =
              payload.total && payload.completed !== undefined
                ? progressRatio(payload.completed, payload.total)
                : null
            setPull({ status: payload.status, percent })
          },
        })
        setPull(null)
        await refresh()
        setNotice(t('已下载 {model}，现在可以启用。', { model: name }))
      } catch (cause) {
        setPull(null)
        if (!controller.signal.aborted) setError(messageOf(cause))
      } finally {
        if (pullAbort.current === controller) pullAbort.current = null
      }
    })()
  }

  if (!status) {
    return (
      <p className="settings-ai-loading">{error ?? t('正在读取语义检索状态…（仅桌面版可用）')}</p>
    )
  }

  const ollama = status.provider === 'ollama'
  const needsConsent = status.consent < status.consentVersion
  const downloadPercent = progressRatio(progress?.doneBytes ?? 0, status.totalBytes)
  const indexPercent = progressRatio(progress?.doneChunks ?? 0, progress?.totalChunks ?? 0)
  const idle = busy !== null || downloading || indexing || pull !== null
  const rerankPercent = progressRatio(
    rerankProgress?.doneBytes ?? 0,
    rerankProgress?.totalBytes ?? rerank?.totalBytes ?? 0,
  )
  const ollamaModels = status.ollamaModels
  const selectedInstalled = ollamaModels.some((item) => item.name === status.modelId)

  return (
    <div className="settings-ai">
      <div className="settings-ai-block">
        <h4>{t('本地语义检索')}</h4>
        <p className="settings-ai-note">
          {t('默认只用关键词检索。向量只在本机计算，可以随时关闭；关闭后检索自动回到纯关键词。')}
        </p>

        <div className="settings-embedding-providers" role="radiogroup" aria-label={t('向量来源')}>
          <button
            type="button"
            role="radio"
            aria-checked={!ollama}
            className={
              ollama ? 'settings-embedding-provider' : 'settings-embedding-provider is-active'
            }
            disabled={idle}
            onClick={() => switchProvider('onnx')}
          >
            <strong>{t('进程内模型（离线）')}</strong>
            <small>{t('内置 ONNX 小模型，不依赖其它软件；首次使用需下载一次。')}</small>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={ollama}
            className={
              ollama ? 'settings-embedding-provider is-active' : 'settings-embedding-provider'
            }
            disabled={idle}
            onClick={() => switchProvider('ollama')}
          >
            <strong>{t('本机 Ollama')}</strong>
            <small>
              {t('复用已安装的 embedding 模型，也可以换更大的模型；需要 Ollama 正在运行。')}
            </small>
          </button>
        </div>

        {!ollama && (
          <>
            <label className="settings-embedding-consent">
              <input
                type="checkbox"
                checked={consent || !needsConsent}
                disabled={!needsConsent || idle}
                onChange={(event) => setConsent(event.target.checked)}
              />
              <span>
                {t(
                  '我同意下载 multilingual-e5-small（约 {size}，{dim} 维）到本机，并允许使用 CPU 为书籍生成向量（可随时关闭或删除）。',
                  { size: formatBytes(status.totalBytes), dim: status.dim },
                )}
              </span>
            </label>
            <div className="settings-embedding-meta">
              <span>{status.modelId}</span>
              <span>v{status.version}</span>
              <span>
                {status.installed
                  ? t('已安装 · {size}', { size: formatBytes(status.installedBytes) })
                  : t('未安装')}
              </span>
              {status.enabled && <span className="is-on">{t('已启用')}</span>}
            </div>

            {downloading && (
              <div className="settings-embedding-job">
                <div className="settings-embedding-job-head">
                  <span>{t('正在下载 {file}', { file: progress?.file ?? t('模型文件') })}</span>
                  <span>{downloadPercent}%</span>
                </div>
                <div className="settings-embedding-progress">
                  <span style={{ width: `${downloadPercent}%` }} />
                </div>
                <button
                  type="button"
                  className="dialog-button"
                  onClick={() => void cancelEmbeddingJob()}
                >
                  {t('取消下载')}
                </button>
              </div>
            )}
          </>
        )}

        {ollama && (
          <div className="settings-embedding-ollama">
            {!status.ollamaRunning ? (
              <p className="settings-ai-note">
                {t('未检测到本机 Ollama 服务。请先安装并启动 Ollama，或改回进程内模型。')}
              </p>
            ) : (
              <>
                <label className="ai-field">
                  <span>{t('Ollama 中的 embedding 模型')}</span>
                  <select
                    value={status.modelId}
                    disabled={idle}
                    onChange={(event) => selectOllamaModel(event.target.value)}
                  >
                    {!selectedInstalled && (
                      <option value={status.modelId}>
                        {t('{model}（未安装）', { model: status.modelId })}
                      </option>
                    )}
                    {ollamaModels.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name} · {formatModelSize(item.size)}
                      </option>
                    ))}
                  </select>
                </label>
                {ollamaModels.length === 0 && (
                  <p className="settings-ai-note">
                    {t('Ollama 中还没有 embedding 模型，可以直接下载推荐模型。')}
                  </p>
                )}
                <div className="settings-embedding-meta">
                  <span>{status.modelId}</span>
                  <span>
                    {status.installed
                      ? t('已安装 · {size}', { size: formatModelSize(status.installedBytes) })
                      : t('未安装')}
                  </span>
                  {status.enabled && <span className="is-on">{t('已启用')}</span>}
                </div>
                {pull && (
                  <div className="settings-embedding-job">
                    <div className="settings-embedding-job-head">
                      <span>
                        {t('正在下载 {model}：{status}', {
                          model: status.modelId,
                          status: pull.status,
                        })}
                      </span>
                      <span>{pull.percent === null ? '' : `${pull.percent}%`}</span>
                    </div>
                    <div className="settings-embedding-progress">
                      <span style={{ width: `${pull.percent ?? 0}%` }} />
                    </div>
                    <button
                      type="button"
                      className="dialog-button"
                      onClick={() => pullAbort.current?.abort()}
                    >
                      {t('取消下载')}
                    </button>
                  </div>
                )}
              </>
            )}
            <p className="settings-ai-note">
              {t('Ollama 模型由 Ollama 自己管理；这里只负责取向量，不会删除已下载的模型。')}
            </p>
            <div className="ai-actions">
              <button
                type="button"
                className="dialog-button"
                disabled={idle}
                onClick={() => void refresh()}
              >
                {t('重新检测本机 Ollama')}
              </button>
            </div>
          </div>
        )}

        {indexing && (
          <div className="settings-embedding-job">
            <div className="settings-embedding-job-head">
              <span>
                {t('正在补齐语义索引')}
                {(progress?.totalChunks ?? 0) > 0
                  ? `（${progress?.doneChunks ?? 0}/${progress?.totalChunks}）`
                  : ''}
              </span>
              <span>{indexPercent}%</span>
            </div>
            <div className="settings-embedding-progress">
              <span style={{ width: `${indexPercent}%` }} />
            </div>
            <button
              type="button"
              className="dialog-button"
              onClick={() => void cancelEmbeddingJob()}
            >
              {t('取消索引')}
            </button>
          </div>
        )}

        {status.installed ? (
          <label className="settings-capability-row">
            <span className="settings-capability-copy">
              <strong>{t('启用语义检索')}</strong>
              <small>
                {t(
                  '开启后，助手在书内检索时会同时使用关键词与向量；关闭不会删除已下载的模型或向量。',
                )}
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={status.enabled}
              disabled={idle}
              onChange={() => void toggle()}
            />
          </label>
        ) : ollama ? (
          <div className="ai-actions">
            <button
              type="button"
              className="dialog-button primary"
              disabled={!status.ollamaRunning || idle}
              onClick={() => pullSelectedModel(status.modelId)}
            >
              {pull ? t('正在下载…') : t('下载 {model}', { model: status.modelId })}
            </button>
          </div>
        ) : (
          <div className="ai-actions">
            <button
              type="button"
              className="dialog-button primary"
              disabled={!consent || idle}
              onClick={() => void startDownload()}
            >
              {busy === 'download'
                ? t('正在下载…')
                : t('同意并下载模型（{size}）', { size: formatBytes(status.totalBytes) })}
            </button>
          </div>
        )}

        {status.installed && (
          <div className="ai-actions">
            <button
              type="button"
              className="dialog-button"
              disabled={idle || !status.enabled}
              onClick={() => void indexLibrary()}
            >
              {busy === 'index' ? t('正在补齐…') : t('为整个书库补齐语义索引')}
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                className="ai-remove"
                disabled={idle}
                onClick={() => setConfirmDelete(true)}
              >
                {ollama ? t('清空向量并关闭') : t('删除模型与向量')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="dialog-button"
                  disabled={idle}
                  onClick={() => void remove()}
                >
                  {busy === 'delete' ? t('正在删除…') : t('确认删除')}
                </button>
                <button
                  type="button"
                  className="dialog-button"
                  disabled={idle}
                  onClick={() => setConfirmDelete(false)}
                >
                  {t('取消')}
                </button>
              </>
            )}
          </div>
        )}

        <p className="settings-ai-note">
          {ollama
            ? t('打开书籍时会自动为新切分出的段落补向量；向量由本机 Ollama 计算。')
            : t(
                '打开书籍时会自动为新切分出的段落补向量；模型推理占用 CPU，内存占用大致在 300 MB 量级。',
              )}
        </p>
      </div>

      {rerank && (
        <div className="settings-ai-block settings-ai-rerank">
          <h4>{t('本地重排（可选）')}</h4>
          <p className="settings-ai-note">
            {t(
              '检索时先分别用关键词与向量召回一批候选并融合排序，再由本机 cross-encoder 对每个候选逐条打分重新排序。未安装或推理失败时保持原顺序，不影响检索可用性。',
            )}
          </p>

          <div className="settings-embedding-meta">
            <span>{RERANK_MODEL_ID}</span>
            <span>
              {rerank.installed
                ? t('已安装 · {size}', { size: formatBytes(rerank.installedBytes) })
                : t('未安装')}
            </span>
            {rerank.installed && <span className="is-on">{t('已就绪')}</span>}
          </div>

          {rerankDownloading && (
            <div className="settings-embedding-job">
              <div className="settings-embedding-job-head">
                <span>{t('正在下载 {file}', { file: rerankProgress?.file ?? t('模型文件') })}</span>
                <span>{rerankPercent}%</span>
              </div>
              <div className="settings-embedding-progress">
                <span style={{ width: `${rerankPercent}%` }} />
              </div>
              <button
                type="button"
                className="dialog-button"
                onClick={() => void cancelRerankDownload()}
              >
                {t('取消下载')}
              </button>
            </div>
          )}

          {!rerank.installed ? (
            <>
              <label className="settings-embedding-consent">
                <input
                  type="checkbox"
                  checked={rerankConsent}
                  disabled={rerankDownloading || busy !== null}
                  onChange={(event) => setRerankConsent(event.target.checked)}
                />
                <span>
                  {t(
                    '我同意下载 {model}（约 {size}）到本机，并允许使用 CPU 为检索候选重新打分（可随时删除）。',
                    { model: RERANK_MODEL_ID, size: formatBytes(rerank.totalBytes) },
                  )}
                </span>
              </label>
              <div className="ai-actions">
                <button
                  type="button"
                  className="dialog-button primary"
                  disabled={!rerankConsent || rerankDownloading || busy !== null}
                  onClick={() => void startRerankDownload()}
                >
                  {busy === 'rerank-download'
                    ? t('正在下载…')
                    : t('同意并下载重排模型（{size}）', {
                        size: formatBytes(rerank.totalBytes),
                      })}
                </button>
              </div>
            </>
          ) : (
            <div className="ai-actions">
              {!rerankConfirm ? (
                <button
                  type="button"
                  className="ai-remove"
                  disabled={rerankDownloading || busy !== null}
                  onClick={() => setRerankConfirm(true)}
                >
                  {t('删除重排模型')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="dialog-button"
                    disabled={busy !== null}
                    onClick={() => void removeRerank()}
                  >
                    {busy === 'rerank-delete' ? t('正在删除…') : t('确认删除')}
                  </button>
                  <button
                    type="button"
                    className="dialog-button"
                    disabled={busy !== null}
                    onClick={() => setRerankConfirm(false)}
                  >
                    {t('取消')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="settings-ai-note" role="status">
          {notice}
        </p>
      )}
    </div>
  )
}
