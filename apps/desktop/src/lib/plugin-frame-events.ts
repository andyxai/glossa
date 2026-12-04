import { events } from '@glossa/core'
import { isKnownTopic, type PluginManifest } from '@glossa/plugin-api'

const MAX_TOPICS = 16
const MAX_TOPIC_LENGTH = 128
const SUBSCRIBE_PERMISSION = 'events:subscribe'
const SCOPED_PREFIX = `${SUBSCRIBE_PERMISSION}:`

export interface SubscribedFrameEvent {
  topic: string
  payload: unknown
  at: number
  bookId: string | null
}

export type FrameEventSink = (event: SubscribedFrameEvent) => void

export type FrameEventSubscribeResult =
  | { ok: true; topics: string[] }
  | { ok: false; code: 'PERMISSION_DENIED' | 'INVALID_INPUT'; message: string }

export interface FrameEventBridgeOptions {
  manifest: Pick<PluginManifest, 'permissions'>
  send: FrameEventSink
  /** 测试注入用；缺省用 core 的 events.subscribe。 */
  subscribe?: (
    pattern: string,
    handler: (event: SubscribedFrameEvent) => void,
  ) => { dispose(): void }
}

export interface FrameEventBridge {
  subscribe(input: unknown): FrameEventSubscribeResult
  dispose(): void
  /** 当前生效的订阅模式（去重后），测试与诊断用。 */
  patterns(): string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const denial = (message: string): FrameEventSubscribeResult => ({
  ok: false,
  code: 'PERMISSION_DENIED',
  message,
})

const invalid = (message: string): FrameEventSubscribeResult => ({
  ok: false,
  code: 'INVALID_INPUT',
  message,
})

/** 通用权限放行全部；作用域权限只能覆盖精确主题或 `<domain>.*` 前缀。 */
const covered = (topic: string, granted: readonly string[]): boolean => {
  if (granted.includes(SUBSCRIBE_PERMISSION)) return true
  return granted.some((permission) => {
    if (!permission.startsWith(SCOPED_PREFIX)) return false
    const scope = permission.slice(SCOPED_PREFIX.length)
    if (!scope) return false
    return scope === topic || (scope.endsWith('.*') && topic.startsWith(scope.slice(0, -1)))
  })
}

const parseTopics = (
  input: unknown,
): { ok: true; topics: string[] } | { ok: false; message: string } => {
  if (!isRecord(input) || !Array.isArray(input.topics)) {
    return { ok: false, message: '参数必须是包含 topics 数组的对象' }
  }
  const raw = input.topics
  if (raw.length < 1 || raw.length > MAX_TOPICS) {
    return { ok: false, message: `topics 需包含 1–${MAX_TOPICS} 个主题` }
  }
  const topics: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, message: '事件主题必须是字符串' }
    const topic = item.trim()
    if (!topic) return { ok: false, message: '事件主题不能为空' }
    if (topic.length > MAX_TOPIC_LENGTH) {
      return { ok: false, message: `事件主题不能超过 ${MAX_TOPIC_LENGTH} 个字符` }
    }
    if (!isKnownTopic(topic)) {
      return { ok: false, message: `未登记的事件主题：${topic}` }
    }
    topics.push(topic)
  }
  return { ok: true, topics: [...new Set(topics)] }
}

export const createFrameEventBridge = (options: FrameEventBridgeOptions): FrameEventBridge => {
  const granted = Array.isArray(options.manifest.permissions?.required)
    ? options.manifest.permissions.required
    : []
  const subscriptions = new Map<string, { dispose(): void }>()
  let disposed = false

  const subscribeFn =
    options.subscribe ??
    ((pattern, handler) =>
      events.subscribe(pattern, (event) =>
        handler({
          topic: event.topic,
          payload: event.payload,
          at: event.at,
          bookId: event.bookId,
        }),
      ))

  const handler = (event: SubscribedFrameEvent): void => {
    if (disposed) return
    try {
      options.send({
        topic: event.topic,
        payload: event.payload,
        at: event.at,
        bookId: event.bookId,
      })
    } catch {
      // 插件界面出错不应反噬宿主的事件总线，继续投递后续事件。
    }
  }

  return {
    subscribe(input: unknown): FrameEventSubscribeResult {
      if (disposed) return invalid('插件帧已卸载，无法订阅事件')
      const parsed = parseTopics(input)
      if (!parsed.ok) return invalid(parsed.message)
      const missing = parsed.topics.find((topic) => !covered(topic, granted))
      if (missing !== undefined) {
        return denial(`缺少事件订阅权限：${missing}`)
      }
      const created: string[] = []
      try {
        for (const topic of parsed.topics) {
          if (subscriptions.has(topic)) continue
          const disposable = subscribeFn(topic, handler)
          subscriptions.set(topic, disposable)
          created.push(topic)
        }
      } catch (error) {
        for (const topic of created) {
          const disposable = subscriptions.get(topic)
          subscriptions.delete(topic)
          disposable?.dispose()
        }
        return invalid(`事件订阅失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return { ok: true, topics: parsed.topics }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      for (const disposable of subscriptions.values()) disposable.dispose()
      subscriptions.clear()
    },
    patterns(): string[] {
      return [...subscriptions.keys()]
    },
  }
}
