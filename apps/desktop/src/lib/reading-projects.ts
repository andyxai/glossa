/** 阅读项目的前端派生逻辑：项目-书籍归组、目录树重建、聚合进度。 */
import type { Book, ReadingProject, ReadingProjectNode } from './types'

export interface ProjectEntry {
  project: ReadingProject
  books: Book[]
}

export interface ProjectTreeFolder {
  kind: 'folder'
  id: string
  name: string
  relativePath: string
  children: ProjectTreeNode[]
}

export interface ProjectTreeBook {
  kind: 'book'
  id: string
  name: string
  relativePath: string
  bookId: string | null
}

export type ProjectTreeNode = ProjectTreeFolder | ProjectTreeBook

const byPosition = (a: ReadingProjectNode, b: ReadingProjectNode): number =>
  a.position - b.position || a.name.localeCompare(b.name)

/** 没有项目归属的书（旧数据或浏览器预览）也按单书项目展示，避免从书库消失。 */
const projectForOrphanBook = (book: Book): ReadingProject => ({
  id: `project-${book.id}`,
  title: book.title,
  createdAt: book.createdAt,
  kind: 'single',
  sourcePath: null,
  bookCount: 1,
})

export const groupBooksByProject = (projects: ReadingProject[], books: Book[]): ProjectEntry[] => {
  const buckets = new Map<string, Book[]>()
  for (const book of books) {
    if (!book.projectId) continue
    const list = buckets.get(book.projectId)
    if (list) list.push(book)
    else buckets.set(book.projectId, [book])
  }
  const entries = projects.map((project) => ({
    project,
    books: buckets.get(project.id) ?? [],
  }))
  const known = new Set(projects.map((project) => project.id))
  for (const book of books) {
    if (book.projectId && known.has(book.projectId)) continue
    const project = projectForOrphanBook(book)
    if (known.has(project.id)) continue
    known.add(project.id)
    entries.push({ project, books: [book] })
  }
  return entries.filter((entry) => entry.books.length > 0)
}

/** 单书项目在书库里直接显示为书；只有多书项目才需要进项目页。 */
export const isSingleBookProject = (entry: ProjectEntry): boolean => entry.books.length === 1

export const projectProgress = (books: Book[]): number => {
  if (books.length === 0) return 0
  return books.reduce((sum, book) => sum + book.fraction, 0) / books.length
}

export const projectLastOpened = (entry: ProjectEntry): number =>
  entry.books.reduce((latest, book) => Math.max(latest, book.lastOpenedAt ?? 0), 0) ||
  entry.project.createdAt

export const buildProjectTree = (nodes: ReadingProjectNode[]): ProjectTreeNode[] => {
  const folders = new Map<string, ProjectTreeFolder>()
  const ordered = [...nodes].sort(byPosition)
  const roots: ProjectTreeNode[] = []

  for (const node of ordered) {
    if (node.kind !== 'folder') continue
    folders.set(node.id, {
      kind: 'folder',
      id: node.id,
      name: node.name,
      relativePath: node.relativePath,
      children: [],
    })
  }

  for (const node of ordered) {
    const entry: ProjectTreeNode =
      node.kind === 'folder'
        ? folders.get(node.id)!
        : {
            kind: 'book',
            id: node.id,
            name: node.name,
            relativePath: node.relativePath,
            bookId: node.bookId,
          }
    const parent = node.parentId ? folders.get(node.parentId) : undefined
    if (parent) parent.children.push(entry)
    else roots.push(entry)
  }

  return roots
}

export const countTreeBooks = (nodes: ProjectTreeNode[]): number =>
  nodes.reduce(
    (count, node) => count + (node.kind === 'book' ? 1 : countTreeBooks(node.children)),
    0,
  )
