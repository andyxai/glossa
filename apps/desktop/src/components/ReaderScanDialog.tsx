import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../lib/i18n'
import {
  cancelReaderScan,
  forgetReaderFolder,
  listReaderFolders,
  pickReaderFolder,
  releaseReaderBooks,
  scanReaderFolder,
  type ReaderBookSelection,
  type ReaderScanFolder,
  type ReaderScanResult,
} from '../lib/reader-platform'
import { DialogShell } from './ui'

interface Props {
  onClose(): void
  onImport(selection: ReaderBookSelection, continuation: ScanContinuation | null): boolean
  initialContinuation: ScanContinuation | null
}

export interface ScanContinuation {
  sourceId: string
  offset: number
  changesOnly?: boolean
}

export function ReaderScanDialog({ onClose, onImport, initialContinuation }: Props) {
  const { t, formattingLocale } = useI18n()
  const open = useRef(true)
  const candidate = useRef<ReaderBookSelection | null>(null)
  const currentScan = useRef<string | null>(null)
  const [folders, setFolders] = useState<ReaderScanFolder[] | null>(null)
  const [source, setSource] = useState<ReaderScanFolder | null>(null)
  const [includeTxt, setIncludeTxt] = useState(true)
  const [excluded, setExcluded] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Extract<ReaderScanResult, { status: 'ok' }> | null>(null)
  const [changesOnly, setChangesOnly] = useState(false)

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
        const initial = items.find((item) => item.id === initialContinuation?.sourceId)
        if (initial) {
          setSource(initial)
          setIncludeTxt(initial.includeTxt)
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
    setIncludeTxt(folder?.includeTxt ?? true)
    setExcluded(folder?.excluded.join('\n') ?? '')
    setResult(null)
    setError(null)
  }

  const chooseFolder = async (replace: string | null) => {
    setError(null)
    setBusy(true)
    try {
      const folder = await pickReaderFolder(replace)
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
    if (!source || busy || scanning) return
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
    setResult(null)
    setError(null)
    setScanning(true)
    currentScan.current = source.id
    try {
      const response = await scanReaderFolder(source.id, offset, includeTxt, rules, onlyChanges)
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

  return (
    <DialogShell open onClose={onClose} title={t('扫描指定文件夹')} width={560}>
      <div className="dialog-body">
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
        <label className="ai-field">
          <span>{t('扫描目录')}</span>
          <select
            value={source?.id ?? ''}
            disabled={!folders || busy || scanning}
            onChange={(event) =>
              selectSource(folders?.find(({ id }) => id === event.target.value) ?? null)
            }
          >
            <option value="">{t('选择已授权目录')}</option>
            {folders?.map((folder) => (
              <option value={folder.id} key={folder.id}>
                {folder.pending > 0
                  ? t('{name} · {count} 个新文件', { name: folder.name, count: folder.pending })
                  : folder.name}
              </option>
            ))}
          </select>
        </label>
        <div className="saved-passage-actions">
          <button
            type="button"
            className="ghost-button"
            data-autofocus
            disabled={busy || scanning}
            onClick={() => void chooseFolder(null)}
          >
            {t('添加扫描目录')}
          </button>
          {source && !source.available && (
            <button
              type="button"
              className="ghost-button"
              disabled={busy || scanning}
              onClick={() => void chooseFolder(source.id)}
            >
              {t('重新授权')}
            </button>
          )}
          {source && (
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
        {source?.available && (
          <fieldset disabled={busy || scanning} className="reader-scan-options">
            <label>
              <input
                type="checkbox"
                checked={includeTxt}
                onChange={(event) => {
                  setIncludeTxt(event.target.checked)
                  discardPreview()
                  setResult(null)
                }}
              />
              {t('扫描 TXT 文件')}
            </label>
            <label className="ai-field">
              <span>{t('扫描排除项')}</span>
              <textarea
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
            </label>
          </fieldset>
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
            {result.selection ? (
              <ul className="reader-import-files">
                {result.selection.files.map((file, index) => (
                  <li key={index} dir="auto">
                    {file.relativePath ?? file.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p>{changesOnly ? t('此目录中没有新文件。') : t('此目录中没有符合条件的文件。')}</p>
            )}
          </>
        )}
      </div>
      {/* 扫描动作按钮较多，保持迁移前 .reader-scan-dialog .dialog-actions 的换行行为。 */}
      <div className="dialog-actions" style={{ flexWrap: 'wrap' }}>
        <button type="button" className="dialog-button" onClick={onClose}>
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
        {!scanning && source?.available && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void scan(0)}
          >
            {t('开始扫描')}
          </button>
        )}
        {!scanning && source?.available && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => void scan(0, true)}
          >
            {t('检查新文件')}
          </button>
        )}
        {!result &&
          !scanning &&
          source?.available &&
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
            disabled={busy}
            onClick={() => {
              const selection = candidate.current
              if (!selection) return
              const continuation =
                source && result.nextOffset !== undefined
                  ? {
                      sourceId: source.id,
                      offset: changesOnly ? 0 : result.nextOffset,
                      changesOnly,
                    }
                  : null
              if (onImport(selection, continuation)) candidate.current = null
            }}
          >
            {t('导入这一批')}
          </button>
        )}
      </div>
    </DialogShell>
  )
}
