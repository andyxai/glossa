import { contributions, type ContributionEntry } from '@glossa/core'
import { isThemeColor, THEME_REQUIRED_TOKENS, THEME_TOKENS } from '@glossa/plugin-api'
import type { ReaderPalette } from './reading-settings.ts'

/**
 * 数据型插件提交的阅读主题。
 *
 * 主题只声明配色，不带代码；颜色已过清单校验，这里再按白名单收一遍，
 * 因为它最终会写进 CSS 变量。内置主题名不可占用，避免覆盖纸白/米黄/夜间。
 */

export interface PluginTheme {
  id: string
  name: string
  dark: boolean
  palette: Partial<ReaderPalette>
  pluginId: string
}

const BUILTIN_IDS = new Set(['light', 'sepia', 'green', 'sky', 'dark', 'black'])
const THEME_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/
const MAX_THEMES = 24

const parseTheme = (entry: ContributionEntry): PluginTheme | undefined => {
  const record =
    entry.value && typeof entry.value === 'object' && !Array.isArray(entry.value)
      ? (entry.value as Record<string, unknown>)
      : {}
  const id = typeof record.id === 'string' ? record.id : entry.id
  if (!THEME_ID_PATTERN.test(id) || id.length > 64 || BUILTIN_IDS.has(id)) {
    return undefined
  }
  const name = typeof record.name === 'string' ? record.name.trim().slice(0, 40) : ''
  if (!name) return undefined
  if (!record.palette || typeof record.palette !== 'object' || Array.isArray(record.palette)) {
    return undefined
  }
  const palette: Partial<ReaderPalette> = {}
  for (const [token, color] of Object.entries(record.palette)) {
    if (!THEME_TOKENS.has(token) || !isThemeColor(color)) continue
    palette[token as keyof ReaderPalette] = color
  }
  if (THEME_REQUIRED_TOKENS.some((token) => !palette[token])) return undefined
  return { id, name, dark: record.dark === true, palette, pluginId: entry.pluginId }
}

const allThemes = (): PluginTheme[] => {
  const themes: PluginTheme[] = []
  const seen = new Set<string>()
  for (const entry of contributions.listEnabled('themes')) {
    const theme = parseTheme(entry)
    if (!theme || seen.has(theme.id)) continue
    seen.add(theme.id)
    themes.push(theme)
    if (themes.length >= MAX_THEMES) break
  }
  return themes.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )
}

export const pluginThemes = (): PluginTheme[] => allThemes()

export const pluginTheme = (id: string): PluginTheme | undefined =>
  allThemes().find((theme) => theme.id === id)
