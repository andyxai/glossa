import {
  type AiProviderKind,
  type AiProviderEntry,
  type AiSettings,
  providerAllowedOnPlatform,
  hasAiKey,
  loadAiSettings,
  normalizeAiProviders,
  saveAiProviders,
  saveAiBudget,
  saveAiAssistant,
  setAiKey,
  deleteAiKey,
  type AiPresetId,
  AI_PRESETS,
  AI_PRESET_IDS,
  AI_PROVIDER_KINDS,
  AI_PROVIDER_LIMIT,
} from '../../services/ai/settings.ts'
import { useI18n } from '../../lib/i18n'
import { useContext, useState, useEffect } from 'react'
import {
  type OllamaStatus,
  detectOllama,
  OLLAMA_PROVIDER_ID,
  OLLAMA_BASE_URL,
} from '../../services/ai/ollama'
import { formatModelSize } from '../../lib/ollama-models'
import { isAndroidShell, isMobileShell } from '../../lib/api'
import { requestAiOnboarding } from '../../lib/ai-onboarding'
import { isLocalAiBaseUrl } from '../../lib/ai-policy'
import { platformProfile } from '../../lib/platform-profile.ts'
import { SettingsScopeContext, messageOf } from './contracts.tsx'
import { LocalModelCard } from './local-model.tsx'
import { AiSourcesSettings } from './ai-sources.tsx'

const PROVIDER_KIND_LABELS: Record<AiProviderKind, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}

const PROVIDER_ID = /^[A-Za-z0-9._-]{1,64}$/

const providerDraft = (): AiProviderEntry => ({
  id: '',
  kind: 'openai',
  model: '',
  baseUrl: '',
})

