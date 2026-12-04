import { useLayoutEffect, useRef } from 'react'
import { isAndroidShell } from '../lib/api'

const priorities = { app: 0, reader: 1, panel: 2, menu: 3, dialog: 4 }

type BackHandler = () => boolean
const handlers: { priority: number; handle: BackHandler }[] = []

declare global {
  interface Window {
    __glossaAndroidBack?: () => boolean
  }
}

export function useAndroidBack(priority: keyof typeof priorities, handle: BackHandler) {
  const current = useRef(handle)
  useLayoutEffect(() => {
    current.current = handle
  }, [handle])

  useLayoutEffect(() => {
    if (!isAndroidShell()) return
    const entry = { priority: priorities[priority], handle: () => current.current() }
    handlers.push(entry)
    window.__glossaAndroidBack = () =>
      handlers
        .slice()
        .reverse()
        .sort((a, b) => b.priority - a.priority)
        .some(({ handle }) => handle())
    return () => {
      handlers.splice(handlers.indexOf(entry), 1)
      if (!handlers.length) delete window.__glossaAndroidBack
    }
  }, [priority])
}
