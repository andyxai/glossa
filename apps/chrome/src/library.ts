export interface ReadingPosition {
  location: string
  fraction?: number
  chapter?: string
}

export interface Bookmark extends ReadingPosition {
  id: string
}

export interface LibraryBook {
  id: string
  name: string
  title: string
  format: 'epub' | 'pdf'
  addedAt: number
  openedAt?: number
  position?: ReadingPosition
  bookmarks: Bookmark[]
}

let database: Promise<IDBDatabase> | undefined

function openLibrary(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('glossa-library', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('books', { keyPath: 'id' })
      request.result.createObjectStore('files')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
  })
  return database.catch((error) => {
    database = undefined
    throw error
  })
}

async function read<T>(store: string, action: (objectStore: IDBObjectStore) => IDBRequest<T>) {
  const db = await openLibrary()
  return new Promise<T>((resolve, reject) => {
    const request = action(db.transaction(store).objectStore(store))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function write<T>(
  stores: string[],
  action: (transaction: IDBTransaction, result: (value: T) => void) => void,
): Promise<T> {
  const db = await openLibrary()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, 'readwrite')
    let value: T
    transaction.oncomplete = () => resolve(value)
    transaction.onabort = () => reject(transaction.error ?? new Error('Library write aborted'))
    action(transaction, (next) => {
      value = next
    })
  })
}

export async function listBooks(): Promise<LibraryBook[]> {
  const books: LibraryBook[] = await read('books', (store) => store.getAll())
  return books.sort((a, b) => (b.openedAt ?? b.addedAt) - (a.openedAt ?? a.addedAt))
}

export async function importBook(file: File): Promise<LibraryBook> {
  const format = file.name.split('.').pop()?.toLowerCase()
  const header = await file.slice(0, 1024).text()
  const pdf = format === 'pdf' && header.includes('%PDF-')
  const epub = format === 'epub' && header.startsWith('PK\x03\x04')
  if (!pdf && !epub) throw new Error('Unsupported book file')
  const book: LibraryBook = {
    id: crypto.randomUUID(),
    name: file.name,
    title: file.name.replace(/\.[^.]+$/, '') || file.name,
    format: pdf ? 'pdf' : 'epub',
    addedAt: Date.now(),
    bookmarks: [],
  }
  return write(['books', 'files'], (transaction, result) => {
    transaction.objectStore('books').add(book)
    transaction.objectStore('files').add(file, book.id)
    result(book)
  })
}

export async function getBookFile(book: LibraryBook): Promise<File> {
  const blob: Blob | undefined = await read('files', (store) => store.get(book.id))
  if (!blob) throw new Error('Book file is missing')
  return new File([blob], book.name, {
    type: book.format === 'pdf' ? 'application/pdf' : 'application/epub+zip',
  })
}

export function updateBook(
  id: string,
  update: (book: LibraryBook) => void,
): Promise<LibraryBook | undefined> {
  return write(['books'], (transaction, result) => {
    const store = transaction.objectStore('books')
    const request = store.get(id)
    request.onsuccess = () => {
      const book: LibraryBook | undefined = request.result
      if (!book) return
      update(book)
      store.put(book)
      result(book)
    }
  })
}

export function removeBook(id: string): Promise<void> {
  return write(['books', 'files'], (transaction) => {
    transaction.objectStore('books').delete(id)
    transaction.objectStore('files').delete(id)
  })
}
