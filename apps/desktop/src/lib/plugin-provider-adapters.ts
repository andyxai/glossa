import type { ManifestExportTarget, SlotId } from '@glossa/plugin-api'
import type { LookupProvider } from './lookup-results'
import { exportAdapter } from './plugin-export-adapter.ts'
import { quizAdapter } from './plugin-quiz-adapter.ts'
import { embedderAdapter, retrieverAdapter } from './plugin-retrieval-adapter.ts'
import type { LookupResponse, LookupResult } from './types'

/**
 * 跨帧 provider 桥接表：一个槽位在这里声明「允许哪些方法、超时多久、
 * 返回值怎么收敛、宿主侧值怎么构造」。帧协议白名单与值构造都读同一张表，
 * 新增可桥接槽位只改这里，不再分散到帧、桥接与激活三处。
 */

export interface BridgedCall {
  method: string
  input: unknown
  timeoutMs: number
}

export interface BridgedProviderContext {
  pluginId: string
  pluginName: string
  providerId: string
  /** 清单 `provides[].languages`，供宿主按书语言路由。 */
  languages?: string[]
  /** 清单 `provides[].exportTarget`，导出目标同步展示所需的静态元数据。 */
  exportTarget?: ManifestExportTarget
  exportLabel?: string
  call(call: BridgedCall): Promise<unknown>
}

export interface ProviderAdapter {
  slot: SlotId
  /** 插件可调用的方法名；帧协议按此白名单拒绝未声明方法。 */
  methods: readonly string[]
  create(context: BridgedProviderContext): unknown
}

const LOOKUP_TIMEOUT_MS = 15_000
const MAX_RESULTS = 50
const MAX_HEADWORD = 200
const MAX_BODY = 4_000
const MAX_LABEL = 120

const cleanText = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

export interface NormalizeLookupOptions {
  term: string
  pluginId: string
  providerId: string
  label: string
}

/**
 * 只保留纯词典字段：`knowledge`、`currentBookCompiled` 属于内核事实，
 * 插件不能通过返回值伪造；`dictId` 由宿主按来源生成，避免冒充内置词典。
 */
export const normalizeLookupResponse = (
  input: unknown,
  options: NormalizeLookupOptions,
): LookupResponse => {
  const record =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {}
  const rawResults = Array.isArray(record.results) ? record.results : []
  const results: LookupResult[] = []
  for (const raw of rawResults) {
    if (results.length >= MAX_RESULTS) break
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const item = raw as Record<string, unknown>
    const headword = cleanText(item.headword, MAX_HEADWORD)
    const body = cleanText(item.body, MAX_BODY)
    if (!headword || !body) continue
    results.push({
      headword,
      body,
      source: cleanText(item.source, MAX_LABEL) || options.label,
      dictId: `plugin:${options.pluginId}:${options.providerId}`,
      dictName: cleanText(item.dictName, MAX_LABEL) || options.label,
    })
  }
  return {
    term: cleanText(record.term, MAX_HEADWORD) || options.term,
    results,
    missing: results.length === 0,
  }
}

const lookupAdapter: ProviderAdapter = {
  slot: 'action.lookup',
  methods: ['lookup'],
  create({ pluginId, pluginName, providerId, languages, call }) {
    const provider: LookupProvider = {
      id: providerId,
      label: pluginName,
      ...(languages && languages.length > 0 ? { languages } : {}),
      async lookup(term, context) {
        const data = await call({
          method: 'lookup',
          input: { term, context: context ?? null },
          timeoutMs: LOOKUP_TIMEOUT_MS,
        })
        return normalizeLookupResponse(data, {
          term,
          pluginId,
          providerId,
          label: pluginName,
        })
      },
    }
    return provider
  },
}

export const PROVIDER_ADAPTERS: readonly ProviderAdapter[] = [
  lookupAdapter,
  quizAdapter,
  exportAdapter,
  retrieverAdapter,
  embedderAdapter,
]

export const providerAdapterFor = (slot: string): ProviderAdapter | undefined =>
  PROVIDER_ADAPTERS.find((adapter) => adapter.slot === slot)

export const providerMethodsFor = (slot: string): readonly string[] | undefined =>
  providerAdapterFor(slot)?.methods
