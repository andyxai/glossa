export class View extends HTMLElement {
  book: any
  lastLocation?: unknown
  open(book: unknown): Promise<void>
  init(options?: { lastLocation?: unknown; showTextStart?: boolean }): Promise<void>
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  goTo(target: string | number): Promise<void>
  close(): void
}

export const makeBook: (input: unknown) => Promise<any>
