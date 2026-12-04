export type PdfSpread = 'single' | 'double'

export interface PdfViewSettings {
  zoom: number | 'fit-width'
  spread: PdfSpread
}

export const PDF_ZOOM_MIN = 0.5
export const PDF_ZOOM_MAX = 3

export const DEFAULT_PDF_SETTINGS: PdfViewSettings = {
  zoom: 1,
  spread: 'double',
}

export const toSpreadAttr = (spread: PdfSpread): 'none' | 'auto' =>
  spread === 'double' ? 'auto' : 'none'
