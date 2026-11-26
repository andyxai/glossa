/**
 * 插件运行记录：内存环，按插件 id 隔离，供设置页排错。
 *
 * 只记录宿主能观察到的事件（握手、日志、调用超时/失败、致命错误），
 * 不落库、不进助手提示词；frame 内未走 log 通道的异常宿主看不到。
 */

export type PluginDiagnosticKind = 'ready' | 'log' | 'call' | 'fatal'
export type PluginDiagnosticLevel = 'info' | 'warn' | 'error'

export interface PluginDiagnosticEvent {
  at: number
  pluginId: string
  level: PluginDiagnosticLevel
  kind: PluginDiagnosticKind
  message: string
}

export const PLUGIN_DIAGNOSTICS_LIMIT = 20
const MAX_MESSAGE_CHARS = 500

const events = new Map<string, PluginDiagnosticEvent[]>()
const listeners = new Set<() => void>()

const notify = (): void => {
  for (const listener of listeners) listener()
}

const normalizeMessage = (message: string): string => {
  const text = message.replace(/\s+/g, ' ').trim()
  return (text || '（空消息）').slice(0, MAX_MESSAGE_CHARS)
}

export const recordPluginDiagnostic = (
  event: Omit<PluginDiagnosticEvent, 'at' | 'message'> & {
    at?: number
    message: string
  },
): void => {
  const list = events.get(event.pluginId) ?? []
  list.push({
    at: event.at ?? Date.now(),
    pluginId: event.pluginId,
    level: event.level,
    kind: event.kind,
    message: normalizeMessage(event.message),
  })
  if (list.length > PLUGIN_DIAGNOSTICS_LIMIT) {
    list.splice(0, list.length - PLUGIN_DIAGNOSTICS_LIMIT)
  }
  events.set(event.pluginId, list)
  notify()
}

/** 最新在前，方便界面直接渲染。 */
export const listPluginDiagnostics = (pluginId: string): PluginDiagnosticEvent[] =>
  [...(events.get(pluginId) ?? [])].reverse()

export const clearPluginDiagnostics = (pluginId: string): void => {
  if (events.delete(pluginId)) notify()
}

export const subscribePluginDiagnostics = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 测试与开发热重载用；生产界面没有全量清空入口。 */
export const resetPluginDiagnostics = (): void => {
  events.clear()
  notify()
}
