import {
  type ExtractPort,
  type AdjudicatePort,
  type EntityPairCandidate,
  type EntityMergeDecision,
  parseJsonText,
} from '@glossa/knowledge'
import {
  type Gateway,
  type LedgerTask,
  HttpClientGateway,
  type UsageRecord,
  ledgerEntry,
  transportKind,
  type BudgetGuard,
  supportsNativeJsonOutput,
} from '@glossa/assistant'
import { aiCallPolicy, isLocalAiBaseUrl } from '../../lib/ai-policy'
import { recordRuntimeTrace } from '../../lib/runtime-trace'
import { invoke } from '@tauri-apps/api/core'
import {
  type AiProviderEntry,
  loadAiSettings,
  gateMessage,
  checkAiGate,
  GATE_MESSAGES,
  providerAllowedOnPlatform,
} from './settings.ts'
import { registerFrameAiService } from '../../lib/plugin-ai-service'

export type { ExtractPort, Gateway }

export interface AiGatewayOptions {
  runId: string
  task?: LedgerTask
  /** 预算归属；插件多实例共享同一归属，缺省按应用级预算。 */
  budgetOwner?: string
  /** 调用方身份：写进 trace 与账本，默认内置助手。 */
  pluginId?: string
}

/** 账本只收白名单字段；密钥始终留在系统钥匙串。 */
export function createAiGateway(
  providerId: string,
  provider: AiProviderEntry,
  options: AiGatewayOptions,
): Gateway {
  const policy = aiCallPolicy(options.task ?? 'qa', { baseUrl: provider.baseUrl })
  const callerPluginId = options.pluginId ?? 'builtin.assistant'
  let cachedKey: string | null | undefined
  return new HttpClientGateway(provider, {
    fetch: (input, init) => fetch(input, init),
    thinking: policy.thinking,
    timeoutMs: policy.timeoutMs,
    firstTokenTimeoutMs: policy.firstTokenTimeoutMs,
    idleTimeoutMs: policy.idleTimeoutMs,
    contentTimeoutMs: policy.contentTimeoutMs,
    // 每次调用（含失败、超时、提前终止）落一条 trace，诊断无用功靠它。
    onCall: (call) => {
      void recordRuntimeTrace({
        id: `${options.runId}:${call.task}:${call.usageId ?? crypto.randomUUID()}`,
        kind: 'ai',
        runId: call.runId ?? options.runId,
        pluginId: callerPluginId,
        task: call.task,
        usageId: call.usageId ?? null,
        chapterId: call.trace?.chapterId ?? null,
        stage: call.trace?.stage ?? null,
        segment: call.trace?.segment ?? null,
        model: provider.model,
        status: call.status,
        durationMs: call.durationMs,
        inputTokens: call.inputTokens ?? null,
        outputTokens: call.outputTokens ?? null,
        error: call.errorMessage
          ? `${call.errorCode ? `${call.errorCode}: ` : ''}${call.errorMessage}`
          : null,
        createdAt: Date.now(),
      }).catch(() => undefined)
    },
    getKey: async () => {
      if (cachedKey === undefined) {
        cachedKey = await invoke<string | null>('ai_key_get', { provider: providerId })
      }
      return cachedKey
    },
    isOnline: () =>
      isLocalAiBaseUrl(provider.baseUrl) ||
      typeof navigator === 'undefined' ||
      navigator.onLine !== false,
    reserveBudget: async ({ task, usageId }) => {
      const settings = await loadAiSettings()
      const local = isLocalAiBaseUrl(provider.baseUrl)
      if (!providerAllowedOnPlatform(provider)) throw new Error(gateMessage('not_configured'))
      if (settings.assistant.localOnly && !local) throw new Error(gateMessage('local_only'))
      try {
        const reservation = await invoke<{ id: string }>('ai_budget_reserve', {
          input: {
            id: `res-${usageId ?? `${options.runId}:${task}:${crypto.randomUUID()}`}`,
            owner: options.budgetOwner ?? 'app',
            task,
            provider: providerId,
            model: provider.model,
            estimatedCalls: 1,
            // 本地模型不占云端调用配额，但仍走预留以统一并发与记账口径。
            dailyLimit: local ? 0 : settings.budget.dailyCalls,
            ttlMs: 10 * 60 * 1000,
            nowMs: Date.now(),
          },
        })
        return reservation.id
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes('BUDGET_EXCEEDED')) throw new Error(gateMessage('daily_limit'))
        throw new Error(message)
      }
    },
    releaseBudget: async (reservationId) => {
      await invoke('ai_budget_release', { reservationId })
    },
    recordUsage: async (usage: UsageRecord) => {
      const task = usage.task ?? options.task ?? 'qa'
      const entry = ledgerEntry({
        id: usage.usageId ?? `${options.runId}:${task}:${crypto.randomUUID()}`,
        pluginId: callerPluginId,
        task,
        provider: usage.provider,
        model: usage.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costCny: usage.costCny,
        runId: usage.runId ?? options.runId,
        createdAt: Date.now(),
      })
      const payload = {
        id: entry.id,
        pluginId: entry.pluginId,
        task: entry.task,
        provider: entry.provider,
        model: entry.model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        costCny: entry.cost,
        runId: entry.runId,
        createdAt: entry.createdAt,
      }
      if (usage.reservationId) {
        await invoke('ai_budget_settle', {
          reservationId: usage.reservationId,
          entry: payload,
          usageKnown: usage.usageKnown !== false,
        })
        return
      }
      await invoke('record_ai_ledger', { entry: payload })
    },
  })
}

