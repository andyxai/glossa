import { registerBuiltin, registry, type PluginManifest } from '@glossa/core'

export type OcrEngine = 'docling' | 'paddleocr-vl'

export interface OcrProvider {
  id: OcrEngine
  name: string
  description: string
}

const providers: OcrProvider[] = [
  {
    id: 'docling',
    name: 'Docling + RapidOCR',
    description: '使用本机 Docling 和 RapidOCR 识别扫描页。',
  },
  {
    id: 'paddleocr-vl',
    name: 'PaddleOCR-VL 1.8',
    description: '使用本机 PaddleOCR-VL 识别复杂版面。',
  },
]

for (const [order, provider] of providers.entries()) {
  const id = `ocr.${provider.id}`
  if (registry.has('document.ocr', id)) continue
  const manifest: PluginManifest = {
    id: `builtin.${id}`,
    name: provider.name,
    type: 'capability',
    apiVersion: 1,
    version: '1.0.0',
    engines: { glossa: '>=0.1 <1' },
    license: 'AGPL-3.0-only',
    entry: `./builtin/${id}.js`,
    platforms: ['macos', 'windows', 'linux'],
    provides: [{ slot: 'document.ocr', id, contract: 1 }],
    permissions: { required: [] },
  }
  registerBuiltin(manifest, [{ slot: 'document.ocr', id, contract: 1, order, value: provider }])
}

export const listOcrProviders = (): OcrProvider[] =>
  registry.listEnabled<OcrProvider>('document.ocr').map(({ value }) => value)
