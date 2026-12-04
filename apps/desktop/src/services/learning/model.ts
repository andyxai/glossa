import { createAiGateway } from '../ai/gateway.ts'

type ProviderEntry = Parameters<typeof createAiGateway>[1]

type AiTask = 'quiz' | 'grade' | 'feynman' | 'socratic' | 'output' | 'compile'

export async function streamText(input: {
  providerId: string
  provider: ProviderEntry
  task: AiTask
  system: string
  prompt: string
  runId: string
}): Promise<string> {
  const gateway = createAiGateway(input.providerId, input.provider, {
    runId: input.runId,
    task: input.task,
  })
  let text = ''
  for await (const chunk of gateway.stream({
    messages: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.prompt },
    ],
    tools: [],
    signal: new AbortController().signal,
    task: input.task,
  })) {
    if (chunk.type === 'text') text += chunk.text
  }
  return text
}
