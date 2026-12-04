import { createFrameClient } from '@glossa/plugin-api/client'
import type { ToolResult } from '@glossa/plugin-api/contracts'

const statusEl = document.querySelector<HTMLParagraphElement>('#status')
const outputEl = document.querySelector<HTMLPreElement>('#output')
if (!statusEl || !outputEl) throw new Error('The example page requires #status and #output')

let lastResult: { label: string; result: ToolResult<unknown>; event?: string } | undefined

const render = (): void => {
  const locale = client.localization
  if (!locale) return
  document.documentElement.lang = locale.locale
  document.documentElement.dir = locale.dir
  for (const element of document.querySelectorAll<HTMLElement>('[data-message]')) {
    element.textContent = client.t(element.dataset.message ?? '') ?? element.textContent
  }
  for (const input of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    '[data-placeholder]',
  )) {
    input.placeholder = client.t(input.dataset.placeholder ?? '') ?? input.placeholder
  }
  const init = client.init
  if (init) {
    statusEl.textContent =
      client.t('sample.connected', {
        plugin: init.pluginId,
        scope: init.context.scopeKind,
        count: init.capabilities.length,
      }) ?? 'Connected to host'
  }
  if (!lastResult) return
  const { label, result, event } = lastResult
  const heading = event ? (client.t('sample.event', { event }) ?? event) : label
  outputEl.textContent = result.ok
    ? `${heading}\n${JSON.stringify(result.data, null, 2)}`
    : `${heading}\n${client.t('sample.error', { code: result.error.code }) ?? result.error.code}`
}

const show = (label: string, result: ToolResult<unknown>, event?: string): void => {
  lastResult = { label, result, event }
  render()
}

const client = createFrameClient({
  onLocaleChange: () => queueMicrotask(render),
  onEvent: (event) => show(event.event, { ok: true, data: event.payload }, event.event),
  onError: (error) => {
    statusEl.textContent = client.t('sample.error', { code: error.code }) ?? error.code
  },
  // 宿主按 manifest 声明的工具发起调用；样板借宿主模型服务生成摘要。
  onToolCall: async ({ tool, input }) => {
    if (tool !== 'sample.summarize') {
      return {
        ok: false,
        error: { code: 'NOT_FOUND', message: `Unknown tool: ${tool}`, retryable: false },
      }
    }
    const text =
      input && typeof input === 'object' && typeof (input as { text?: unknown }).text === 'string'
        ? (input as { text: string }).text
        : ''
    const generated = await client.call(
      'ai.generate',
      {
        messages: [{ role: 'user', content: `请用一句话概括下面的段落：\n${text}` }],
        maxOutputTokens: 128,
      },
      { target: target() },
    )
    if (!generated.ok) return generated
    const summary =
      generated.data && typeof generated.data === 'object'
        ? ((generated.data as { text?: string }).text ?? '')
        : ''
    return { ok: true, data: { summary } }
  },
})

void client
  .whenReady()
  .then(() => client.resize(320))
  .catch(() => {
    statusEl.textContent =
      client.t('sample.error', { code: 'NOT_READY' }) ?? 'Could not connect to host'
  })

/** 单书作用域的目标书籍；样板直接读宿主注入的 data 属性。 */
const target = (): string | undefined => document.body.dataset.bookId || undefined

const bind = (id: string, run: () => Promise<void>): void => {
  document.querySelector(id)?.addEventListener('click', () => {
    void run().catch((error: unknown) => {
      show('INTERNAL', {
        ok: false,
        error: { code: 'INTERNAL', message: String(error), retryable: false },
      })
    })
  })
}

bind('#search', async () => {
  const query = document.querySelector<HTMLInputElement>('#query')?.value || 'topic'
  show(
    'retrieval.search',
    await client.call('retrieval.search', { query, limit: 5 }, { target: target() }),
  )
})

bind('#ai', async () => {
  const question =
    document.querySelector<HTMLInputElement>('#question')?.value ||
    'Summarize the theme of the current chapter in one sentence'
  show(
    'ai.generate',
    await client.call(
      'ai.generate',
      { messages: [{ role: 'user', content: question }], maxOutputTokens: 256 },
      { target: target() },
    ),
  )
})

bind('#save', async () => {
  const summary = document.querySelector<HTMLTextAreaElement>('#summary')?.value || 'Sample summary'
  const proposed = await client.call(
    'artifacts.propose',
    {
      kind: 'example.summary-card',
      title: client.t('sample.artifact-title') ?? 'Sample chapter summary',
      owner: { kind: 'book' },
      contentSchema: { id: 'example.summary', version: 1 },
      content: { summary },
      fallback: summary,
    },
    { target: target() },
  )
  show('artifacts.propose', proposed)
  const proposal =
    proposed.ok && proposed.data && typeof proposed.data === 'object'
      ? (proposed.data as { proposalId?: string; revision?: string })
      : null
  if (proposal?.proposalId && proposal.revision) {
    show(
      'artifacts.propose → artifacts.submit',
      await client.call('artifacts.submit', {
        proposalId: proposal.proposalId,
        expectedRevision: proposal.revision,
      }),
    )
  }
})

bind('#check', async () => {
  const proposalId = document.querySelector<HTMLInputElement>('#proposal')?.value ?? ''
  show('artifacts.proposal', await client.call('artifacts.proposal', { proposalId }))
})
