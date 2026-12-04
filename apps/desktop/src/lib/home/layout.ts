import { SPANS, type Span } from './types'

export const ROW = 6
export const FULL: Span = 6

export interface BentoColumn {
  span: Span
  ids: string[]
}

export interface BentoRow {
  cols: BentoColumn[]
  ids: string[]
  sum: number
  order: string[]
}

export type MoveDirection = 'left' | 'right' | 'up' | 'down'

export const isSpan = (value: unknown): value is Span =>
  typeof value === 'number' && (SPANS as readonly number[]).includes(value)

export const spanOf = (spans: Record<string, Span>, id: string): Span =>
  isSpan(spans[id]) ? spans[id] : FULL

const copySpans = (spans: Record<string, Span>): Record<string, Span> => {
  const out: Record<string, Span> = {}
  for (const [id, span] of Object.entries(spans)) {
    if (isSpan(span)) out[id] = span
  }
  return out
}

export const pack = (ids: readonly string[], spans: Record<string, Span>): BentoRow[] => {
  const rows: BentoRow[] = []
  let current: BentoRow | null = null

  for (const id of ids) {
    const span = spanOf(spans, id)
    let column: BentoColumn

    if (current && span < ROW && current.sum + span <= ROW) {
      column = { span, ids: [] }
      current.cols.push(column)
      current.sum += span
    } else {
      current = {
        cols: [{ span, ids: [] }],
        ids: [],
        sum: span,
        order: [],
      }
      rows.push(current)
      column = current.cols[0]
    }

    column.ids.push(id)
    current.order.push(id)
  }

  for (const row of rows) {
    row.ids = []
    for (const column of row.cols) {
      row.ids.push(...column.ids)
    }
  }
  return rows
}

const locate = (rows: BentoRow[], id: string): [number, number] | null => {
  for (let r = 0; r < rows.length; r += 1) {
    const index = rows[r].ids.indexOf(id)
    if (index >= 0) return [r, index]
  }
  return null
}

const closeSpans = (members: string[], out: Record<string, Span>): void => {
  const each: Span = members.length >= 3 ? 2 : members.length === 2 ? 3 : FULL
  for (const id of members) out[id] = each
}

const changedSpans = (
  before: Record<string, Span>,
  after: Record<string, Span>,
  ids: readonly string[],
): string[] => ids.filter((id) => spanOf(before, id) !== spanOf(after, id))

export interface SetSpanResult {
  spans: Record<string, Span>
  changed: string[]
}

export const setSpan = (
  ids: readonly string[],
  spans: Record<string, Span>,
  id: string,
  span: Span,
  adjust = true,
): SetSpanResult => {
  if (!isSpan(span)) return { spans: copySpans(spans), changed: [] }
  const rows = pack(ids, spans)
  const found = locate(rows, id)
  if (!found) return { spans: copySpans(spans), changed: [] }

  const [rowIndex, columnIndex] = found
  const out = copySpans(spans)
  for (const member of ids) out[member] = spanOf(spans, member)
  out[id] = span
  if (!adjust) {
    return { spans: out, changed: changedSpans(spans, out, ids) }
  }

  const row = rows[rowIndex].ids

  if (span === FULL) {
    closeSpans(row.slice(0, columnIndex), out)
    closeSpans(row.slice(columnIndex + 1), out)
    return { spans: out, changed: changedSpans(spans, out, ids) }
  }

  let neighbour: string | undefined
  if (columnIndex < row.length - 1) {
    neighbour = row[columnIndex + 1]
    closeSpans(row.slice(0, columnIndex), out)
    closeSpans(row.slice(columnIndex + 2), out)
  } else if (columnIndex > 0) {
    neighbour = row[columnIndex - 1]
    closeSpans(row.slice(0, columnIndex - 1), out)
  } else if (rows[rowIndex + 1]) {
    const next = rows[rowIndex + 1].ids
    neighbour = next[0]
    closeSpans(next.slice(1), out)
  } else if (rows[rowIndex - 1]) {
    const previous = rows[rowIndex - 1].ids
    neighbour = previous[previous.length - 1]
    closeSpans(previous.slice(0, -1), out)
  }

  if (neighbour) out[neighbour] = (ROW - span) as Span
  return { spans: out, changed: changedSpans(spans, out, ids) }
}

export const canMove = (
  ids: readonly string[],
  spans: Record<string, Span>,
  id: string,
): Record<MoveDirection, boolean> => {
  const rows = pack(ids, spans)
  const found = locate(rows, id)
  if (!found) {
    return { left: false, right: false, up: false, down: false }
  }
  const [rowIndex, columnIndex] = found
  return {
    left: columnIndex > 0,
    right: columnIndex < rows[rowIndex].ids.length - 1,
    up: rowIndex > 0,
    down: rowIndex < rows.length - 1,
  }
}

export interface MoveResult {
  ids: string[]
  spans: Record<string, Span>
  changed: string[]
}

export const move = (
  ids: readonly string[],
  spans: Record<string, Span>,
  id: string,
  direction: MoveDirection,
): MoveResult => {
  const nextIds = [...ids]
  const nextSpans = copySpans(spans)
  for (const member of ids) nextSpans[member] = spanOf(spans, member)
  const allowed = canMove(ids, spans, id)
  if (!allowed[direction]) {
    return { ids: nextIds, spans: nextSpans, changed: [] }
  }

  const rows = pack(ids, spans)
  const found = locate(rows, id)
  if (!found) return { ids: nextIds, spans: nextSpans, changed: [] }
  const [rowIndex] = found

  if (direction === 'up' || direction === 'down') {
    const a = Math.min(rowIndex, direction === 'up' ? rowIndex - 1 : rowIndex + 1)
    const b = Math.max(rowIndex, direction === 'up' ? rowIndex - 1 : rowIndex + 1)
    const order: string[] = []
    rows.forEach((row, index) => {
      const source = index === a ? rows[b] : index === b ? rows[a] : row
      order.push(...source.order)
    })
    return { ids: order, spans: nextSpans, changed: [] }
  }

  const index = ids.indexOf(id)
  const neighbourIndex = direction === 'left' ? index - 1 : index + 1
  const neighbour = ids[neighbourIndex]
  nextIds[index] = neighbour
  nextIds[neighbourIndex] = id

  const neighbourRow = locate(rows, neighbour)
  if (!neighbourRow || neighbourRow[0] !== rowIndex) {
    nextSpans[id] = spanOf(spans, neighbour)
    nextSpans[neighbour] = spanOf(spans, id)
  }

  return {
    ids: nextIds,
    spans: nextSpans,
    changed: changedSpans(spans, nextSpans, ids),
  }
}

export const pageRows = (ids: readonly string[], spans: Record<string, Span>): BentoRow[] =>
  pack(ids, spans)
