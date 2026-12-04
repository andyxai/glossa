import { translatePluginMessage, type PluginManifest } from '@glossa/plugin-api'
import { translate } from './i18n/catalog.ts'
import { currentFormattingLocale } from './language.ts'

export const pluginUiText = (
  manifest: PluginManifest | undefined,
  id: string,
  fallback: string,
): string => {
  if (!manifest?.i18n) return translate(fallback)
  return translatePluginMessage(manifest.i18n, id, currentFormattingLocale()) ?? fallback
}

export const pluginUiName = (manifest: PluginManifest | undefined, fallback: string): string =>
  pluginUiText(manifest, 'plugin.name', fallback)
