import type { AppEvent } from '@glossa/core'

export function isBookLearningEvent(
  event: AppEvent,
  bookId: string,
  entityIds: ReadonlySet<string>,
): boolean {
  if (event.bookId === null || event.bookId === bookId) return true
  const payload = event.payload
  return (
    !!payload &&
    typeof payload === 'object' &&
    'entityId' in payload &&
    typeof payload.entityId === 'string' &&
    entityIds.has(payload.entityId)
  )
}

export function learningRefresh<T>(
  read: () => Promise<T>,
  receive: (value: T) => void,
  fail: (error: unknown) => void,
) {
  let active = true
  let request = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const readNow = async () => {
    if (!active) return
    clearTimeout(timer)
    timer = undefined
    const id = ++request
    try {
      const value = await read()
      if (active && id === request) receive(value)
    } catch (error) {
      if (active && id === request) fail(error)
    }
  }
  return {
    readNow,
    schedule() {
      if (!active || timer !== undefined) return
      request += 1
      timer = setTimeout(() => void readNow(), 100)
    },
    dispose() {
      active = false
      clearTimeout(timer)
    },
  }
}
