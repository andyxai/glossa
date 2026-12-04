import { EVENT_TOPICS, isKnownTopic } from '@glossa/plugin-api'
import type { Disposable } from './index.ts'

export interface AppEvent<T = unknown> {
  topic: string
  payload: T
  at: number
  bookId: string | null
}

export interface SubscribeOptions {
  onError?: (error: unknown) => void
}

interface Subscription {
  handler: (event: AppEvent) => void
  onError?: (error: unknown) => void
}

const matches = (pattern: string, topic: string): boolean =>
  pattern === topic || (pattern.endsWith('.*') && topic.startsWith(pattern.slice(0, -1)))

const EXACT_TOPICS = new Set<string>(EVENT_TOPICS)

/**
 * 旁听型事件总线：只广播内核事件，不承担插件间通信。
 * 订阅模式必须是已登记主题或 `<domain>.*`；未知主题直接失败。
 */
export class EventBus {
  readonly #subs = new Map<string, Set<Subscription>>()

  subscribe(
    pattern: string,
    handler: (event: AppEvent) => void,
    options: SubscribeOptions = {},
  ): Disposable {
    if (!isKnownTopic(pattern)) {
      throw new Error(`unknown event topic: ${pattern}`)
    }
    const subs = this.#subs.get(pattern) ?? new Set<Subscription>()
    const subscription: Subscription = { handler, onError: options.onError }
    subs.add(subscription)
    this.#subs.set(pattern, subs)

    let disposed = false
    return {
      dispose: () => {
        if (disposed) return
        disposed = true
        const current = this.#subs.get(pattern)
        current?.delete(subscription)
        if (current?.size === 0) this.#subs.delete(pattern)
      },
    }
  }

  emit<T>(topic: string, payload: T, options: { bookId?: string | null; at?: number } = {}): void {
    if (!EXACT_TOPICS.has(topic)) {
      throw new Error(`cannot emit unknown event topic: ${topic}`)
    }
    const event: AppEvent<T> = {
      topic,
      payload,
      at: options.at ?? Date.now(),
      bookId: options.bookId ?? null,
    }
    for (const [pattern, subs] of this.#subs) {
      if (!matches(pattern, topic)) continue
      for (const subscription of [...subs]) {
        try {
          subscription.handler(event)
        } catch (error) {
          subscription.onError?.(error)
        }
      }
    }
  }

  listenerCount(pattern?: string): number {
    if (pattern) return this.#subs.get(pattern)?.size ?? 0
    let total = 0
    for (const subs of this.#subs.values()) total += subs.size
    return total
  }
}

export const events = new EventBus()
