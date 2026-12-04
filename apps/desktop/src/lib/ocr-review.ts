import type { PdfPageRegion } from '@glossa/reader/pdf-conversion'

export type OcrKind = 'heading' | 'paragraph' | 'caption' | 'picture' | 'table' | 'formula'
export type OcrBlock = {
  id: string
  kind: OcrKind
  text: string
  level: number
  region: PdfPageRegion | null
  captionOf?: string
  excluded?: boolean
}
export type OcrPage = { number: number; blocks: OcrBlock[] }

type DocRef = { $ref: string }
type DoclingBox = { l: number; t: number; r: number; b: number; coord_origin: string }
type Provenance = { page_no: number; bbox?: DoclingBox; charspan?: [number, number] }
type DoclingNode = {
  self_ref: string
  label?: string
  children?: DocRef[]
  captions?: DocRef[]
  prov?: Provenance[]
  text?: string
  level?: number
}
type PageSize = { width: number; height: number }
type DoclingDocument = {
  body?: DoclingNode
  pages?: Record<string, { size: PageSize }>
  texts?: DoclingNode[]
  pictures?: DoclingNode[]
  tables?: DoclingNode[]
  groups?: DoclingNode[]
}

const labels: Record<string, OcrKind> = {
  title: 'heading',
  section_header: 'heading',
  caption: 'caption',
  picture: 'picture',
  table: 'table',
  formula: 'formula',
}

export const isOcrCrop = (kind: OcrKind): boolean =>
  kind === 'picture' || kind === 'table' || kind === 'formula'

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))

function regionOf(box: DoclingBox | undefined, size: PageSize): PdfPageRegion | null {
  if (!box || size.width <= 0 || size.height <= 0) return null
  const left = clamp(Math.min(box.l, box.r) / size.width)
  const right = clamp(Math.max(box.l, box.r) / size.width)
  const y0 = Math.min(box.t, box.b) / size.height
  const y1 = Math.max(box.t, box.b) / size.height
  const top = clamp(box.coord_origin === 'BOTTOMLEFT' ? 1 - y1 : y0)
  const bottom = clamp(box.coord_origin === 'BOTTOMLEFT' ? 1 - y0 : y1)
  return left < right && top < bottom ? [left, top, right, bottom] : null
}

function padFormula(block: OcrBlock, page: OcrPage): OcrBlock {
  if (block.kind !== 'formula' || !block.region) return block
  const [left, top, right, bottom] = block.region
  const margin = 0.012
  let proposed = [
    clamp(left - margin),
    clamp(top - margin),
    clamp(right + margin),
    clamp(bottom + margin),
  ] as const
  for (const neighbor of page.blocks) {
    if (neighbor.id === block.id || !neighbor.region) continue
    const [x0, y0, x1, y1] = neighbor.region
    if (y0 < bottom && y1 > top) {
      if (x1 <= left) proposed = [Math.max(x1, proposed[0]), proposed[1], proposed[2], proposed[3]]
      if (x0 >= right) proposed = [proposed[0], proposed[1], Math.min(x0, proposed[2]), proposed[3]]
    }
    if (x0 < right && x1 > left) {
      if (y1 <= top) proposed = [proposed[0], Math.max(y1, proposed[1]), proposed[2], proposed[3]]
      if (y0 >= bottom)
        proposed = [proposed[0], proposed[1], proposed[2], Math.min(y0, proposed[3])]
    }
  }
  return { ...block, region: proposed }
}

export function readOcrPages(data: unknown, pageCount: number): OcrPage[] {
  const doc = data as DoclingDocument | null
  if (!doc?.body || !doc.pages) throw new Error('Invalid Docling document')
  const pages: OcrPage[] = Array.from({ length: pageCount }, (_, index) => ({
    number: index + 1,
    blocks: [],
  }))
  const byRef = new Map(
    [
      ...(doc.texts ?? []),
      ...(doc.pictures ?? []),
      ...(doc.tables ?? []),
      ...(doc.groups ?? []),
    ].map((node) => [node.self_ref, node]),
  )
  const captionOwners = new Map<string, string>()
  const mediaIds = new Map<string, string>()
  for (const node of byRef.values()) {
    for (const caption of node.captions ?? []) captionOwners.set(caption.$ref, node.self_ref)
  }

  const visited = new Set<string>()
  const captionLinks: { block: OcrBlock; ownerKey: string }[] = []
  const stack = [doc.body]
  while (stack.length) {
    const node = stack.pop()!
    if (visited.has(node.self_ref)) continue
    visited.add(node.self_ref)
    // Some exporters place caption refs outside the child list.
    const children = [...(node.children ?? []), ...(node.captions ?? [])]
    for (const { $ref } of children.reverse()) {
      const child = byRef.get($ref)
      if (child) stack.push(child)
    }
    const kind = labels[node.label ?? ''] ?? 'paragraph'
    const text = typeof node.text === 'string' ? node.text : ''
    if (!text.trim() && !isOcrCrop(kind)) continue
    for (const [index, source] of (node.prov ?? []).entries()) {
      const page = pages[source.page_no - 1]
      const size = doc.pages[source.page_no]?.size
      if (!page || !size) continue
      const region = regionOf(source.bbox, size)
      if (!region && isOcrCrop(kind)) continue
      const chars =
        (node.prov?.length ?? 0) > 1 && source.charspan
          ? Array.from(text)
              .slice(...source.charspan)
              .join('')
          : text
      const block: OcrBlock = {
        id: `${source.page_no}:${node.self_ref}:${index}`,
        kind,
        text: chars.trim(),
        level: kind === 'heading' ? Math.max(1, Math.min(6, node.level || 1)) : 0,
        region,
      }
      const key = `${source.page_no}:${node.self_ref}`
      if (isOcrCrop(kind) && !mediaIds.has(key)) mediaIds.set(key, block.id)
      const owner = captionOwners.get(node.self_ref)
      if (owner) captionLinks.push({ block, ownerKey: `${source.page_no}:${owner}` })
      page.blocks.push(block)
    }
  }

  for (const { block, ownerKey } of captionLinks) {
    const owner = mediaIds.get(ownerKey)
    if (owner) {
      block.captionOf = owner
      block.kind = 'caption'
    }
  }
  return pages.map((page) => ({
    ...page,
    blocks: page.blocks.map((block) => padFormula(block, page)),
  }))
}

export function moveOcrItem<T>(list: T[], from: number, offset: -1 | 1): T[] {
  const to = from + offset
  if (from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const changed = [...list]
  const [item] = changed.splice(from, 1)
  changed.splice(to, 0, item)
  return changed
}

export function resolveCrop(
  left: number,
  top: number,
  width: number,
  height: number,
): PdfPageRegion {
  const x = clamp(left, 0, 0.995)
  const y = clamp(top, 0, 0.995)
  return [x, y, x + clamp(width, 0.005, 1 - x), y + clamp(height, 0.005, 1 - y)]
}

export function orderedOcrBlocks(page: OcrPage): OcrBlock[] {
  const active = page.blocks.filter((block) => !block.excluded)
  const crops = new Set(active.filter((block) => isOcrCrop(block.kind)).map((block) => block.id))
  const captions = new Map<string, OcrBlock[]>()
  const main: OcrBlock[] = []
  for (const block of active) {
    if (block.kind === 'caption' && block.captionOf && crops.has(block.captionOf)) {
      const attached = captions.get(block.captionOf) ?? []
      attached.push(block)
      captions.set(block.captionOf, attached)
    } else {
      main.push(block)
    }
  }
  return main.flatMap((block) => [block, ...(captions.get(block.id) ?? [])])
}
