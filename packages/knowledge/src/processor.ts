import type { CompilePipelineInput, PipelinePorts, PipelineResult } from './pipeline.ts'

/**
 * 知识处理槽位契约：输入、端口与取消信号都由宿主准备，
 * provider 不直接读库、不取密钥，只决定处理流程本身。
 */
export interface KnowledgeProcessorProvider {
  readonly id: string
  readonly label: string
  process(input: CompilePipelineInput, ports: PipelinePorts): Promise<PipelineResult>
}
