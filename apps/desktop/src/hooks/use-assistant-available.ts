import { useEffect, useState } from 'react'
import { assistantProvider } from '../services/assistant/provider.ts'
import { PLUGIN_SETTINGS_CHANGED } from '../lib/plugins'

/** 助手入口随 action.ask 提供方启停实时出现或消失。 */
export const useAssistantAvailable = (): boolean => {
  const [available, setAvailable] = useState(() => assistantProvider() !== undefined)

  useEffect(() => {
    const update = () => setAvailable(assistantProvider() !== undefined)
    update()
    window.addEventListener(PLUGIN_SETTINGS_CHANGED, update)
    return () => window.removeEventListener(PLUGIN_SETTINGS_CHANGED, update)
  }, [])

  return available
}
