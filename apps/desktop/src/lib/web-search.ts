import { baseLanguage } from './language.ts'

export const WEB_SEARCH_PROVIDERS = [
  { id: 'google', label: 'Google', url: 'https://www.google.com/search', parameter: 'q' },
  { id: 'bing', label: 'Bing', url: 'https://www.bing.com/search', parameter: 'q' },
  { id: 'duckduckgo', label: 'DuckDuckGo', url: 'https://duckduckgo.com/', parameter: 'q' },
  { id: 'yandex', label: 'Yandex', url: 'https://yandex.com/search/', parameter: 'text' },
  {
    id: 'wikipedia',
    label: '维基百科',
    url: 'https://en.wikipedia.org/wiki/Special:Search',
    parameter: 'search',
  },
] as const

export type WebSearchProviderId = (typeof WEB_SEARCH_PROVIDERS)[number]['id'] | `custom:${string}`

export interface CustomWebSearchProvider {
  id: `custom:${string}`
  label: string
  template: string
}

export interface WebSearchSettings {
  version: 1
  defaultProviderId: WebSearchProviderId
  customProviders: CustomWebSearchProvider[]
  wikipediaLanguage: string
}

const DEFAULT_PROVIDER = WEB_SEARCH_PROVIDERS[0]
export const WIKIPEDIA_LANGUAGES = new Set([
  'ar',
  'de',
  'en',
  'es',
  'fr',
  'id',
  'it',
  'ja',
  'ko',
  'pt',
  'ru',
  'th',
  'zh',
])

export const parseWebSearchTemplate = (template: string) => {
  if (template.length > 2048 || (template.match(/\{text\}/g)?.length ?? 0) !== 1) return null
  try {
    const url = new URL(template)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    const query = [...url.searchParams].find(([, value]) => value.includes('{text}'))
    if (!query || url.searchParams.getAll(query[0]).length !== 1) return null
    return { url, parameter: query[0], value: query[1] }
  } catch {
    return null
  }
}

export const webSearchProviders = (settings: WebSearchSettings | null | undefined) => [
  ...WEB_SEARCH_PROVIDERS,
  ...(settings?.customProviders ?? []),
]

export const normalizeWebSearchSettings = (raw: unknown): WebSearchSettings => {
  const settings = raw as Partial<WebSearchSettings> | null | undefined
  const normalized: WebSearchSettings = {
    version: 1,
    defaultProviderId: DEFAULT_PROVIDER.id,
    customProviders: [],
    wikipediaLanguage: 'auto',
  }
  if (settings?.version !== 1) return normalized
  for (const entry of Array.isArray(settings.customProviders) ? settings.customProviders : []) {
    if (!entry || typeof entry.id !== 'string' || !/^custom:[a-z0-9-]{1,56}$/.test(entry.id))
      continue
    if (typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 80) continue
    if (typeof entry.template !== 'string' || !parseWebSearchTemplate(entry.template)) continue
    if (normalized.customProviders.some(({ id }) => id === entry.id)) continue
    normalized.customProviders.push({
      id: entry.id,
      label: entry.label.trim(),
      template: entry.template.trim(),
    })
    if (normalized.customProviders.length === 32) break
  }
  const provider = webSearchProviders(normalized).find(
    ({ id }) => id === settings.defaultProviderId,
  )
  normalized.defaultProviderId = provider?.id ?? DEFAULT_PROVIDER.id
  if (settings.wikipediaLanguage && WIKIPEDIA_LANGUAGES.has(settings.wikipediaLanguage)) {
    normalized.wikipediaLanguage = settings.wikipediaLanguage
  }
  return normalized
}

export const buildWebSearchUrl = (
  providerId: WebSearchProviderId,
  query: string,
  bookLanguage?: string | null,
  interfaceLanguage?: string,
  settings?: WebSearchSettings | null,
): string | null => {
  const text = query.trim()
  const provider = webSearchProviders(settings).find(({ id }) => id === providerId)
  if (!text || !provider) return null

  if ('template' in provider) {
    const template = parseWebSearchTemplate(provider.template)
    if (!template) return null
    template.url.searchParams.set(
      template.parameter,
      template.value.replace('{text}', () => text),
    )
    return template.url.href
  }

  const url = new URL(provider.url)
  if (provider.id === 'wikipedia') {
    const language =
      [settings?.wikipediaLanguage, bookLanguage, interfaceLanguage]
        .map((tag) => baseLanguage(tag ?? ''))
        .find((tag) => WIKIPEDIA_LANGUAGES.has(tag)) ?? 'en'
    url.hostname = `${language}.wikipedia.org`
    url.searchParams.set('fulltext', '1')
  }
  url.searchParams.set(provider.parameter, text)
  return url.href
}
