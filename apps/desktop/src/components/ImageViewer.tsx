import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'
import { useFocusTrap } from '../lib/use-focus-trap'
import { CloseIcon } from './icons'
import './image-viewer.css'

interface Props {
  src: string
  alt?: string
  onClose(): void
}

const MIN_ZOOM = 1
const MAX_ZOOM = 4

export const ImageViewer = ({ src, alt, onClose }: Props) => {
  const { t } = useI18n()
  const [zoom, setZoom] = useState(1)
  const closeRef = useRef<HTMLButtonElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  useFocusTrap(layerRef, { initialFocus: closeRef })

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        setZoom((value) => Math.min(MAX_ZOOM, value + 0.25))
      } else if (event.key === '-') {
        event.preventDefault()
        setZoom((value) => Math.max(MIN_ZOOM, value - 0.25))
      } else if (event.key === '0') {
        event.preventDefault()
        setZoom(1)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return (
    <div
      ref={layerRef}
      className="image-viewer-layer"
      role="dialog"
      aria-modal="true"
      aria-label={t('插图')}
    >
      <button className="image-viewer-backdrop" aria-label={t('关闭插图')} onClick={onClose} />
      <div className="image-viewer-toolbar">
        <button
          className="image-viewer-button"
          onClick={() => setZoom((value) => Math.max(MIN_ZOOM, value - 0.25))}
          disabled={zoom <= MIN_ZOOM}
          aria-label={t('缩小插图')}
          title={t('缩小（-）')}
        >
          −
        </button>
        <button
          className="image-viewer-button image-viewer-value"
          onClick={() => setZoom(1)}
          aria-label={t('重置插图缩放')}
          title={t('适应窗口（0）')}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          className="image-viewer-button"
          onClick={() => setZoom((value) => Math.min(MAX_ZOOM, value + 0.25))}
          disabled={zoom >= MAX_ZOOM}
          aria-label={t('放大插图')}
          title={t('放大（+）')}
        >
          +
        </button>
        <button
          ref={closeRef}
          className="image-viewer-button"
          onClick={onClose}
          aria-label={t('关闭插图')}
          title={t('关闭（Esc）')}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="image-viewer-stage">
        <img
          src={src}
          alt={alt || t('插图')}
          style={{ transform: `scale(${zoom})` }}
          draggable={false}
        />
      </div>
    </div>
  )
}
