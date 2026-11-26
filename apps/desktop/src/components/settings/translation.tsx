import {
  type GlossaryEntry,
  type TranslationSettings,
  loadTranslationSettings,
  normalizeGlossary,
  saveTranslationSettings,
  clearTranslationCache,
  TRANSLATION_TARGETS,
} from '../../services/translation'
import { useI18n } from '../../lib/i18n'
import { useContext, useState, useEffect } from 'react'
import { hasBookSetting, deleteSetting } from '../../lib/settings'
import { platformCapabilities } from '../../lib/capabilities'
import { SettingsScopeContext, messageOf } from './contracts.tsx'

const GLOSSARY_PLACEHOLDER =
  '每行一条：原文 = 译文\n例如：attention = 注意力\n空行与 # 开头的行会被忽略'

const parseGlossaryDraft = (draft: string): GlossaryEntry[] => {
  const entries: GlossaryEntry[] = []
  for (const line of draft.split('\n')) {
    const raw = line.trim()
    if (!raw || raw.startsWith('#')) continue
    const match = raw.match(/^(.*?)\s*(?:=>|=|→|\t)\s*(.*)$/)
    if (!match) continue
    const source = match[1].trim()
    const target = match[2].trim()
    if (!source || !target) continue
    entries.push({ source, target })
  }
  return entries
}

const glossaryDraft = (settings: TranslationSettings): string =>
  settings.glossary.entries.map((entry) => `${entry.source} = ${entry.target}`).join('\n')

export const TranslationSection = () => {
  const { t } = useI18n()
  const scope = useContext(SettingsScopeContext)
  const [scopeChoice, setScopeChoice] = useState<'global' | 'book'>(
    scope.bookId ? 'book' : 'global',
  )
  const useBook = scopeChoice === 'book' && Boolean(scope.bookId)
  const storageScope = useBook ? (scope.bookId as string) : 'global'
  const [settings, setSettings] = useState<TranslationSettings | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [hasOverride, setHasOverride] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [loaded, override] = await Promise.all([
          loadTranslationSettings(useBook ? scope.bookId : null),
          hasBookSetting('translate.target', scope.bookId),
        ])
        if (cancelled) return
        setSettings(loaded)
        setDraft(glossaryDraft(loaded))
        setHasOverride(override)
      } catch (cause) {
        if (!cancelled) setError(messageOf(cause))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [useBook, scope.bookId])

  const save = async () => {
    if (!settings) return
    setBusy('settings')
    setError(null)
    setNotice(null)
    try {
      const next: TranslationSettings = {
        ...settings,
        glossary: normalizeGlossary({ version: 1, entries: parseGlossaryDraft(draft) }),
      }
      await saveTranslationSettings(next, storageScope)
      setSettings(next)
      setDraft(glossaryDraft(next))
      setHasOverride(await hasBookSetting('translate.target', scope.bookId))
      setNotice(
        useBook
          ? t('翻译设置已保存到本书，术语表 {count} 条。', {
              count: next.glossary.entries.length,
            })
          : t('翻译设置已保存到全局，术语表 {count} 条。', {
              count: next.glossary.entries.length,
            }),
      )
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const clearOverride = async () => {
    if (!scope.bookId) return
    setBusy('scope')
    setError(null)
    setNotice(null)
    try {
      await deleteSetting('translate.target', scope.bookId)
      const loaded = await loadTranslationSettings(scope.bookId)
      setSettings(loaded)
      setDraft(glossaryDraft(loaded))
      setHasOverride(false)
      setNotice(t('已清除本书覆盖，恢复使用全局翻译设置。'))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  const clearCache = async () => {
    setBusy('cache')
    setError(null)
    setNotice(null)
    try {
      const removed = await clearTranslationCache()
      setNotice(t('已清除 {count} 条本机译文缓存。', { count: removed }))
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(null)
    }
  }

  if (!settings) {
    return <p className="settings-ai-loading">{t('正在读取翻译设置…')}</p>
  }

  return (
    <div className="settings-ai">
      <div className="settings-ai-block">
        <div className="settings-slot-head">
          <h4>{t('语言')}</h4>
          <label className="settings-slot-scope">
            <span>{t('作用范围')}</span>
            <select
              value={useBook ? 'book' : 'global'}
              disabled={busy !== null}
              onChange={(event) =>
                setScopeChoice(event.target.value === 'book' ? 'book' : 'global')
              }
            >
              <option value="global">{t('全局')}</option>
              {scope.bookId && (
                <option value="book">
                  {scope.bookTitle ? t('本书：{title}', { title: scope.bookTitle }) : t('本书')}
                </option>
              )}
            </select>
          </label>
        </div>
        <div className="ai-grid">
          <label className="ai-field">
            <span>{t('目标语言')}</span>
            <select
              value={settings.targetLang}
              disabled={busy !== null}
              onChange={(event) =>
                setSettings((current) =>
                  current ? { ...current, targetLang: event.target.value } : current,
                )
              }
            >
              {TRANSLATION_TARGETS.map((target) => (
                <option key={target.value} value={target.value}>
                  {target.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="settings-ai-note">
          {t(
            '目标语言默认跟随系统语言；原文与目标语言相同时，划词动作会变成「查含义」而不是翻译。',
          )}
        </p>
        <p className="settings-ai-note">
          {platformCapabilities().fullBookTranslation
            ? t(
                '划词、按章与全文翻译都使用「AI 服务」中配置的服务商。本地 Ollama / LM Studio 勾选「无需 Key」即可离线使用；目标语言支持本书覆盖，术语表始终全局共享。',
              )
            : t(
                '划词与按章翻译都使用「AI 服务」中配置的在线服务商；目标语言支持本书覆盖，术语表始终全局共享。',
              )}
          {hasOverride && !useBook ? t('本书仍有覆盖，会继续优先生效。') : ''}
        </p>
        {hasOverride && scope.bookId && (
          <div className="ai-actions">
            <button
              type="button"
              className="ghost-button"
              disabled={busy !== null}
              onClick={() => void clearOverride()}
            >
              {t('清除本书覆盖')}
            </button>
          </div>
        )}
      </div>

      <div className="settings-ai-block">
        <h4>{t('术语表')}</h4>
        <textarea
          className="settings-translate-glossary"
          value={draft}
          disabled={busy !== null}
          placeholder={t(GLOSSARY_PLACEHOLDER)}
          aria-label={t('翻译术语表')}
          onChange={(event) => setDraft(event.target.value)}
        />
        <p className="settings-ai-note">
          {t('术语表在翻译时写入提示词，并参与缓存版本号：改术语后同一段落会重新翻译。')}
        </p>
      </div>

      <div className="settings-ai-block">
        <h4>{t('本机缓存')}</h4>
        <div className="ai-actions">
          <button
            type="button"
            className="dialog-button"
            disabled={busy !== null}
            onClick={() => void clearCache()}
          >
            {busy === 'cache' ? t('清理中…') : t('清除译文缓存')}
          </button>
        </div>
        <p className="settings-ai-note">
          {t('译文只缓存在本机数据库；缓存键包含原文、语言、模型、提示词版本与术语表版本。')}
        </p>
      </div>

      <div className="ai-actions">
        <button
          type="button"
          className="dialog-button primary"
          disabled={busy !== null}
          onClick={() => void save()}
        >
          {busy === 'settings' ? t('保存中…') : t('保存翻译设置')}
        </button>
      </div>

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
