import type { listMastery } from './learning-api.ts'

export async function readMasteryPages(
  read: typeof listMastery,
  options: { bookId: string; states?: NonNullable<Parameters<typeof listMastery>[0]>['states'] },
) {
  const limit = 250
  const rows = []
  for (let offset = 0; ; offset += limit) {
    const page = await read({ ...options, limit, offset })
    rows.push(...page)
    if (page.length < limit) return rows
  }
}
