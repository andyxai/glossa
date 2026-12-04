import { registerBuiltin, registry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import type {
  KnowledgeEmbedderProvider,
  KnowledgeRetrievalRequest,
  KnowledgeRetrieverProvider,
  ScoredHit,
} from '@glossa/knowledge'

export const BUILTIN_RETRIEVER_FTS_ID = 'retriever.fts'
export const BUILTIN_RETRIEVER_VECTOR_ID = 'retriever.vector'
export const BUILTIN_EMBEDDER_ID = 'embedder.desktop'

export interface RetrievalPluginPorts {
  fts(request: KnowledgeRetrievalRequest): Promise<ScoredHit[]>
  vector(request: KnowledgeRetrievalRequest & { vector: number[] }): Promise<ScoredHit[]>
  embedder: KnowledgeEmbedderProvider
}

const manifest: PluginManifest = {
  id: 'builtin.retrieval',
  name: '内置检索与向量化',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/retrieval.js',
  provides: [
    { slot: 'knowledge.retriever', id: BUILTIN_RETRIEVER_FTS_ID, contract: 1 },
    { slot: 'knowledge.retriever', id: BUILTIN_RETRIEVER_VECTOR_ID, contract: 1 },
    { slot: 'knowledge.embedder', id: BUILTIN_EMBEDDER_ID, contract: 1 },
  ],
  resources: [
    { id: BUILTIN_RETRIEVER_FTS_ID, kind: 'provider' },
    { id: BUILTIN_RETRIEVER_VECTOR_ID, kind: 'provider' },
    { id: BUILTIN_EMBEDDER_ID, kind: 'provider' },
  ],
  permissions: { required: ['data:read:content'] },
}

const empty = { source: 'vector', hits: [] as ScoredHit[] }

/** 取数端口由宿主注入；向量候选优先用调用方已算好的 queryVector。 */
export const registerBuiltinRetrievalPlugins = (ports: RetrievalPluginPorts): void => {
  if (registry.has('knowledge.retriever', BUILTIN_RETRIEVER_FTS_ID)) return

  const fts: KnowledgeRetrieverProvider = {
    id: BUILTIN_RETRIEVER_FTS_ID,
    label: '关键词检索',
    source: 'fts',
    retrieve: async (request) => ({
      source: 'fts',
      hits: request.bookId ? await ports.fts(request) : [],
    }),
  }

  const vector: KnowledgeRetrieverProvider = {
    id: BUILTIN_RETRIEVER_VECTOR_ID,
    label: '语义检索',
    source: 'vector',
    retrieve: async (request) => {
      if (!request.bookId) return empty
      let vector = request.queryVector
      if (!vector?.length) {
        const embedder = registry.resolve<KnowledgeEmbedderProvider>('knowledge.embedder')
        if (!embedder) return empty
        try {
          const [embedded] = await embedder.embed([request.query], request.signal)
          vector = embedded
        } catch {
          return empty
        }
      }
      if (!vector?.length) return empty
      return { source: 'vector', hits: await ports.vector({ ...request, vector }) }
    },
  }

  registerBuiltin<unknown>(manifest, [
    {
      slot: 'knowledge.retriever',
      id: BUILTIN_RETRIEVER_FTS_ID,
      contract: 1,
      order: 10,
      value: fts,
    },
    {
      slot: 'knowledge.retriever',
      id: BUILTIN_RETRIEVER_VECTOR_ID,
      contract: 1,
      order: 20,
      value: vector,
    },
    {
      slot: 'knowledge.embedder',
      id: BUILTIN_EMBEDDER_ID,
      contract: 1,
      order: 10,
      value: ports.embedder,
    },
  ])
}
