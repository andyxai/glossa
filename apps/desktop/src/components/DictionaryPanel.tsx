import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import {
  clearLookupHistory,
  deleteDictionary,
  importDictionary,
  isAndroidShell,
  isDesktopShell,
  listDictionaries,
  listLookupHistory,
  setDictionaryPriority,
} from '../lib/api'
import type { LookupDictionary, LookupHistoryEntry } from '../lib/types'
import { translate, useI18n } from '../lib/i18n'
import { useFocusTrap } from '../lib/use-focus-trap'
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, PlusIcon, TrashIcon } from './icons'
import { ConfirmDialog } from './ConfirmDialog'
import { DictionaryDownloads } from './DictionaryDownloads'
import { PanelHeader } from './ui'
import './lookup.css'

interface Props {
  onClose(): void
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message.trim() : translate('操作失败')

export const DictionaryPanel = ({ onClose }: Props) => {
  const { t, formattingLocale } = useI18n()
  const canImport = isDesktopShell()
  const android = isAndroidShell()
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  useFocusTrap(panelRef, { initialFocus: closeRef })
  const [dictionaries, setDictionaries] = useState<LookupDictionary[]>([])
  const [history, setHistory] = useState<LookupHistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [pendingDelete, setPendingDelete] = useState<LookupDictionary | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const [nextDicts, nextHistory] = await Promise.all([
        listDictionaries(),
        listLookupHistory(20),
      ])
      setDictionaries(nextDicts)
      setHistory(nextHistory)
      setError(null)
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    if (!canImport) return
    let dispose: (() => void) | null = null
    void listen<number>('dict-import-progress', (event) => {
      setProgress(event.payload)
    }).then((unlisten) => {
      dispose = unlisten
    })
    return () => dispose?.()
  }, [canImport])

  const runImport = async () => {
    if (busy || !canImport) return
    setBusy(true)
    setError(null)
    setProgress(0)
    try {
      const imported = await importDictionary()
      if (imported) await reload()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  const move = async (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= dictionaries.length || busy) return
    const next = [...dictionaries]
    ;[next[index], next[target]] = [next[target], next[index]]
    setDictionaries(next)
    setBusy(true)
    try {
      await setDictionaryPriority(next.map((item) => item.id))
    } catch (cause) {
      setError(messageOf(cause))
      await reload()
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!pendingDelete || busy) return
    setBusy(true)
    setError(null)
    try {
      await deleteDictionary(pendingDelete.id)
      setPendingDelete(null)
      await reload()
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  const clearHistory = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await clearLookupHistory()
      setHistory([])
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dictionary-panel">
      <button
        type="button"
        className="dictionary-backdrop"
        aria-label={t('关闭词典管理')}
        onClick={onClose}
      />
      <section
        ref={panelRef}
        className="dictionary-card"
        role="dialog"
        aria-modal="true"
        aria-label={t('词典管理')}
      >
        <PanelHeader
          title={t('词典管理')}
          actions={
            <button
              ref={closeRef}
              type="button"
              className="ui-icon-button"
              aria-label={t('关闭词典管理')}
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          }
        />

        <div className="dictionary-body">
          <div className="dictionary-actions">
            {canImport && (
              <button
                type="button"
                className="primary-button"
                onClick={() => void runImport()}
                disabled={busy}
              >
                <PlusIcon />
                {busy ? t('导入中…') : t('导入 StarDict 词典')}
              </button>
            )}
            <button
              type="button"
              className="ghost-button"
              onClick={() => void reload()}
              disabled={loading || busy}
            >
              {t('刷新列表')}
            </button>
          </div>

          <DictionaryDownloads
            refreshKey={dictionaries.map((item) => item.id).join('/')}
            onInstalled={() => void reload()}
          />

          {progress !== null && (
            <p className="dictionary-progress" role="status">
              {t('正在导入… 已处理 {count} 条', {
                count: progress.toLocaleString(formattingLocale),
              })}
            </p>
          )}
          {error && (
            <p className="dictionary-error" role="alert">
              {error}
            </p>
          )}

          {loading ? (
            <p className="dictionary-progress">{t('正在读取词典列表…')}</p>
          ) : dictionaries.length === 0 ? (
            <div className="dictionary-empty">
              <p>{t('尚未安装离线词典。')}</p>
              <p>
                {canImport
                  ? t('导入 StarDict 的 .ifo 文件，并将配套的词典文件放在同一文件夹。')
                  : android
                    ? t(
                        '阅读时选中单词，打开「{more}」，再点「{dictionary}」选择已安装的词典应用。',
                        {
                          more: t('更多操作'),
                          dictionary: t('用其他词典打开'),
                        },
                      )
                    : t('导入词典需要在桌面应用中进行。')}
              </p>
            </div>
          ) : (
            <div className="dictionary-list">
              {dictionaries.map((dictionary, index) => (
                <div className="dictionary-row" key={dictionary.id}>
                  <div className="dictionary-info">
                    <span className="dictionary-name">
                      {dictionary.name}
                      {dictionary.builtin && <span className="dictionary-badge">{t('内置')}</span>}
                    </span>
                    <span className="dictionary-meta">
                      {dictionary.lang} ·
                      {t('{count} 条', {
                        count: dictionary.entryCount.toLocaleString(formattingLocale),
                      })}{' '}
                      · {dictionary.source}
                    </span>
                  </div>
                  <div className="dictionary-row-actions">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('提高 {name} 的优先级', { name: dictionary.name })}
                      title={t('提高优先级')}
                      disabled={index === 0 || busy}
                      onClick={() => void move(index, -1)}
                    >
                      <ArrowLeftIcon width={16} height={16} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('降低 {name} 的优先级', { name: dictionary.name })}
                      title={t('降低优先级')}
                      disabled={index === dictionaries.length - 1 || busy}
                      onClick={() => void move(index, 1)}
                    >
                      <ArrowRightIcon width={16} height={16} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('删除词典 {name}', { name: dictionary.name })}
                      title={t(dictionary.builtin ? '内置词典不可删除' : '删除词典')}
                      disabled={dictionary.builtin || busy}
                      onClick={() => setPendingDelete(dictionary)}
                    >
                      <TrashIcon width={16} height={16} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <section>
            <div className="dictionary-history-head">
              <h3>{t('查词历史')}</h3>
              <button
                type="button"
                className="ghost-button"
                onClick={() => void clearHistory()}
                disabled={history.length === 0 || busy}
              >
                {t('清空历史')}
              </button>
            </div>
            {history.length === 0 ? (
              <p className="dictionary-progress">{t('还没有查词记录。')}</p>
            ) : (
              <ul className="dictionary-history-list">
                {history.map((entry) => (
                  <li key={entry.id}>{entry.term}</li>
                ))}
              </ul>
            )}
          </section>

          <p className="dictionary-foot">
            {t(
              '词典数据来自 Princeton WordNet 3.0（WordNet License）和 CC-CEDICT（CC BY-SA 4.0）。',
            )}
          </p>
        </div>
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t('删除词典')}
        description={
          pendingDelete
            ? t('确定删除「{name}」？词典文件会从本机移除。', {
                name: pendingDelete.name,
              })
            : ''
        }
        confirmLabel={t('删除')}
        tone="danger"
        busy={busy}
        error={error}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void remove()}
      />
    </div>
  )
}
