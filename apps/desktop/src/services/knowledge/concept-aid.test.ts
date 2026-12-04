import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { ConceptCard } from '../../lib/types'
import type { ConceptAidCache } from './concept-aid.ts'

const card: ConceptCard = {
  id: 'card-a',
  bookId: 'book-a',
  entityId: 'entity-a',
  definition: 'Original definition',
  points: ['Core point'],
  sourceCfis: ['epubcfi(/6/2)', 'epubcfi(/6/4)'],
  version: 1,
  stale: false,
  createdAt: 0,
  updatedAt: 0,
}

test('concept aids preserve local sources and use gated, panel-scoped mock streams', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    esbuild: { jsx: 'automatic' },
    appType: 'custom',
  })
  t.after(() => vite.close())
  const commands: string[] = []
  let configured = false
  const invoke = async (command: string, args: Record<string, unknown>) => {
    commands.push(command)
    switch (command) {
      case 'chunk_context':
        assert.equal(args.bookId, card.bookId)
        return args.cfi === card.sourceCfis[1] ? { text: 'Verifiable source excerpt.' } : null
      case 'get_settings':
        return {
          book: {},
          global: configured
            ? {
                'ai.providers': {
                  mock: {
                    kind: 'openai',
                    model: 'mock',
                    baseUrl: 'http://localhost:43210',
                    noKey: true,
                  },
                },
              }
            : {},
        }
      case 'ai_ledger_usage':
        return { requestsToday: 0 }
      case 'ai_budget_reserve':
        return { id: 'mock-reservation' }
      case 'ai_budget_release':
      case 'ai_budget_settle':
      case 'runtime_trace_record':
        return undefined
      default:
        assert.fail(`Unexpected IPC ${command}`)
    }
  }
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke } },
  })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
  const messages: Array<Array<{ content: string }>> = []
  const outputs: Array<string[]> = []
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.match(url, /^http:\/\/localhost:43210\//)
    messages.push(JSON.parse(String(init?.body)).messages)
    const output = outputs.shift()
    assert.ok(output, 'Each simulated model call needs a stub response')
    const stream = output.map(
      (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
    )
    return new Response(`${stream.join('')}data: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  })

  const { requestConceptAid, readConceptPassage } = (await vite.ssrLoadModule(
    '/src/services/knowledge/concept-aid.ts',
  )) as typeof import('./concept-aid.ts')
  const { ConceptAid } = (await vite.ssrLoadModule(
    '/src/components/knowledge/ConceptAid.tsx',
  )) as typeof import('../../components/knowledge/ConceptAid.tsx')
  const cache: ConceptAidCache = new Map()
  const passage = await readConceptPassage(card)
  assert.deepEqual(passage, { cfi: card.sourceCfis[1], quote: 'Verifiable source excerpt.' })

  await t.test('source and controls render with no implicit AI call', () => {
    const markup = renderToStaticMarkup(
      createElement(ConceptAid, { card, cache, annotatedPassage: passage }),
    )
    assert.match(
      markup,
      /Source excerpt: Verifiable source excerpt\..*One-sentence explanation.*Show an analogy/,
    )
    assert.deepEqual(commands, ['chunk_context', 'chunk_context'])
    assert.deepEqual(messages, [])
  })

  await t.test(
    'unconfigured services and mobile shells do not call the model or cache failures',
    async () => {
      await assert.rejects(
        requestConceptAid(cache, card, 'explanation', passage),
        /AI service|provider/i,
      )
      assert.equal(cache.size, 0)
      const beforeMobile = commands.length
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userAgent: 'Android' },
      })
      await assert.rejects(requestConceptAid(cache, card, 'explanation', passage), /AI service/i)
      assert.equal(commands.length, beforeMobile)
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
      else Reflect.deleteProperty(globalThis, 'navigator')
      assert.equal(cache.size, 0)
      assert.deepEqual(messages, [])
    },
  )

  await t.test(
    'explicit explanation reads only the definition, points, and sources and shares the cached stream',
    async () => {
      configured = true
      outputs.push(['{"text":"A simpler ', 'explanation."}'])
      const pending = requestConceptAid(cache, card, 'explanation', passage)
      assert.equal(requestConceptAid(cache, card, 'explanation', passage), pending)
      assert.deepEqual(await pending, { text: 'A simpler explanation.' })
      assert.equal(requestConceptAid(cache, card, 'explanation', passage), pending)
      assert.equal(messages.length, 1)
      assert.deepEqual(JSON.parse(messages[0][1].content), {
        definition: card.definition,
        points: card.points,
        sources: [{ cfi: card.sourceCfis[0] }, passage],
      })
      assert.match(messages[0][0].content, /用一句通俗的话/)
    },
  )

  await t.test(
    'a malformed analogy can be retried and a successful one includes a boundary',
    async () => {
      outputs.push(
        ['{"text":"An incomplete analogy."}'],
        ['{"text":"A useful analogy.","boundary":"It only applies to this case."}'],
      )
      await assert.rejects(requestConceptAid(cache, card, 'analogy', passage), /usable explanation/)
      assert.equal(cache.size, 1)
      assert.deepEqual(await requestConceptAid(cache, card, 'analogy', passage), {
        text: 'A useful analogy.',
        boundary: 'It only applies to this case.',
      })
      assert.match(messages.at(-1)![0].content, /哪些情形不适用/)
      assert.equal(card.definition, 'Original definition')
    },
  )

  await t.test(
    'a new panel or updated material uses a new cache entry, with no learning writes',
    async () => {
      outputs.push(['{"text":"New material."}'], ['{"text":"New panel."}'])
      await requestConceptAid(
        cache,
        { ...card, version: 2, definition: 'Revised definition' },
        'explanation',
        passage,
      )
      await requestConceptAid(new Map(), card, 'explanation', passage)
      assert.equal(messages.length, 5)
      assert.ok(commands.includes('ai_budget_reserve'))
      assert.ok(commands.every((command) => !/^learning_|^(save|upsert)_/.test(command)))
    },
  )
})
