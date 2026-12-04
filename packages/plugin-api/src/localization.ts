export const PLUGIN_LOCALIZATION_VERSION = 1
export const PLUGIN_FALLBACK_LOCALE = 'en'

export type PluginMessage =
  string | (Partial<Record<Intl.LDMLPluralRule, string>> & { other: string })
export type PluginMessageParams = Record<string, string | number>

export interface PluginLocalization {
  version: typeof PLUGIN_LOCALIZATION_VERSION
  messages: Record<string, Record<string, PluginMessage>> & { en: Record<string, PluginMessage> }
}

const MESSAGE_ID = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/
const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g
const PLURALS = new Set(['zero', 'one', 'two', 'few', 'many', 'other'])

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 2000

const messageForms = (value: unknown): string[] | undefined => {
  if (validText(value)) return [value]
  if (!record(value) || !Object.hasOwn(value, 'other')) return undefined
  const entries = Object.entries(value)
  if (!entries.every(([key, form]) => PLURALS.has(key) && validText(form))) return undefined
  return Object.values(value) as string[]
}

const parameters = (forms: readonly string[]): string =>
  [...new Set(forms.flatMap((form) => [...form.matchAll(PLACEHOLDER)].map((match) => match[1])))]
    .sort()
    .join(',')

const localeTag = (tag: string): Intl.Locale | undefined => {
  try {
    return new Intl.Locale(tag)
  } catch {
    return undefined
  }
}

export const pluginLocaleFallbacks = (tag: string): string[] => {
  const locale = localeTag(tag)
  if (!locale) return [PLUGIN_FALLBACK_LOCALE]
  const { language, script } = locale.maximize()
  const defaultScript = new Intl.Locale(language).maximize().script
  return [
    ...new Set([
      locale.baseName,
      ...(locale.region && script === defaultScript ? [`${language}-${locale.region}`] : []),
      ...(script ? [`${language}-${script}`] : []),
      ...(script === defaultScript ? [language] : []),
      PLUGIN_FALLBACK_LOCALE,
    ]),
  ]
}

export const validatePluginLocalization = (value: unknown): string[] => {
  if (!record(value) || value.version !== PLUGIN_LOCALIZATION_VERSION || !record(value.messages)) {
    return ['i18n requires version 1 and messages']
  }
  const catalogs = value.messages
  const english = catalogs[PLUGIN_FALLBACK_LOCALE]
  if (!record(english) || Object.keys(english).length === 0) {
    return ['i18n.messages.en must be a non-empty message catalog']
  }
  const errors: string[] = []
  if (Object.keys(english).length > 1024) return ['i18n.messages.en allows at most 1024 messages']
  if (Object.keys(catalogs).length > 32) return ['i18n.messages allows at most 32 catalogs']
  for (const [tag, catalog] of Object.entries(catalogs)) {
    const locale = localeTag(tag)
    if (!locale || locale.baseName !== tag || locale.toString() !== tag || !record(catalog)) {
      errors.push(`i18n.messages.${tag} must be a catalog with a canonical locale tag`)
      continue
    }
    for (const [id, value] of Object.entries(catalog)) {
      const at = `i18n.messages.${tag}.${id}`
      const forms = messageForms(value)
      if (!MESSAGE_ID.test(id) || id.length > 160 || !forms) {
        errors.push(`${at} must be a non-empty message or plural forms with an other branch`)
        continue
      }
      if (!Object.hasOwn(english, id)) {
        errors.push(`${at} has no English fallback`)
        continue
      }
      const baseForms = messageForms(english[id])
      if (baseForms && parameters(forms) !== parameters(baseForms)) {
        errors.push(`${at} must use the same parameters as its English message`)
      }
      if (!validText(value) && !parameters(forms).split(',').includes('count')) {
        errors.push(`${at} must reference {count} in at least one plural branch`)
      }
    }
  }
  if (errors.length === 0 && JSON.stringify(catalogs).length > 128 * 1024) {
    errors.push('i18n.messages exceeds 128 KiB of JSON characters')
  }
  return errors
}

