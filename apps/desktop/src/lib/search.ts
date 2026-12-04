import {
  jumpToEpubCfi,
  relocationQuery,
  type OpenedBook,
  type ProximityQuery,
  type SearchGroup,
  type SearchHit,
  type SearchYield,
  type TextSearchHit,
} from '@glossa/reader'
import { translate } from './i18n/catalog.ts'

/**
 * 书内搜索会话。
 *
 * 设计要点：
 * - EPUB 走 foliate-js 的 `view.search()` 异步生成器，逐章返回分组（label 已是
 *   TOC 章节名），搜索框由上游自己绘制；
 * - TXT 走 `view.textSearch()`，一次性返回按章节分组的命中；
 * - 会话内部维护递增 token：每次 run / cancel / clear 都会让旧任务失效，
 *   旧任务后续的回调被静默丢弃，避免快速输入时结果错乱；
 * - 会话不负责打开/关闭 view，只负责搜索与清理高亮。
 */

export interface SearchRequestOptions {
  query: string
  matchCase: boolean
  matchWholeWords: boolean
  regex?: boolean
  proximity?: ProximityQuery
}

export interface SearchHandlers {
  onGroups(groups: SearchGroup[]): void
  onProgress(progress: number): void
  onDone(total: number): void
  onError(message: string): void
}

export interface SearchSession {
  run(options: SearchRequestOptions, handlers: SearchHandlers): Promise<void>
  cancel(): void
  clear(): void
  select(hit: SearchHit): Promise<void>
}

const FORMAT_UNSUPPORTED = '当前格式暂不支持书内搜索'

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0

const errorDetail = (cause: unknown): string =>
  cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : ''

const describeSearchError = (cause: unknown): string => {
  const detail = errorDetail(cause).trim()
  return detail ? translate('书内搜索失败：{detail}', { detail }) : translate('书内搜索失败')
}

const isProgress = (value: SearchYield): value is { progress: number } =>
  typeof value === 'object' && value !== null && 'progress' in value

const isGroup = (value: SearchYield): value is { label: string; subitems: SearchHit[] } =>
  typeof value === 'object' &&
  value !== null &&
  'label' in value &&
  Array.isArray((value as { subitems?: unknown }).subitems)

