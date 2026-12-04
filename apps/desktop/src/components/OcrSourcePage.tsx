import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { PdfPageRegion } from '@glossa/reader/pdf-conversion'
import { ocrKindLabels, type PdfPageImages } from '../lib/ocr-conversion'
import { isOcrCrop, resolveCrop, type OcrBlock, type OcrPage } from '../lib/ocr-review'
import { useI18n } from '../lib/i18n'

type Drag = {
  pointer: number
  x: number
  y: number
  original: PdfPageRegion
  mode: 'move' | 'size'
}

function boxStyle([left, top, right, bottom]: PdfPageRegion) {
  return {
    left: `${left * 100}%`,
    top: `${top * 100}%`,
    width: `${(right - left) * 100}%`,
    height: `${(bottom - top) * 100}%`,
  }
}

export function OcrSourcePage({
  source,
  page,
  selected,
  disabled,
  onSelect,
  onCrop,
}: {
  source: PdfPageImages
  page: OcrPage
  selected: OcrBlock | undefined
  disabled: boolean
  onSelect(id: string): void
  onCrop(id: string, region: PdfPageRegion): void
}) {
  const { t } = useI18n()
  const [image, setImage] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    let imageUrl: string | undefined
    setImage(null)
    setFailed(false)
    void source
      .render(page.number, undefined, abort.signal)
      .then((blob) => {
        if (abort.signal.aborted) return
        imageUrl = URL.createObjectURL(blob)
        setImage(imageUrl)
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true)
      })
    return () => {
      abort.abort()
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [source, page.number])

  const activeCrop =
    selected && isOcrCrop(selected.kind) && !selected.excluded ? selected.region : null

  function startDrag(event: PointerEvent<HTMLButtonElement>, mode: Drag['mode']) {
    if (disabled || !activeCrop || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      original: activeCrop,
      mode,
    }
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    const bounds = frame.current?.getBoundingClientRect()
    if (!current || !bounds || !selected || current.pointer !== event.pointerId || disabled) return
    const dx = (event.clientX - current.x) / bounds.width
    const dy = (event.clientY - current.y) / bounds.height
    const [left, top, right, bottom] = current.original
    const width = right - left
    const height = bottom - top
    const region =
      current.mode === 'size'
        ? resolveCrop(left, top, width + dx, height + dy)
        : resolveCrop(
            Math.max(0, Math.min(1 - width, left + dx)),
            Math.max(0, Math.min(1 - height, top + dy)),
            width,
            height,
          )
    onCrop(selected.id, region)
  }

  return (
    <div className="ocr-source">
      {image ? (
        <div className="ocr-source-page" ref={frame}>
          <img src={image} alt={t('原始第 {count} 页', { count: page.number })} draggable={false} />
          {page.blocks.map((block) => {
            if (!block.region || block.excluded) return null
            const current = block.id === selected?.id
            const movable = current && activeCrop
            return (
              <button
                key={block.id}
                type="button"
                className={`ocr-source-box${current ? ' is-selected' : ''}${movable ? ' is-movable' : ''}`}
                style={boxStyle(block.region)}
                aria-label={t(ocrKindLabels[block.kind]) + ' ' + block.text.slice(0, 45)}
                aria-pressed={current}
                tabIndex={-1}
                disabled={disabled}
                onClick={() => onSelect(block.id)}
                onPointerDown={movable ? (event) => startDrag(event, 'move') : undefined}
                onPointerMove={movable ? moveDrag : undefined}
                onLostPointerCapture={() => {
                  drag.current = null
                }}
              />
            )
          })}
          {activeCrop && (
            <button
              className="ocr-source-resize"
              type="button"
              style={{ left: `${activeCrop[2] * 100}%`, top: `${activeCrop[3] * 100}%` }}
              aria-label={t('拖动调整裁切框')}
              tabIndex={-1}
              disabled={disabled}
              onPointerDown={(event) => startDrag(event, 'size')}
              onPointerMove={moveDrag}
              onLostPointerCapture={() => {
                drag.current = null
              }}
            />
          )}
        </div>
      ) : (
        <p role="status">{failed ? t('无法预览原页') : t('正在加载原页…')}</p>
      )}
    </div>
  )
}
