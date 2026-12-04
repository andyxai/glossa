import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { ModuleKind, transpileModule } from 'typescript'
import type { AiGateCode, AiSettings } from './ai/settings.ts'
import type { EngineChoice, SectionTranslationEntry, TranslationSettings } from './translation.ts'

const source = readFileSync(new URL('./translation.ts', import.meta.url), 'utf8')
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS },
})
const load = compileFunction(outputText, ['exports', 'require', 'navigator'])

const provider = { id: 'cloud', kind: 'openai', model: 'test-model' } as const
const ai: AiSettings = {
  providers: { cloud: provider },
  assistant: { providerId: 'cloud', maxSteps: 8 },
  budget: { dailyCalls: 1 },
}
const settings: TranslationSettings = {
  targetLang: 'en',
  glossary: { version: 1, entries: [] },
}
const engine: EngineChoice = {
  providerId: 'cloud',
  provider,
  model: provider.model,
  targetLang: 'en',
}

const scope = {
  bookId: 'book',
  sectionIndex: 2,
  targetLang: 'en',
  provider: 'llm:cloud',
  model: 'test-model',
  promptVersion: 2,
  glossaryVersion: 0x811c9dc5,
}
const content = '原文。'
const translatedText = 'Saved translation.'

function setup(gateCode: AiGateCode, includeStale = false) {
  const api = {} as typeof import('./translation.ts')
  const requests: string[] = []
  const gateChecks: string[] = []
  let remoteAttempts = 0
  const dependencies: Record<string, unknown> = {
    '@tauri-apps/api/core': {
      invoke: async (command: string, { query }: { query: Record<string, unknown> }) => {
        requests.push(command)
        if (!Object.entries(scope).every(([key, value]) => query[key] === value)) return null
        if (command === 'translation_cache_lookup') {
          return query.paragraphId === '2:0' &&
            query.sourceLang === 'auto' &&
            query.sourceHash === api.hashText(content)
            ? { translatedText, provider: 'llm:cloud', model: provider.model, createdAt: 1 }
            : null
        }
        if (command === 'translation_cache_section') {
          const entries: SectionTranslationEntry[] = [
            {
              paragraphId: '2:0',
              sourceHash: api.hashText(content),
              translatedText,
            },
          ]
          if (includeStale) {
            entries.push({
              paragraphId: '2:0',
              sourceHash: api.hashText('同段旧原文。'),
              translatedText: 'Stale translation.',
            })
          }
          return entries
        }
        return null
      },
    },
    './ai/settings.ts': {
      checkAiGate: async (_settings: AiSettings, id: string) => {
        gateChecks.push(id)
        return { allowed: false, code: gateCode, message: gateCode }
      },
      loadAiSettings: async () => ai,
      pickAiProvider: () => ({ id: 'cloud', provider }),
      sourceAllowedOnPlatform: () => true,
    },
    './ai/gateway.ts': {
      createAiGateway: () => {
        remoteAttempts += 1
        throw new Error('Unexpected remote request')
      },
    },
    '../lib/api': { isDesktop: () => true, isDesktopShell: () => true },
    '../lib/i18n/catalog.ts': { translate: (message: string) => message },
    '../lib/language': { LOCALE_LIST: [] },
  }
  load(api, (name: string) => dependencies[name], { onLine: gateCode !== 'offline' })
  const batch = {
    bookId: scope.bookId,
    sectionIndex: scope.sectionIndex,
    engine,
    glossary: settings.glossary,
  }
  const input = {
    ...batch,
    paragraphId: '2:0',
    sourceHash: api.hashText(content),
    text: content,
  }
  return { api, batch, input, requests, gateChecks, remoteAttempts: () => remoteAttempts }
}

test('断网时仍可解析已配置的在线来源并返回同一缓存', async () => {
  const { api, input, requests, gateChecks, remoteAttempts } = setup('offline')
  const resolution = await api.resolveTranslationEngine(settings)

  assert.deepEqual(resolution, { ok: true, engine })
  assert.deepEqual(await api.translateParagraph(input), {
    text: translatedText,
    providerId: 'cloud',
    label: 'LLM · test-model',
    targetLang: 'en',
    mode: 'translate',
    cached: true,
  })
  assert.deepEqual(requests, ['translation_cache_lookup'])
  assert.deepEqual(gateChecks, [])
  assert.equal(remoteAttempts(), 0)
})

test('原文、目标语言、服务商、模型、模式或术语表变化时不回放其他译文', async () => {
  const { api, input, requests, gateChecks, remoteAttempts } = setup('offline')
  const changes = [
    { text: '新原文。', sourceHash: api.hashText('新原文。') },
    { engine: { ...engine, targetLang: 'de' } },
    { engine: { ...engine, providerId: 'other' } },
    { engine: { ...engine, model: 'other-model' } },
    { mode: 'explain' } as const,
    { glossary: { version: 1 as const, entries: [{ source: '原文', target: 'source' }] } },
  ]

  for (const change of changes) {
    await assert.rejects(api.translateParagraph({ ...input, ...change }), { code: 'offline' })
  }
  assert.deepEqual(
    requests,
    changes.map(() => 'translation_cache_lookup'),
  )
  assert.equal(gateChecks.length, changes.length)
  assert.equal(remoteAttempts(), 0)
})

test('离线整章翻译回放匹配的段落并只将缺失段落记为失败', async () => {
  const { api, batch, requests, gateChecks, remoteAttempts } = setup('offline', true)
  const shown: Array<{ id: string; text: string; cached: boolean }> = []
  const summary = await api.translateParagraphs({
    ...batch,
    paragraphs: [
      { id: '2:0', text: content },
      { id: '2:1', text: '仍未翻译。' },
    ],
    onTranslation: (result) => shown.push(result),
  })

  assert.deepEqual(shown, [{ id: '2:0', text: translatedText, cached: true }])
  assert.deepEqual(summary, {
    total: 2,
    translated: 0,
    cached: 1,
    failed: 1,
    aborted: false,
    error: 'offline',
  })
  assert.deepEqual(requests, ['translation_cache_section'])
  assert.deepEqual(gateChecks, ['cloud'])
  assert.equal(remoteAttempts(), 0)
})

for (const reason of ['missing_key', 'daily_limit'] as const) {
  test(`整章均已缓存时不受 ${reason} 限制`, async () => {
    const { api, batch, requests, gateChecks, remoteAttempts } = setup(reason)
    const summary = await api.translateParagraphs({
      ...batch,
      paragraphs: [{ id: '2:0', text: content }],
    })

    assert.deepEqual(summary, {
      total: 1,
      translated: 0,
      cached: 1,
      failed: 0,
      aborted: false,
      error: null,
    })
    assert.deepEqual(requests, ['translation_cache_section'])
    assert.deepEqual(gateChecks, [])
    assert.equal(remoteAttempts(), 0)
  })
}
