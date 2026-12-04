import { useEffect, useState, type ChangeEvent } from 'react'
import {
  applyLocale,
  browserLocale,
  readLocaleSetting,
  saveLocaleSetting,
  t,
  UI_CATALOG_LOCALES,
  uiLocaleLabel,
  type ChromeMessage,
} from './i18n.ts'
import { importBook, listBooks, removeBook, type LibraryBook } from './library.ts'
import { Reader } from './Reader.tsx'
import { formatUiPercent } from '../../desktop/src/lib/language.ts'

const bookInUrl = () => window.location.hash.slice(1)
const showLibrary = () => {
  window.location.hash = ''
}

export function App() {
  const [locale, setLocale] = useState(readLocaleSetting)
  const [books, setBooks] = useState<LibraryBook[]>([])
  const [bookId, setBookId] = useState(bookInUrl)
  const [loading, setLoading] = useState(true)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<ChromeMessage>()
  const [importErrors, setImportErrors] = useState<string[]>([])
  const activeBook = books.find((book) => book.id === bookId)

  useEffect(() => {
    let active = true
    listBooks()
      .then((items) => {
        if (active) setBooks(items)
      })
      .catch(() => {
        if (active) setError('操作失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const syncRoute = () => {
      setBookId(bookInUrl())
      setError(undefined)
      void listBooks().then(setBooks, () => setError('操作失败'))
    }
    const syncLocale = () => {
      const setting = readLocaleSetting()
      applyLocale(setting)
      setLocale(setting)
    }
    window.addEventListener('hashchange', syncRoute)
    window.addEventListener('storage', syncLocale)
    return () => {
      window.removeEventListener('hashchange', syncRoute)
      window.removeEventListener('storage', syncLocale)
    }
  }, [])

  async function onImport(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.currentTarget.files ?? [])]
    event.currentTarget.value = ''
    if (!files.length) return
    setImporting(true)
    setImportErrors([])
    const failures: string[] = []
    for (const file of files) {
      try {
        await importBook(file)
      } catch {
        failures.push(file.name)
      }
    }
    try {
      setBooks(await listBooks())
    } catch {
      setError('操作失败')
    } finally {
      setImportErrors(failures)
      setImporting(false)
    }
  }

  async function onRemove(book: LibraryBook) {
    if (!window.confirm(t('删除书籍？') + '\n' + book.title)) return
    try {
      await removeBook(book.id)
      setBooks(await listBooks())
    } catch {
      setError('操作失败')
    }
  }

  return (
    <div className="app-shell">
      <header className="app-bar">
        <a
          className="brand"
          href="#"
          aria-label={`Glossa · ${t('书库')}`}
          onClick={(event) => {
            event.preventDefault()
            showLibrary()
          }}
        >
          <img src="./icons/glossa-32.png" width="28" height="28" alt="" />
          Glossa
        </a>
        <select
          aria-label={t('应用界面语言')}
          value={locale}
          onChange={(event) => {
            const setting = event.currentTarget.value as typeof locale
            saveLocaleSetting(setting)
            setLocale(setting)
          }}
        >
          <option value="system">
            {t('跟随系统（{name}）', { name: uiLocaleLabel(browserLocale()) })}
          </option>
          {UI_CATALOG_LOCALES.map((option) => (
            <option key={option} value={option}>
              {uiLocaleLabel(option)}
            </option>
          ))}
        </select>
      </header>

      {loading ? (
        <main className="shelf">
          <p role="status">{t('加载中…')}</p>
        </main>
      ) : activeBook ? (
        <Reader key={activeBook.id} book={activeBook} onClose={showLibrary} />
      ) : (
        <main className="shelf">
          <div className="shelf-heading">
            <h1>{t('书库')}</h1>
            <label className="control primary import-control">
              <input
                type="file"
                accept=".epub,.pdf,application/epub+zip,application/pdf"
                multiple
                disabled={importing}
                onChange={(event) => void onImport(event)}
              />
              {importing ? t('加载中…') : t('导入书籍')}
            </label>
          </div>
          {(error || bookId) && <p role="alert">{t(error ?? '这本书打开失败了')}</p>}
          {importErrors.length > 0 && (
            <div role="alert">
              <p>{t('操作失败')}</p>
              <ul>
                {importErrors.map((name, index) => (
                  <li key={index}>
                    <bdi>{name}</bdi>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {books.length ? (
            <ul className="books">
              {books.map((book) => (
                <li key={book.id} className="book">
                  <a href={`#${book.id}`} className={`book-link ${book.format}`}>
                    <div className="book-cover">
                      <span className="book-format">{book.format.toUpperCase()}</span>
                      <bdi className="book-title">{book.title}</bdi>
                    </div>
                    <span className="book-action">
                      {book.openedAt ? t('继续阅读') : t('打开')}
                      {typeof book.position?.fraction === 'number' && (
                        <span>{formatUiPercent(book.position.fraction)}</span>
                      )}
                    </span>
                  </a>
                  <button
                    type="button"
                    className="delete-book"
                    aria-label={`${t('删除')} · ${book.title}`}
                    onClick={() => void onRemove(book)}
                  >
                    {t('删除')}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty-library">
              <p>{t('书库还是空的')}</p>
              <p>EPUB / PDF</p>
            </div>
          )}
        </main>
      )}
    </div>
  )
}
