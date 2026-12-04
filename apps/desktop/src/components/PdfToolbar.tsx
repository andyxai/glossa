import { useEffect, useRef, useState } from 'react'
import type { FormEvent, JSX, KeyboardEvent } from 'react'
import type { OpenedBook } from '@glossa/reader'
import {
  DEFAULT_PDF_SETTINGS,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  toSpreadAttr,
  type PdfSpread,
  type PdfViewSettings,
} from '../lib/pdf-settings'
import { loadSettings, saveSetting } from '../lib/settings'
import { useI18n } from '../lib/i18n'
import './pdf-toolbar.css'

interface Props {
  view: OpenedBook['view']
  /** 当前页，1 基；未知时传 0 */
  page: number
  /** 总页数；未知时传 0 */
  total: number
  onGoToPage(page: number): void
  onError(message: string): void
  regionSelecting?: boolean
  onToggleRegion?(): void
  onPageNote?(): void
}

const ZOOM_STEP = 0.1

const clampZoom = (value: number): number =>
  Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, Math.round(value * 10) / 10))

const applyZoom = (view: OpenedBook['view'], zoom: PdfViewSettings['zoom']): void => {
  // foliate-fxl 通过 zoom 属性即时重绘；fit-width 是它支持的字符串值
  view.renderer?.setAttribute('zoom', zoom === 'fit-width' ? 'fit-width' : String(zoom))
}

const percentOf = (zoom: PdfViewSettings['zoom']): number =>
  Math.round((zoom === 'fit-width' ? 1 : zoom) * 100)

const persist = (settings: PdfViewSettings): void => {
  void saveSetting('reader.pdf', 'global', settings).catch(() => undefined)
}

