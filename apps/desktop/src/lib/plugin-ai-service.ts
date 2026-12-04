/**
 * 帧插件 AI 服务的宿主注入点。
 *
 * `lib` 层不能直接引用 composition，装配根在启动时登记实现；
 * 隐藏工具宿主与可见面板共用同一份实现，插件开多少 frame 都不额外获得额度。
 */

export interface FrameAiMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface FrameAiGenerateRequest {
  messages: FrameAiMessage[]
  maxOutputTokens: number
  json: boolean
}

export interface FrameAiGenerateResult {
  text: string
  model: string
}

export interface FrameAiGenerateContext {
  pluginId: string
  signal: AbortSignal
}

export type FrameAiGenerate = (
  request: FrameAiGenerateRequest,
  context: FrameAiGenerateContext,
) => Promise<FrameAiGenerateResult>

let implementation: FrameAiGenerate | null = null

/** 传 null 卸载实现；返回上一次登记的实现，便于测试还原。 */
export const registerFrameAiService = (service: FrameAiGenerate | null): FrameAiGenerate | null => {
  const previous = implementation
  implementation = service
  return previous
}

export const frameAiService = (): FrameAiGenerate | null => implementation
