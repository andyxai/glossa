import { useEffect, useState } from 'react'
import { useI18n } from '../../lib/i18n'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'
import { isAndroidShell, isDesktopShell } from '../../lib/api'
import { SpeechSettings } from '../reader/ReaderSpeechPanel'
import {
  normalizeWebSearchSettings,
  parseWebSearchTemplate,
  webSearchProviders,
  WIKIPEDIA_LANGUAGES,
  type CustomWebSearchProvider,
  type WebSearchSettings,
} from '../../lib/web-search'

export const ReadingToolsSection = () => {
  const { t, locale } = useI18n()
  const [search, setSearch] = useState<WebSearchSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [customId, setCustomId] = useState<CustomWebSearchProvider['id'] | null>(null)
  const [label, setLabel] = useState('')
  const [template, setTemplate] = useState('')

  useEffect(() => {
    let active = true
    void loadGlobalSetting('reader.webSearch')
      .then((search) => {
        if (!active) return
        setSearch(normalizeWebSearchSettings(search))
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [])

  const save = async (update: () => Promise<void>) => {
    setBusy(true)
    setError(false)
    try {
      await update()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  const saveSearch = async (next: WebSearchSettings) => {
    const normalized = normalizeWebSearchSettings(next)
    await saveSetting('reader.webSearch', 'global', normalized)
    setSearch(normalized)
  }

  const clearDraft = () => {
    setCustomId(null)
    setLabel('')
    setTemplate('')
  }

  const target = parseWebSearchTemplate(template)
  const displayNames = new Intl.DisplayNames([locale], { type: 'language' })

  return (
    <div className="settings-ai" aria-busy={busy}>
      {error && <p role="alert">{t('无法读取或保存阅读工具设置')}</p>}
      <div className="settings-ai-block">
        <h4>{t('网页搜索')}</h4>
        <label className="ai-field">
          <span>{t('默认搜索引擎')}</span>
          <select
            disabled={!search || busy}
            value={search?.defaultProviderId ?? 'google'}
            onChange={(event) => {
              const provider = webSearchProviders(search).find(
                ({ id }) => id === event.target.value,
              )
              if (search && provider)
                void save(() => saveSearch({ ...search, defaultProviderId: provider.id }))
            }}
          >
            {webSearchProviders(search).map((provider) => (
              <option key={provider.id} value={provider.id}>
                {'template' in provider ? provider.label : t(provider.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="ai-field">
          <span>{t('维基百科站点语言')}</span>
          <select
            disabled={!search || busy}
            value={search?.wikipediaLanguage ?? 'auto'}
            onChange={(event) => {
              const wikipediaLanguage = event.target.value
              if (search) void save(() => saveSearch({ ...search, wikipediaLanguage }))
            }}
          >
            <option value="auto">{t('自动')}</option>
            {[...WIKIPEDIA_LANGUAGES].map((tag) => (
              <option key={tag} value={tag}>
                {displayNames.of(tag)}
              </option>
            ))}
          </select>
        </label>
        {search && (
          <details>
            <summary>{t('自定义搜索引擎')}</summary>
            {search.customProviders.map((provider) => (
              <div className="settings-ai-actions" key={provider.id}>
                <span>{provider.label}</span>
                <button
                  type="button"
                  className="ghost-button"
                  disabled={busy}
                  onClick={() => {
                    setCustomId(provider.id)
                    setLabel(provider.label)
                    setTemplate(provider.template)
                  }}
                >
                  {t('编辑')}
                </button>
                <button
                  type="button"
                  className="ghost-button"
                  disabled={busy}
                  onClick={() =>
                    void save(async () => {
                      await saveSearch({
                        ...search,
                        customProviders: search.customProviders.filter(
                          ({ id }) => id !== provider.id,
                        ),
                      })
                      if (customId === provider.id) clearDraft()
                    })
                  }
                >
                  {t('移除')}
                </button>
              </div>
            ))}
            <label className="ai-field">
              <span>{t('引擎名称')}</span>
              <input
                value={label}
                disabled={busy}
                maxLength={80}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
            <label className="ai-field">
              <span>{t('搜索网址模板')}</span>
              <input
                dir="ltr"
                value={template}
                disabled={busy}
                maxLength={2048}
                placeholder="https://example.org/search?q={text}"
                onChange={(event) => setTemplate(event.target.value)}
              />
            </label>
            {target ? (
              <p className="settings-ai-note">
                {t('搜索将发往 {host}', { host: target.url.host })}
              </p>
            ) : (
              <p className="settings-ai-note">
                {t('使用 HTTPS 地址，在查询参数中填写 {text} 作为搜索词。')}
              </p>
            )}
            <div className="settings-ai-actions">
              <button
                type="button"
                className="ghost-button"
                disabled={
                  busy ||
                  !label.trim() ||
                  !target ||
                  (!customId && search.customProviders.length >= 32)
                }
                onClick={() =>
                  void save(async () => {
                    const entry: CustomWebSearchProvider = {
                      id: customId ?? `custom:${crypto.randomUUID()}`,
                      label,
                      template,
                    }
                    await saveSearch({
                      ...search,
                      customProviders: [
                        ...search.customProviders.filter(({ id }) => id !== customId),
                        entry,
                      ],
                    })
                    clearDraft()
                  })
                }
              >
                {t('保存')}
              </button>
              {customId && (
                <button type="button" className="ghost-button" disabled={busy} onClick={clearDraft}>
                  {t('取消')}
                </button>
              )}
            </div>
          </details>
        )}
      </div>
      {(isDesktopShell() || isAndroidShell()) && (
        <div className="settings-ai-block">
          <h4>{t('系统朗读')}</h4>
          <SpeechSettings />
        </div>
      )}
    </div>
  )
}
