/** 中文按二元组、西文按词切分，供标注/笔记等本地检索做模糊匹配。 */
export function queryTokens(query: string): string[] {
  const tokens = new Set<string>()
  for (const part of query.toLowerCase().split(/[\s，,。．.？?！!、：:；;（）()「」“”"'’]+/)) {
    if (!part) continue
    if (/[\u4e00-\u9fff]/.test(part)) {
      if (part.length === 1) tokens.add(part)
      for (let index = 0; index < part.length - 1; index += 1) {
        tokens.add(part.slice(index, index + 2))
      }
    } else {
      tokens.add(part)
    }
  }
  return [...tokens]
}

/** 命中的词元数量；0 表示不相关。 */
export function matchScore(text: string, tokens: readonly string[]): number {
  const haystack = text.toLowerCase()
  let score = 0
  for (const token of tokens) {
    if (haystack.includes(token)) score += 1
  }
  return score
}
