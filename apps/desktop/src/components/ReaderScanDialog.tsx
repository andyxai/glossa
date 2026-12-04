import { useEffect, useMemo, useRef, useState } from 'react'
import { isAndroidShell } from '../lib/api'
import { useI18n } from '../lib/i18n'
import {
  cancelReaderScan,
  DEFAULT_SCAN_FORMATS,
  forgetReaderFolder,
  listReaderFolders,
  pickReaderFolder,
  releaseReaderBooks,
  scanReaderFolder,
  type ReaderBookSelection,
  type ReaderScanFolder,
  type ReaderScanResult,
} from '../lib/reader-platform'
import { ReaderScanShelf } from './ReaderScanShelf'
import { DialogShell } from './ui'

const FORMAT_CHOICES = [
  ['PDF', ['pdf']],
  ['EPUB', ['epub']],
  ['TXT', ['txt']],
  ['Markdown', ['md', 'markdown']],
  ['HTML', ['html', 'htm']],
  ['Word (.docx)', ['docx']],
  ['MOBI', ['mobi']],
  ['AZW / AZW3', ['azw', 'azw3']],
  ['FB2 / FBZ', ['fb2', 'fbz']],
  ['CBZ', ['cbz']],
] as const

interface Props {
  onClose(): void
  onImport(
    selection: ReaderBookSelection,
    selectedIndexes: number[],
    continuation: ScanContinuation | null,
  ): boolean
  initialContinuation: ScanContinuation | null
  trackChanges: boolean
  onImportDownloads?(): void
}

export interface ScanContinuation {
  sourceId: string
  offset: number
  changesOnly?: boolean
}

