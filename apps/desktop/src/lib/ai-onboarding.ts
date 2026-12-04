export const AI_ONBOARDING_EVENT = 'glossa:ai-onboarding'

/** 从设置页重新打开首次启动的本地模型引导；由 App 监听并展示。 */
export const requestAiOnboarding = (): void => {
  window.dispatchEvent(new Event(AI_ONBOARDING_EVENT))
}
