export interface FootnoteRenderDetail {
  view: HTMLElement
  href: string
  type: string | null
  hidden: boolean
  target: Element | null
}

export declare class FootnoteHandler extends EventTarget {
  detectFootnotes: boolean
  handle(
    book: unknown,
    event: Event & { detail: { a: Element; href: string } },
  ): Promise<void> | undefined
}

export interface FootnoteRenderEvent extends CustomEvent<FootnoteRenderDetail> {}
