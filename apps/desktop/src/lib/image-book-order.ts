import type { ImageFileEntry } from './api'

export type ImageBookSort = 'name' | 'captured' | 'modified' | 'manual'

const natural = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' })

export const imageFileName = (path: string): string => path.split(/[\\/]/).pop() || path

function timestampOf(iso: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d/.test(iso)) return
  const day = iso.slice(0, 10)
  const utcDay = new Date(day + 'T00:00:00Z')
  const timestamp = Date.parse(iso)
  if (
    Number.isFinite(timestamp) &&
    Number.isFinite(utcDay.getTime()) &&
    utcDay.toISOString().slice(0, 10) === day
  ) {
    return timestamp
  }
}

export function imageFilenameTime(path: string): number | undefined {
  const fileName = imageFileName(path)
  const separated =
    /(?:^|[^\d])(\d{4})[-_.](\d{2})[-_.](\d{2})[ T_-]+(?:(?:at|à)\s+)?(\d{1,2})[.:_-](\d{2})[.:_-](\d{2})(?:\s*(am|pm))?(?=$|[^\d])/i.exec(
      fileName,
    )
  const compact =
    /(?:^|[^\d])(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})[ T_-]*(\d{2})(\d{2})(\d{2})(\d{3})?(?=$|[^\d])/i.exec(
      fileName,
    )
  const match = separated ?? compact
  if (!match) return

  const [, year, month, day, hours, minute, second, suffix] = match
  let hour = Number(hours)
  if (separated && suffix) {
    if (hour < 1 || hour > 12) return
    hour = (hour % 12) + (suffix.toLowerCase() === 'pm' ? 12 : 0)
  }
  const millis = compact && !separated && suffix ? '.' + suffix : ''
  return timestampOf(
    `${year}-${month}-${day}T${String(hour).padStart(2, '0')}:${minute}:${second}${millis}`,
  )
}

export function sortImagePaths(
  paths: readonly string[],
  mode: ImageBookSort,
  metadata: ReadonlyMap<string, ImageFileEntry> = new Map(),
): string[] {
  const ordered = [...paths]
  if (mode === 'manual') return ordered
  const time = (path: string) => {
    const entry = metadata.get(path)
    const modified = entry?.modified || Infinity
    if (mode === 'modified') return modified
    const captured = entry?.capturedAt ? timestampOf(entry.capturedAt) : undefined
    return captured ?? imageFilenameTime(path) ?? modified
  }
  const timeByPath = mode === 'name' ? null : new Map(paths.map((path) => [path, time(path)]))
  return ordered.sort((a, b) => {
    const dateOrder = timeByPath ? timeByPath.get(a)! - timeByPath.get(b)! : 0
    return (
      dateOrder ||
      natural.compare(imageFileName(a), imageFileName(b)) ||
      natural.compare(a, b) ||
      (a < b ? -1 : Number(a > b))
    )
  })
}

export function countImageSequenceIssues(paths: readonly string[]): {
  missing: number
  repeated: number
} {
  const groups = new Map<string, number[]>()
  for (const path of paths) {
    const stem = imageFileName(path).replace(/\.[^.]+$/, '')
    const numbered = /^(\D*)(\d{1,7})(\D*)$/.exec(stem)
    if (!numbered) continue
    const [, prefix, digits, suffix] = numbered
    const key = prefix.toLowerCase() + '\u0000' + suffix.toLowerCase()
    const group = groups.get(key) ?? []
    group.push(Number(digits))
    groups.set(key, group)
  }
  let missing = 0
  let repeated = 0
  for (const group of groups.values()) {
    group.sort((a, b) => a - b)
    for (let index = 1; index < group.length; index += 1) {
      const step = group[index] - group[index - 1]
      if (step === 0) repeated += 1
      else if (step > 1 && step <= 500) missing += step - 1
    }
  }
  return { missing, repeated }
}
