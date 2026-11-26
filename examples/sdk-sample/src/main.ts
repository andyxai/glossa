import { createFrameClient } from '@glossa/plugin-api/client'
import type { ToolResult } from '@glossa/plugin-api/contracts'

const statusEl = document.querySelector<HTMLParagraphElement>('#status')
const outputEl = document.querySelector<HTMLPreElement>('#output')
if (!statusEl || !outputEl) throw new Error('样板页面缺少 #status / #output')

const show = (label: string, result: ToolResult<unknown>): void => {
  outputEl.textContent = result.ok
    ? `${label}\n${JSON.stringify(result.data, null, 2)}`
    : `${label}\n${result.error?.code ?? 'INTERNAL'}：${result.error?.message ?? '未知错误'}`
}

const client = createFrameClient({
  onEvent: (event) => show(`事件 ${event.event}`, { ok: true, data: event.payload }),
  onError: (error) => {
    statusEl.textContent = `${error.code}：${error.message}`
  },
  // 宿主按 manifest 声明的工具发起调用；样板借宿主模型服务生成摘要。
  onToolCall: async ({ tool, input }) => {
    if (tool !== 'sample.summarize') {
      return { ok: false, error: { code: 'NOT_FOUND', message: `未实现工具：${tool}`, retryable: false } }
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

const ready = client.whenReady()
ready
  .then((init) => {
    statusEl.textContent = `${init.pluginId} 已连接 · 作用域 ${init.context.scopeKind} · ${init.capabilities.length} 项能力`
    client.resize(320)
  })
  .catch((error: Error) => {
    statusEl.textContent = error.message
  })

/** 单书作用域的目标书籍；样板直接读宿主注入的 data 属性。 */
const target = (): string | undefined => document.body.dataset.bookId || undefined

const bind = (id: string, run: () => Promise<void>): void => {
  document.querySelector(id)?.addEventListener('click', () => {
    void run().catch((error: unknown) => {
      show('调用失败', {
        ok: false,
        error: { code: 'INTERNAL', message: String(error), retryable: false },
      })
    })
  })
}

bind('#search', async () => {
  const query = document.querySelector<HTMLInputElement>('#query')?.value ?? '主题'
  show('retrieval.search', await client.call('retrieval.search', { query, limit: 5 }, { target: target() }))
})

bind('#ai', async () => {
  const question = document.querySelector<HTMLInputElement>('#question')?.value ?? '用一句话概括当前章节的主题'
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
  const summary = document.querySelector<HTMLTextAreaElement>('#summary')?.value ?? '样板摘要'
  const proposed = await client.call(
    'artifacts.propose',
    {
      kind: 'example.summary-card',
      title: '章节摘要（样板）',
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
