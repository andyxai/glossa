/**
 * DialogShell 的纯函数 helper：焦点圈定的 Tab 循环与面板宽度解析。
 * 与 ConfirmDialog / NotesPanel 既有 FOCUSABLE 选择器保持一致。
 */

export const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary:first-of-type, [tabindex]:not([tabindex="-1"])'

/**
 * 焦点圈定：给定可聚焦元素数量与当前焦点下标，返回需要「绕回」的目标下标。
 * - 不在边界上时返回 null（交给浏览器默认 Tab 行为）。
 * - 焦点不在列表内（current < 0，如落在面板容器上）时，正向取第一个、反向取最后一个。
 * - 列表为空返回 null。
 */
export const wrapFocusIndex = (
  count: number,
  current: number,
  shiftKey: boolean,
): number | null => {
  if (count <= 0) return null
  if (current < 0 || current >= count) return shiftKey ? count - 1 : 0
  if (shiftKey && current === 0) return count - 1
  if (!shiftKey && current === count - 1) return 0
  return null
}

/** 按横向 tablist 的可见项顺序，返回要聚焦和激活的下标。 */
export const tabNavigationIndex = (key: string, count: number, current: number): number | null => {
  if (current < 0 || current >= count) return null
  switch (key) {
    case 'ArrowLeft':
      return (current - 1 + count) % count
    case 'ArrowRight':
      return (current + 1) % count
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

/**
 * 面板宽度：数字按 px 解释并夹在视口内（min(Npx, 100%)）；
 * 字符串原样透传（如 'min(560px, 100%)'）；缺省/非法值返回 undefined 走 CSS 默认宽度。
 */
export const dialogPanelWidth = (width?: number | string): string | undefined => {
  if (typeof width === 'number') {
    return Number.isFinite(width) && width > 0 ? `min(${width}px, 100%)` : undefined
  }
  if (typeof width === 'string' && width.trim() !== '') return width
  return undefined
}
