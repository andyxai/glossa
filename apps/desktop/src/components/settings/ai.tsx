import {
  type AiProviderKind,
  type AiProviderEntry,
  type AiAssistantSetting,
  type AiSettings,
  providerAllowedOnPlatform,
  hasAiKey,
  loadAiSettings,
  normalizeAiProviders,
  normalizeAiBudget,
  normalizeAiAssistant,
  pickAiProvider,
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
import { useState, useEffect, useId, useRef, type SetStateAction } from 'react'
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
import { messageOf } from './contracts.tsx'
import { LocalModelCard } from './local-model.tsx'
import { AiSourcesSettings } from './ai-sources.tsx'
import { CheckIcon, ChevronRightIcon, PlusIcon } from '../icons'
import { FormSelect } from '../ui/FormSelect'
import { tabNavigationIndex } from '../ui/dialog'
import { UnslothModelCard } from './unsloth-model'
import './ai-settings.css'

const PROVIDER_KIND_LABELS: Record<AiProviderKind, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Gemini',
}

const PROVIDER_ID = /^[A-Za-z0-9._-]{1,64}$/
type ModelTab = 'local' | 'remote'
const modelTabIds = ['local', 'remote'] as const

const providerTab = (provider: AiProviderEntry): ModelTab =>
  isLocalAiBaseUrl(provider.baseUrl || (provider.preset ? AI_PRESETS[provider.preset].baseUrl : ''))
    ? 'local'
    : 'remote'

const providerTabs = (settings: AiSettings) =>
  Object.fromEntries(
    Object.values(settings.providers).map((provider) => [provider.id, providerTab(provider)]),
  )

const providerDraft = (): AiProviderEntry => ({
  id: '',
  kind: 'openai',
  model: '',
  baseUrl: '',
})

