/**
 * 原生 JSON 输出的模型白名单。
 *
 * 只对本地实测过的模型下发 `response_format: json_object`；其余模型沿用
 * 提示词约束 + 容错解析。白名单外的模型可能不认识该字段，直接下发会让整批
 * 抽取被 400 拒绝，所以未知模型一律走默认方式。
 */
const NATIVE_JSON_MODELS = new Set([
  'mimo-v2.6:9b-mxfp8',
  'gemma4:26b-mlx',
  'qwen3.8:27b-dflash2-nvfp4',
  'qwen38-deep',
])

/** 归一化 `:latest` 后缀与大小写，避免同名模型因标签不同而漏配。 */
export function normalizeModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/:latest$/, '')
}

export function supportsNativeJsonOutput(model: string | undefined): boolean {
  if (!model) return false
  return NATIVE_JSON_MODELS.has(normalizeModelId(model))
}
