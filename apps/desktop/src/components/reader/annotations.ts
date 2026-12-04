import { type Annotation } from '../../lib/types'
import { type SearchHit, type TextAnnotationItem, type OpenedBook } from '@glossa/reader'
import { createAnchor, matchesExcerpt } from '@glossa/core'
import { annotationColorCss, annotationLineColorCss } from '../../lib/annotations'

export const effectiveCfi = (annotation: Annotation, overrides: Map<string, string>): string =>
  overrides.get(annotation.id) ?? annotation.cfi

const hitMatchesAnnotation = (hit: SearchHit, annotation: Annotation): boolean => {
  if (!hit.cfi) return false
  const anchor = createAnchor({
    kind: 'cfi',
    location: annotation.cfi,
    quote: annotation.quote,
    prefix: annotation.quotePrefix,
    suffix: annotation.quoteSuffix,
  })
  return anchor ? matchesExcerpt(anchor, hit.excerpt) : false
}

export const textAnnotationItems = (annotations: Annotation[]): TextAnnotationItem[] =>
  annotations
    .filter(
      (annotation) => annotation.kind === 'highlight' && annotation.anchor && annotation.anchorKind,
    )
    .map((annotation) => ({
      id: annotation.id,
      kind: annotation.kind,
      style: annotation.style,
      color: annotationColorCss(annotation.color),
      lineColor: annotationLineColorCss(annotation.color),
      anchor: annotation.anchor as string,
      anchorKind: annotation.anchorKind as NonNullable<Annotation['anchorKind']>,
    }))

export const isAnchored = (annotation: Annotation): boolean =>
  Boolean(annotation.anchor && annotation.anchorKind)

/** CFI 失效时用原文 + 前后文在所属章节内重新锚定 */
export const resolveAnnotationTarget = async (
  view: OpenedBook['view'],
  annotation: Annotation,
  skipNavigationCheck = false,
): Promise<string | null> => {
  const resolveNavigation = view.resolveNavigation
  if (!skipNavigationCheck && resolveNavigation) {
    try {
      const resolved = resolveNavigation.call(view, annotation.cfi)
      if (resolved && resolved.index === annotation.section) {
        const doc = view.renderer
          ?.getContents?.()
          .find((entry) => entry.index === resolved.index)?.doc
        if (!doc || typeof resolved.anchor !== 'function') return annotation.cfi
        const range = resolved.anchor(doc) as Range | null
        // 同章节但 CFI 已指向空范围时，仍要退回原文搜索，避免静默不画
        if (range?.toString().trim() || (range?.getClientRects?.().length ?? 0) > 0) {
          return annotation.cfi
        }
      }
    } catch {
      // CFI 无法解析，走文本回退
    }
  }

  const search = view.search
  const query = annotation.quote.trim().slice(0, 80)
  if (!search || !query) return null

  try {
    for await (const chunk of search.call(view, { query, index: annotation.section })) {
      if (chunk === 'done' || typeof chunk !== 'object' || chunk === null) continue
      if ('subitems' in chunk && Array.isArray(chunk.subitems)) {
        for (const hit of chunk.subitems) {
          if (hitMatchesAnnotation(hit, annotation)) return hit.cfi ?? null
        }
        continue
      }
      if ('excerpt' in chunk && hitMatchesAnnotation(chunk as SearchHit, annotation)) {
        return (chunk as SearchHit).cfi ?? null
      }
    }
  } catch {
    // 搜索失败按锚点失效处理
  } finally {
    view.clearSearch?.()
  }
  return null
}

export const replayAnnotation = async (
  view: OpenedBook['view'],
  annotation: Annotation,
  overrides: Map<string, string>,
): Promise<void> => {
  const add = view.addAnnotation
  if (!add || annotation.kind !== 'highlight') return
  const target = await resolveAnnotationTarget(view, annotation)
  if (!target) return
  if (target !== annotation.cfi) overrides.set(annotation.id, target)
  try {
    await add.call(view, { value: target })
  } catch {
    // 单条标注失败不影响其余标注
  }
}

export const removeAnnotationMark = async (
  view: OpenedBook['view'],
  annotation: Annotation,
  overrides: Map<string, string>,
): Promise<void> => {
  if (annotation.kind !== 'highlight' || !view.deleteAnnotation) return
  try {
    await view.deleteAnnotation.call(view, { value: effectiveCfi(annotation, overrides) })
  } catch {
    // 覆盖层可能已随章节卸载，忽略
  }
}
