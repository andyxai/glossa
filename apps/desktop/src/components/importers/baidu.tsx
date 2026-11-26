import { useCallback, useState } from 'react'
import {
  baiduAuthUrl,
  baiduLogin,
  formatBytes,
  forgetBaidu,
  listBaiduFiles,
  loadCloudStatus,
  openCloudLink,
  saveBaiduApp,
  type BaiduRemoteFile,
} from '../../lib/cloud-api'
import { useI18n } from '../../lib/i18n'
import { CheckIcon, ImportIcon, RefreshIcon } from '../icons'
import type { PluginManifest } from '@glossa/core'
import {
  messageOf,
  type ImportProviderPanelProps,
  type ImportProviderPlugin,
} from '../../lib/import-plugins/contract'

const IMPORTABLE = new Set(['epub', 'pdf', 'txt', 'mobi', 'azw', 'azw3', 'fb2', 'fbz', 'cbz'])

const hasImportableExtension = (name: string): boolean => {
  const extension = name.split('.').pop()?.toLowerCase()
  return extension ? IMPORTABLE.has(extension) : false
}

const BaiduPanel = ({ handle }: ImportProviderPanelProps) => {
  const { t } = useI18n()
  const [appKey, setAppKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [folder, setFolder] = useState('/apps/Glossa')
  const [code, setCode] = useState('')
  const [authorizing, setAuthorizing] = useState(false)
  const [files, setFiles] = useState<BaiduRemoteFile[]>([])
  const [selectedFsId, setSelectedFsId] = useState<number | null>(null)
  const status = handle.status?.baidu ?? null
  const busy = handle.busy
  const keychainReady = handle.keychainReady

  const loadFiles = useCallback(async () => {
    handle.setBusy(true)
    handle.setError(null)
    try {
      const next = await listBaiduFiles()
      setFiles(next)
      setSelectedFsId((current) => {
        if (current && next.some((file) => file.fsId === current)) return current
        return next.find((file) => hasImportableExtension(file.name))?.fsId ?? null
      })
    } catch (cause) {
      handle.setError(messageOf(cause, t('读取应用目录失败')))
    } finally {
      handle.setBusy(false)
    }
  }, [handle, t])

  const saveApp = async () => {
    handle.setBusy(true)
    handle.setError('')
    try {
      handle.setStatus(await saveBaiduApp(appKey, secretKey, folder))
      const url = await baiduAuthUrl()
      await openCloudLink(url)
      setAuthorizing(true)
    } catch (cause) {
      handle.setError(messageOf(cause, t('保存百度网盘配置失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  const login = async () => {
    handle.setBusy(true)
    handle.setError('')
    try {
      handle.setStatus(await baiduLogin(code))
      setAuthorizing(false)
      setCode('')
      await loadFiles()
    } catch (cause) {
      handle.setError(messageOf(cause, t('百度网盘授权失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  const disconnect = async () => {
    handle.setBusy(true)
    try {
      await forgetBaidu()
      handle.setStatus(await loadCloudStatus())
      setFiles([])
      setSelectedFsId(null)
    } catch (cause) {
      handle.setError(messageOf(cause, t('断开连接失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  const importableFiles = files.filter((file) => hasImportableExtension(file.name))
  const selectedFile = importableFiles.find((file) => file.fsId === selectedFsId) ?? null

  return (
    <div className="cloud-import-panel">
      <h3>{t('百度网盘')}</h3>
      <p className="cloud-import-note">
        {t(
          '百度没有开放解析分享链接的接口，第三方应用只能读取「我的应用数据」目录。先在上面的链接里把文件保存到你的网盘，再移动进应用目录。',
        )}
      </p>
      {status?.connected ? (
        <>
          <p className="cloud-import-ok">
            <CheckIcon width={14} height={14} />
            {t('已连接，读取目录 {folder}', { folder: status.account || '/apps/Glossa' })}
          </p>
          <div className="cloud-import-actions">
            <button
              type="button"
              className="cloud-import-btn"
              disabled={busy}
              onClick={() => void loadFiles()}
            >
              <RefreshIcon width={14} height={14} />
              {t('刷新文件列表')}
            </button>
            <button
              type="button"
              className="cloud-import-btn"
              disabled={busy}
              onClick={() => void disconnect()}
            >
              {t('断开百度网盘')}
            </button>
          </div>
          {files.length > 0 ? (
            importableFiles.length > 0 ? (
              <ul className="cloud-import-files" aria-label={t('应用目录里的文件')}>
                {importableFiles.map((file) => (
                  <li key={file.fsId}>
                    <label
                      className={`cloud-import-file-row${selectedFile?.fsId === file.fsId ? ' is-selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="baidu-file"
                        checked={selectedFile?.fsId === file.fsId}
                        onChange={() => setSelectedFsId(file.fsId)}
                        disabled={busy}
                      />
                      <span className="cloud-import-file-name" title={file.name}>
                        {file.name}
                      </span>
                      <span className="cloud-import-file-size">{formatBytes(file.size)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cloud-import-empty">
                {t('应用目录里没有可导入的文件（支持 EPUB、PDF、TXT、MOBI、AZW3、FB2、CBZ）。')}
              </p>
            )
          ) : (
            <p className="cloud-import-empty">
              {t('还没有读取到文件。把书移动进应用目录后点「刷新文件列表」。')}
            </p>
          )}
          <div className="cloud-import-actions">
            <button
              type="button"
              className="cloud-import-btn primary"
              disabled={busy || !selectedFile}
              onClick={() => {
                if (!selectedFile) return
                handle.start({
                  kind: 'baidu',
                  fsId: selectedFile.fsId,
                  name: selectedFile.name,
                  size: selectedFile.size,
                  shareUrl: handle.parsed?.shareUrl || undefined,
                })
              }}
            >
              <ImportIcon width={15} height={15} />
              {t('导入选中的文件')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="cloud-import-grid">
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('AppKey')}</span>
              <input
                className="cloud-import-input"
                value={appKey}
                onChange={(event) => setAppKey(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || !keychainReady}
              />
            </label>
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('SecretKey')}</span>
              <input
                className="cloud-import-input"
                type="password"
                value={secretKey}
                onChange={(event) => setSecretKey(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || !keychainReady}
              />
            </label>
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('应用目录')}</span>
              <input
                className="cloud-import-input"
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
                spellCheck={false}
                disabled={busy || !keychainReady}
              />
            </label>
          </div>
          {!keychainReady && (
            <p className="cloud-import-warn">
              {t('当前平台没有可用的系统钥匙串，不能保存授权凭证。')}
            </p>
          )}
          {authorizing && (
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('授权码')}</span>
              <input
                className="cloud-import-input"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder={t('粘贴百度授权页面显示的授权码')}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </label>
          )}
          <div className="cloud-import-actions">
            {authorizing ? (
              <button
                type="button"
                className="cloud-import-btn primary"
                disabled={busy || !code.trim()}
                onClick={() => void login()}
              >
                {t('完成授权')}
              </button>
            ) : (
              <button
                type="button"
                className="cloud-import-btn primary"
                disabled={busy || !keychainReady || !appKey.trim() || !secretKey.trim()}
                onClick={() => void saveApp()}
              >
                {busy ? t('正在打开浏览器…') : t('保存并授权')}
              </button>
            )}
            {status?.configured && (
              <button
                type="button"
                className="cloud-import-btn"
                disabled={busy}
                onClick={async () => {
                  try {
                    await openCloudLink(await baiduAuthUrl())
                    setAuthorizing(true)
                  } catch (cause) {
                    handle.setError(messageOf(cause, t('打开授权页失败')))
                  }
                }}
              >
                {t('用已保存的应用授权')}
              </button>
            )}
          </div>
          {handle.parsed?.provider === 'baidu' && (
            <p className="cloud-import-hint">
              {t('分享链接已识别；授权并读取目录后，选择要导入的文件即可。')}
            </p>
          )}
        </>
      )}
    </div>
  )
}

export const baiduProvider: ImportProviderPlugin = {
  provider: 'baidu',
  label: '百度网盘',
  manual: true,
  Panel: BaiduPanel,
}

export const baiduManifest: PluginManifest = {
  id: 'builtin.import.baidu',
  name: '百度网盘导入',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/import-baidu.js',
  provides: [{ slot: 'import.provider', id: 'import.baidu', contract: 1 }],
  permissions: { required: ['net:http'], optional: ['storage:plugin'] },
}
