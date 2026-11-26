import './android-brightness-gesture.css'

/**
 * 左侧亮度手势的视觉指示条。手势判定在 Reader 的 stage 层 capture 仲裁
 * （纵向认领、横向让位给翻页），本组件不再拦截事件，避免边缘 swipe 死区。
 */
export function AndroidBrightnessGesture({ active }: { active: boolean }) {
  return (
    <div className={`reader-brightness-gesture${active ? ' is-active' : ''}`} aria-hidden="true" />
  )
}
