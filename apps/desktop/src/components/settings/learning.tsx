import { useI18n } from '../../lib/i18n'
import { useState, useEffect } from 'react'
import { loadLearningSettings, saveSetting } from '../../lib/settings'
import { messageOf } from './contracts.tsx'

export const LearningSection = () => {
  const { t } = useI18n()
  const [chapterPrompt, setChapterPrompt] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void loadLearningSettings()
      .then(({ quiz }) => {
        if (!cancelled) setChapterPrompt(quiz.chapterPrompt)
      })
      .catch((cause) => {
        if (!cancelled) setError(messageOf(cause))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const toggle = async (next: boolean) => {
    const previous = chapterPrompt
    setChapterPrompt(next)
    setBusy(true)
    setError(null)
    try {
      const { quiz } = await loadLearningSettings()
      await saveSetting('learning.quiz', 'global', { ...quiz, chapterPrompt: next })
    } catch (cause) {
      setChapterPrompt(previous)
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  if (chapterPrompt === null) {
    return <p className="settings-ai-loading">{error ?? t('正在读取学习设置…')}</p>
  }

  return (
    <div className="settings-capabilities">
      <div className="settings-toggle-block">
        <div className="settings-toggle-head">
          <h4>{t('章末检验提示')}</h4>
          <span>{chapterPrompt ? t('已开启') : t('已关闭')}</span>
        </div>
        <p className="settings-capabilities-note">
          {t('读完一章后在阅读器底部横排提示做一次章末检验，不遮住正文，约 20 秒后自动消失。')}
        </p>
        <div className="settings-capability-group">
          <label className="settings-capability-row">
            <span className="settings-capability-copy">
              <strong>{t('在章末提示检验')}</strong>
              <small>{t('关闭后阅读时不再出现提示；复习页仍能找到待检验的章节。')}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={chapterPrompt}
              disabled={busy}
              onChange={(event) => void toggle(event.target.checked)}
            />
          </label>
        </div>
        {error && (
          <div className="dialog-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