export const AiSection = () => {
  const { t } = useI18n()
  const android = isAndroidShell()
  const presetIds = android ? AI_PRESET_IDS.filter((id) => !AI_PRESETS[id].local) : AI_PRESET_IDS
  const scope = useContext(SettingsScopeContext)
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [keys, setKeys] = useState<Record<string, boolean>>({})
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState<AiProviderEntry>(providerDraft)
  const [draftKey, setDraftKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [ollama, setOllama] = useState<OllamaStatus | null>(null)

  const refreshOllama = async () => {
    const status = await detectOllama()
    setOllama(status)
    return status
  }

  const refreshKeys = async (providers: Record<string, AiProviderEntry>) => {
    const entries = await Promise.all(
      Object.keys(providers).map(async (id) => [id, await hasAiKey(id)] as const),
    )
    setKeys(Object.fromEntries(entries))
  }

  const reloadSettings = async () => {
    const loaded = await loadAiSettings()
    setSettings(loaded)
    await refreshKeys(loaded.providers)
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const loaded = await loadAiSettings()
        if (cancelled) return
        setSettings(loaded)
        await refreshKeys(loaded.providers)
      } catch (cause) {
        if (!cancelled) {
          setError(typeof cause === 'string' || cause instanceof Error ? messageOf(cause) : '')
        }
      }
    })()
    if (platformProfile().aiSources.includes('local')) {
      void detectOllama().then((status) => {
        if (!cancelled) setOllama(status)
      })
    }
    return () => {
      cancelled = true
    }
  }, [loadAttempt])

  const patchProvider = (id: string, patch: Partial<AiProviderEntry>) => {
    setSettings((current) =>
      current
        ? {
            ...current,
            providers: {
              ...current.providers,
              [id]: { ...current.providers[id], ...patch },
            },
          }
        : current,
    )
  }

  const addProvider = async () => {
    if (!settings) return
    const id = draft.id.trim()
    const model = draft.model.trim()
    if (!providerAllowedOnPlatform(draft)) {
      setError(t('移动端只支持在线 API 服务商；本地模型请在桌面端配置。'))
      return
    }
    if (!PROVIDER_ID.test(id)) {
      setError(t('服务商标识只能用字母、数字、点、下划线和短横线（1-64 位）。'))
      return
    }
    if (!model) {
      setError(t('请填写模型名称。'))
      return
    }
    if (settings?.providers[id]) {
      setError(t('服务商 {id} 已存在。', { id }))
      return
    }
    setError(null)
    const provider = { ...draft, id, model, baseUrl: draft.baseUrl?.trim() || undefined }
    if (android) {
      if (!draftKey.trim()) {
        setError(t('请先填写 API Key。'))
        return
      }
      if (!normalizeAiProviders({ [id]: provider })[id]) {
        setError(t('请检查模型名称和 HTTPS 服务地址。'))
        return
      }
      if (Object.keys(settings.providers).length >= AI_PROVIDER_LIMIT) {
        setError(t('最多可配置 {count} 个服务商。', { count: AI_PROVIDER_LIMIT }))
        return
      }
      setBusy('add-provider')
      setNotice(null)
      try {
        await setAiKey(id, draftKey)
        await saveAiProviders({ ...settings.providers, [id]: provider })
        setKeys((current) => ({ ...current, [id]: true }))
        setNotice(t('AI 设置已保存。'))
      } catch (cause) {
        setError(messageOf(cause))
        return
      } finally {
        setBusy(null)
      }
    }
    setSettings((current) =>
      current ? { ...current, providers: { ...current.providers, [id]: provider } } : current,
    )
    setDraft(providerDraft())
    setDraftKey('')
  }

  const removeProvider = (id: string) => {
    setSettings((current) => {
      if (!current) return current
      const providers = { ...current.providers }
      delete providers[id]
      return {
        ...current,
        providers,
        assistant:
          current.assistant.providerId === id
            ? { ...current.assistant, providerId: undefined }
            : current.assistant,
      }
    })
    setKeyDrafts((current) => {
      const next = { ...current }
      delete next[id]
      return next
    })
  }

  const save = async () => {
    if (!settings) return
    setBusy('settings')
    setError(null)
    setNotice(null)
    try {
      await saveAiProviders(settings.providers)
      await saveAiBudget(settings.budget)
      await saveAiAssistant(settings.assistant)
      setNotice(t('AI 设置已保存。'))
      await refreshKeys(settings.providers)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const saveKey = async (id: string) => {
    const key = (keyDrafts[id] ?? '').trim()
    if (!key) {
      setError(t('请先填写 API Key。'))
      return
    }
    setBusy(`key:${id}`)
    setError(null)
    setNotice(null)
    try {
      await setAiKey(id, key)
      setKeyDrafts((current) => ({ ...current, [id]: '' }))
      setKeys((current) => ({ ...current, [id]: true }))
      setNotice(t('已保存 {id} 的 API Key（存入系统钥匙串）。', { id }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const clearKey = async (id: string) => {
    setBusy(`key:${id}`)
    setError(null)
    setNotice(null)
    try {
      await deleteAiKey(id)
      setKeys((current) => ({ ...current, [id]: false }))
      setNotice(t('已删除 {id} 的 API Key。', { id }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  if (!settings) {
    if (error !== null) {
      return (
        <div className="settings-ai">
          <div className="dialog-error" role="alert">
            {t('无法读取：{error}', { error: error || t('未知错误') })}
          </div>
          <div className="ai-actions">
            <button
              type="button"
              className="dialog-button"
              onClick={() => {
                setError(null)
                setLoadAttempt((current) => current + 1)
              }}
            >
              {t('重试')}
            </button>
          </div>
        </div>
      )
    }
    return <p className="settings-ai-loading">{t('正在读取 AI 设置…')}</p>
  }

  const providers = Object.values(settings.providers).filter(providerAllowedOnPlatform)
  const ollamaChatModels = (ollama?.models ?? [])
    .filter((model) => model.capabilities.length === 0 || model.capabilities.includes('completion'))
    .sort((a, b) => b.size - a.size)
  const ollamaModelListId = ollamaChatModels.length > 0 ? 'ollama-model-options' : undefined

  const fillLocalOllama = () => {
    const id = settings.providers[OLLAMA_PROVIDER_ID]
      ? `${OLLAMA_PROVIDER_ID}-2`
      : OLLAMA_PROVIDER_ID
    setDraft({
      id,
      kind: 'openai',
      preset: 'ollama',
      model: ollamaChatModels[0]?.name ?? '',
      baseUrl: `${OLLAMA_BASE_URL}/v1`,
      noKey: true,
    })
    setError(null)
  }

  const sourcesSettings = (
    <AiSourcesSettings
      settings={settings}
      save={async (assistant) => {
        try {
          await saveAiAssistant(assistant)
          setSettings((current) => current && { ...current, assistant })
          setError(null)
        } catch (cause) {
          setError(messageOf(cause))
        }
      }}
    />
  )
  const feedback = (
    <>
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
    </>
  )
  return (
    <div className="settings-ai">
      {!android && sourcesSettings}
      {ollamaModelListId && (
        <datalist id={ollamaModelListId}>
          {ollamaChatModels.map((model) => (
            <option key={model.name} value={model.name}>
              {`${model.name} · ${formatModelSize(model.size)}`}
            </option>
          ))}
        </datalist>
      )}
      {!scope.bookId && !isMobileShell() && (
        <>
          <LocalModelCard
            onChanged={async () => {
              await reloadSettings()
              await refreshOllama()
            }}
          />
          <div className="settings-ai-block">
            <h4>{t('本机模型引导')}</h4>
            <p className="settings-ai-note">
              {t('重新检测本机 Ollama 并按硬件推荐一个模型；已配置的服务商与 API Key 不会丢失。')}
            </p>
            <button type="button" className="dialog-button" onClick={requestAiOnboarding}>
              {t('重新运行 AI 引导')}
            </button>
          </div>
        </>
      )}
      <div className="settings-ai-block">
        <h4>{t('服务商')}</h4>
        {!android && (
          <p className="settings-ai-note">
            {isMobileShell()
              ? t('移动端只支持在线 API 服务商；本地模型请在桌面端配置。')
              : t('填写服务商提供的地址与 API Key；本机服务选「无需 Key」并填本机地址。')}
          </p>
        )}
        {!isMobileShell() && (
          <div className="settings-ai-note">
            <span>
              {!ollama?.running
                ? t('未检测到本机 Ollama 服务，启动后点「重新检测本机服务」。')
                : ollamaChatModels.length > 0
                  ? t('已检测到本机 Ollama（{count} 个模型），本地服务商的模型名可从下拉选择。', {
                      count: ollamaChatModels.length,
                    })
                  : t('已检测到本机 Ollama，但还没有可对话的模型，可在上方「本地模型」里下载。')}
            </span>{' '}
            <button
              type="button"
              className="dialog-button"
              disabled={busy !== null}
              onClick={() => void refreshOllama()}
            >
              {t('重新检测本机服务')}
            </button>
          </div>
        )}
        {providers.length === 0 && (
          <p className="settings-ai-empty">
            {t('还没有服务商。添加后助手才能发起请求；不配置时助手保持关闭。')}
          </p>
        )}
        {providers.map((provider) => (
          <div key={provider.id} className="ai-provider">
            <div className="ai-provider-head">
              <strong>{provider.id}</strong>
              <span className={`ai-key-state${keys[provider.id] ? ' is-set' : ''}`}>
                {provider.noKey
                  ? t('无需 Key')
                  : keys[provider.id]
                    ? t('Key 已保存')
                    : t('未保存 Key')}
              </span>
              <button
                type="button"
                className="dialog-button danger ai-remove"
                onClick={() => removeProvider(provider.id)}
                disabled={busy !== null}
              >
                {t('移除')}
              </button>
            </div>
            <div className="ai-grid">
              <label className="ai-field">
                <span>{t('预设')}</span>
                <select
                  value={provider.preset ?? ''}
                  disabled={busy !== null}
                  onChange={(event) => {
                    const preset = event.target.value as AiPresetId | ''
                    patchProvider(
                      provider.id,
                      preset
                        ? {
                            preset,
                            kind: AI_PRESETS[preset].kind,
                            baseUrl: '',
                            ...(AI_PRESETS[preset].local ? { noKey: true } : {}),
                          }
                        : { preset: undefined },
                    )
                  }}
                >
                  <option value="">{t('自定义')}</option>
                  {presetIds.map((id) => (
                    <option key={id} value={id}>
                      {AI_PRESETS[id].label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ai-field">
                <span>{t('类型')}</span>
                <select
                  value={provider.kind}
                  disabled={busy !== null || Boolean(provider.preset)}
                  onChange={(event) =>
                    patchProvider(provider.id, {
                      kind: event.target.value as AiProviderKind,
                    })
                  }
                >
                  {AI_PROVIDER_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(PROVIDER_KIND_LABELS[kind])}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ai-field">
                <span>{t('模型')}</span>
                <input
                  value={provider.model}
                  disabled={busy !== null}
                  placeholder={t('例如 gpt-4o-mini')}
                  list={isLocalAiBaseUrl(provider.baseUrl) ? ollamaModelListId : undefined}
                  onChange={(event) => patchProvider(provider.id, { model: event.target.value })}
                />
              </label>
              <label className="ai-field">
                <span>{t('快速模型（可选）')}</span>
                <input
                  value={provider.modelFast ?? ''}
                  disabled={busy !== null}
                  placeholder={t('缺省同主模型')}
                  onChange={(event) =>
                    patchProvider(provider.id, {
                      modelFast: event.target.value || undefined,
                    })
                  }
                />
              </label>
              <label className="ai-field ai-field-wide">
                <span>{t('Base URL（可选）')}</span>
                <input
                  value={provider.baseUrl ?? ''}
                  disabled={busy !== null}
                  placeholder={
                    android ? 'https://…/v1' : t('https://…/v1；本地填 http://127.0.0.1:11434/v1')
                  }
                  onChange={(event) => patchProvider(provider.id, { baseUrl: event.target.value })}
                />
              </label>
            </div>
            {!isMobileShell() && (
              <label className="ai-toggle">
                <input
                  type="checkbox"
                  checked={provider.noKey === true}
                  disabled={busy !== null}
                  onChange={(event) => patchProvider(provider.id, { noKey: event.target.checked })}
                />
                <span>{t('本地模型，无需 API Key')}</span>
              </label>
            )}
            {provider.noKey ? (
              <p className="ai-key-none">
                {isMobileShell()
                  ? t('移动端只支持在线 API 服务商；本地模型请在桌面端配置。')
                  : t('请求不会带鉴权头；适用于 Ollama、LM Studio、vLLM 等本机服务。')}
              </p>
            ) : (
              <div className="ai-key-row">
                <input
                  type="password"
                  autoComplete="off"
                  value={keyDrafts[provider.id] ?? ''}
                  disabled={busy !== null}
                  placeholder={keys[provider.id] ? t('已保存，输入新值可替换') : t('粘贴 API Key')}
                  aria-label={t('{id} 的 API Key', { id: provider.id })}
                  onChange={(event) =>
                    setKeyDrafts((current) => ({
                      ...current,
                      [provider.id]: event.target.value,
                    }))
                  }
                />
                <button
                  type="button"
                  className="dialog-button"
                  disabled={busy !== null || !(keyDrafts[provider.id] ?? '').trim()}
                  onClick={() => void saveKey(provider.id)}
                >
                  {t('保存 Key')}
                </button>
                {keys[provider.id] && (
                  <button
                    type="button"
                    className="dialog-button danger"
                    disabled={busy !== null}
                    onClick={() => void clearKey(provider.id)}
                  >
                    {t('删除 Key')}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}

        <div className="ai-provider ai-provider-new">
          <div className="ai-provider-head">
            <strong>{t('新增服务商')}</strong>
          </div>
          <div className="ai-grid">
            <label className="ai-field">
              <span>{t('标识')}</span>
              <input
                value={draft.id}
                disabled={busy !== null}
                placeholder={t('例如 my-openai')}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, id: event.target.value }))
                }
              />
            </label>
            <label className="ai-field">
              <span>{t('预设')}</span>
              <select
                value={draft.preset ?? ''}
                disabled={busy !== null}
                onChange={(event) => {
                  const preset = event.target.value as AiPresetId | ''
                  setDraft((current) =>
                    preset
                      ? {
                          ...current,
                          preset,
                          kind: AI_PRESETS[preset].kind,
                          baseUrl: '',
                          ...(AI_PRESETS[preset].local ? { noKey: true } : {}),
                        }
                      : { ...current, preset: undefined },
                  )
                }}
              >
                <option value="">{t('自定义')}</option>
                {presetIds.map((id) => (
                  <option key={id} value={id}>
                    {AI_PRESETS[id].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ai-field">
              <span>{t('类型')}</span>
              <select
                value={draft.kind}
                disabled={busy !== null || Boolean(draft.preset)}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    kind: event.target.value as AiProviderKind,
                  }))
                }
              >
                {AI_PROVIDER_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(PROVIDER_KIND_LABELS[kind])}
                  </option>
                ))}
              </select>
            </label>
            <label className="ai-field">
              <span>{t('模型')}</span>
              <input
                value={draft.model}
                disabled={busy !== null}
                placeholder={t('例如 claude-3-5-sonnet')}
                list={isLocalAiBaseUrl(draft.baseUrl) ? ollamaModelListId : undefined}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, model: event.target.value }))
                }
              />
            </label>
            {!android && (
              <label className="ai-field">
                <span>{t('快速模型（可选）')}</span>
                <input
                  value={draft.modelFast ?? ''}
                  disabled={busy !== null}
                  placeholder={t('缺省同主模型')}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      modelFast: event.target.value || undefined,
                    }))
                  }
                />
              </label>
            )}
            <label className="ai-field ai-field-wide">
              <span>{t('Base URL（可选）')}</span>
              <input
                value={draft.baseUrl ?? ''}
                disabled={busy !== null}
                placeholder={
                  android ? 'https://…/v1' : t('https://…/v1；本地填 http://127.0.0.1:11434/v1')
                }
                onChange={(event) =>
                  setDraft((current) => ({ ...current, baseUrl: event.target.value }))
                }
              />
            </label>
            {android && (
              <label className="ai-field ai-field-wide">
                <span>API Key</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={draftKey}
                  disabled={busy !== null}
                  placeholder={t('粘贴 API Key')}
                  onChange={(event) => setDraftKey(event.target.value)}
                />
              </label>
            )}
          </div>
          {!isMobileShell() && (
            <label className="ai-toggle">
              <input
                type="checkbox"
                checked={draft.noKey === true}
                disabled={busy !== null}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, noKey: event.target.checked }))
                }
              />
              <span>{t('本地模型，无需 API Key')}</span>
            </label>
          )}
          <div className="ai-actions">
            <button
              type="button"
              className={android ? 'dialog-button primary' : 'dialog-button'}
              disabled={busy !== null}
              onClick={() => void addProvider()}
            >
              {busy === 'add-provider' ? t('保存中…') : android ? t('保存服务商') : t('添加')}
            </button>
            {ollamaChatModels.length > 0 && (
              <button
                type="button"
                className="dialog-button"
                disabled={busy !== null}
                onClick={fillLocalOllama}
              >
                {t('填入本机 Ollama')}
              </button>
            )}
          </div>
        </div>
        {android && feedback}
      </div>

      {android && sourcesSettings}
      <div className="settings-ai-block">
        <h4>{t('调用上限')}</h4>
        <div className="ai-grid">
          <label className="ai-field">
            <span>{t('云端模型每日调用上限（次，0 为不限）')}</span>
            <input
              type="number"
              min={0}
              step={1}
              value={settings.budget.dailyCalls}
              disabled={busy !== null}
              onChange={(event) =>
                setSettings((current) =>
                  current
                    ? {
                        ...current,
                        budget: {
                          ...current.budget,
                          dailyCalls: Number(event.target.value),
                        },
                      }
                    : current,
                )
              }
            />
          </label>
        </div>
        <p className="settings-ai-note">
          {t(
            '各服务商计费方式不同，应用无法得知实际花费，只统计云端请求次数；本机模型不占用每日上限。当天达到上限后会停止继续调用；可在这里调高，或设为 0 表示不限。',
          )}
        </p>
      </div>

      <div className="settings-ai-block">
        <h4>{t('助手')}</h4>
        <p className="settings-ai-note">
          {t('任务默认来源优先。选择「沿用默认 AI 服务」时使用这里的服务商。')}
        </p>
        <div className="ai-grid">
          <label className="ai-field">
            <span>{t('默认服务商')}</span>
            <select
              value={
                providers.some((provider) => provider.id === settings.assistant.providerId)
                  ? settings.assistant.providerId
                  : ''
              }
              disabled={busy !== null}
              onChange={(event) =>
                setSettings((current) =>
                  current
                    ? {
                        ...current,
                        assistant: {
                          ...current.assistant,
                          providerId: event.target.value || undefined,
                        },
                      }
                    : current,
                )
              }
            >
              <option value="">{t('按标识排序的第一个')}</option>
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.id}
                </option>
              ))}
            </select>
          </label>
          <label className="ai-field">
            <span>{t('模型覆盖（可选）')}</span>
            <input
              value={settings.assistant.model ?? ''}
              disabled={busy !== null}
              placeholder={t('留空用服务商模型')}
              onChange={(event) =>
                setSettings((current) =>
                  current
                    ? {
                        ...current,
                        assistant: {
                          ...current.assistant,
                          model: event.target.value || undefined,
                        },
                      }
                    : current,
                )
              }
            />
          </label>
          <label className="ai-field">
            <span>{t('单次工具步数上限')}</span>
            <input
              type="number"
              min={1}
              max={32}
              value={settings.assistant.maxSteps}
              disabled={busy !== null}
              onChange={(event) =>
                setSettings((current) =>
                  current
                    ? {
                        ...current,
                        assistant: {
                          ...current.assistant,
                          maxSteps: Number(event.target.value),
                        },
                      }
                    : current,
                )
              }
            />
          </label>
        </div>
      </div>

      <div className="ai-actions">
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy !== null}
          onClick={() => void save()}
        >
          {busy === 'settings' ? t('保存中…') : t('保存 AI 设置')}
        </button>
      </div>

      {!android && feedback}
      <p className="settings-ai-note">
        {t('API Key 只写入系统钥匙串，不进入数据库或备份；调用上限与模型配置保存在本机。')}
      </p>
    </div>
  )
}
