/**
 * Provider 预设。
 *
 * 厂商差异（端点、传输类型、关闭思考的字段）只在这里描述，网关按预设消费；
 * 不在业务代码里写 `baseUrl.includes(...)` 之类的判断。未知端点不下发任何
 * 厂商专属字段，避免请求被服务端拒绝。
 *
 * 设计依据：docs/project/architecture/ai-runtime-design.md §6.1。
 */

export type AiProviderKind = 'openai' | 'anthropic' | 'gemini'

/** providerOptions / 请求体只允许 JSON 值。 */
export type AiPresetJson =
  string | number | boolean | null | AiPresetJson[] | { [key: string]: AiPresetJson }

export type AiPresetOptions = Record<string, Record<string, AiPresetJson>>

export type AiPresetId =
  'bailian' | 'ark' | 'anthropic' | 'gemini' | 'ollama' | 'lmstudio' | 'unsloth'

export interface AiPreset {
  id: AiPresetId
  label: string
  /** 传输层协议；openai 表示 OpenAI 兼容。 */
  kind: AiProviderKind
  baseUrl: string
  /** 本机服务，不占云端调用配额。 */
  local?: boolean
  /** 运行器默认不要求 API Key。 */
  noKey?: boolean
  /** 关闭思考时合并进 OpenAI 兼容请求体的字段。 */
  thinkingOffBody?: Readonly<Record<string, AiPresetJson>>
  /** 关闭思考时下发的 providerOptions（非 OpenAI 兼容传输）。 */
  thinkingOffProviderOptions?: Readonly<Record<string, Readonly<Record<string, AiPresetJson>>>>
}

export const AI_PRESETS: Record<AiPresetId, AiPreset> = {
  bailian: {
    id: 'bailian',
    label: '阿里云百炼',
    kind: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    thinkingOffBody: { enable_thinking: false },
  },
  ark: {
    id: 'ark',
    label: '火山方舟',
    kind: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    thinkingOffBody: { thinking: { type: 'disabled' } },
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    thinkingOffProviderOptions: { anthropic: { thinking: { type: 'disabled' } } },
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    thinkingOffProviderOptions: {
      google: { thinkingConfig: { thinkingBudget: 0 } },
    },
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    local: true,
    noKey: true,
    thinkingOffBody: { reasoning_effort: 'none' },
  },
  lmstudio: {
    id: 'lmstudio',
    label: 'LM Studio',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:1234/v1',
    local: true,
    noKey: true,
    thinkingOffBody: { reasoning_effort: 'none' },
  },
  unsloth: {
    id: 'unsloth',
    label: 'Unsloth Studio',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:8888/v1',
    local: true,
  },
}

export const AI_PRESET_IDS = Object.keys(AI_PRESETS) as AiPresetId[]

const HOST_PRESETS: ReadonlyArray<readonly [RegExp, AiPresetId]> = [
  [/(^|\.)dashscope\.aliyuncs\.com$/i, 'bailian'],
  [/(^|\.)volces\.com$/i, 'ark'],
  [/^api\.anthropic\.com$/i, 'anthropic'],
  [/^generativelanguage\.googleapis\.com$/i, 'gemini'],
]

const LOCAL_URL = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d+))?(?:\/|$)/i

export interface AiPresetHint {
  preset?: string
  kind?: AiProviderKind
  baseUrl?: string
}

const hostOf = (baseUrl: string): string | null => {
  try {
    return new URL(baseUrl).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function presetById(id: string | undefined): AiPreset | undefined {
  if (!id) return undefined
  return (AI_PRESETS as Record<string, AiPreset>)[id]
}

/**
 * 显式预设优先；否则按端点识别；再否则按默认端点对应的传输类型识别。
 * 自填的未知端点返回 undefined —— 调用方不得下发厂商专属字段。
 */
export function resolveAiPreset(hint: AiPresetHint): AiPreset | undefined {
  const explicit = presetById(hint.preset)
  if (explicit) return explicit

  const baseUrl = hint.baseUrl?.trim()
  if (baseUrl) {
    const host = hostOf(baseUrl)
    if (host) {
      for (const [pattern, id] of HOST_PRESETS) {
        if (pattern.test(host)) return AI_PRESETS[id]
      }
      const local = LOCAL_URL.exec(baseUrl)
      if (local) {
        if (local[1] === '8888') return AI_PRESETS.unsloth
        return AI_PRESETS[local[1] === '1234' ? 'lmstudio' : 'ollama']
      }
    }
    return undefined
  }

  if (hint.kind === 'anthropic' || hint.kind === 'gemini') {
    return AI_PRESETS[hint.kind]
  }
  return undefined
}

/** 传输类型：显式预设覆盖配置里的 kind，避免预设与传输字段互相打架。 */
export function transportKind(hint: AiPresetHint): AiProviderKind {
  return presetById(hint.preset)?.kind ?? hint.kind ?? 'openai'
}

/** 端点：自填地址 > 显式预设默认地址 > 传输类型默认地址。 */
export function endpointOf(hint: AiPresetHint, fallback: (kind: AiProviderKind) => string): string {
  const baseUrl = hint.baseUrl?.trim()
  if (baseUrl) return baseUrl
  const explicit = presetById(hint.preset)
  return explicit?.baseUrl ?? fallback(transportKind(hint))
}

/** 关闭思考时要合并进 OpenAI 兼容请求体的字段。 */
export function thinkingOffBody(
  preset: AiPreset | undefined,
): Record<string, AiPresetJson> | undefined {
  return preset?.thinkingOffBody ? { ...preset.thinkingOffBody } : undefined
}

/** 关闭思考时要下发的 providerOptions（Anthropic / Gemini）。 */
export function thinkingOffProviderOptions(
  preset: AiPreset | undefined,
): AiPresetOptions | undefined {
  if (!preset?.thinkingOffProviderOptions) return undefined
  return Object.fromEntries(
    Object.entries(preset.thinkingOffProviderOptions).map(([key, value]) => [key, { ...value }]),
  )
}
