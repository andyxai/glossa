export interface OverlayerOptions {
  color?: string
  width?: number
  radius?: number
  writingMode?: string
  src?: string
}

export class Overlayer {
  constructor()
  readonly element: SVGSVGElement
  add(
    key: string,
    range: Range | ((root: Node) => Range),
    draw: (rects: DOMRectList, options?: OverlayerOptions) => SVGElement,
    options?: OverlayerOptions,
  ): void
  remove(key: string): void
  redraw(): void
  hitTest(point: { x: number; y: number }): [string, Range] | []
  static underline(rects: DOMRectList, options?: OverlayerOptions): SVGGElement
  static squiggly(rects: DOMRectList, options?: OverlayerOptions): SVGGElement
  static highlight(rects: DOMRectList, options?: OverlayerOptions): SVGGElement
  static outline(rects: DOMRectList, options?: OverlayerOptions): SVGGElement
  static copyImage(rects: DOMRectList, options?: OverlayerOptions): SVGElement
}
