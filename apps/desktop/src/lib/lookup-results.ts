import {
  KNOWLEDGE_DICT_PREFIX,
  aggregateLookupResponses,
  filterLookupProvidersByLanguage,
  type KnowledgeEntry,
  type LookupContext,
  type LookupProvider,
  type LookupProviderOutcome,
  type LookupResponse,
  type LookupResult,
} from '@glossa/plugins-system'
import { translate, uiDetailSeparator } from './i18n/catalog.ts'

export {
  BUILTIN_PROVIDER_ID,
  KNOWLEDGE_DICT_PREFIX,
  KNOWLEDGE_PROVIDER_ID,
  aggregateLookupResponses,
  filterLookupProvidersByLanguage,
  providerSupportsLanguage,
} from '@glossa/plugins-system'
export type {
  KnowledgeEntry,
  KnowledgeLookupResponse,
  LookupContext,
  LookupKnowledge,
  LookupProvider,
  LookupProviderOutcome,
  LookupResponse,
  LookupResult,
  LookupSourceError,
  LookupSourceStatus,
} from '@glossa/plugins-system'

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message.trim() : String(cause).trim()

export const mapKnowledgeEntry = (entry: KnowledgeEntry, bookId?: string | null): LookupResult => {
  const current = Boolean(bookId) && entry.bookId === bookId
  const body = [
    entry.definition.trim(),
    ...entry.points
      .map((point) => point.trim())
      .filter(Boolean)
      .map((point) => `· ${point}`),
  ]
    .filter(Boolean)
    .join('\n')
  return {
    headword: entry.canonicalName,
    body,
    source: entry.bookTitle,
    dictId: `${KNOWLEDGE_DICT_PREFIX}${entry.bookId}`,
    dictName: `${translate(current ? '本书' : bookId ? '其他书' : '知识库')} · ${entry.bookTitle}`,
    knowledge: {
      kind: 'knowledge',
      entityId: entry.entityId,
      bookId: entry.bookId,
      bookTitle: entry.bookTitle,
      type: entry.type,
      aliases: entry.aliases,
      definition: entry.definition,
      points: entry.points,
      sourceCfis: entry.sourceCfis,
      wikiPath: entry.wikiPath,
      stale: entry.stale,
      cardVersion: entry.cardVersion,
      match: entry.match,
    },
  }
}

export const runLookupProviders = async (
  term: string,
  context: LookupContext | undefined,
  providers: LookupProvider[],
  providerId?: string | null,
): Promise<LookupResponse> => {
  // 显式指定来源时跳过语言路由：用户手选即视为强制使用。
  const selected = providerId
    ? providers.filter((provider) => provider.id === providerId)
    : filterLookupProvidersByLanguage(providers, context?.lang)
  if (selected.length === 0) {
    throw new Error(translate(providerId ? '该查词来源已不可用' : '没有可用的查词服务'))
  }
  if (providerId) return selected[0].lookup(term, context)

  const outcomes = await Promise.all(
    selected.map(async (provider): Promise<LookupProviderOutcome> => {
      try {
        return { provider, response: await provider.lookup(term, context) }
      } catch (cause) {
        return { provider, error: messageOf(cause) || translate('未知错误') }
      }
    }),
  )
  if (outcomes.every((outcome) => outcome.error)) {
    throw new Error(
      outcomes
        .map((outcome) =>
          translate('{provider}查询失败：{error}', {
            provider: outcome.provider.label,
            error: outcome.error ?? '',
          }),
        )
        .join(uiDetailSeparator()),
    )
  }
  return aggregateLookupResponses(term, outcomes)
}