export const createSearchSession = (view: OpenedBook['view'], format: string): SearchSession => {
  const kind = format.trim().toLowerCase()
  let token = 0
  let iterator: AsyncIterator<SearchYield> | null = null

  const stopIterator = (): void => {
    const active = iterator
    iterator = null
    if (!active) return
    try {
      // 让 for await 循环立即结束；上游会自行回收已挂载的搜索标注
      void active.return?.(undefined)
    } catch {
      // 清理异常不影响后续搜索
    }
  }

  const clearVisuals = (): void => {
    view.clearSearch?.()
    view.clearTextSearch?.()
  }

  /** 让所有在途任务失效并清掉阅读器里的高亮 */
  const invalidate = (): void => {
    token += 1
    stopIterator()
    clearVisuals()
  }

  const runEpub = async (
    options: SearchRequestOptions,
    handlers: SearchHandlers,
    runToken: number,
  ): Promise<void> => {
    const search = view.search
    if (!search) {
      handlers.onError(translate(FORMAT_UNSUPPORTED))
      return
    }

    const active = search.call(view, {
      query: options.query,
      matchCase: options.matchCase,
      matchWholeWords: options.matchWholeWords,
      regex: options.regex,
      proximity: options.proximity,
    })
    iterator = active

    let groups: SearchGroup[] = []
    let total = 0

    try {
      for await (const chunk of active) {
        if (runToken !== token) break
        if (chunk === 'done') continue
        if (isProgress(chunk)) {
          handlers.onProgress(clamp01(chunk.progress))
          continue
        }
        if (!isGroup(chunk)) continue

        // 同名章节（多个「前言」等）合并到同一组，计数累加
        const label = chunk.label.trim() || translate('未命名章节')
        const existing = groups.findIndex((group) => group.label === label)
        const items = chunk.subitems.slice()
        if (existing >= 0) {
          const merged = [...groups[existing].items, ...items]
          groups = groups.slice()
          groups[existing] = { ...groups[existing], items: merged }
        } else {
          groups = [...groups, { label, items }]
        }
        total += items.length
        handlers.onGroups(groups)
      }
      if (runToken !== token) return
      handlers.onDone(total)
    } catch (cause) {
      if (runToken === token) handlers.onError(describeSearchError(cause))
    } finally {
      if (iterator === active) iterator = null
    }
  }

  const runTxt = async (
    options: SearchRequestOptions,
    handlers: SearchHandlers,
    runToken: number,
  ): Promise<void> => {
    const textSearch = view.textSearch
    if (!textSearch) {
      handlers.onError(translate(FORMAT_UNSUPPORTED))
      return
    }

    try {
      const results = await textSearch.call(view, {
        query: options.query,
        matchCase: options.matchCase,
        matchWholeWords: options.matchWholeWords,
        regex: options.regex,
        proximity: options.proximity,
      })
      if (runToken !== token) return

      const groups: SearchGroup[] = results.map((entry) => ({
        label: entry.label,
        index: entry.index,
        items: entry.items,
      }))
      const total = groups.reduce((sum, group) => sum + group.items.length, 0)
      handlers.onProgress(1)
      handlers.onGroups(groups)
      handlers.onDone(total)
    } catch (cause) {
      if (runToken === token) handlers.onError(describeSearchError(cause))
    }
  }

  const run = async (options: SearchRequestOptions, handlers: SearchHandlers): Promise<void> => {
    invalidate()
    const runToken = ++token

    if (!options.query.trim()) {
      handlers.onDone(0)
      return
    }
    if (kind === 'pdf' || kind === 'txt') {
      await runTxt(options, handlers, runToken)
      return
    }
    if (view.search) {
      await runEpub(options, handlers, runToken)
      return
    }
    handlers.onError(translate(FORMAT_UNSUPPORTED))
  }

  const cancel = (): void => {
    invalidate()
  }

  const clear = (): void => {
    invalidate()
  }

  const select = async (hit: SearchHit): Promise<void> => {
    try {
      if (kind === 'txt' || (!hit.cfi && hit.id)) {
        const selectHit = view.selectTextSearchHit
        if (!selectHit || !hit.id) throw new Error(translate('当前格式暂不支持定位搜索结果'))
        await selectHit.call(view, hit as TextSearchHit)
        return
      }
      if (hit.cfi && view.goTo) {
        await view.goTo(hit.cfi)
        return
      }
      if (hit.id && view.selectTextSearchHit) {
        await view.selectTextSearchHit(hit as TextSearchHit)
        return
      }
      throw new Error(translate('这条结果缺少定位信息'))
    } catch (cause) {
      const detail = errorDetail(cause).trim()
      throw new Error(
        detail
          ? translate('无法定位该搜索结果：{detail}', { detail })
          : translate('无法定位该搜索结果'),
      )
    }
  }

  return { run, cancel, clear, select }
}

export const relocateByQuote = async (
  view: OpenedBook['view'],
  format: string,
  quote: string,
): Promise<boolean> => {
  const query = relocationQuery(quote)
  if (!query) return false

  const isEpub = format.trim().toLowerCase() === 'epub'
  const session = createSearchSession(view, format)
  let first: SearchHit | undefined
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (found: boolean): void => {
      if (!settled) {
        settled = true
        resolve(found)
      }
    }

    void session
      .run(
        { query, matchCase: false, matchWholeWords: false },
        {
          onGroups: (groups) => {
            if (settled || first) return
            first = groups.flatMap((group) => group.items)[0]
          },
          onProgress: () => {},
          onDone: () => {
            const hit = first
            if (!hit) {
              session.clear()
              finish(false)
              return
            }
            const moved: Promise<boolean> =
              isEpub && hit.cfi
                ? jumpToEpubCfi(view, hit.cfi)
                : session.select(hit).then(() => true)
            void moved
              .then((ok) => {
                if (ok) {
                  settled = true
                  resolve(true)
                  return
                }
                session.clear()
                finish(false)
              })
              .catch(() => {
                session.clear()
                finish(false)
              })
          },
          onError: () => {
            session.clear()
            finish(false)
          },
        },
      )
      .catch(() => finish(false))
  })
}