export function ReaderScanDialog({
  onClose,
  onImport,
  initialContinuation,
  trackChanges,
  onImportDownloads,
}: Props) {
  const { t, formattingLocale } = useI18n()
  const sizeFormatter = useMemo(
    () => new Intl.NumberFormat(formattingLocale, { maximumFractionDigits: 1, useGrouping: false }),
    [formattingLocale],
  )
  const showSize = (size: number | undefined) => {
    if (size === undefined) return t('大小未知')
    if (size < 1000) return `${sizeFormatter.format(size)} B`
    if (size < 1_000_000) return `${sizeFormatter.format(size / 1000)} KB`
    return `${sizeFormatter.format(size / 1_000_000)} MB`
  }
  const open = useRef(true)
  const candidate = useRef<ReaderBookSelection | null>(null)
  const currentScan = useRef<string | null>(null)
  const [folders, setFolders] = useState<ReaderScanFolder[] | null>(null)
  const [source, setSource] = useState<ReaderScanFolder | null>(null)
  const [formats, setFormats] = useState<string[]>([...DEFAULT_SCAN_FORMATS])
  const [excluded, setExcluded] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Extract<ReaderScanResult, { status: 'ok' }> | null>(null)
  const [changesOnly, setChangesOnly] = useState(false)
  const [selectedIndexes, setSelectedIndexes] = useState<Set<number>>(() => new Set())
  const storedFormats: readonly string[] = source?.formats ?? DEFAULT_SCAN_FORMATS
  const selection = result?.selection
  const allSelected = !!selection && selectedIndexes.size === selection.files.length
  const scanActionsInSettings = Boolean(selection) && isAndroidShell()

  const discardPreview = () => {
    const previous = candidate.current
    candidate.current = null
    if (previous) void releaseReaderBooks(previous.id).catch(() => undefined)
  }

  useEffect(() => {
    open.current = true
    void listReaderFolders()
      .then((items) => {
        if (!open.current) return
        setFolders(items)
        const custom = items.filter((item) => !item.preset)
        const initial =
          items.find((item) => item.id === initialContinuation?.sourceId) ??
          (custom.length === 1 ? custom[0] : null)
        if (initial) {
          setSource(initial)
          setFormats(initial.formats ?? [...DEFAULT_SCAN_FORMATS])
          setExcluded(initial.excluded.join('\n'))
        }
      })
      .catch(() => {
        if (open.current) setError(t('无法读取扫描目录'))
      })
    return () => {
      open.current = false
      discardPreview()
      if (currentScan.current) void cancelReaderScan(currentScan.current).catch(() => undefined)
    }
  }, [t, initialContinuation])

  const selectSource = (folder: ReaderScanFolder | null) => {
    discardPreview()
    setSource(folder)
    setFormats(folder?.formats ?? [...DEFAULT_SCAN_FORMATS])
    setExcluded(folder?.excluded.join('\n') ?? '')
    setResult(null)
    setError(null)
  }

  const chooseFolder = async (replace: string | null) => {
    setError(null)
    setBusy(true)
    try {
      const folder = await pickReaderFolder(replace, !!onImportDownloads && replace === null)
      if (!folder || !open.current) return
      setFolders(await listReaderFolders())
      selectSource(folder)
    } catch {
      setError(t('无法授权此目录'))
    } finally {
      setBusy(false)
    }
  }

  const removeFolder = async () => {
    if (!source) return
    setBusy(true)
    try {
      await forgetReaderFolder(source.id)
      setFolders((items) => items?.filter((item) => item.id !== source.id) ?? [])
      selectSource(null)
    } catch {
      setError(t('无法移除扫描目录'))
    } finally {
      setBusy(false)
    }
  }

  const scan = async (offset: number, onlyChanges = false) => {
    if (!source || busy || scanning || formats.length === 0) return
    const rules = [
      ...new Set(
        excluded
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ]
    if (
      rules.some((rule) =>
        rule.split('/').some((segment) => !segment || segment === '.' || segment === '..'),
      )
    ) {
      setError(t('请填写目录中的相对路径，每行一项。'))
      return
    }
    discardPreview()
    setSelectedIndexes(new Set())
    setResult(null)
    setError(null)
    setScanning(true)
    currentScan.current = source.id
    try {
      const response = await scanReaderFolder(source.id, offset, formats, rules, onlyChanges)
      if (!open.current) {
        if (response.status === 'ok' && response.selection)
          void releaseReaderBooks(response.selection.id).catch(() => undefined)
        return
      }
      if (response.status === 'ok') {
        candidate.current = response.selection ?? null
        setResult(response)
        setChangesOnly(onlyChanges)
        void listReaderFolders()
          .then((items) => {
            if (open.current) setFolders(items)
          })
          .catch(() => undefined)
      } else if (response.status === 'permission') {
        setSource({ ...source, available: false })
        setFolders(
          (items) =>
            items?.map((item) => (item.id === source.id ? { ...item, available: false } : item)) ??
            [],
        )
        setError(t('扫描目录需要重新授权'))
      } else if (response.status === 'busy') {
        setError(t('目录正在扫描，请稍后重试。'))
      } else if (response.status !== 'cancelled') {
        setError(t('无法扫描目录'))
      }
    } catch {
      setError(t('无法扫描目录'))
    } finally {
      currentScan.current = null
      setScanning(false)
    }
  }

  const scanActions = !scanning && source?.available && (
    <>
      <button
        type="button"
        className="dialog-button"
        disabled={busy || formats.length === 0}
        onClick={() => void scan(0)}
      >
        {t('开始扫描')}
      </button>
      {trackChanges && (
        <button
          type="button"
          className="dialog-button"
          disabled={busy || formats.length === 0}
          onClick={() => void scan(0, true)}
        >
          {t('检查新文件')}
        </button>
      )}
    </>
  )

  const scanSettings = (
    <div className="reader-scan-settings">
      <label className="ai-field">
        <span>{t('扫描目录')}</span>
        <select
          value={source?.id ?? ''}
          disabled={!folders || busy || scanning}
          onChange={(event) =>
            selectSource(folders?.find(({ id }) => id === event.target.value) ?? null)
          }
        >
          <option value="">
            {onImportDownloads ? `${t('下载文件夹')} · ${t('推荐')}` : t('选择已授权目录')}
          </option>
          {folders?.map((folder) => (
            <option value={folder.id} key={folder.id}>
              {folder.preset === 'downloads'
                ? t('下载文件夹')
                : folder.preset === 'documents'
                  ? t('文档文件夹')
                  : folder.pending > 0
                    ? t('{name} · {count} 个新文件', { name: folder.name, count: folder.pending })
                    : folder.name}
            </option>
          ))}
        </select>
      </label>
      {source?.location && <p dir="auto">{source.location}</p>}
      <div className="saved-passage-actions">
        <button
          type="button"
          className="ghost-button"
          data-autofocus
          disabled={busy || scanning}
          onClick={() => void chooseFolder(null)}
        >
          {onImportDownloads && !source ? t('选择下载目录') : t('添加扫描目录')}
        </button>
        {onImportDownloads && !source && (
          <button
            type="button"
            className="ghost-button"
            disabled={busy || scanning}
            onClick={onImportDownloads}
          >
            {t('从下载选书')}
          </button>
        )}
        {source && !source.preset && !source.available && (
          <button
            type="button"
            className="ghost-button"
            disabled={busy || scanning}
            onClick={() => void chooseFolder(source.id)}
          >
            {t('重新授权')}
          </button>
        )}
        {source && !source.preset && (
          <button
            type="button"
            className="ghost-button"
            disabled={busy || scanning}
            onClick={() => void removeFolder()}
          >
            {t('移除扫描目录')}
          </button>
        )}
      </div>
      {onImportDownloads && !source && <p>{t('可选择 Download 下的子文件夹扫描。')}</p>}
      {source?.available && (
        <fieldset disabled={busy || scanning} className="reader-scan-options">
          <legend>{t('扫描文件类型')}</legend>
          <div className="reader-scan-formats">
            {FORMAT_CHOICES.map(([label, extensions]) => (
              <label key={label} dir="ltr">
                <input
                  type="checkbox"
                  checked={extensions.every((extension) => formats.includes(extension))}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setFormats((current) =>
                      checked
                        ? [...new Set([...current, ...extensions])]
                        : current.filter(
                            (extension) => !extensions.some((item) => item === extension),
                          ),
                    )
                    discardPreview()
                    setResult(null)
                  }}
                />
                {label}
              </label>
            ))}
          </div>
          <details className="reader-scan-exclusions">
            <summary>{t('扫描排除项')}</summary>
            <textarea
              aria-label={t('扫描排除项')}
              dir="auto"
              rows={3}
              value={excluded}
              placeholder={t('填写目录中的相对路径，每行一项')}
              onChange={(event) => {
                setExcluded(event.target.value)
                discardPreview()
                setResult(null)
              }}
            />
          </details>
        </fieldset>
      )}
    </div>
  )

  return (
    <DialogShell
      open
      onClose={onClose}
      title={t('扫描指定文件夹')}
      width={selection ? 900 : 760}
      panelClassName={selection ? 'reader-scan-dialog has-results' : 'reader-scan-dialog'}
    >
      <div className="dialog-body reader-scan-content">
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
        {selection ? (
          <details className="reader-scan-settings-details">
            <summary>{t('扫描设置')}</summary>
            {scanActionsInSettings && <div className="saved-passage-actions">{scanActions}</div>}
            {scanSettings}
          </details>
        ) : (
          scanSettings
        )}
        {scanning && <p role="status">{t('正在扫描目录…')}</p>}
        {result && (
          <>
            <p role="status">
              {t('已检查 {count} 项，跳过 {ignored} 项。', {
                count: result.visited,
                ignored: result.ignored.toLocaleString(formattingLocale),
              })}
            </p>
            {result.limited && <p>{t('已达到扫描范围上限。可授权更小的文件夹。')}</p>}
            {selection ? (
              <>
                <div className="reader-scan-selection">
                  <label>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={(input) => {
                        if (input) input.indeterminate = selectedIndexes.size > 0 && !allSelected
                      }}
                      onChange={(event) => {
                        setSelectedIndexes(
                          new Set(
                            event.target.checked ? selection.files.map((_, index) => index) : [],
                          ),
                        )
                      }}
                    />
                    {t('全选本页')}
                  </label>
                  <span role="status">{t('已选 {count} 项', { count: selectedIndexes.size })}</span>
                </div>
                <ReaderScanShelf
                  key={selection.id}
                  selection={selection}
                  showSize={showSize}
                  selectedIndexes={selectedIndexes}
                  onToggle={(index) => {
                    setSelectedIndexes((current) => {
                      const next = new Set(current)
                      if (!next.delete(index)) next.add(index)
                      return next
                    })
                  }}
                />
              </>
            ) : (
              <p>{changesOnly ? t('此目录中没有新文件。') : t('此目录中没有符合条件的文件。')}</p>
            )}
          </>
        )}
      </div>
      <div className="dialog-actions reader-scan-actions">
        <button
          type="button"
          className="dialog-button reader-scan-dismiss-action"
          onClick={onClose}
        >
          {t('关闭')}
        </button>
        {scanning && source && (
          <button
            type="button"
            className="dialog-button"
            onClick={() => void cancelReaderScan(source.id).catch(() => undefined)}
          >
            {t('取消扫描')}
          </button>
        )}
        {!scanActionsInSettings && scanActions}
        {!result &&
          !scanning &&
          source?.available &&
          formats.length > 0 &&
          formats.length === storedFormats.length &&
          formats.every((format) => storedFormats.includes(format)) &&
          excluded === source.excluded.join('\n') &&
          initialContinuation?.sourceId === source.id &&
          initialContinuation.offset > 0 && (
            <button
              type="button"
              className="dialog-button"
              disabled={busy}
              onClick={() => void scan(initialContinuation.offset, initialContinuation.changesOnly)}
            >
              {t('继续上次扫描')}
            </button>
          )}
        {result?.nextOffset !== undefined && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void scan(result.nextOffset ?? 0, changesOnly)}
          >
            {t('下一批')}
          </button>
        )}
        {result?.selection && (
          <button
            type="button"
            className="dialog-button primary"
            disabled={busy || selectedIndexes.size === 0}
            onClick={() => {
              const selection = candidate.current
              if (!selection || selectedIndexes.size === 0) return
              const continuation =
                source && result.nextOffset !== undefined
                  ? {
                      sourceId: source.id,
                      offset: changesOnly ? 0 : result.nextOffset,
                      changesOnly,
                    }
                  : null
              if (onImport(selection, [...selectedIndexes], continuation)) candidate.current = null
            }}
          >
            {t('导入选中')}
          </button>
        )}
      </div>
    </DialogShell>
  )
}
