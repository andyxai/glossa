import type { ChatMessage } from './events.ts'

export interface SessionMessage {
  id: string
  parentId: string | null
  role: 'user' | 'assistant' | 'tool'
  content: string
  /** 仅 UI 展示的消息，不进入下一次模型请求。 */
  uiOnly?: boolean
  createdAt: number
}

export interface CompressionOptions {
  /** 压缩点之前的历史替换为摘要，仅作用于本次请求。 */
  compressBeforeId?: string
  summary?: string
}

export interface HistoryTrimOptions {
  /** 最多带多少条历史消息；缺省 12。 */
  maxMessages?: number
  /** 历史正文最多多少字；缺省 8000。 */
  maxChars?: number
}

/**
 * 只把最近一段对话带进请求：从最早的消息开始整条丢弃，
 * 并保证历史从用户消息开头，避免长会话挤爆上下文。
 */
export function trimHistory(
  history: readonly ChatMessage[],
  options: HistoryTrimOptions = {},
): ChatMessage[] {
  const maxMessages = Math.max(2, options.maxMessages ?? 12)
  const maxChars = Math.max(1, options.maxChars ?? 8000)
  const kept: ChatMessage[] = []
  let chars = 0
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index]
    if (message.role !== 'user' && message.role !== 'assistant') continue
    if (kept.length >= maxMessages) break
    if (kept.length > 0 && chars + message.content.length > maxChars) break
    kept.unshift({ role: message.role, content: message.content })
    chars += message.content.length
  }
  while (kept.length > 0 && kept[0].role !== 'user') kept.shift()
  return kept
}

/** 树形会话：同一父节点可有多个分支，原文全部保留。 */
export class SessionTree {
  private readonly messages = new Map<string, SessionMessage>()

  append(input: Omit<SessionMessage, 'createdAt'> & { createdAt?: number }): SessionMessage {
    if (this.messages.has(input.id)) {
      throw new Error(`消息 id 重复：${input.id}`)
    }
    if (input.parentId !== null && !this.messages.has(input.parentId)) {
      throw new Error(`父消息不存在：${input.parentId}`)
    }
    const message: SessionMessage = {
      ...input,
      createdAt: input.createdAt ?? Date.now(),
    }
    this.messages.set(message.id, message)
    return message
  }

  get(id: string): SessionMessage | undefined {
    return this.messages.get(id)
  }

  /** 从根到指定消息的路径；遇到断链直接报错，不静默丢消息。 */
  pathTo(id: string): SessionMessage[] {
    const path: SessionMessage[] = []
    const seen = new Set<string>()
    let cursor: string | null = id
    while (cursor !== null) {
      if (seen.has(cursor)) throw new Error('会话树存在环')
      seen.add(cursor)
      const message = this.messages.get(cursor)
      if (!message) throw new Error(`消息不存在：${cursor}`)
      path.push(message)
      cursor = message.parentId
    }
    return path.reverse()
  }

  childrenOf(id: string | null): SessionMessage[] {
    return Array.from(this.messages.values()).filter((message) => message.parentId === id)
  }

  convertToLlm(leafId: string, options: CompressionOptions = {}): ChatMessage[] {
    const path = this.pathTo(leafId)
    const visible = path.filter((message) => !message.uiOnly)
    const cut = options.compressBeforeId
      ? visible.findIndex((message) => message.id === options.compressBeforeId)
      : -1
    const kept = cut > 0 ? visible.slice(cut) : visible
    const head: ChatMessage[] = []
    if (cut > 0 && options.summary) {
      head.push({ role: 'system', content: `此前对话摘要：${options.summary}` })
    }
    return [
      ...head,
      ...kept.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    ]
  }
}
