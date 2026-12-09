import assert from 'node:assert/strict'
import test from 'node:test'
import { countImageSequenceIssues, imageFilenameTime, sortImagePaths } from './image-book-order.ts'
import type { ImageFileEntry } from './api'

test('flags gaps and duplicate numbers within each filename series', () => {
  assert.deepEqual(
    countImageSequenceIssues([
      '/first/Page-003.heic',
      '/first/Page-001.jpg',
      '/second/page-001.png',
      '/second/plate-042.png',
      '/cover.jpg',
      '/photo/IMG_20261207_201123.jpg',
    ]),
    { missing: 1, repeated: 1 },
  )
})

test('recognizes camera and screenshot timestamps and rejects invalid calendar dates', () => {
  const expected = new Date(2026, 11, 4, 18, 23, 47).valueOf()
  for (const name of [
    'Screenshot 2026-12-04 at 6.23.47 PM.png',
    'Screenshot 2026-12-04 182347.png',
    '截屏2026-12-04 18.23.47.png',
    'IMG_20261204_182347.jpg',
    '2026-12-04_18-23-47.png',
  ]) {
    assert.equal(imageFilenameTime(name), expected, name)
  }
  assert.equal(imageFilenameTime('PXL_20261204_182347125.jpg'), expected + 125)
  assert.equal(imageFilenameTime('Screenshot 2026-02-30 182347.png'), undefined)
  assert.equal(imageFilenameTime('IMG_12345678.jpg'), undefined)
})

test('orders capture time by EXIF, file name and modification time with stable ties', () => {
  const named = 'Screenshot 2026-12-04 182347.png'
  const exif = 'IMG_20261204_182347.jpg'
  const copied = 'IMG_10.jpg'
  const a = '/a/IMG_9.jpg'
  const b = '/b/IMG_9.jpg'
  const missing = 'unknown.png'
  const paths = [missing, b, copied, a, named, exif]
  const start = new Date(2026, 11, 4, 18, 23, 47).valueOf()
  const metadata = new Map<string, ImageFileEntry>([
    [
      exif,
      { path: exif, capturedAt: new Date(start - 2000).toISOString(), modified: start + 5000 },
    ],
    [named, { path: named, modified: start + 5000 }],
    [copied, { path: copied, modified: start + 1000 }],
    [a, { path: a, modified: start + 1000 }],
    [b, { path: b, modified: start + 1000 }],
  ])
  assert.deepEqual(sortImagePaths(paths, 'captured', metadata), [
    exif,
    named,
    a,
    b,
    copied,
    missing,
  ])
  assert.deepEqual(sortImagePaths(paths, 'name'), [a, b, copied, exif, named, missing])
  assert.deepEqual(sortImagePaths(paths, 'manual', metadata), paths)
})
