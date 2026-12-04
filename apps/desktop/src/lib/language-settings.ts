import { invoke } from '@tauri-apps/api/core'
import { isDesktop } from './api'
import { loadGlobalSetting, saveSetting } from './settings'
import {
  currentUiLocale,
  matchLocale,
  normalizeOutputLanguage,
  normalizeUiLocaleSetting,
  OUTPUT_LANGUAGE_AUTO,
  resolveOutputLanguage,
  UI_LOCALE_AUTO,
  type OutputLanguage,
  type CatalogLocale,
  type UiLocale,
  type UiLocaleSetting,
} from './language'

/**
 * 系统语言以原生读取为准：桌面壳的 WebView 里 navigator.language
 * 可能回落到应用包的语言（常见是 en），与系统设置不一致。
 */
export const loadSystemLocale = async (): Promise<{
  tag: string | null
  contentLocale: UiLocale | null
}> => {
  let raw: string | null = null
  if (isDesktop()) {
    try {
      raw = await invoke<string | null>('system_locale')
    } catch {
      raw = null
    }
  }
  const fallback =
    typeof navigator === 'undefined'
      ? null
      : (navigator.languages?.[0] ?? navigator.language ?? null)
  // 原生已给出系统语言但不在内置清单里时回落英文，而不是再信 WebView。
  return {
    tag: raw ?? fallback,
    contentLocale: raw ? (matchLocale(raw) ?? 'en') : matchLocale(fallback),
  }
}

/** AI 生成内容（知识页、回答、题目）的输出语言；auto 表示跟随界面语言。 */
export const loadOutputLanguage = async (): Promise<OutputLanguage> => {
  try {
    return normalizeOutputLanguage(await loadGlobalSetting('content.outputLanguage'))
  } catch {
    return OUTPUT_LANGUAGE_AUTO
  }
}

export const saveOutputLanguage = async (value: OutputLanguage): Promise<void> => {
  await saveSetting('content.outputLanguage', 'global', normalizeOutputLanguage(value))
}

export const resolveOutputLanguageFromSettings = async (
  uiLocale: UiLocale | CatalogLocale = currentUiLocale(),
): Promise<UiLocale> => resolveOutputLanguage(await loadOutputLanguage(), uiLocale)

/** 首次启动跟随系统。用户选择的界面语言保存在本机。 */
export const loadUiLocaleSetting = async (): Promise<UiLocaleSetting> => {
  try {
    return normalizeUiLocaleSetting(await loadGlobalSetting('ui.locale'))
  } catch {
    return UI_LOCALE_AUTO
  }
}

export const saveUiLocaleSetting = async (value: UiLocaleSetting): Promise<void> => {
  await saveSetting('ui.locale', 'global', normalizeUiLocaleSetting(value))
}
