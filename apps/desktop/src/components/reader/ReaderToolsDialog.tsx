import { useEffect, useState } from 'react'
import { isDesktopShell } from '../../lib/api'
import {
  ASK_TARGETS,
  DICTIONARY_TARGETS,
  desktopAskUrl,
  desktopDictionaryUrl,
} from '../../lib/desktop-reader-targets'
import { useI18n } from '../../lib/i18n'
import {
  lookupReaderText,
  openReaderChatGptApp,
  openReaderSearch,
  shareReaderQuestion,
} from '../../lib/reader-platform'
import { loadGlobalSetting } from '../../lib/settings'
import {
  buildWebSearchUrl,
  normalizeWebSearchSettings,
  webSearchProviders,
  type WebSearchProviderId,
  type WebSearchSettings,
} from '../../lib/web-search'
import { ConfirmDialog } from '../ConfirmDialog'
import './reader-tools.css'

interface Props {
  mode: 'search' | 'ask' | 'lookup'
  quote: string
  bookLanguage?: string | null
  beforeLeave(): Promise<void>
  onClose(): void
}

export function ReaderToolsDialog({ mode, quote, bookLanguage, beforeLeave, onClose }: Props) {
  const { t, locale } = useI18n()
  const search = mode === 'search'
  const ask = mode === 'ask'
  const desktop = isDesktopShell()
  const mac = desktop && /Macintosh/i.test(navigator.userAgent)
  const [target, setTarget] = useState(() =>
    ask ? 'chatgpt' : mac ? 'mac-dictionary' : 'wiktionary',
  )
  const [editable, setEditable] = useState(() =>
    ask ? t('请解释这段文字的意思，并指出关键词。') : quote,
  )
  const [engine, setEngine] = useState<WebSearchProviderId | null>(null)
  const [settings, setSettings] = useState<WebSearchSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!search) return
    let active = true
    void loadGlobalSetting('reader.webSearch')
      .catch(() => null)
      .then((raw) => {
        if (!active) return
        const next = normalizeWebSearchSettings(raw)
        setSettings(next)
        setEngine(next.defaultProviderId)
      })
    return () => {
      active = false
    }
  }, [search])

  const title = search ? t('网页搜索') : ask ? t('去其他 App 提问') : t('用其他词典打开')
  const payload = ask ? `${editable.trim()}\n\n${quote}` : editable.trim()

  const submit = async () => {
    if (busy || (search && !engine)) return
    if (!editable.trim()) {
      setError(ask ? t('问题不能为空') : t('请输入搜索词'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (desktop && ask) {
        try {
          await navigator.clipboard.writeText(payload)
          setCopied(true)
        } catch {
          setError(t('复制失败，请手动选择后复制'))
          return
        }
      }
      await beforeLeave()
      if (engine && search) {
        const url = buildWebSearchUrl(engine, payload, bookLanguage, locale, settings)
        if (!url) throw new Error('invalid_url')
        await openReaderSearch(url)
        onClose()
      } else if (ask) {
        if (!desktop) await shareReaderQuestion(payload, title)
        else if (target === 'chatgpt-app') await openReaderChatGptApp()
        else {
          const url = desktopAskUrl(target)
          if (!url) throw new Error('invalid_target')
          await openReaderSearch(url)
        }
      } else {
        if (!desktop || target === 'mac-dictionary') await lookupReaderText(payload, title)
        else {
          const url = desktopDictionaryUrl(target, payload, bookLanguage, locale)
          if (!url) throw new Error('invalid_target')
          await openReaderSearch(url)
        }
      }
    } catch (cause) {
      const errorCode = cause instanceof Error ? cause.message : String(cause)
      setError(
        desktop && ask && target === 'chatgpt-app' && errorCode === 'app_unavailable'
          ? t('无法打开 ChatGPT 桌面版，请改用网页版。')
          : search
            ? t('无法打开浏览器')
            : ask
              ? t('无法打开其他应用')
              : t('没有可打开的外部词典'),
      )
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload)
      setCopied(true)
      setError(null)
    } catch {
      setError(t('复制失败，请手动选择后复制'))
    }
  }

  return (
    <ConfirmDialog
      open
      title={title}
      description={
        search
          ? t('查询词会发送给所选搜索引擎。')
          : ask
            ? desktop
              ? t('问题和选文会复制到剪贴板。打开目标后，可以粘贴并发送。')
              : t('问题和选中的原文会发送给你选择的应用。')
            : t('查词内容会发送给你选择的应用。')
      }
      confirmLabel={
        search
          ? t('打开搜索结果')
          : desktop
            ? ask
              ? t('复制并打开')
              : t('打开词典')
            : t('选择应用')
      }
      confirmDisabled={search && !engine}
      cancelLabel={t('关闭')}
      busy={busy}
      error={error}
      onCancel={onClose}
      onConfirm={() => void submit()}
    >
      <div className="reader-tools-fields">
        <label>
          <span>{ask ? t('编辑问题') : t('搜索词')}</span>
          <textarea
            dir="auto"
            rows={3}
            value={editable}
            disabled={busy}
            onChange={(event) => {
              setEditable(event.target.value)
              setCopied(false)
            }}
          />
        </label>
        {search ? (
          <label>
            <span>{t('搜索引擎')}</span>
            <select
              disabled={!engine || busy}
              value={engine ?? 'google'}
              onChange={(event) =>
                setEngine(
                  webSearchProviders(settings).find(({ id }) => id === event.target.value)?.id ??
                    'google',
                )
              }
            >
              {webSearchProviders(settings).map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {'template' in provider ? provider.label : t(provider.label)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            {desktop && (
              <label>
                <span>{ask ? t('提问应用') : t('外部词典')}</span>
                <select
                  value={target}
                  disabled={busy}
                  onChange={(event) => setTarget(event.target.value)}
                >
                  {mac &&
                    (ask ? (
                      <option value="chatgpt-app">{t('ChatGPT 桌面版')}</option>
                    ) : (
                      <option value="mac-dictionary">{t('macOS 词典')}</option>
                    ))}
                  {(ask ? ASK_TARGETS : DICTIONARY_TARGETS).map(({ id, name }) => (
                    <option key={id} value={id}>
                      {t(name)}
                      {ask && ` · ${t('网页版')}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {ask && <blockquote dir="auto">{quote}</blockquote>}
          </>
        )}
        <button
          type="button"
          className="dialog-button"
          disabled={busy || !editable.trim()}
          onClick={() => void copy()}
        >
          {copied ? t('已复制') : ask ? t('复制问题') : t('复制搜索词')}
        </button>
      </div>
    </ConfirmDialog>
  )
}
