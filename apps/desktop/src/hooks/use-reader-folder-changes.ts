import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listReaderFolders,
  refreshReaderFolders,
  type ReaderScanFolder,
} from '../lib/reader-platform'

const CHECK_INTERVAL_MS = 60_000

export function useReaderFolderChanges(enabled: boolean, mayScan: boolean) {
  const [folders, setFolders] = useState<ReaderScanFolder[]>([])
  const lastCheck = useRef(0)
  const checking = useRef(false)

  const reload = useCallback(async () => {
    if (!enabled) return
    try {
      setFolders(await listReaderFolders())
    } catch {
      // Retain alerts from the last successful query.
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) return
    void reload()
  }, [enabled, reload])

  useEffect(() => {
    if (!enabled || !mayScan) return
    const check = async () => {
      if (document.visibilityState !== 'visible' || checking.current) return
      const now = Date.now()
      if (now - lastCheck.current < CHECK_INTERVAL_MS) return
      lastCheck.current = now
      checking.current = true
      try {
        setFolders(await refreshReaderFolders())
      } catch {
        // A provider can be offline while earlier discoveries remain available.
      } finally {
        checking.current = false
      }
    }
    const onVisible = () => void check()
    void check()
    const timer = window.setInterval(onVisible, CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, mayScan])

  return { folders, reload }
}
