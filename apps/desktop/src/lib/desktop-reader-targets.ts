import { baseLanguage } from './language.ts'
import { WIKIPEDIA_LANGUAGES } from './web-search.ts'

export const ASK_TARGETS = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app' },
] as const

export const DICTIONARY_TARGETS = [
  { id: 'wiktionary', name: '维基词典' },
  { id: 'merriam-webster', name: 'Merriam-Webster' },
  { id: 'jisho', name: 'Jisho' },
] as const

export const desktopAskUrl = (target: string): string | undefined =>
  ASK_TARGETS.find(({ id }) => id === target)?.url

export const desktopDictionaryUrl = (
  target: string,
  query: string,
  bookLanguage?: string | null,
  interfaceLanguage?: string,
): string | undefined => {
  const term = query.trim()
  if (!term || term === '.' || term === '..') return undefined
  switch (target) {
    case 'wiktionary': {
      const language =
        [bookLanguage, interfaceLanguage]
          .map((tag) => baseLanguage(tag ?? ''))
          .find((tag) => WIKIPEDIA_LANGUAGES.has(tag)) ?? 'en'
      const url = new URL(`https://${language}.wiktionary.org/w/index.php`)
      url.searchParams.set('title', 'Special:Search')
      url.searchParams.set('search', term)
      return url.href
    }
    case 'merriam-webster':
      return `https://www.merriam-webster.com/dictionary/${encodeURIComponent(term)}`
    case 'jisho':
      return `https://jisho.org/search/${encodeURIComponent(term)}`
  }
}
