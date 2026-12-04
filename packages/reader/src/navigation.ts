import type { OpenedBook } from './index.ts'

/** 引用跳转失败时，用来源原文片段重新在书内定位。 */
export const relocationQuery = (quote: string): string =>
  quote.replace(/\s+/g, ' ').trim().slice(0, 32)

/**
 * 跳到指定 CFI 并返回是否真的跳成功。
 * foliate 的 goTo 失败只 resolve(undefined)、不 reject；paginator 对越界章节还会
 * 静默不跳并让 goTo 返回已解析对象，所以先校验章节范围，再看返回值。
 */
export const jumpToEpubCfi = async (
  view: OpenedBook['view'],
  cfi: string,
  options?: { highlight?: boolean },
): Promise<boolean> => {
  const resolve = view.resolveNavigation
  if (resolve) {
    const target = resolve.call(view, cfi)
    if (!target) return false
    const sections = (view as { book?: { sections?: unknown[] } }).book?.sections
    if (sections && (target.index < 0 || target.index >= sections.length)) return false
  }
  // foliate 的 select 会在跳转后选中目标范围，用于引用卡「跳回并高亮」。
  if (options?.highlight && view.select) {
    await view.select(cfi)
    return true
  }
  const moved = await (view.goTo(cfi) as Promise<unknown>)
  return Boolean(moved) || !resolve
}
