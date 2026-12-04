/** 应用装配：注册内置 provider，不承载业务流程。 */
import {
  registerBuiltinKnowledgeProcessor,
  registerBuiltinRetrievalPlugins,
  BUILTIN_EMBEDDER_ID,
} from '@glossa/plugins-system'
import { type Chapter, type ChunkHit } from '../lib/types'
import { type ScoredHit } from '@glossa/knowledge'
import { listChapters, searchChunksFts, searchChunksVector } from '../lib/api'
import { embeddingQueryVector } from '../lib/embedding'
import { type AssistantProvider } from '../services/assistant/contracts.ts'
import { startAssistant, pendingAssistantApproval } from '../services/assistant/runtime.ts'
import { type PluginManifest, registry, registerBuiltin } from '@glossa/core'

function chapterIndexOf(chapters: Chapter[]): Map<string, number> {
  return new Map(chapters.map((chapter, index) => [chapter.id, index]))
}

function mapChunkHits(
  hits: ChunkHit[],
  chapterIndex: Map<string, number>,
  bookId: string,
): ScoredHit[] {
  return hits.map((hit) => ({
    id: hit.chunkId,
    score: hit.score,
    bookId,
    chapterId: hit.chapterId ?? undefined,
    chapterIndex: hit.chapterIndex ?? (hit.chapterId ? chapterIndex.get(hit.chapterId) : undefined),
    charStart: hit.charStart,
    cfi: hit.cfi ?? undefined,
    text: hit.snippet,
  }))
}

const builtinAssistantProvider: AssistantProvider = {
  start: startAssistant,
  pending: pendingAssistantApproval,
}

const assistantManifest: PluginManifest = {
  id: 'builtin.assistant',
  name: '内置助手',
  type: 'agent',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/assistant.js',
  provides: [{ slot: 'action.ask', id: 'builtin.assistant', contract: 1 }],
  contributes: {
    agents: [
      {
        id: 'builtin.assistant',
        displayName: '内置助手',
        tools: ['search_text', 'search_annotations', 'read_wiki'],
        policy: { autonomy: 'read-only', maxSteps: 8, maxDurationMs: 120_000 },
      },
    ],
  },
  permissions: {
    required: ['data:read:content', 'net:http', 'agent:run'],
    optional: ['data:read:annotations', 'data:read:wiki'],
  },
}

export function registerApplicationProviders(): void {
  registerBuiltinKnowledgeProcessor()
  registerBuiltinRetrievalPlugins({
    fts: async (request) => {
      const bookId = request.bookId
      if (!bookId) return []
      const [chapters, hits] = await Promise.all([
        listChapters(bookId),
        searchChunksFts(bookId, request.query, request.limit ?? 20),
      ])
      return mapChunkHits(hits, chapterIndexOf(chapters), bookId)
    },
    vector: async (request) => {
      const bookId = request.bookId
      if (!bookId) return []
      const [chapters, hits] = await Promise.all([
        listChapters(bookId),
        searchChunksVector(bookId, request.vector, request.limit ?? 20),
      ])
      return mapChunkHits(hits, chapterIndexOf(chapters), bookId)
    },
    embedder: {
      id: BUILTIN_EMBEDDER_ID,
      modelId: 'desktop.embedding',
      embed: async (texts) => {
        const vectors = await Promise.all(texts.map((text) => embeddingQueryVector(text)))
        return vectors.map((vector) => vector ?? [])
      },
    },
  })
  if (!registry.has('action.ask', 'builtin.assistant')) {
    registerBuiltin<AssistantProvider>(assistantManifest, [
      {
        slot: 'action.ask',
        id: 'builtin.assistant',
        contract: 1,
        order: 10,
        value: builtinAssistantProvider,
      },
    ])
  }
}
