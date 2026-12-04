import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildProjectTree,
  countTreeBooks,
  groupBooksByProject,
  isSingleBookProject,
  projectLastOpened,
  projectProgress,
} from './reading-projects.ts'
import type { Book, ReadingProject, ReadingProjectNode } from './types.ts'

const book = (id: string, projectId: string | null, extra: Partial<Book> = {}): Book => ({
  id,
  title: id,
  author: null,
  language: null,
  format: 'pdf',
  hasCover: false,
  createdAt: 1,
  lastOpenedAt: null,
  fraction: 0,
  cfi: null,
  projectId,
  ...extra,
})

const project = (id: string, extra: Partial<ReadingProject> = {}): ReadingProject => ({
  id,
  title: id,
  createdAt: 1,
  kind: 'folder',
  sourcePath: null,
  bookCount: 1,
  ...extra,
})

const node = (
  id: string,
  kind: 'folder' | 'book',
  parentId: string | null,
  position: number,
  extra: Partial<ReadingProjectNode> = {},
): ReadingProjectNode => ({
  id,
  projectId: 'p1',
  parentId,
  kind,
  name: id,
  relativePath: id,
  bookId: kind === 'book' ? id.replace('node-', '') : null,
  position,
  ...extra,
})

test('books group under their project and empty projects disappear', () => {
  const entries = groupBooksByProject(
    [project('p1'), project('p2'), project('p3')],
    [book('b1', 'p1'), book('b2', 'p1'), book('b3', 'p2')],
  )
  assert.deepEqual(
    entries.map((entry) => [entry.project.id, entry.books.map((item) => item.id)]),
    [
      ['p1', ['b1', 'b2']],
      ['p2', ['b3']],
    ],
  )
  assert.equal(isSingleBookProject(entries[1]), true)
  assert.equal(isSingleBookProject(entries[0]), false)
})

test('books without a project become their own single-book project', () => {
  const entries = groupBooksByProject([], [book('b9', null)])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].project.id, 'project-b9')
  assert.equal(entries[0].project.kind, 'single')
  assert.deepEqual(
    entries[0].books.map((item) => item.id),
    ['b9'],
  )
})

test('tree keeps folder nesting and sibling order', () => {
  const tree = buildProjectTree([
    node('node-b2', 'book', 'dir-evidence', 2),
    node('dir-root', 'folder', null, 1),
    node('node-b1', 'book', null, 0),
    node('dir-evidence', 'folder', 'dir-root', 0),
    node('node-b3', 'book', 'dir-evidence', 1),
  ])

  assert.deepEqual(
    tree.map((item) => item.id),
    ['node-b1', 'dir-root'],
  )
  const root = tree[1]
  assert.equal(root.kind, 'folder')
  if (root.kind !== 'folder') return
  assert.deepEqual(
    root.children.map((item) => item.id),
    ['dir-evidence'],
  )
  const evidence = root.children[0]
  assert.equal(evidence.kind, 'folder')
  if (evidence.kind !== 'folder') return
  assert.deepEqual(
    evidence.children.map((item) => item.id),
    ['node-b3', 'node-b2'],
  )
  assert.equal(countTreeBooks(tree), 3)
})

test('orphan nodes fall back to the root level', () => {
  const tree = buildProjectTree([node('node-b1', 'book', 'missing-folder', 0)])
  assert.deepEqual(
    tree.map((item) => item.id),
    ['node-b1'],
  )
})

test('progress and recency aggregate across the project books', () => {
  const entry = {
    project: project('p1', { createdAt: 100 }),
    books: [
      book('b1', 'p1', { fraction: 1, lastOpenedAt: 500 }),
      book('b2', 'p1', { fraction: 0, lastOpenedAt: 900 }),
      book('b3', 'p1', { fraction: 0.5, lastOpenedAt: null }),
    ],
  }
  assert.equal(projectProgress(entry.books), 0.5)
  assert.equal(projectLastOpened(entry), 900)
  assert.equal(projectProgress([]), 0)
  assert.equal(projectLastOpened({ project: project('p2', { createdAt: 42 }), books: [] }), 42)
})
