import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { ModuleKind, transpileModule } from 'typescript'
import type { AssistantEvent } from './contracts.ts'

const source = readFileSync(new URL('./focused.ts', import.meta.url), 'utf8')
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS },
})
const load = compileFunction(outputText, ['exports', 'require'])

async function summarize(evidence: string) {
  const sent: string[] = []
  const saved: { uiJson: string | null }[] = []
  const dependencies: Record<string, unknown> = {
    '@glossa/knowledge': { parseJsonText: JSON.parse },
    '../../lib/api': {
      assistantSessionEnsure: async () => undefined,
      assistantMessageAppend: async (message: { uiJson: string | null }) => saved.push(message),
    },
    '../../lib/i18n/catalog.ts': { translate: (text: string) => text },
    '../ai/sources.ts': {
      sourceDestination: () => 'Codex',
      async generateWithSource({ material }: { material: string }) {
        sent.push(material)
        return JSON.stringify({
          points: [{ concept: 'Recall', explanation: 'Restate the idea.', evidence }],
        })
      },
    },
    '../../lib/language-settings': { resolveOutputLanguageFromSettings: async () => 'en' },
    '../../lib/language': { promptLanguage: () => 'English' },
    '../shared/value.ts': {
      isRecord: (data: unknown) => typeof data === 'object' && data !== null,
    },
  }
  const service = {} as typeof import('./focused.ts')
  load(service, (name: string) => dependencies[name])
  const run = service.startFocusedAssistant({
    bookId: 'book',
    scope: 'book',
    sessionId: 'session',
    source: 'cli:codex',
    task: 'summary',
    prompt: 'Summarize',
    quote: 'A selected passage.',
    cfi: 'position',
    signal: new AbortController().signal,
  })
  const events: AssistantEvent[] = []
  for await (const event of run.events) events.push(event)
  return { events, sent, saved }
}

test('summary sends only the selected passage and resolves its citation locally', async () => {
  const { events, sent, saved } = await summarize('S1')
  assert.deepEqual(JSON.parse(sent[0]), {
    question: 'Summarize',
    evidence: [{ id: 'S1', text: 'A selected passage.' }],
  })
  assert.equal(events.find((event) => event.type === 'citation')?.cfi, 'position')
  assert.equal(events.at(-1)?.type, 'run.finished')
  assert.equal(JSON.parse(saved.at(-1)?.uiJson ?? 'null').sources[0].cfi, 'position')
})

test('summary rejects an invented evidence ID before saving an answer', async () => {
  const { events, saved } = await summarize('invented')
  assert.equal(events.at(-1)?.type, 'run.failed')
  assert.equal(saved.length, 0)
})
