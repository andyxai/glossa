import { useEffect, useRef, useState } from 'react'
import { isAndroidShell, isDesktopShell } from '../../lib/api'
import {
  applyReadingWindow,
  normalizeReadingWindow,
  type ReadingWindowSettings,
} from '../../lib/reader-platform'
import { loadGlobalSetting, saveSetting } from '../../lib/settings'

let windowUpdates = Promise.resolve()

const apply = (settings: ReadingWindowSettings) => {
  windowUpdates = windowUpdates.then(() => applyReadingWindow(settings)).catch(() => undefined)
}

export function useReadingWindow(allowImmersive: boolean) {
  const android = isAndroidShell()
  const desktop = isDesktopShell()
  const key = android ? 'reader.androidDisplay' : 'reader.desktopDisplay'
  const supported = android || desktop
  const [value, setValue] = useState<ReadingWindowSettings | null>(null)
  const writes = useRef(Promise.resolve())

  useEffect(() => {
    if (!supported) return
    let active = true
    void loadGlobalSetting(key)
      .catch(() => null)
      .then((raw) => {
        if (active) setValue(normalizeReadingWindow(raw))
      })
    return () => {
      active = false
      apply({ immersive: false, brightness: null })
    }
  }, [key, supported])

  useEffect(() => {
    if (!value) return
    const applyCurrent = () => {
      apply({
        immersive: value.immersive && allowImmersive,
        brightness: android ? value.brightness : null,
      })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') applyCurrent()
    }
    applyCurrent()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [allowImmersive, android, value])

  const update = (next: ReadingWindowSettings) => {
    setValue(next)
    writes.current = writes.current
      .then(() => saveSetting(key, 'global', next))
      .catch(() => undefined)
  }

  const previewBrightness = (brightness: number | null) => {
    setValue((current) => (current ? { ...current, brightness } : current))
  }

  return value
    ? { value, update, previewBrightness, desktopBrightness: desktop ? value.brightness : null }
    : null
}
