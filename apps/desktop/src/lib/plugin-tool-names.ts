const MODEL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const MODEL_NAME_LIMIT = 64

/** FNV-1a：仅用于给改名后的函数名加稳定后缀，不涉及安全。 */
export const pluginToolNameSuffix = (text: string): string => {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value.toString(16).padStart(8, '0').slice(0, 6)
}

/**
 * 模型函数名不能用点，而声明 id 必须带命名空间点号。
 * 改名后统一补哈希后缀，避免 `a.b` 与 `a_b` 撞名；声明 id 仍是调用与审计的唯一标识。
 */
export const pluginToolModelName = (toolId: string): string => {
  if (MODEL_NAME.test(toolId)) return toolId
  const base = toolId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, MODEL_NAME_LIMIT - 7)
  return `${base}_${pluginToolNameSuffix(toolId)}`
}
