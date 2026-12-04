/// <reference lib="webworker" />

interface DecodeRequest {
  file: File
  encoding: string
}

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { file, encoding } = event.data ?? ({} as DecodeRequest)
  try {
    const decoder = new TextDecoder(encoding, { fatal: false })
    let text = ''
    const reader = file.stream().getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    ;(self as unknown as Worker).postMessage({ ok: true, text })
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    ;(self as unknown as Worker).postMessage({ ok: false, message })
  }
}
