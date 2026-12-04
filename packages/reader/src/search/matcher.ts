import { compileSearch } from './query.ts'
import { createLocator } from './locate.ts'
import { makeSearchExcerpt } from './excerpt.ts'
import type { SearchExcerpt } from '../index.ts'

type MakeRange = (
  startIndex: number,
  startOffset: number,
  endIndex: number,
  endOffset: number,
) => Range

type WalkerResult = { range: Range; excerpt: SearchExcerpt }

type TextWalker = (
  x: Document,
  func: (strs: string[], makeRange: MakeRange) => Generator<WalkerResult>,
) => Generator<WalkerResult>

export interface MatcherOptions {
  matchCase?: boolean
  matchWholeWords?: boolean
  regex?: boolean
  proximity?: { a: string; b: string; distance: number }
  [key: string]: unknown
}

/**
 * 与 foliate-js `searchMatcher` 同签名，但命中判定走 Glossa 的查询编译
 * （正则 / 邻近词 / 整词 / 大小写），供 `view.search({ matcherFactory })` 注入。
 */
export const createSearchMatcher = (textWalker: TextWalker, options: MatcherOptions = {}) =>
  function* (doc: Document, query: string): Generator<WalkerResult> {
    const compiled = compileSearch({
      query,
      matchCase: options.matchCase,
      matchWholeWords: options.matchWholeWords,
      regex: options.regex,
      proximity: options.proximity,
    })
    if (compiled.empty) return

    yield* textWalker(doc, function* (strs, makeRange) {
      const text = strs.join('')
      if (!text) return
      const { offsets, locate } = createLocator(strs)
      for (const { start, end } of compiled.find(text)) {
        const startIndex = locate(start)
        const endIndex = locate(end)
        yield {
          range: makeRange(
            startIndex,
            start - offsets[startIndex],
            endIndex,
            end - offsets[endIndex],
          ),
          excerpt: makeSearchExcerpt(text, start, end),
        }
      }
    })
  }
