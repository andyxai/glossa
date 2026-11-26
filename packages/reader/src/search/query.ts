import {
  SearchQueryError,
  type CompiledQuery,
  type SearchOptions,
  type TextMatch,
} from './types.ts'

const MAX_PROXIMITY_DISTANCE = 500

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const WORD_CHAR = /[\p{L}\p{N}_]/u

const isWordChar = (value: string | undefined): boolean =>
  value !== undefined && WORD_CHAR.test(value)

const isWordBoundary = (text: string, start: number, end: number): boolean =>
  !isWordChar(text[start - 1]) && !isWordChar(text[end])

const toRegex = (source: string, matchCase: boolean, kind: string): RegExp => {
  try {
    return new RegExp(source, matchCase ? 'gu' : 'giu')
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    throw new SearchQueryError(`${kind}有误：${detail}`)
  }
}

const scan = function* (
  regex: RegExp,
  text: string,
  matchWholeWords: boolean,
): Generator<TextMatch, void, undefined> {
  regex.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    // 零宽匹配（如 a*）没有可高亮的内容，跳过并前进一格避免死循环
    if (match[0].length === 0) {
      regex.lastIndex = start + 1
      continue
    }
    if (!matchWholeWords || isWordBoundary(text, start, end)) {
      yield { start, end }
    }
  }
}

const compileLiteral = (
  query: string,
  matchCase: boolean,
  matchWholeWords: boolean,
): CompiledQuery => {
  const regex = toRegex(escapeRegExp(query), matchCase, '关键词')
  return {
    empty: query.length === 0,
    find: (text) => scan(regex, text, matchWholeWords),
  }
}

const compileRegex = (
  query: string,
  matchCase: boolean,
  matchWholeWords: boolean,
): CompiledQuery => {
  const regex = toRegex(query, matchCase, '正则表达式')
  return {
    empty: query.length === 0,
    find: (text) => scan(regex, text, matchWholeWords),
  }
}

const compileProximity = (
  options: SearchOptions,
  matchCase: boolean,
  matchWholeWords: boolean,
): CompiledQuery => {
  const a = options.proximity?.a ?? ''
  const b = options.proximity?.b ?? ''
  if (!a.trim() || !b.trim()) {
    throw new SearchQueryError('邻近词需要填写两个词')
  }
  const rawDistance = Number(options.proximity?.distance)
  const distance = Number.isFinite(rawDistance)
    ? Math.max(0, Math.min(MAX_PROXIMITY_DISTANCE, Math.floor(rawDistance)))
    : 50
  const gap = `[\\s\\S]{0,${distance}}?`
  const left = escapeRegExp(a.trim())
  const right = escapeRegExp(b.trim())
  const regex = toRegex(`${left}${gap}${right}|${right}${gap}${left}`, matchCase, '邻近词')
  return {
    empty: false,
    find: (text) => scan(regex, text, matchWholeWords),
  }
}

/**
 * 把搜索选项编译为「在一个字符串上迭代命中区间」的对象。
 * 正则 / 邻近词语法错误会抛 SearchQueryError（中文提示，可直接展示）。
 */
export const compileSearch = (options: SearchOptions = {}): CompiledQuery => {
  const matchCase = options.matchCase === true
  const matchWholeWords = options.matchWholeWords === true
  if (options.proximity) {
    return compileProximity(options, matchCase, matchWholeWords)
  }
  const query = options.query ?? ''
  if (options.regex) return compileRegex(query, matchCase, matchWholeWords)
  return compileLiteral(query, matchCase, matchWholeWords)
}

export const findTextMatches = (text: string, options: SearchOptions = {}): TextMatch[] => [
  ...compileSearch(options).find(text),
]
