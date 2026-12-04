import { useCallback, useEffect, useRef, useState } from 'react'
import { installReaderVoice, listReaderVoices, type ReaderVoice } from '../../lib/reader-platform'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'

export interface SpeechPreferences {
  voice: string | null
  rate: number
  minutes: number
  multilingual: boolean
}

const DEFAULTS: SpeechPreferences = { voice: null, rate: 1, minutes: 0, multilingual: true }

const normalize = (input: unknown): SpeechPreferences => {
  const value = input as Partial<SpeechPreferences> | null | undefined
  return {
    voice:
      typeof value?.voice === 'string' && value.voice.length > 0 && value.voice.length <= 256
        ? value.voice
        : DEFAULTS.voice,
    rate:
      typeof value?.rate === 'number' && value.rate >= 0.5 && value.rate <= 2
        ? value.rate
        : DEFAULTS.rate,
    minutes:
      typeof value?.minutes === 'number' &&
      Number.isInteger(value.minutes) &&
      value.minutes >= 0 &&
      value.minutes <= 120
        ? value.minutes
        : DEFAULTS.minutes,
    multilingual:
      typeof value?.multilingual === 'boolean' ? value.multilingual : DEFAULTS.multilingual,
  }
}

export function useSpeechPreferences() {
  const [preferences, setPreferences] = useState<SpeechPreferences | null>(null)
  const [voices, setVoices] = useState<ReaderVoice[] | null>(null)
  const [voiceProblem, setVoiceProblem] = useState<'engine' | 'install' | null>(null)
  const [saveError, setSaveError] = useState(false)
  const latest = useRef(DEFAULTS)
  const writes = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    let active = true
    void loadGlobalSetting('reader.speech')
      .then((value) => {
        if (!active) return
        latest.current = normalize(value)
        setPreferences(latest.current)
      })
      .catch(() => {
        if (!active) return
        setPreferences(DEFAULTS)
        setSaveError(true)
      })
    let revision = 0
    const refreshVoices = () => {
      const expected = ++revision
      void listReaderVoices()
        .then((result) => {
          if (!active || revision !== expected) return
          setVoices(result.status === 'ok' ? result.voices : [])
          setVoiceProblem(result.status === 'ok' ? null : 'engine')
        })
        .catch(() => {
          if (!active || revision !== expected) return
          setVoices([])
          setVoiceProblem('engine')
        })
    }
    refreshVoices()
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshVoices()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const update = useCallback((patch: Partial<SpeechPreferences>) => {
    const current = normalize({ ...latest.current, ...patch })
    latest.current = current
    setPreferences(current)
    setSaveError(false)
    writes.current = writes.current
      .then(() => saveSetting('reader.speech', 'global', current))
      .catch(() => setSaveError(true))
  }, [])

  const install = useCallback(async () => {
    try {
      await installReaderVoice()
    } catch {
      setVoiceProblem('install')
    }
  }, [])

  return { preferences, voices, voiceProblem, saveError, update, install }
}
