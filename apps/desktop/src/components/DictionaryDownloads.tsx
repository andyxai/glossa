import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import {
  availableDictionaryPackages,
  cancelDictionaryPackage,
  installDictionaryPackage,
  listDictionaries,
  type DictionaryPackage,
} from '../lib/api'
import { useI18n } from '../lib/i18n'

interface Props {
  lang?: string
  refreshKey?: string
  onInstalled(): void
}

export function lookupDictionaryLanguage(term: string): string {
  if (/\p{Script=Han}/u.test(term) && !/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(term)) {
    return 'zh'
  }
  return /^[a-z\s'’.-]+$/iu.test(term) ? 'en' : ''
}

export function DictionaryDownloads({ lang, refreshKey, onInstalled }: Props) {
  const { t, formattingLocale } = useI18n()
  const [packages, setPackages] = useState<DictionaryPackage[]>([])
  const [job, setJob] = useState<string | null>(null)
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let current = true
    void Promise.all([availableDictionaryPackages(), lang ? listDictionaries() : []]).then(
      ([items, dictionaries]) => {
        if (current)
          setPackages(
            lang && dictionaries.some((dictionary) => dictionary.lang === lang) ? [] : items,
          )
      },
      () => {
        if (current) setPackages([])
      },
    )
    return () => {
      current = false
    }
  }, [lang, refreshKey])

  const install = async (item: DictionaryPackage) => {
    if (job) return
    setJob(item.id)
    setPercent(0)
    setError(null)
    let unlisten: (() => void) | undefined
    try {
      unlisten = await listen<[string, number]>('dictionary-package-progress', ({ payload }) => {
        if (payload[0] === item.id) setPercent(payload[1])
      })
      await installDictionaryPackage(item.id)
      if (mounted.current) {
        setPackages((items) => items.filter((entry) => entry.id !== item.id))
        onInstalled()
      }
    } catch (cause) {
      if (mounted.current && cause !== 'dictionary-package-canceled') {
        setError(typeof cause === 'string' ? cause : 'dictionary-package-storage')
      }
    } finally {
      unlisten?.()
      if (mounted.current) setJob(null)
    }
  }

  const choices = packages.filter((item) => lang === undefined || item.lang === lang)
  if (choices.length === 0) return null
  return (
    <div className="dictionary-downloads">
      {choices.map((item) => (
        <div className="dictionary-download" key={item.id}>
          <div className="dictionary-info">
            <strong>{item.name}</strong>
            <span className="dictionary-meta">v{item.version}</span>
          </div>
          {job === item.id ? (
            <>
              <span role="status">
                {t('下载中')}{' '}
                {new Intl.NumberFormat(formattingLocale, { style: 'percent' }).format(
                  percent / 100,
                )}
              </span>
              <button
                type="button"
                className="ghost-button"
                onClick={() => void cancelDictionaryPackage(item.id).catch(() => {})}
              >
                {t('取消')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="ghost-button"
              disabled={job !== null}
              onClick={() => void install(item)}
            >
              {t('下载并启用（{size}）', {
                size: `${new Intl.NumberFormat(formattingLocale, { maximumFractionDigits: 1 }).format(item.bytes / 1024 ** 2)} MiB`,
              })}
            </button>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" className="dictionary-error">
          {t(
            error === 'dictionary-package-network'
              ? '连接失败，请检查网络或服务状态'
              : error === 'dictionary-package-invalid'
                ? '词典包校验失败'
                : '操作失败',
          )}
        </p>
      )}
    </div>
  )
}