/**
 * 帧插件 AI 服务：装配根登记，隐藏宿主与可见面板共用同一实现。
 * 插件只能给 messages、输出上限和 JSON 开关；模型、密钥、预算与数据边界由宿主决定。
 */
export function installFrameAiService(): void {
  registerFrameAiService(async (request, context) => {
    const gate = await checkAiGate()
    if (!gate.allowed || !gate.providerId || !gate.provider) {
      throw new Error(gate.message)
    }
    // 原生 JSON 只有 OpenAI 兼容传输支持；其它服务商明确拒绝，避免插件收到非 JSON 文本。
    if (request.json && transportKind(gate.provider) !== 'openai') {
      throw new Error('当前模型服务不支持原生 JSON 输出')
    }
    const provider: AiProviderEntry = {
      ...gate.provider,
      maxOutputTokens:
        gate.provider.maxOutputTokens === undefined
          ? request.maxOutputTokens
          : Math.min(gate.provider.maxOutputTokens, request.maxOutputTokens),
    }
    const gateway = createAiGateway(gate.providerId, provider, {
      runId: `plugin:${context.pluginId}:${crypto.randomUUID()}`,
      task: 'qa',
      budgetOwner: `plugin:${context.pluginId}`,
      pluginId: context.pluginId,
    })
    let text = ''
    for await (const chunk of gateway.stream({
      messages: request.messages,
      tools: [],
      signal: context.signal,
      task: 'qa',
      jsonMode: request.json,
    })) {
      if (chunk.type === 'text') text += chunk.text
    }
    return { text, model: gate.provider.model }
  })
}

/** 编译中途触达每日调用上限：按暂停处理，次日或调高上限后可续编。 */
class BudgetExhausted extends Error {
  constructor() {
    super(GATE_MESSAGES.daily_limit)
  }
}

