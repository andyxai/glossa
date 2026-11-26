import { useState } from 'react'
import { forgetGdrive, gdriveLogin, loadCloudStatus, saveGdriveClient } from '../../lib/cloud-api'
import { useI18n } from '../../lib/i18n'
import { CheckIcon, ImportIcon } from '../icons'
import type { PluginManifest } from '@glossa/core'
import {
  messageOf,
  type ImportProviderPanelProps,
  type ImportProviderPlugin,
} from '../../lib/import-plugins/contract'

const GdrivePanel = ({ handle }: ImportProviderPanelProps) => {
  const { t } = useI18n()
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const status = handle.status?.gdrive ?? null
  const canImport = handle.parsed?.provider === 'google' && handle.parsed.directFetch
  const busy = handle.busy
  const keychainReady = handle.keychainReady

  const connect = async () => {
    handle.setBusy(true)
    handle.setError('')
    try {
      handle.setStatus(await saveGdriveClient(clientId, clientSecret))
      handle.setStatus(await gdriveLogin())
    } catch (cause) {
      handle.setError(messageOf(cause, t('连接 Google Drive 失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  const connectSaved = async () => {
    handle.setBusy(true)
    handle.setError('')
    try {
      handle.setStatus(await gdriveLogin())
    } catch (cause) {
      handle.setError(messageOf(cause, t('连接 Google Drive 失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  const disconnect = async () => {
    handle.setBusy(true)
    try {
      await forgetGdrive()
      handle.setStatus(await loadCloudStatus())
    } catch (cause) {
      handle.setError(messageOf(cause, t('断开连接失败')))
    } finally {
      handle.setBusy(false)
    }
  }

  return (
    <div className="cloud-import-panel">
      <h3>{t('Google Drive')}</h3>
      {status?.connected ? (
        <>
          <p className="cloud-import-ok">
            <CheckIcon width={14} height={14} />
            {t('已连接{account}', {
              account: status.account ? `：${status.account}` : '',
            })}
          </p>
          <details className="cloud-import-details">
            <summary>{t('重新连接或断开')}</summary>
            <div className="cloud-import-actions">
              <button
                type="button"
                className="cloud-import-btn"
                disabled={busy}
                onClick={() => void disconnect()}
              >
                {t('断开 Google Drive')}
              </button>
            </div>
          </details>
        </>
      ) : (
        <>
          <p className="cloud-import-note">
            {t(
              '需要在 Google Cloud Console 建一个「桌面应用」OAuth 客户端，并把 Client ID / Secret 填在这里。只为读取你可见的文件申请 drive.readonly。',
            )}
          </p>
          <div className="cloud-import-grid">
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('Client ID')}</span>
              <input
                className="cloud-import-input"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy || !keychainReady}
              />
            </label>
            <label className="cloud-import-field">
              <span className="cloud-import-label">{t('Client Secret')}</span>
              <input
                className="cloud-import-input"
                type="password"
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
                autoComplete="off"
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
          <div className="cloud-import-actions">
            <button
              type="button"
              className="cloud-import-btn primary"
              disabled={busy || !keychainReady || !clientId.trim() || !clientSecret.trim()}
              onClick={() => void connect()}
            >
              {busy ? t('等待浏览器授权…') : t('保存并连接')}
            </button>
            {status?.configured && (
              <button
                type="button"
                className="cloud-import-btn"
                disabled={busy || !keychainReady}
                onClick={() => void connectSaved()}
              >
                {t('使用已保存的客户端连接')}
              </button>
            )}
          </div>
        </>
      )}
      {canImport && (
        <div className="cloud-import-actions">
          <button
            type="button"
            className="cloud-import-btn primary"
            disabled={busy || !status?.connected}
            onClick={() => handle.start({ kind: 'gdrive', link: handle.parsed?.shareUrl ?? '' })}
          >
            <ImportIcon width={15} height={15} />
            {t('导入这本书')}
          </button>
        </div>
      )}
    </div>
  )
}

export const gdriveProvider: ImportProviderPlugin = {
  provider: 'google',
  label: 'Google Drive',
  manual: true,
  Panel: GdrivePanel,
}

export const gdriveManifest: PluginManifest = {
  id: 'builtin.import.gdrive',
  name: 'Google Drive 导入',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/import-gdrive.js',
  provides: [{ slot: 'import.provider', id: 'import.gdrive', contract: 1 }],
  permissions: { required: ['net:http'] },
}
