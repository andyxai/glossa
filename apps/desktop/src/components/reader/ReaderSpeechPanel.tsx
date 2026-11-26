import type { OpenedBook } from '@glossa/reader'
import { useI18n } from '../../lib/i18n'
import { CloseIcon } from '../icons'
import { PanelHeader } from '../ui'
import { useSpeechPreferences } from './speech-preferences'
import { useReaderSpeech } from './useReaderSpeech'
import type { SpeechSelection } from './speech-text'
import './reader-speech.css'

const TIMER_MINUTES = [0, 1, 5, 10, 15, 30, 45, 60]

function SpeechFields({
  model,
  playing = false,
  timerLocked = false,
}: {
  model: ReturnType<typeof useSpeechPreferences>
  playing?: boolean
  timerLocked?: boolean
}) {
  const { t, locale, formattingLocale } = useI18n()
  const { preferences, voices, voiceProblem, saveError, update, install } = model
  const languages = new Intl.DisplayNames([locale], { type: 'language' })
  const numbers = new Intl.NumberFormat(formattingLocale, { maximumFractionDigits: 2 })
  const linux = /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)
  if (!preferences) return <p role="status">{t('加载中…')}</p>
  const known = voices?.some(({ id }) => id === preferences.voice) ?? false
  const counts = new Map<string, number>()
  const timers = TIMER_MINUTES.includes(preferences.minutes)
    ? TIMER_MINUTES
    : [...TIMER_MINUTES, preferences.minutes].sort((a, b) => a - b)
  return (
    <>
      {voiceProblem === 'engine' && <p role="alert">{t('无法连接系统朗读引擎')}</p>}
      {voiceProblem === 'install' && <p role="alert">{t('请安装系统朗读语音后再试。')}</p>}
      {linux && voiceProblem === 'engine' && (
        <p>{t('Linux 需要安装 eSpeak NG 或 eSpeak 才能朗读。')}</p>
      )}
      {voices?.length === 0 && !voiceProblem && <p role="status">{t('当前没有可用的朗读语音')}</p>}
      {saveError && <p role="alert">{t('无法保存朗读设置')}</p>}
      <fieldset className="reader-speech-fields" disabled={playing}>
        <label className="ai-field">
          <span>{t('语音')}</span>
          <select
            value={known ? (preferences.voice ?? '') : ''}
            disabled={voices === null}
            onChange={(event) => update({ voice: event.target.value || null })}
          >
            <option value="">{t('自动选择可用语音')}</option>
            {voices?.map((voice) => {
              const number = (counts.get(voice.language) ?? 0) + 1
              counts.set(voice.language, number)
              let name = voice.language
              try {
                name = languages.of(voice.language) ?? voice.language
              } catch {
                /* Keep the engine-provided label for an unknown tag. */
              }
              return (
                <option key={voice.id} value={voice.id} title={voice.id}>
                  {name} · {voice.name || numbers.format(number)}
                  {voice.network ? ` · ${t('需要网络')}` : ''}
                </option>
              )
            })}
          </select>
        </label>
        <label className="ai-field">
          <span>
            {t('语速')} · {numbers.format(preferences.rate)}×
          </span>
          <input
            type="range"
            min={0.5}
            max={2}
            step={0.05}
            value={preferences.rate}
            onChange={(event) => update({ rate: Number(event.target.value) })}
          />
        </label>
        <label className="ai-field">
          <span>{t('定时停止')}</span>
          <select
            value={preferences.minutes}
            disabled={timerLocked}
            onChange={(event) => update({ minutes: Number(event.target.value) })}
          >
            {timers.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0 ? t('关闭定时') : t('{count} 分钟', { count: minutes })}
              </option>
            ))}
          </select>
        </label>
        <label className="reader-speech-checkbox">
          <input
            type="checkbox"
            checked={preferences.multilingual}
            onChange={(event) => update({ multilingual: event.target.checked })}
          />
          {t('多语言朗读')}
        </label>
      </fieldset>
      {!linux && (
        <button
          type="button"
          className="ghost-button"
          disabled={playing}
          onClick={() => void install()}
        >
          {t('安装系统语音')}
        </button>
      )}
    </>
  )
}

export function SpeechSettings() {
  return <SpeechFields model={useSpeechPreferences()} />
}

const problemLabels = {
  engine: '无法连接系统朗读引擎',
  voice: '当前没有可用的朗读语音',
  empty: '没有可朗读的文字',
  speak: '朗读中断，请重试或换一种语音。',
}

export function ReaderSpeechPanel({
  opened,
  format,
  bookLanguage,
  selection,
  available,
  onClose,
}: {
  opened: OpenedBook
  format: string
  bookLanguage: string | null
  selection?: SpeechSelection
  available: boolean
  onClose(): void
}) {
  const { t } = useI18n()
  const model = useSpeechPreferences()
  const playback = useReaderSpeech(opened, format, bookLanguage, selection)
  const playing = playback.state === 'playing'
  const paused = playback.state === 'paused'

  return (
    <section className="reader-speech" aria-label={t('系统朗读')}>
      <PanelHeader
        title={t('系统朗读')}
        actions={
          <button
            type="button"
            className="ui-icon-button"
            aria-label={t('关闭朗读')}
            onClick={onClose}
          >
            <CloseIcon width={18} height={18} />
          </button>
        }
      />
      {selection && (
        <p className="reader-speech-selection" dir="auto">
          {selection.text}
        </p>
      )}
      {!available && <p role="status">{t('没有可朗读的文字')}</p>}
      {playback.problem && <p role="alert">{t(problemLabels[playback.problem])}</p>}
      {playback.state === 'finished' && <p role="status">{t('朗读已完成')}</p>}
      {playback.state === 'timed_out' && <p role="status">{t('朗读已定时停止')}</p>}
      <div className="reader-speech-actions">
        {playing ? (
          <button type="button" className="primary-button" onClick={playback.pause}>
            {t('暂停朗读')}
          </button>
        ) : (
          <button
            type="button"
            className="primary-button"
            disabled={!model.preferences || !available}
            onClick={() => model.preferences && void playback.play(model.preferences)}
          >
            {paused ? t('继续朗读') : t('开始朗读')}
          </button>
        )}
        {(playing || paused) && (
          <button type="button" className="ghost-button" onClick={playback.stop}>
            {t('停止朗读')}
          </button>
        )}
      </div>
      <details>
        <summary>{t('朗读设置')}</summary>
        <SpeechFields model={model} playing={playing} timerLocked={playing || paused} />
      </details>
    </section>
  )
}