/** 把网关包成编译流水线的抽取端口；usageId 稳定，续编不重复计费。 */
export function createGatewayExtractPort(
  gateway: Gateway,
  runId: string,
  budget?: BudgetGuard,
  model?: string,
): ExtractPort {
  return async (request) => {
    if (budget && !budget.checkRequest().allowed) throw new BudgetExhausted()
    let text = ''
    for await (const chunk of gateway.stream({
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      tools: [],
      signal: request.signal ?? new AbortController().signal,
      task: 'compile',
      runId,
      usageId: `${runId}:${request.chapter.id}:${request.stage}:${request.segmentIndex}:${request.attempt}`,
      trace: {
        chapterId: request.chapter.id,
        stage: request.traceStage ?? request.stage,
        segment: request.segmentIndex,
      },
      // 关系与复核都给了候选清单和判定规则，只做结构化输出；开思考只会把预算耗在思考链上。
      thinking: request.thinking ?? (request.stage === 'concepts' ? undefined : false),
      // 只对本地实测过的模型要原生 JSON；其余靠提示词约束与容错解析。
      jsonMode: supportsNativeJsonOutput(model),
    })) {
      if (chunk.type === 'text') text += chunk.text
    }
    return text
  }
}

/** 只把名称相近的对交给在线模型裁定；返回结果仍要过置信度门槛。 */
export function createGatewayMergeAdjudicator(
  gateway: Gateway,
  runId: string,
  budget?: BudgetGuard,
  model?: string,
): AdjudicatePort {
  return async (request) => {
    if (budget && !budget.checkRequest().allowed) throw new BudgetExhausted()
    const prompt = adjudicationPrompt(request.pairs)
    let text = ''
    for await (const chunk of gateway.stream({
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      tools: [],
      signal: request.signal ?? new AbortController().signal,
      task: 'compile',
      runId,
      usageId: `${runId}:adjudicate`,
      trace: { stage: 'adjudicate' },
      // 实体归并只要确定性 JSON，开思考只会拉长编译时间。
      thinking: false,
      jsonMode: supportsNativeJsonOutput(model),
    })) {
      if (chunk.type === 'text') text += chunk.text
    }
    return parseAdjudicationDecisions(text)
  }
}

function adjudicationPrompt(pairs: EntityPairCandidate[]): {
  system: string
  user: string
} {
  return {
    system: [
      '你是书籍知识库的实体归并裁定助手。只输出一个 JSON 对象，不要 Markdown、不要解释。',
      'JSON 形状：{"decisions":[{"leftId":"...","rightId":"...","same":true,"confidence":0.9,"reason":"短句"}]}',
      '规则：same 仅在两个名称在本书语境下指同一实体时为 true；不确定时给低置信而不是猜高；leftId/rightId 必须照抄输入。',
    ].join('\n'),
    user: pairs
      .map((pair) =>
        [
          `leftId=${pair.leftId} 名称=${pair.leftName} 类型=${pair.type}`,
          `别名=${pair.leftAliases.join('、') || '无'}`,
          `定义=${(pair.leftDescription ?? '').slice(0, 200) || '无'}`,
          `rightId=${pair.rightId} 名称=${pair.rightName}`,
          `别名=${pair.rightAliases.join('、') || '无'}`,
          `定义=${(pair.rightDescription ?? '').slice(0, 200) || '无'}`,
        ].join('\n'),
      )
      .join('\n---\n'),
  }
}

function parseAdjudicationDecisions(text: string): EntityMergeDecision[] {
  const parsed = parseJsonText(text) as { decisions?: unknown }
  const items = Array.isArray(parsed?.decisions) ? parsed.decisions : []
  const decisions: EntityMergeDecision[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const leftId = typeof record.leftId === 'string' ? record.leftId : ''
    const rightId = typeof record.rightId === 'string' ? record.rightId : ''
    if (!leftId || !rightId) continue
    const confidence =
      typeof record.confidence === 'number' && Number.isFinite(record.confidence)
        ? Math.min(1, Math.max(0, record.confidence))
        : 0
    decisions.push({
      leftId,
      rightId,
      same: record.same === true,
      confidence,
      reason: typeof record.reason === 'string' ? record.reason : undefined,
    })
  }
  return decisions
}
