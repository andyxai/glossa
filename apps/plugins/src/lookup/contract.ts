import { baseLanguage } from '@glossa/core'

export interface LookupKnowledge {
  kind: 'knowledge'
  entityId?: string
  bookId: string
  bookTitle: string
  type: string
  aliases: string[]
  definition: string
  points: string[]
  sourceCfis: string[]
  wikiPath?: string
  stale: boolean
  cardVersion?: number
  match: 'exact' | 'alias' | 'contains' | 'wiki'
}

export interface LookupResult {
  headword: string
  body: string
  source: string
  dictId: string
  dictName: string
  knowledge?: LookupKnowledge
}

export interface LookupSourceError {
  id: string
  label: string
  message: string
}

export interface LookupSourceStatus {
  id: string
  label: string
  missing: boolean
}

export interface LookupResponse {
  term: string
  results: LookupResult[]
  missing: boolean
  sourceErrors?: LookupSourceError[]
  sources?: LookupSourceStatus[]
  /** 当前书是否已有知识库内容；未提供时前端不展示「尚未编译」提示。 */
  currentBookCompiled?: boolean
}

export interface KnowledgeEntry {
  entityId?: string
  canonicalName: string
  type: string
  aliases: string[]
  definition: string
  points: string[]
  bookId: string
  bookTitle: string
  cardVersion?: number
  sourceCfis: string[]
  wikiPath?: string
  stale: boolean
  match: 'exact' | 'alias' | 'contains' | 'wiki'
}

export interface KnowledgeLookupResponse {
  term: string
  entries: KnowledgeEntry[]
  currentBookCompiled: boolean
}

export interface LookupContext {
  bookId?: string | null
  lang?: string | null
}

export interface LookupProvider {
  id: string
  label: string
  /** 声明覆盖的能力语言；缺省表示与语言无关，任何书都参与。 */
  languages?: string[]
  lookup(term: string, context?: LookupContext): Promise<LookupResponse>
}

export const KNOWLEDGE_PROVIDER_ID = 'lookup.knowledge'
export const BUILTIN_PROVIDER_ID = 'lookup.builtin'
export const KNOWLEDGE_DICT_PREFIX = 'lookup.knowledge:'

/** 书语言缺失或来源未声明语言都算匹配；声明了则按基础语种比较。 */
export const providerSupportsLanguage = (
  provider: LookupProvider,
  lang?: string | null,
): boolean => {
  const target = lang?.trim()
  if (!target) return true
  if (!provider.languages || provider.languages.length === 0) return true
  return provider.languages.some((item) => baseLanguage(item) === baseLanguage(target))
}

/**
 * 按书语言挑选来源；一个都没匹配上时回退全部，
 * 避免只覆盖小众语种的来源被语言过滤整体挡掉。
 */
export const filterLookupProvidersByLanguage = (
  providers: LookupProvider[],
  lang?: string | null,
): LookupProvider[] => {
  if (!lang?.trim()) return providers
  const matched = providers.filter((provider) => providerSupportsLanguage(provider, lang))
  return matched.length > 0 ? matched : providers
}

export interface LookupProviderOutcome {
  provider: LookupProvider
  response?: LookupResponse
  error?: string
}

/** 按来源顺序合并结果；单源失败只记录在 sourceErrors，不影响其他来源。 */
export const aggregateLookupResponses = (
  term: string,
  outcomes: LookupProviderOutcome[],
): LookupResponse => {
  const results: LookupResult[] = []
  const sourceErrors: LookupSourceError[] = []
  const sources: LookupSourceStatus[] = []
  let resolvedTerm = term
  let currentBookCompiled: boolean | undefined

  for (const outcome of outcomes) {
    const { provider } = outcome
    if (outcome.error) {
      sourceErrors.push({ id: provider.id, label: provider.label, message: outcome.error })
      continue
    }
    const response = outcome.response
    if (!response) continue
    results.push(...response.results)
    sources.push({ id: provider.id, label: provider.label, missing: response.missing })
    if (response.term) resolvedTerm = response.term
    if (response.currentBookCompiled !== undefined) {
      currentBookCompiled = response.currentBookCompiled
    }
  }

  return {
    term: resolvedTerm,
    results,
    missing: results.length === 0,
    sourceErrors: sourceErrors.length > 0 ? sourceErrors : undefined,
    sources,
    currentBookCompiled,
  }
}
