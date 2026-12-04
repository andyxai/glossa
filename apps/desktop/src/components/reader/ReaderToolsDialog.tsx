import { useEffect, useState } from 'react'
import { isAndroidShell, isDesktopShell } from '../../lib/api'
import {
  ASK_TARGETS,
  DICTIONARY_TARGETS,
  desktopAskUrl,
  desktopDictionaryUrl,
} from '../../lib/desktop-reader-targets'
import { useI18n } from '../../lib/i18n'
import {
  ANDROID_ASK_APPS,
  installedReaderAskApps,
  lookupReaderText,
  openReaderChatGptApp,
  openReaderSearch,
  shareReaderQuestion,
  type AndroidAskApp,
} from '../../lib/reader-platform'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'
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

const androidAskTarget = (value: unknown) =>
  value === 'system' ? value : ANDROID_ASK_APPS.find(({ id }) => id === value)?.id

export function ReaderToolsDialog({ mode, quote, bookLanguage, beforeLeave, onClose }: Props) {
  const { t, locale } = useI18n()
  const search = mode === 'search'
  const ask = mode === 'ask'
  const desktop = isDesktopShell()
  const androidAsk = ask && isAndroidShell()
  const mac = desktop && /Macintosh/i.test(navigator.userAgent)
  const [target, setTarget] = useState(() =>
    ask ? (androidAsk ? '' : 'chatgpt') : mac ? 'mac-dictionary' : 'wiktionary',
  )
  const [savedTarget, setSavedTarget] = useState<ReturnType<typeof androidAskTarget> | null>(null)
  const [installed, setInstalled] = useState<AndroidAskApp[] | 'error' | null>(null)
  const [choosingTarget, setChoosingTarget] = useState(false)
  const [editable, setEditable] = useState(() =>
    ask && quote ? t('请解释这段文字的意思，并指出关键词。') : quote,
  )
  const [engine, setEngine] = useState<WebSearchProviderId | null>(null)
  const [settings, setSettings] = useState<WebSearchSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!androidAsk) return
    let active = true
    void loadGlobalSetting('reader.externalAskTarget')
      .catch(() => undefined)
      .then((saved) => {
        if (!active) return
        const preferred = androidAskTarget(saved)
        setSavedTarget(preferred)
        setTarget(preferred ?? '')
        setChoosingTarget(!preferred)
      })
    let request = 0
    const refreshInstalled = () => {
      const current = ++request
      void installedReaderAskApps()
        .catch(() => 'error' as const)
        .then((result) => {
          if (active && current === request) setInstalled(result)
        })
    }
    const onVisibilityChange = () => {
      if (!document.hidden) refreshInstalled()
    }
    refreshInstalled()
    window.addEventListener('focus', refreshInstalled)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      active = false
      window.removeEventListener('focus', refreshInstalled)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [androidAsk])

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
  const payload = ask && quote ? `${editable.trim()}\n\n${quote}` : editable.trim()
  const nativeTarget = androidAskTarget(target)
  const isInstalled = (app: AndroidAskApp) => Array.isArray(installed) && installed.includes(app)
  const targetReady =
    !androidAsk ||
    (savedTarget !== null &&
      (nativeTarget === 'system' || Boolean(nativeTarget && isInstalled(nativeTarget))))
  const unavailable =
    nativeTarget &&
    nativeTarget !== 'system' &&
    Array.isArray(installed) &&
    !isInstalled(nativeTarget)
  const showTargetOptions = choosingTarget || unavailable || installed === 'error'
  const systemLabel = t('使用系统分享菜单')
  const targetName = ANDROID_ASK_APPS.find(({ id }) => id === nativeTarget)?.name

  const submit = async () => {
    if (busy || !targetReady || (search && !engine)) return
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
        if (!desktop) {
          if (androidAsk && nativeTarget && savedTarget !== nativeTarget) {
            try {
              await saveSetting('reader.externalAskTarget', 'global', nativeTarget)
              setSavedTarget(nativeTarget)
              setChoosingTarget(false)
            } catch {
              setError(t('无法保存设置'))
              return
            }
          }
          await shareReaderQuestion(payload, title, nativeTarget)
          if (androidAsk && nativeTarget !== 'system') onClose()
        } else if (target === 'chatgpt-app') await openReaderChatGptApp()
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
      if (androidAsk && errorCode === 'app_unavailable') {
        setInstalled((previous) =>
          Array.isArray(previous) ? previous.filter((app) => app !== nativeTarget) : previous,
        )
        setChoosingTarget(true)
      }
      setError(
        desktop && ask && target === 'chatgpt-app' && errorCode === 'app_unavailable'
          ? t('无法打开 ChatGPT 桌面版，请改用网页版。')
          : androidAsk && errorCode === 'app_unavailable'
            ? t('找不到所选应用。请安装后重试，或选择其他应用。')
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
      panelClassName={androidAsk ? 'reader-ask-dialog' : undefined}
      description={
        search
          ? t('查询词会发送给所选搜索引擎。')
          : ask
            ? desktop
              ? t('问题和选文会复制到剪贴板。打开目标后，可以粘贴并发送。')
              : androidAsk
                ? t('应用支持文本分享时会接收问题和选文。否则会复制文本并打开应用，可粘贴后发送。')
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
            : androidAsk && nativeTarget && nativeTarget !== 'system'
              ? t('打开提问应用')
              : t('选择应用')
      }
      confirmDisabled={!targetReady || (search && !engine) || (androidAsk && !editable.trim())}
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
            rows={androidAsk ? 2 : 3}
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
            {androidAsk &&
              (savedTarget === null || (installed === null && nativeTarget !== 'system') ? (
                <p role="status">{t('正在检测本机提问应用…')}</p>
              ) : showTargetOptions ? (
                <fieldset className="reader-ask-apps" disabled={busy}>
                  <legend>{t('选择默认提问应用')}</legend>
                  <p>
                    {installed === 'error'
                      ? t('无法检测本机应用，可以使用系统分享菜单。')
                      : unavailable
                        ? t('默认应用已不可用，请重新选择。')
                        : t('确认后记住此选项，下次可以直接使用。')}
                  </p>
                  {ANDROID_ASK_APPS.map(({ id, name }) => (
                    <label key={id}>
                      <input
                        type="radio"
                        name="reader-ask-target"
                        value={id}
                        checked={target === id}
                        disabled={!isInstalled(id)}
                        onChange={() => {
                          setTarget(id)
                          setError(null)
                        }}
                      />
                      <span>{t(name)}</span>
                      {Array.isArray(installed) && (
                        <small>{t(isInstalled(id) ? '已安装' : '未安装')}</small>
                      )}
                    </label>
                  ))}
                  <label>
                    <input
                      type="radio"
                      name="reader-ask-target"
                      value="system"
                      checked={target === 'system'}
                      onChange={() => {
                        setTarget('system')
                        setError(null)
                      }}
                    />
                    <span>{systemLabel}</span>
                  </label>
                </fieldset>
              ) : (
                <div className="reader-ask-default">
                  <span>
                    {t('默认提问应用')} <strong>{targetName ? t(targetName) : systemLabel}</strong>
                  </span>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={() => setChoosingTarget(true)}
                  >
                    {t('更改提问应用')}
                  </button>
                </div>
              ))}
            {ask && quote && <blockquote dir="auto">{quote}</blockquote>}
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
