/**
 * 模型层 provider 工厂：把 AiProviderConfig 映射成 @langchain provider 实例。
 *
 * 传输协议交给 providers（openai/anthropic/google-genai），本文件只做构造映射：
 * 端点/钥匙串/fetch 包装/浏览器头/关思考字段/流式 usage。厂商差异仍只读 presets，
 * 不在业务代码里写 baseUrl.includes 判断。与 AI SDK 网关并存（迁移期），接口形状对齐
 * gateway.ts 的 model()，便于 G1 双跑 parity。
 */
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { ChatOpenAI } from '@langchain/openai'
import { ChatAnthropic } from '@langchain/anthropic'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import type { AiProviderConfig } from '../gateway.ts'
import {
  endpointOf,
  resolveAiPreset,
  thinkingOffBody,
  thinkingOffProviderOptions,
  transportKind,
  type AiProviderKind,
} from './presets.ts'

const DEFAULT_BASE_URLS: Record<AiProviderKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
}

const AUTH_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key'])

/** Anthropic 浏览器直连头；WebView 里不带会被 CORS 拦。 */
const ANTHROPIC_BROWSER_HEADERS = {
  'anthropic-dangerous-direct-browser-access': 'true',
}

export interface LangChainProviderOptions {
  /** 钥匙串取出的密钥；本地免密钥服务为 null。 */
  apiKey: string | null
  /** 是否下发关思考字段（请求级 thinking === false）。 */
  thinkingOff: boolean
  /** 运行时原始 fetch；工厂内部包 redirect:error 与免密钥去鉴权头。 */
  fetch: typeof fetch
}

/** 统一强制不跟随重定向；本地免密钥服务不发送鉴权头（对齐 gateway.fetchImpl）。 */
function wrapFetch(baseFetch: typeof fetch, noKey: boolean): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = (init?.headers ?? {}) as Record<string, string>
    const headers = noKey
      ? Object.fromEntries(
          Object.entries(raw).filter(([name]) => !AUTH_HEADERS.has(name.toLowerCase())),
        )
      : raw
    return baseFetch(input, { ...init, headers, redirect: 'error' })
  }) as typeof fetch
}

/**
 * 按传输类型构造 provider。关思考字段从 presets 取（单一来源）：
 * openai 走 modelKwargs 展开进请求体；anthropic 走 thinking；gemini 走 thinkingConfig。
 */
export function createLangChainProvider(
  config: AiProviderConfig,
  options: LangChainProviderOptions,
): BaseChatModel {
  const preset = resolveAiPreset(config)
  const baseURL = endpointOf(config, (kind) => DEFAULT_BASE_URLS[kind])
  const fetch = wrapFetch(options.fetch, config.noKey === true)
  const apiKey = options.apiKey ?? 'local'
  const providerOptions = options.thinkingOff ? thinkingOffProviderOptions(preset) : undefined

  switch (transportKind(config)) {
    case 'openai': {
      const body = options.thinkingOff ? thinkingOffBody(preset) : undefined
      return new ChatOpenAI({
        model: config.model,
        apiKey,
        configuration: { baseURL, fetch },
        ...(body ? { modelKwargs: body } : {}),
        streamUsage: true,
        ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
        ...(config.maxOutputTokens ? { maxTokens: config.maxOutputTokens } : {}),
      })
    }
    case 'anthropic': {
      const thinking = providerOptions?.anthropic?.thinking as { type: 'disabled' } | undefined
      return new ChatAnthropic({
        model: config.model,
        apiKey,
        clientOptions: {
          baseURL,
          fetch,
          defaultHeaders: ANTHROPIC_BROWSER_HEADERS,
        },
        ...(thinking ? { thinking } : {}),
        streamUsage: true,
        // Anthropic 必填 max_tokens；缺省给一个保守上限。
        maxTokens: config.maxOutputTokens ?? 4096,
        ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      })
    }
    case 'gemini': {
      const thinkingConfig = providerOptions?.google?.thinkingConfig as
        { thinkingBudget: number } | undefined
      return new ChatGoogleGenerativeAI({
        model: config.model,
        apiKey,
        baseUrl: baseURL,
        ...(thinkingConfig ? { thinkingConfig } : {}),
        streamUsage: true,
        ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
        ...(config.maxOutputTokens ? { maxOutputTokens: config.maxOutputTokens } : {}),
      })
    }
  }
}
