/**
 * 翻页动画方案（对标 Apple Books：直切 / 滑动 / 淡化 / 覆盖 / 卷曲）。
 * 这里只放纯函数：模式解析、折叠几何与缓动，供 vendor paginator 与宿主设置层共用，
 * 也便于单测。DOM 侧的快照图层引擎在 vendor/foliate-js/paginator.js。
 */

export type PageTurnMode = 'none' | 'slide' | 'fade' | 'cover' | 'curl'

export const PAGE_TURN_MODES: readonly PageTurnMode[] = ['none', 'slide', 'fade', 'cover', 'curl']

/** 默认滑动：与引入本设置前的 foliate `animated` 行为一致，老用户无感。 */
export const PAGE_TURN_DEFAULT: PageTurnMode = 'slide'

export const normalizePageTurn = (value: unknown): PageTurnMode =>
  PAGE_TURN_MODES.includes(value as PageTurnMode) ? (value as PageTurnMode) : PAGE_TURN_DEFAULT

/** fade/cover/curl 走快照图层；none/slide 走 paginator 原生滚动路径。 */
export const isOverlayTurn = (mode: unknown): mode is 'fade' | 'cover' | 'curl' =>
  mode === 'fade' || mode === 'cover' || mode === 'curl'

export const easeOutCubic = (x: number): number => 1 - (1 - x) ** 3

export interface TurnTiming {
  duration: number
  ease: (x: number) => number
}

/** 时长参考 Apple Books 实测区间：滑动 240–300、卷曲 320–420、淡化 ~100–200ms。 */
export const TURN_TIMING: Record<'fade' | 'cover' | 'curl' | 'slide', TurnTiming> = {
  fade: { duration: 180, ease: easeOutCubic },
  cover: { duration: 300, ease: easeOutCubic },
  curl: { duration: 420, ease: easeOutCubic },
  slide: { duration: 300, ease: easeOutCubic },
}

export interface TurnGeometry {
  /** 卷曲折叠的 transform-origin（书脊一侧） */
  origin: string
  foldAxis: 'rotateY' | 'rotateX'
  /** 折叠完成时的带符号角度（度）；从 0 动画到该值 */
  foldAngle: number
  /** 覆盖/滑动时新页的起始位移（页宽/页高的百分比） */
  enterX: number
  enterY: number
  /** 纸面明暗渐变方向：从书脊边指向自由边 */
  shade: string
}

/**
 * 折叠与位移几何。dir=+1 下一页、-1 上一页；vertical 为竖排（上下翻页），
 * rtl 为右起横排。旧页总是向行进反方向折走，露出底下已就位的新页。
 */
export const turnGeometry = (dir: 1 | -1, vertical: boolean, rtl: boolean): TurnGeometry => {
  if (vertical) {
    return {
      origin: dir > 0 ? '50% 0%' : '50% 100%',
      foldAxis: 'rotateX',
      foldAngle: dir * 180,
      enterX: 0,
      enterY: dir * 100,
      shade: dir > 0 ? 'to bottom' : 'to top',
    }
  }
  // 屏幕上的行进方向：右起横排时下一页从左侧进入
  const s = dir * (rtl ? -1 : 1)
  return {
    origin: s > 0 ? '0% 50%' : '100% 50%',
    foldAxis: 'rotateY',
    foldAngle: -s * 180,
    enterX: s * 100,
    enterY: 0,
    shade: s > 0 ? 'to right' : 'to left',
  }
}
