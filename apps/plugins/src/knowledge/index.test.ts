import { ok, strictEqual } from 'node:assert'
import { test } from 'node:test'
import { registry } from '@glossa/core'
import type { KnowledgeProcessorProvider } from '@glossa/knowledge'
import { BUILTIN_KNOWLEDGE_PROCESSOR_ID, registerBuiltinKnowledgeProcessor } from './index.ts'

test('内置知识处理 provider 注册幂等且可解析', () => {
  registerBuiltinKnowledgeProcessor()
  registerBuiltinKnowledgeProcessor()

  const entries = registry.list<KnowledgeProcessorProvider>('knowledge.processor')
  strictEqual(entries.length, 1)
  strictEqual(entries[0].pluginId, 'builtin.knowledge-processor')

  const provider = registry.resolve<KnowledgeProcessorProvider>('knowledge.processor')
  ok(provider)
  strictEqual(provider.id, BUILTIN_KNOWLEDGE_PROCESSOR_ID)
  strictEqual(provider.label, '内置编译管线')
  strictEqual(typeof provider.process, 'function')
})