export const AiSection = () => {
  const { t } = useI18n()
  const android = isAndroidShell()
  const mobile = isMobileShell()
  const [modelTab, setModelTab] = useState<ModelTab>('remote')
  const [localOpened, setLocalOpened] = useState(false)
  const [locations, setLocations] = useState<Record<string, ModelTab>>({})
  const tabId = useId()
  const localTab = modelTab === 'local'
  const presetIds = AI_PRESET_IDS.filter((id) => Boolean(AI_PRESETS[id].local) === localTab)
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [savedSettings, setSavedSettings] = useState<AiSettings | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [keys, setKeys] = useState<Record<string, boolean>>({})
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [drafts, setDrafts] = useState(() => ({ local: providerDraft(), remote: providerDraft() }))
  const draft = drafts[modelTab]
  const setDraft = (next: SetStateAction<AiProviderEntry>) => {
    setDrafts((current) => ({
      ...current,
      [modelTab]: typeof next === 'function' ? next(current[modelTab]) : next,
    }))
  }
  const newProviderRef = useRef<HTMLDetailsElement>(null)
  const [newProviderOpen, setNewProviderOpen] = useState(false)
  const [addedProvider, setAddedProvider] = useState<string>()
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
    setSavedSettings(loaded)
    setLocations(providerTabs(loaded))
    await refreshKeys(loaded.providers)
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const loaded = await loadAiSettings()
        if (cancelled) return
        setSettings(loaded)
        setSavedSettings(loaded)
        setLocations(providerTabs(loaded))
        const preferred = pickAiProvider(loaded)
        if (!mobile && preferred && providerTab(preferred.provider) === 'local') {
          setModelTab('local')
          setLocalOpened(true)
        }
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
  }, [loadAttempt, mobile])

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
    if (Object.keys(settings.providers).length >= AI_PROVIDER_LIMIT) {
      setError(t('最多可配置 {count} 个服务商。', { count: AI_PROVIDER_LIMIT }))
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
      setBusy('add-provider')
      setNotice(null)
      try {
        await setAiKey(id, draftKey)
        await saveAiProviders({ ...settings.providers, [id]: provider })
        setSavedSettings(
          (current) =>
            current && { ...current, providers: { ...settings.providers, [id]: provider } },
        )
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
    setLocations((current) => ({ ...current, [id]: modelTab }))
    setDraft(providerDraft())
    setDraftKey('')
    setAddedProvider(id)
    setNewProviderOpen(false)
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
    setNotice(null)
    const validProviders = normalizeAiProviders(settings.providers)
    const invalidProvider = Object.keys(settings.providers).find((id) => !validProviders[id])
    if (invalidProvider) {
      changeModelTab(locations[invalidProvider] ?? providerTab(settings.providers[invalidProvider]))
      setAddedProvider(invalidProvider)
      setError(t('请检查服务商 {id} 的模型名称和服务地址。', { id: invalidProvider }))
      return
    }
    setBusy('settings')
    setError(null)
    try {
      await saveAiProviders(validProviders)
      await saveAiBudget(settings.budget)
      await saveAiAssistant(settings.assistant)
      const applied = {
        providers: validProviders,
        budget: normalizeAiBudget(settings.budget),
        assistant: normalizeAiAssistant(settings.assistant),
      }
      setSettings(applied)
      setSavedSettings(applied)
      setLocations(providerTabs(applied))
      setNotice(t('AI 设置已保存。'))
      await refreshKeys(settings.providers)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  function changeModelTab(tab: ModelTab) {
    setModelTab(tab)
    if (tab === 'local') setLocalOpened(true)
  }

  const saveCliPaths = async (cliPaths: NonNullable<AiAssistantSetting['cliPaths']>) => {
    setBusy('cli-path')
    try {
      const persisted = await loadAiSettings()
      await saveAiAssistant({ ...persisted.assistant, cliPaths })
      setSavedSettings(
        (current) => current && { ...current, assistant: { ...current.assistant, cliPaths } },
      )
      setSettings(
        (current) => current && { ...current, assistant: { ...current.assistant, cliPaths } },
      )
      setError(null)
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
  const savedDefaultId = savedSettings ? pickAiProvider(savedSettings)?.id : undefined
  const hasChanges = JSON.stringify(settings) !== JSON.stringify(savedSettings)
  const visibleProviders = providers.filter(
    (item) => (locations[item.id] ?? providerTab(item)) === modelTab,
  )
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

  const configureUnsloth = () => {
    const existing = visibleProviders.find((provider) => provider.preset === 'unsloth')
    if (existing) {
      setAddedProvider(existing.id)
      return
    }
    setDraft({
      ...providerDraft(),
      id: 'unsloth-local',
      preset: 'unsloth',
      baseUrl: AI_PRESETS.unsloth.baseUrl,
    })
    setNewProviderOpen(true)
    window.requestAnimationFrame(() => {
      newProviderRef.current?.querySelector('input')?.focus()
    })
  }

  const updateAssistant = (assistant: AiAssistantSetting) => {
    setSettings((current) => current && { ...current, assistant })
  }

  const automaticProvider = pickAiProvider({
    ...settings,
    assistant: { ...settings.assistant, providerId: undefined },
  })
  const defaultProvider = (
    <label className="ai-field ai-task-row">
      <span className="ai-task-info">
        <strong>{t('默认服务商')}</strong>
        <small className="ai-source-effective">
          {savedDefaultId
            ? t('当前使用：{source}', { source: savedDefaultId })
            : t('尚未配置 AI 服务')}
        </small>
      </span>
      <FormSelect
        aria-label={t('默认服务商')}
        value={
          providers.some((provider) => provider.id === settings.assistant.providerId)
            ? settings.assistant.providerId
            : ''
        }
        disabled={busy !== null}
        onChange={(event) =>
          updateAssistant({ ...settings.assistant, providerId: event.target.value || undefined })
        }
      >
        <option value="">
          {automaticProvider ? `${t('自动')} · ${automaticProvider.id}` : t('自动')}
        </option>
        {providers.map((provider) => (
          <option key={provider.id} value={provider.id}>
            {provider.id}
          </option>
        ))}
      </FormSelect>
    </label>
  )
  const feedback = (
    <>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      <p className="ai-save-status settings-ai-note" role="status">
        {hasChanges ? t('有未保存的更改') : notice}
      </p>
    </>
  )
  const localSetup = !mobile && localOpened && (
    <div className="ai-runner-list" hidden={!localTab}>
      <LocalModelCard
        onStatusChange={setOllama}
        onChanged={async () => {
          await reloadSettings()
          await refreshOllama()
        }}
      />
      <UnslothModelCard onConfigure={configureUnsloth} />
    </div>
  )
  const providerSection = (
    <div className="ai-provider-list">
      {visibleProviders.map((provider) => (
        <details
          key={provider.id}
          className="ai-provider ai-disclosure"
          open={addedProvider === provider.id || undefined}
          onToggle={(event) => {
            if (addedProvider === provider.id && !event.currentTarget.open)
              setAddedProvider(undefined)
          }}
        >
          <summary className="ai-provider-summary">
            <ChevronRightIcon width={16} height={16} aria-hidden="true" />
            <span className="ai-provider-name">
              <span className="ai-provider-title">
                <strong>{provider.id}</strong>
                {savedDefaultId === provider.id && (
                  <small className="ai-provider-default">
                    <CheckIcon width={12} height={12} aria-hidden="true" />
                    {t('当前默认')}
                  </small>
                )}
              </span>
              <span className="ai-provider-model">{provider.model}</span>
            </span>
            <span
              className={`ai-key-state${provider.noKey ? '' : keys[provider.id] ? ' is-set' : ' is-missing'}`}
            >
              {provider.noKey
                ? t('无需 Key')
                : keys[provider.id]
                  ? t('Key 已保存')
                  : t('未保存 Key')}
            </span>
          </summary>
          <div className="ai-disclosure-body">
            <div className="ai-grid">
              <label className="ai-field">
                <span>{t('预设')}</span>
                <FormSelect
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
                            baseUrl: AI_PRESETS[preset].local ? AI_PRESETS[preset].baseUrl : '',
                            noKey: AI_PRESETS[preset].noKey === true,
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
                </FormSelect>
              </label>
              <label className="ai-field">
                <span>{t('类型')}</span>
                <FormSelect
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
                </FormSelect>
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
                  placeholder={localTab ? AI_PRESETS.ollama.baseUrl : 'https://…/v1'}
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
                <span>{t('无需 Key')}</span>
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
                <label className="ai-field ai-key-entry">
                  <span>API Key</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={keyDrafts[provider.id] ?? ''}
                    disabled={busy !== null}
                    placeholder={
                      keys[provider.id] ? t('已保存，输入新值可替换') : t('粘贴 API Key')
                    }
                    aria-label={t('{id} 的 API Key', { id: provider.id })}
                    onChange={(event) =>
                      setKeyDrafts((current) => ({
                        ...current,
                        [provider.id]: event.target.value,
                      }))
                    }
                  />
                </label>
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
                    className="dialog-button ai-provider-remove"
                    disabled={busy !== null}
                    onClick={() => void clearKey(provider.id)}
                  >
                    {t('删除 Key')}
                  </button>
                )}
              </div>
            )}
            <div className="ai-actions ai-provider-actions">
              <button
                type="button"
                className="dialog-button ai-make-default"
                aria-pressed={settings.assistant.providerId === provider.id}
                disabled={
                  busy !== null ||
                  (settings.assistant.localOnly && providerTab(provider) === 'remote')
                }
                onClick={() => {
                  setNotice(null)
                  updateAssistant({ ...settings.assistant, providerId: provider.id })
                }}
              >
                {t(settings.assistant.providerId === provider.id ? '已选为默认' : '设为默认')}
              </button>
              <button
                type="button"
                className="dialog-button ai-provider-remove"
                onClick={() => removeProvider(provider.id)}
                disabled={busy !== null}
              >
                {t('移除')}
              </button>
            </div>
          </div>
        </details>
      ))}

      <details
        key={modelTab}
        ref={newProviderRef}
        className="ai-provider ai-provider-new ai-disclosure"
        open={newProviderOpen || (android && providers.length === 0) || undefined}
        onToggle={(event) => {
          if (newProviderOpen && !event.currentTarget.open) setNewProviderOpen(false)
        }}
      >
        <summary className="ai-provider-summary">
          <PlusIcon width={16} height={16} aria-hidden="true" />
          <strong>{t('新增服务商')}</strong>
        </summary>
        <div className="ai-disclosure-body">
          <div className="ai-grid">
            <label className="ai-field ai-field-wide">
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
              <FormSelect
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
                          baseUrl: AI_PRESETS[preset].local ? AI_PRESETS[preset].baseUrl : '',
                          noKey: AI_PRESETS[preset].noKey === true,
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
              </FormSelect>
            </label>
            <label className="ai-field">
              <span>{t('类型')}</span>
              <FormSelect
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
              </FormSelect>
            </label>
            <label className={android ? 'ai-field ai-field-wide' : 'ai-field'}>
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
                placeholder={localTab ? AI_PRESETS.ollama.baseUrl : 'https://…/v1'}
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
              <span>{t('无需 Key')}</span>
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
            {localTab && ollamaChatModels.length > 0 && (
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
      </details>
    </div>
  )

  return (
    <div className="settings-ai ai-settings-page" onChange={() => setNotice(null)}>
      {ollamaModelListId && (
        <datalist id={ollamaModelListId}>
          {ollamaChatModels.map((model) => (
            <option key={model.name} value={model.name}>
              {`${model.name} · ${formatModelSize(model.size)}`}
            </option>
          ))}
        </datalist>
      )}
      <AiSourcesSettings
        settings={settings}
        savedSettings={savedSettings ?? settings}
        defaultProvider={defaultProvider}
        disabled={busy !== null}
        showCli={localTab}
        onChange={updateAssistant}
        saveCliPaths={saveCliPaths}
      >
        {(cliSettings) => (
          <section className="settings-ai-block ai-model-settings">
            <header className="ai-section-heading ai-model-heading">
              <h3 className="ai-section-title">{t('服务商')}</h3>
              {!mobile && (
                <div className="ai-model-tabs" role="tablist" aria-label={t('服务商')}>
                  {modelTabIds.map((tab) => (
                    <button
                      key={tab}
                      id={`${tabId}-${tab}`}
                      type="button"
                      role="tab"
                      aria-selected={modelTab === tab}
                      aria-controls={`${tabId}-models`}
                      tabIndex={modelTab === tab ? 0 : -1}
                      onClick={() => changeModelTab(tab)}
                      onKeyDown={(event) => {
                        const index = tabNavigationIndex(
                          event.key,
                          modelTabIds.length,
                          modelTabIds.indexOf(tab),
                        )
                        if (index === null) return
                        event.preventDefault()
                        const next = modelTabIds[index]
                        changeModelTab(next)
                        document.getElementById(`${tabId}-${next}`)?.focus()
                      }}
                    >
                      {t(tab === 'local' ? '本地模型' : '远程服务')}
                    </button>
                  ))}
                </div>
              )}
            </header>
            <div
              className="ai-model-pane"
              id={`${tabId}-models`}
              role={mobile ? undefined : 'tabpanel'}
              aria-labelledby={mobile ? undefined : `${tabId}-${modelTab}`}
            >
              {localSetup}
              {providerSection}
              {cliSettings}
            </div>
          </section>
        )}
      </AiSourcesSettings>
      <details className="settings-ai-block ai-disclosure">
        <summary className="ai-section-title">
          <ChevronRightIcon width={16} height={16} aria-hidden="true" />
          {t('高级')}
        </summary>
        <div className="ai-disclosure-body">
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
          <p className="settings-ai-note">
            {t(
              '各服务商计费方式不同，应用无法得知实际花费，只统计云端请求次数；本机模型不占用每日上限。当天达到上限后会停止继续调用；可在这里调高，或设为 0 表示不限。',
            )}
          </p>
          <p className="settings-ai-note">
            {t('API Key 只写入系统钥匙串，不进入数据库或备份；调用上限与模型配置保存在本机。')}
          </p>
          {!mobile && (
            <div className="ai-actions ai-actions-start">
              <button type="button" className="dialog-button" onClick={requestAiOnboarding}>
                {t('重新运行 AI 引导')}
              </button>
            </div>
          )}
        </div>
      </details>

      <footer className="ai-settings-footer">
        {feedback}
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
      </footer>
    </div>
  )
}
