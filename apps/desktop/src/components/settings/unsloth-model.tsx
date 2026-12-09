import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import { messageOf } from './contracts'

interface Status {
  installSupported: boolean
  installed: boolean
  running: boolean
}

export function UnslothModelCard({ onConfigure }: { onConfigure(): void }) {
  const { t } = useI18n()
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState<'install' | 'start' | null>(null)
  const [error, setError] = useState<string>()

  useEffect(() => {
    let active = true
    const refresh = () => {
      void invoke<Status>('unsloth_status')
        .then((next) => {
          if (active) setStatus(next)
        })
        .catch((cause) => {
          if (active) setError(messageOf(cause))
        })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [])

  const run = async (action: 'install' | 'start') => {
    setBusy(action)
    setError(undefined)
    try {
      await invoke(action === 'install' ? 'unsloth_install' : 'unsloth_start')
      setStatus(await invoke<Status>('unsloth_status'))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="settings-ai-block ai-runner-card">
      <div className="ai-runner-heading">
        <h4>Unsloth Studio</h4>
        {status && (
          <span className={status.running ? 'is-running' : undefined}>
            {t(status.running ? '运行中' : status.installed ? '已安装' : '未安装')}
          </span>
        )}
      </div>
      <p className="settings-ai-note">
        {t('在 Unsloth Studio 下载并加载模型，再把模型名称和 API Key 填到 Glossa。')}
      </p>
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="ai-actions">
        {status?.installed ? (
          <button
            type="button"
            className={status.running ? 'dialog-button' : 'dialog-button primary'}
            disabled={Boolean(busy)}
            onClick={() => void run('start')}
          >
            {t('打开 Unsloth Studio')}
          </button>
        ) : status?.installSupported ? (
          <button
            type="button"
            className="dialog-button primary"
            disabled={Boolean(busy)}
            onClick={() => void run('install')}
          >
            {t(busy === 'install' ? '正在安装 Unsloth…' : '安装 Unsloth')}
          </button>
        ) : null}
        <button
          type="button"
          className={status?.running ? 'dialog-button primary' : 'dialog-button'}
          disabled={Boolean(busy)}
          onClick={onConfigure}
        >
          {t('配置 Unsloth')}
        </button>
      </div>
    </section>
  )
}