export const PdfToolbar = ({
  view,
  page,
  total,
  onGoToPage,
  onError,
  regionSelecting = false,
  onToggleRegion,
  onPageNote,
}: Props): JSX.Element => {
  const { t } = useI18n()
  const [zoom, setZoom] = useState<PdfViewSettings['zoom']>(DEFAULT_PDF_SETTINGS.zoom)
  const [spread, setSpread] = useState<PdfSpread>(DEFAULT_PDF_SETTINGS.spread)
  const [switching, setSwitching] = useState(false)
  const [pageInput, setPageInput] = useState('')
  const pageInputRef = useRef<HTMLInputElement>(null)

  // Reader 在 view init 之后挂载本控件，此时 renderer 已就绪
  useEffect(() => {
    let cancelled = false
    void loadSettings().then((snapshot) => {
      if (cancelled) return
      const settings = snapshot.pdf
      setZoom(settings.zoom)
      // 以 renderer 实际版式为准（Reader 打开时已按保存的设置传入 pdfSpread），
      // 避免设置与视图不一致时按钮状态卡死
      const actualSpread = (view.renderer as { spread?: string } | undefined)?.spread
      setSpread(
        actualSpread === 'auto' ? 'double' : actualSpread === 'none' ? 'single' : settings.spread,
      )
      applyZoom(view, settings.zoom)
    })
    return () => {
      cancelled = true
    }
  }, [view])

  // 跟随阅读位置更新输入框，但不打断正在输入的用户
  useEffect(() => {
    if (document.activeElement === pageInputRef.current) return
    setPageInput(page > 0 ? String(page) : '')
  }, [page])

  const commitZoom = (next: PdfViewSettings['zoom']) => {
    setZoom(next)
    persist({ zoom: next, spread })
    applyZoom(view, next)
  }

  const stepZoom = (direction: 1 | -1) => {
    const base = typeof zoom === 'number' ? zoom : 1
    commitZoom(clampZoom(base + direction * ZOOM_STEP))
  }

  const resetZoom = () => commitZoom(DEFAULT_PDF_SETTINGS.zoom)

  const useFitWidth = () => {
    if (zoom === 'fit-width') return
    commitZoom('fit-width')
  }

  const changeSpread = async (next: PdfSpread) => {
    if (switching || next === spread) return
    setSwitching(true)
    try {
      if (!view.setSpread) throw new Error(t('当前阅读器不支持切换版式'))
      await view.setSpread(toSpreadAttr(next))
      setSpread(next)
      persist({ zoom, spread: next })
      // 切换版式会重建 renderer，zoom 属性需要重新应用
      applyZoom(view, zoom)
    } catch {
      setSpread(DEFAULT_PDF_SETTINGS.spread)
      persist({ zoom, spread: DEFAULT_PDF_SETTINGS.spread })
      // setSpread 内部已回滚到单页并重建 renderer，这里同步当前缩放
      applyZoom(view, zoom)
      onError(t('双页切换失败，已恢复单页'))
    } finally {
      setSwitching(false)
    }
  }

  const submitPage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (total <= 0) return
    const value = Number.parseInt(pageInput, 10)
    if (!Number.isFinite(value) || value < 1 || value > total) {
      onError(t('页码超出范围'))
      return
    }
    onGoToPage(value)
  }

  // Reader 在 window 上监听空格翻页；焦点在工具栏按钮上时，
  // 空格应只激活按钮，不再触发翻页
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === ' ' && !(event.target instanceof HTMLInputElement)) {
      event.stopPropagation()
    }
  }

  const zoomOutDisabled = switching || (typeof zoom === 'number' && zoom <= PDF_ZOOM_MIN)
  const zoomInDisabled = switching || (typeof zoom === 'number' && zoom >= PDF_ZOOM_MAX)
  const pageDisabled = switching || page <= 0 || total <= 0

  return (
    <div
      className="pdf-toolbar"
      role="toolbar"
      aria-label={t('PDF 阅读控件')}
      onKeyDown={handleKeyDown}
    >
      <div className="pdf-toolbar-group" role="group" aria-label={t('缩放')}>
        <button
          type="button"
          className="pdf-toolbar-button"
          onClick={() => stepZoom(-1)}
          disabled={zoomOutDisabled}
          aria-label={t('缩小')}
          title={t('缩小')}
        >
          −
        </button>
        <button
          type="button"
          className="pdf-toolbar-button pdf-toolbar-zoom-value"
          onClick={resetZoom}
          disabled={switching}
          aria-label={t('重置缩放为百分之百')}
          title={t('重置为 100%')}
        >
          {percentOf(zoom)}%
        </button>
        <button
          type="button"
          className="pdf-toolbar-button"
          onClick={() => stepZoom(1)}
          disabled={zoomInDisabled}
          aria-label={t('放大')}
          title={t('放大')}
        >
          +
        </button>
        <button
          type="button"
          className="pdf-toolbar-button pdf-toolbar-chip"
          onClick={useFitWidth}
          disabled={switching}
          aria-pressed={zoom === 'fit-width'}
          aria-label={t('适宽显示')}
          title={t('适宽显示')}
        >
          {t('适宽')}
        </button>
      </div>

      <span className="pdf-toolbar-divider" aria-hidden="true" />

      <div className="pdf-toolbar-group" role="group" aria-label={t('页面版式')}>
        <button
          type="button"
          className="pdf-toolbar-button pdf-toolbar-chip"
          onClick={() => void changeSpread('single')}
          disabled={switching}
          aria-pressed={spread === 'single'}
          aria-label={t('单页显示')}
          title={t('单页显示')}
        >
          {t('单页')}
        </button>
        <button
          type="button"
          className="pdf-toolbar-button pdf-toolbar-chip"
          onClick={() => void changeSpread('double')}
          disabled={switching}
          aria-pressed={spread === 'double'}
          aria-label={t('双页显示')}
          title={t('双页显示')}
        >
          {t('双页')}
        </button>
      </div>

      <span className="pdf-toolbar-divider" aria-hidden="true" />

      {(onToggleRegion || onPageNote) && (
        <>
          <div className="pdf-toolbar-group" role="group" aria-label={t('标注工具')}>
            {onToggleRegion && (
              <button
                type="button"
                className="pdf-toolbar-button pdf-toolbar-chip"
                onClick={onToggleRegion}
                disabled={switching}
                aria-pressed={regionSelecting}
                aria-label={t('框选标注')}
                title={t('在页面上拖拽框选')}
              >
                {t('框选')}
              </button>
            )}
            {onPageNote && (
              <button
                type="button"
                className="pdf-toolbar-button pdf-toolbar-chip"
                onClick={onPageNote}
                disabled={switching || page <= 0}
                aria-label={t('本页笔记')}
                title={t('为当前页写笔记')}
              >
                {t('本页笔记')}
              </button>
            )}
          </div>
          <span className="pdf-toolbar-divider" aria-hidden="true" />
        </>
      )}

      <form className="pdf-toolbar-page" onSubmit={submitPage} noValidate>
        <span className="pdf-toolbar-page-label">
          {page} / {total}
        </span>
        <input
          ref={pageInputRef}
          className="pdf-toolbar-page-input"
          type="number"
          inputMode="numeric"
          min={1}
          max={total > 0 ? total : undefined}
          step={1}
          value={pageInput}
          onChange={(event) => setPageInput(event.target.value)}
          disabled={pageDisabled}
          aria-label={t('页码')}
          title={t('输入页码后按 Enter 跳转')}
          placeholder={t('页码')}
        />
        <button
          type="submit"
          className="pdf-toolbar-button"
          disabled={pageDisabled}
          aria-label={t('跳转到指定页码')}
          title={t('跳转')}
        >
          {t('跳转')}
        </button>
      </form>
    </div>
  )
}
