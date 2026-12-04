import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window'
import { isDesktopShell, isMobileShell } from './api'
import {
  initialLayoutMode,
  loadLayoutMode,
  normalizeLayoutMode,
  saveLayoutMode,
  type LayoutMode,
} from './settings'

export const LAYOUT_CHANGED_EVENT = 'glossa-layout-changed'

const PHONE_WIDTH = 390
const PHONE_HEIGHT = 844
const DESKTOP_MIN = { width: 860, height: 560 }
const PHONE_MIN = { width: 360, height: 560 }
const DESKTOP_SIZE_KEY = 'glossa.layout.desktop-size'

const applyDocumentMode = (mode: LayoutMode): void => {
  document.documentElement.dataset.layout = mode
}

interface WindowSize {
  width: number
  height: number
}

const readDesktopSize = (): WindowSize => {
  try {
    const raw = window.localStorage.getItem(DESKTOP_SIZE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowSize>
      if (typeof parsed.width === 'number' && typeof parsed.height === 'number') {
        return { width: parsed.width, height: parsed.height }
      }
    }
  } catch {
    // 缓存损坏时回到默认尺寸
  }
  return { width: 1200, height: 800 }
}

const rememberDesktopSize = async (): Promise<void> => {
  const win = getCurrentWindow()
  const [size, scale] = await Promise.all([win.innerSize(), win.scaleFactor()])
  const width = Math.round(size.width / scale)
  const height = Math.round(size.height / scale)
  window.localStorage.setItem(DESKTOP_SIZE_KEY, JSON.stringify({ width, height }))
}

const applyWindowMode = async (mode: LayoutMode): Promise<void> => {
  if (!isDesktopShell()) return
  const win = getCurrentWindow()
  if (mode === 'phone') {
    await rememberDesktopSize().catch(() => undefined)
    await win.setMinSize(new LogicalSize(PHONE_MIN.width, PHONE_MIN.height))
    await win.setSize(new LogicalSize(PHONE_WIDTH, PHONE_HEIGHT))
    return
  }
  await win.setMinSize(new LogicalSize(DESKTOP_MIN.width, DESKTOP_MIN.height))
  const size = readDesktopSize()
  await win.setSize(new LogicalSize(size.width, size.height))
}

/** resizeWindow 只在用户显式切换或启动时恢复手机窗口时为 true。 */
export const applyLayoutMode = async (
  mode: LayoutMode,
  options: { resizeWindow: boolean },
): Promise<void> => {
  applyDocumentMode(mode)
  if (!options.resizeWindow) return
  try {
    await applyWindowMode(mode)
  } catch {
    // 浏览器预览或缺少窗口权限时只保留排版切换
  }
}

export const changeLayoutMode = async (mode: LayoutMode): Promise<void> => {
  const next = normalizeLayoutMode(mode)
  await saveLayoutMode(next)
  await applyLayoutMode(next, { resizeWindow: true })
  window.dispatchEvent(new CustomEvent<LayoutMode>(LAYOUT_CHANGED_EVENT, { detail: next }))
}

export const initLayoutMode = async (): Promise<void> => {
  // 移动壳始终按屏幕宽度排版，不读取桌面端的排版设置。
  if (isMobileShell()) {
    applyDocumentMode('phone')
    return
  }
  const cached = initialLayoutMode()
  applyDocumentMode(cached)
  if (cached === 'phone') await applyLayoutMode(cached, { resizeWindow: true })
  try {
    const stored = await loadLayoutMode()
    if (stored !== cached) await applyLayoutMode(stored, { resizeWindow: true })
  } catch {
    // 读取失败时沿用本地缓存
  }
}
