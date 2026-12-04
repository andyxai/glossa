/**
 * 模型输出的最小 JSON 抽取：取最外层对象，并对本地模型常见的转义瑕疵做兜底修复。
 * 修复只处理引号/换行/尾逗号这类格式问题，内容仍由下游 Schema 校验。
 */

/** 字符串内未转义的英文双引号：后面不是结构分隔符时按正文引号转义。 */
function repairJsonText(input: string): string {
  let out = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (!inString) {
      out += char
      if (char === '"') inString = true
      continue
    }
    if (escaped) {
      out += char
      escaped = false
      continue
    }
    if (char === '\\') {
      out += char
      escaped = true
      continue
    }
    if (char === '"') {
      let next = index + 1
      while (next < input.length && /\s/.test(input[next])) next += 1
      const follower = input[next]
      if (
        follower === undefined ||
        follower === ',' ||
        follower === '}' ||
        follower === ']' ||
        follower === ':'
      ) {
        out += char
        inString = false
      } else {
        out += '\\"'
      }
      continue
    }
    if (char === '\n') {
      out += '\\n'
      continue
    }
    if (char === '\r') {
      out += '\\r'
      continue
    }
    if (char === '\t') {
      out += '\\t'
      continue
    }
    out += char
  }
  return out.replace(/,\s*([}\]])/g, '$1')
}

export function parseJsonObject(text: string): unknown {
  const trimmed = text.trim()
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  const start = unfenced.indexOf('{')
  const end = unfenced.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型输出不是 JSON 对象')
  const body = unfenced.slice(start, end + 1)
  try {
    return JSON.parse(body)
  } catch (firstError) {
    try {
      return JSON.parse(repairJsonText(body))
    } catch {
      throw firstError
    }
  }
}
