export interface ProximityQuery {
  a: string
  b: string
  /** 两个词之间允许的最大字符数（含空白） */
  distance: number
}

export interface SearchOptions {
  query?: string
  matchCase?: boolean
  matchWholeWords?: boolean
  /** 把 query 当作 JavaScript 正则表达式 */
  regex?: boolean
  proximity?: ProximityQuery
}

export interface TextMatch {
  start: number
  end: number
}

export interface CompiledQuery {
  empty: boolean
  find(text: string): Generator<TextMatch, void, undefined>
}

export class SearchQueryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SearchQueryError'
  }
}
