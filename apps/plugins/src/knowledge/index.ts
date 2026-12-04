import { registerBuiltin, registry } from '@glossa/core'
import type { PluginManifest } from '@glossa/plugin-api'
import { runCompilePipeline, type KnowledgeProcessorProvider } from '@glossa/knowledge'

export const BUILTIN_KNOWLEDGE_PROCESSOR_ID = 'processor.compile'

const processorManifest: PluginManifest = {
  id: 'builtin.knowledge-processor',
  name: '内置知识处理',
  type: 'capability',
  version: '1.0.0',
  apiVersion: 1,
  engines: { glossa: '>=0.1 <1' },
  license: 'AGPL-3.0-only',
  entry: './builtin/knowledge-processor.js',
  provides: [{ slot: 'knowledge.processor', id: BUILTIN_KNOWLEDGE_PROCESSOR_ID, contract: 1 }],
  permissions: { required: [] },
}

/** 处理端口、模型调用与预算仍由宿主注入；插件只负责清单与执行入口。 */
const builtinProcessor: KnowledgeProcessorProvider = {
  id: BUILTIN_KNOWLEDGE_PROCESSOR_ID,
  label: '内置编译管线',
  process: (input, ports) => runCompilePipeline(input, ports),
}

export const registerBuiltinKnowledgeProcessor = (): void => {
  if (registry.has('knowledge.processor', BUILTIN_KNOWLEDGE_PROCESSOR_ID)) return
  registerBuiltin(processorManifest, [
    {
      slot: 'knowledge.processor',
      id: BUILTIN_KNOWLEDGE_PROCESSOR_ID,
      contract: 1,
      order: 10,
      value: builtinProcessor,
    },
  ])
}
