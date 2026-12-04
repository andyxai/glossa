export { builtinCapabilityPlugin } from './catalog/index.ts'
export * from './export/index.ts'
export * from './lookup/index.ts'
export {
  registerBuiltinKnowledgeProcessor,
  BUILTIN_KNOWLEDGE_PROCESSOR_ID,
} from './knowledge/index.ts'
export { registerBuiltinGraphLayoutPlugin, BUILTIN_GRAPH_LAYOUT_ID } from './graph/index.ts'
export { registerBuiltinLearningPlugins, type LearningPluginOptions } from './learning/index.ts'
export {
  registerBuiltinRetrievalPlugins,
  BUILTIN_RETRIEVER_FTS_ID,
  BUILTIN_RETRIEVER_VECTOR_ID,
  BUILTIN_EMBEDDER_ID,
  type RetrievalPluginPorts,
} from './retrieval/index.ts'
export {
  feynmanModuleManifest,
  BUILTIN_FEYNMAN_PLUGIN_ID,
  BUILTIN_FEYNMAN_MODULE_ID,
  FEYNMAN_REPORTS_DATASET_ID,
} from './feynman/index.ts'
