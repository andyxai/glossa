import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildWebSearchUrl,
  parseWebSearchTemplate,
  normalizeWebSearchSettings,
  WEB_SEARCH_PROVIDERS,
} from './web-search.ts'

test('every provider encodes selection text as one query parameter', () => {
  const text = 'الفصل & café # 100%\n日本語'
  for (const provider of WEB_SEARCH_PROVIDERS) {
    const url = new URL(buildWebSearchUrl(provider.id, text)!)
    assert.equal(url.protocol, 'https:')
    assert.equal(url.hash, '')
    assert.equal(url.searchParams.get(provider.parameter), text)
  }
  assert.equal(buildWebSearchUrl('google', '  '), null)
})

test('Wikipedia chooses a supported language without incorporating arbitrary host names', () => {
  assert.equal(
    new URL(buildWebSearchUrl('wikipedia', 'word', 'zh-Hant', 'ja')!).hostname,
    'zh.wikipedia.org',
  )
  assert.equal(
    new URL(buildWebSearchUrl('wikipedia', 'word', 'https://example.com', 'ja')!).hostname,
    'ja.wikipedia.org',
  )
  assert.equal(
    new URL(buildWebSearchUrl('wikipedia', 'word', 'ne-NP')!).hostname,
    'en.wikipedia.org',
  )
})

test('persisted provider IDs are versioned and unknown providers fall back to Google', () => {
  assert.equal(
    normalizeWebSearchSettings({ version: 1, defaultProviderId: 'bing' }).defaultProviderId,
    'bing',
  )
  assert.equal(
    normalizeWebSearchSettings({ version: 1, defaultProviderId: 'removed' }).defaultProviderId,
    'google',
  )
  assert.equal(
    normalizeWebSearchSettings({ version: 2, defaultProviderId: 'bing' }).defaultProviderId,
    'google',
  )
})

test('custom templates encode the query without changing the destination', () => {
  for (const template of [
    'http://example.org/?q={text}',
    'https://{text}.example.org/',
    'https://example.org/{text}',
    'https://example.org/?q={text}&q=again',
    'https://user:password@example.org/?q={text}',
  ])
    assert.equal(parseWebSearchTemplate(template), null)

  const settings = normalizeWebSearchSettings({
    version: 1,
    defaultProviderId: 'custom:test',
    customProviders: [
      {
        id: 'custom:test',
        label: 'Example',
        template: 'https://example.org/find?lang=en&q=site%3Aexample.org+{text}',
      },
    ],
    wikipediaLanguage: 'ar',
  })
  const url = new URL(buildWebSearchUrl('custom:test', 'a & # العربية', null, 'en', settings)!)
  assert.equal(settings.defaultProviderId, 'custom:test')
  assert.equal(url.origin, 'https://example.org')
  assert.equal(url.searchParams.get('q'), 'site:example.org a & # العربية')
  assert.equal(url.searchParams.get('lang'), 'en')
  assert.equal(
    new URL(buildWebSearchUrl('wikipedia', 'test', 'ja', 'en', settings)!).hostname,
    'ar.wikipedia.org',
  )
})
