/**
 * 助手 trace 诊断适配：只转发 assistant 包的纯函数与 DTO 类型。
 * 不做 IO、不持有状态；trace 文本由调用方导出后传入。
 */
export {
  diagnoseTrace,
  diagnosisMarkdown,
  parseTraceExport,
  type DiagnosisResult,
  type MetricValue,
} from '@glossa/assistant'