/**
 * Display fields keep English literals for hosts that predate i18n.
 * Stable contribution IDs also form the message IDs.
 */
export const validatePluginManifestLocalization = (input: {
  name?: unknown
  i18n?: unknown
  contributes?: unknown
  provides?: unknown
}): string[] => {
  if (input.i18n === undefined) return []
  const errors = validatePluginLocalization(input.i18n)
  if (errors.length > 0) return errors
  const { messages } = input.i18n as PluginLocalization
  const field = (id: string, fallback: unknown): void => {
    if (typeof fallback !== 'string') return
    if (!Object.hasOwn(messages.en, id) || messages.en[id] !== fallback) {
      errors.push(`i18n.messages.en.${id} must match the manifest's English text`)
    }
    for (const [locale, catalog] of Object.entries(messages)) {
      if (!Object.hasOwn(catalog, id)) continue
      const value = catalog[id]
      if (typeof value !== 'string' || /\{\w+\}/.test(value)) {
        errors.push(`i18n.messages.${locale}.${id} must be plain text`)
      }
    }
  }

  field('plugin.name', input.name)
  const contributions = record(input.contributes) ? input.contributes : {}
  for (const [kind, fields] of [
    ['ui', ['title']],
    ['commands', ['title', 'hint']],
    ['tools', ['displayName', 'description']],
    ['skills', ['displayName', 'description']],
    ['agents', ['displayName']],
    ['modules', ['title']],
    ['themes', ['name']],
  ] as const) {
    const items = contributions[kind]
    if (!Array.isArray(items)) continue
    for (const item of items) {
      if (!record(item) || typeof item.id !== 'string') continue
      for (const key of fields) {
        field(`${kind}.${item.id}.${key.toLowerCase()}`, item[key])
      }
    }
  }
  if (Array.isArray(input.provides)) {
    for (const item of input.provides) {
      if (record(item) && typeof item.id === 'string' && record(item.exportTarget)) {
        field(`export.${item.id}.label`, item.exportTarget.label)
      }
    }
  }
  return errors
}

export interface ResolvedPluginMessage {
  message: PluginMessage
  locale: string
}

const findPluginMessage = (
  localization: PluginLocalization | undefined,
  id: string,
  fallbacks: readonly string[],
): ResolvedPluginMessage | undefined => {
  for (const locale of fallbacks) {
    const catalog = localization?.messages?.[locale]
    if (!catalog || !Object.hasOwn(catalog, id)) continue
    const message = catalog[id]
    if (messageForms(message)) return { message, locale }
  }
  return undefined
}

export const resolvePluginMessages = (
  localization: PluginLocalization | undefined,
  locale: string,
): Record<string, ResolvedPluginMessage> => {
  if (!localization) return {}
  const fallbacks = pluginLocaleFallbacks(locale)
  return Object.fromEntries(
    Object.keys(localization.messages.en).map((id) => [
      id,
      findPluginMessage(localization, id, fallbacks)!,
    ]),
  )
}

export const formatPluginMessage = (
  { message, locale }: ResolvedPluginMessage,
  formattingLocale: string,
  params: PluginMessageParams = {},
): string => {
  let template: string
  if (typeof message === 'string') {
    template = message
  } else {
    const category =
      typeof params.count === 'number' ? new Intl.PluralRules(locale).select(params.count) : 'other'
    template = message[category] ?? message.other
  }
  return template.replace(PLACEHOLDER, (match, name: string) => {
    if (!Object.hasOwn(params, name)) return match
    const value = params[name]
    return typeof value === 'number' ? new Intl.NumberFormat(formattingLocale).format(value) : value
  })
}

export const translatePluginMessage = (
  localization: PluginLocalization | undefined,
  id: string,
  locale: string,
): string | undefined => {
  const found = findPluginMessage(localization, id, pluginLocaleFallbacks(locale))
  return found && formatPluginMessage(found, locale)
}
