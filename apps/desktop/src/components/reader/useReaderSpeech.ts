import { useEffect, useRef, useState } from 'react'
import type { OpenedBook } from '@glossa/reader'
import { speakReaderText, stopReaderSpeech } from '../../lib/reader-platform'
import { type SpeechPreferences } from './speech-preferences'
import {
  clearSpokenRange,
  markSpokenRange,
  readerSpeechSegments,
  speechLanguage,
  type SpeechSegment,
  type SpeechSelection,
} from './speech-text'

type SpeechState = 'ready' | 'playing' | 'paused' | 'finished' | 'timed_out'
type SpeechProblem = 'engine' | 'voice' | 'empty' | 'speak'

interface Playback {
  view: OpenedBook['view']
  controller: AbortController
  iterator: AsyncGenerator<SpeechSegment>
  pending?: Promise<IteratorResult<SpeechSegment>>
  segment?: SpeechSegment
  spoken: boolean
  runId?: string
  deadline?: number
  timeout?: number
  highlight?: Range
}

const newRunId = () =>
  globalThis.crypto?.randomUUID?.() ?? `speech-${Date.now()}-${Math.random().toString(36).slice(2)}`

let pendingNativeStop = Promise.resolve()

const stopNative = (session?: string) => {
  if (!session) return
  pendingNativeStop = pendingNativeStop
    .then(() => stopReaderSpeech(session))
    .then(
      () => undefined,
      () => undefined,
    )
}

const dispose = (playback: Playback) => {
  playback.controller.abort()
  stopNative(playback.runId)
  if (playback.timeout !== undefined) window.clearTimeout(playback.timeout)
  clearSpokenRange(playback.highlight)
  void playback.iterator.return(undefined).catch(() => undefined)
}

const readSegment = async (playback: Playback): Promise<SpeechSegment | undefined> => {
  if (playback.segment) return playback.segment
  const pending = (playback.pending ??= playback.iterator.next())
  const value = await pending
  if (playback.pending === pending) {
    playback.pending = undefined
    playback.segment = value.done ? undefined : value.value
  }
  return value.done ? undefined : value.value
}

export function useReaderSpeech(
  opened: OpenedBook,
  format: string,
  bookLanguage: string | null,
  selection?: SpeechSelection,
) {
  const current = useRef<Playback | null>(null)
  const [state, setState] = useState<SpeechState>('ready')
  const [problem, setProblem] = useState<SpeechProblem | null>(null)

  const stop = (next: SpeechState = 'ready') => {
    if (current.current) dispose(current.current)
    current.current = null
    setState(next)
  }

  const pause = () => {
    const playback = current.current
    if (!playback?.runId) return
    const run = playback.runId
    playback.runId = undefined
    stopNative(run)
    setState('paused')
  }

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return
      pause()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (current.current) dispose(current.current)
      current.current = null
    }
  }, [])

  const play = async (preferences: SpeechPreferences) => {
    if (current.current?.runId) return
    setProblem(null)
    if (!current.current) {
      const controller = new AbortController()
      const playback: Playback = {
        view: opened.view,
        controller,
        iterator: readerSpeechSegments(opened, format, bookLanguage, controller.signal, selection),
        spoken: false,
      }
      if (preferences.minutes > 0) {
        const delay = preferences.minutes * 60_000
        playback.deadline = Date.now() + delay
        playback.timeout = window.setTimeout(() => {
          if (current.current === playback) stop('timed_out')
        }, delay)
      }
      current.current = playback
    }
    const playback = current.current
    if (playback.deadline && playback.deadline <= Date.now()) {
      stop('timed_out')
      return
    }
    const run = newRunId()
    playback.runId = run
    const active = () => current.current === playback && playback.runId === run
    setState('playing')
    try {
      await pendingNativeStop
      while (active()) {
        const segment = await readSegment(playback)
        if (!active()) return
        if (!segment) {
          stop(playback.spoken ? 'finished' : 'ready')
          if (!playback.spoken) setProblem('empty')
          return
        }
        const language = preferences.multilingual
          ? segment.language
          : preferences.voice
            ? null
            : speechLanguage('', null, bookLanguage)
        clearSpokenRange(playback.highlight)
        playback.highlight = segment.range
        // Losing a render frame must not interrupt speech playback.
        await markSpokenRange(playback.view, segment.range).catch(() => undefined)
        if (!active()) return
        const result = await speakReaderText({
          session: run,
          text: segment.text,
          language,
          voice: preferences.voice,
          rate: preferences.rate,
        })
        if (!active()) return
        if (result.status === 'completed') {
          playback.spoken = true
          playback.segment = undefined
        } else if (result.status === 'interrupted') {
          pause()
          return
        } else {
          pause()
          setProblem(
            result.status === 'engine_unavailable'
              ? 'engine'
              : result.status === 'voice_unavailable'
                ? 'voice'
                : 'speak',
          )
          return
        }
      }
    } catch {
      if (!active()) return
      pause()
      setProblem('speak')
    }
  }

  return {
    state,
    problem,
    play,
    pause,
    stop: () => {
      setProblem(null)
      stop()
    },
  }
}
