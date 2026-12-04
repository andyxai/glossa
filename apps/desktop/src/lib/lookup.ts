import { buildLookupCandidates, isLookupText } from '@glossa/reader'
import {
  listLookupProviders,
  registerBuiltinLookupPlugins,
  type LookupContext,
} from '@glossa/plugins-system'
import { knowledgeLookup, lookupWord } from './api'
import { mapKnowledgeEntry, runLookupProviders } from './lookup-results'
import type { LookupResponse } from './types'

export * from './lookup-results'
export { listLookupProviders, lookupProvider } from '@glossa/plugins-system'

/** 词典与知识库的取数仍由应用后端完成；插件只声明来源与检索编排。 */
registerBuiltinLookupPlugins({
  candidates: buildLookupCandidates,
  lookupWord,
  knowledgeLookup,
  mapKnowledgeEntry,
})

export const requestLookup = async (
  term: string,
  context?: LookupContext,
  providerId?: string | null,
): Promise<LookupResponse> => runLookupProviders(term, context, listLookupProviders(), providerId)

export { isLookupText }
