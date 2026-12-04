export type PageTurn = -1 | 1 | 0

export interface LayoutAxis {
  vertical: boolean
  rtl: boolean
}

/**
 * 是否按右起翻页。竖排书即使分页器报 rtl=false（纵向滚动轴），
 * 阅读顺序仍是从右往左，方向键与两侧按钮要和 RTL 一致。
 * 重载完成前实际轴为空，用预设计划兜底。
 */
export const readingIsRtl = (
  axis: LayoutAxis | null,
  progression: 'ltr' | 'rtl' | 'auto',
): boolean => (axis ? axis.vertical || axis.rtl : progression === 'rtl')

/**
 * 键盘翻页：RTL 时左右方向键互换；竖排分页轴是纵向，上下方向键也翻页；
 * PageUp/PageDown 与空格始终按「前/后」。返回 0 表示这个键不翻页。
 */
export const pageTurnForKey = (key: string, rtl: boolean, vertical = false): PageTurn => {
  if (key === 'PageDown' || key === ' ') return 1
  if (key === 'PageUp') return -1
  if (vertical && key === 'ArrowDown') return 1
  if (vertical && key === 'ArrowUp') return -1
  if (key === 'ArrowRight') return rtl ? -1 : 1
  if (key === 'ArrowLeft') return rtl ? 1 : -1
  return 0
}

/** 屏幕左右两侧的翻页按钮：RTL 时点击方向对调。 */
export const pageTurnForSide = (side: 'left' | 'right', rtl: boolean): -1 | 1 => {
  if (side === 'left') return rtl ? 1 : -1
  return rtl ? -1 : 1
}

const WHEEL_TURN_DISTANCE = 50
const WHEEL_GESTURE_GAP_MS = 250

/**
 * 触控板双指滑动翻页：macOS 滑动派发 wheel 而非 touch，分页器只认 touch，
 * 由宿主累积位移折成翻页。过阈值翻一页后锁定本次手势，松指后的惯性尾流
 * 不再触发；静默超过间隔才算新的一次滑动。横向按 RTL 对调，纵向恒为「下=后」。
 */
export const createWheelPageTurn = (
  onTurn: (direction: -1 | 1) => void,
  now: () => number = () => Date.now(),
) => {
  let accX = 0
  let accY = 0
  let last = Number.NEGATIVE_INFINITY
  let turned = false
  return (deltaX: number, deltaY: number, rtl: boolean): void => {
    const t = now()
    if (t - last > WHEEL_GESTURE_GAP_MS) {
      accX = 0
      accY = 0
      turned = false
    }
    last = t
    if (turned) return
    accX += deltaX
    accY += deltaY
    if (Math.abs(accX) < WHEEL_TURN_DISTANCE && Math.abs(accY) < WHEEL_TURN_DISTANCE) return
    turned = true
    onTurn(
      Math.abs(accX) >= Math.abs(accY)
        ? pageTurnForSide(accX > 0 ? 'right' : 'left', rtl)
        : accY > 0
          ? 1
          : -1,
    )
  }
}
