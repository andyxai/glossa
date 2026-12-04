import { registerBuiltin, registry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import {
  BUILTIN_PROVIDER_ID,
  KNOWLEDGE_PROVIDER_ID,
  type KnowledgeEntry,
  type KnowledgeLookupResponse,
  type LookupProvider,
  type LookupResponse,
  type LookupResult,
} from './contract.ts'

export * from './contract.ts'

/** 宿主侧取数能力：插件只做候选、语言与合并编排，词典与知识库查询仍由应用后端完成。 */
export interface LookupPorts {
  candidates(term: string): string[]
  lookupWord(request: {
    candidates: string[]
    lang: string
    prefix: boolean
    bookId?: string | null
  }): Promise<LookupResponse>
  knowledgeLookup(request: {
    candidates: string[]
    bookId?: string | null
  }): Promise<KnowledgeLookupResponse>
  mapKnowledgeEntry(entry: KnowledgeEntry, bookId?: string | null): LookupResult
}

const CJK = /[\u3400-\u9fff]/

const lookupManifest: PluginManifest = {
  id: 'builtin.lookup',
  name: '内置词典',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/lookup.js',
  provides: [{ slot: 'action.lookup', id: BUILTIN_PROVIDER_ID, contract: 1 }],
  permissions: { required: ['data:read:content'], optional: ['storage:plugin'] },
}

const knowledgeManifest: PluginManifest = {
  id: 'builtin.knowledge',
  name: '知识库释义',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/knowledge.js',
  provides: [{ slot: 'action.lookup', id: KNOWLEDGE_PROVIDER_ID, contract: 1 }],
  permissions: { required: ['data:read:content'], optional: ['storage:plugin'] },
}

const builtinLookupOf = (ports: LookupPorts): LookupProvider => ({
  id: BUILTIN_PROVIDER_ID,
  label: '内置词典',
  languages: ['zh', 'en'],
  async lookup(term, context) {
    const candidates = ports.candidates(term)
    if (candidates.length === 0) {
      return { term, results: [], missing: true }
    }
    const lang = context?.lang ?? (CJK.test(term) ? 'zh' : 'en')
    const exact = await ports.lookupWord({
      candidates,
      lang,
      prefix: false,
      bookId: context?.bookId,
    })
    if (!exact.missing || !CJK.test(term)) return exact
    const prefixed = await ports.lookupWord({
      candidates,
      lang,
      prefix: true,
      bookId: context?.bookId,
    })
    return prefixed.missing ? exact : prefixed
  },
})

const knowledgeProviderOf = (ports: LookupPorts): LookupProvider => ({
  id: KNOWLEDGE_PROVIDER_ID,
  label: '知识库',
  async lookup(term, context) {
    const candidates = ports.candidates(term)
    if (candidates.length === 0) {
      return { term, results: [], missing: true, currentBookCompiled: false }
    }
    const response = await ports.knowledgeLookup({ candidates, bookId: context?.bookId })
    const results = response.entries.map((entry) => ports.mapKnowledgeEntry(entry, context?.bookId))
    return {
      term: response.term || term,
      results,
      missing: results.length === 0,
      currentBookCompiled: response.currentBookCompiled,
    }
  },
})

export const registerBuiltinLookupPlugins = (ports: LookupPorts): void => {
  if (!registry.has('action.lookup', BUILTIN_PROVIDER_ID)) {
    registerBuiltin(lookupManifest, [
      {
        slot: 'action.lookup',
        id: BUILTIN_PROVIDER_ID,
        contract: 1,
        order: 10,
        value: builtinLookupOf(ports),
      },
    ])
  }
  if (!registry.has('action.lookup', KNOWLEDGE_PROVIDER_ID)) {
    registerBuiltin(knowledgeManifest, [
      {
        slot: 'action.lookup',
        id: KNOWLEDGE_PROVIDER_ID,
        contract: 1,
        order: 5,
        value: knowledgeProviderOf(ports),
      },
    ])
  }
}

/** 参与解析的查词来源：已启用、可用、未被禁用，按 order 升序。 */
export const listLookupProviders = (): LookupProvider[] =>
  registry.listEnabled<LookupProvider>('action.lookup').map((entry) => entry.value)

export const lookupProvider = (): LookupProvider | undefined => listLookupProviders()[0]
