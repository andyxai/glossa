import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { registry } from '@glossa/core'
import { wikiPath } from '@glossa/knowledge'
import { createBuiltinQuizProvider, skipCurrent, type QuizGenerateRequest } from '@glossa/learning'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { ChapterRecord } from '../../lib/api'
import type { Book, Chapter, ConceptCard } from '../../lib/types'
import { chapterConceptCards, chapterForWiki } from '../knowledge/chapter-wiki.ts'

const book = { id: 'book-a', title: 'The book' } as Book
const chapter = { id: 'book-a:3', bookId: book.id, idx: 3, label: 'Repeated heading' } as Chapter
const otherChapter = { ...chapter, id: 'book-a:6', idx: 6 }
const anchor = 'epubcfi(/6/8)'
const record = {
  id: 'record-a',
  bookId: book.id,
  chapterId: chapter.id,
  recordVersion: 2,
  status: 'complete',
  keyPoints: [{ id: 'key', text: 'Record point', cfi: anchor }],
  entities: ['local', 'outside', 'local', 'missing'].map((entityId) => ({
    entityId,
    role: 'core',
    weight: 1,
  })),
} as ChapterRecord

test('wiki paths use the compiler path and chapter cards follow exact same-book entity links', () => {
  const path = wikiPath('chapter', chapter.id)
  assert.notEqual(path, `chapters/${chapter.id}.md`)
  const chapters = [otherChapter, chapter]
  const records = [{ ...record, chapterId: otherChapter.id }, record]
  assert.deepEqual(chapterForWiki(path, chapters, records), { chapter, record })
  assert.deepEqual(chapterForWiki(path, chapters, []), { chapter, record: undefined })
  assert.deepEqual(chapterForWiki('chapters/Repeated-heading.md', chapters, records), {
    chapter: undefined,
    record: undefined,
  })
  const local = { entityId: 'local', bookId: book.id } as ConceptCard
  const cards = [
    local,
    { ...local, entityId: 'outside', bookId: 'book-b' },
    { ...local, entityId: 'unrelated' },
  ]
  assert.deepEqual(chapterConceptCards(book.id, record, cards), [local])
  assert.deepEqual(chapterConceptCards(book.id, undefined, cards), [])
})

test('wiki self-check keeps provenance and uses the existing chapter quiz and completion', async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../../../', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    ssr: { external: ['@glossa/core', '@glossa/learning'] },
    esbuild: { jsx: 'automatic' },
    appType: 'custom',
  })
  t.after(() => vite.close())
  let hasRecord = true
  let hasChunk = true
  let annotationCfi = anchor
  const written: { command: string; args: Record<string, unknown> }[] = []
  const requests: QuizGenerateRequest[] = []
  const invoke = async (command: string, args: Record<string, unknown>) => {
    switch (command) {
      case 'list_chapters':
        return [otherChapter, chapter]
      case 'list_chapter_records':
        return hasRecord ? [record] : []
      case 'list_chunk_anchors':
        return hasChunk ? [{ chapterId: chapter.id, cfi: anchor }] : []
      case 'chunk_context':
        assert.equal(args.cfi, anchor)
        return { chapterId: chapter.id, cfi: anchor, text: 'Verifiable chapter passage' }
      case 'list_annotations':
        return [
          {
            chapter: chapter.label,
            section: otherChapter.idx,
            cfi: 'other',
            quote: 'Another chapter',
          },
          {
            chapter: chapter.label,
            section: chapter.idx,
            cfi: annotationCfi,
            quote: 'Anchored highlight',
          },
        ]
      case 'list_entities':
      case 'list_concept_cards':
      case 'learning_quiz_list':
        return []
      case 'get_settings':
        return { global: {}, book: {} }
      case 'learning_quiz_save':
        written.push({ command, args })
        return { rejected: [], saved: 3 }
      case 'learning_quiz_start':
        written.push({ command, args })
        return 'practice-attempt'
      case 'learning_chapter_check_set':
      case 'learning_quiz_finish':
        written.push({ command, args })
        return undefined
      default:
        throw new Error(`Unexpected IPC ${command}`)
    }
  }
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke } },
  })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('Quiz test must use its mock provider'),
  )
  const registration = registry.register({
    slot: 'action.quiz',
    id: 'chapter-practice.test',
    contract: 1,
    value: createBuiltinQuizProvider({
      async generate(request) {
        requests.push(request)
        return {
          questions: [
            {
              type: 'single_choice',
              stem: 'Later question',
              options: ['A', 'B', 'C', 'D'],
              answerIndex: 0,
              explanation: 'Hidden rationale',
              sourceCfis: [anchor],
            },
            {
              type: 'summary',
              stem: 'Recall the chapter',
              rubric: ['Point to recall', 'Second point'],
              sourceCfis: [anchor],
            },
          ],
        }
      },
    }),
  })
  t.after(() => registration.dispose())

  const { startChapterPractice, completeChapterPractice } = (await vite.ssrLoadModule(
    '/src/services/learning/chapter-practice.ts',
  )) as typeof import('./chapter-practice.ts')
  const { ChapterQuizSourceUnavailable } = (await vite.ssrLoadModule(
    '/src/services/learning/quiz-material.ts',
  )) as typeof import('./quiz-material.ts')
  const { finishQuiz } = (await vite.ssrLoadModule(
    '/src/lib/learning-api.ts',
  )) as typeof import('../../lib/learning-api.ts')
  const { ChapterWikiPractice } = (await vite.ssrLoadModule(
    '/src/components/knowledge/ChapterWikiPractice.tsx',
  )) as typeof import('../../components/knowledge/ChapterWikiPractice.tsx')
  const { QuizPanel } = (await vite.ssrLoadModule(
    '/src/components/quiz/QuizPanel.tsx',
  )) as typeof import('../../components/quiz/QuizPanel.tsx')
  const target = { chapterId: chapter.id, chapterIndex: chapter.idx, label: chapter.label }
  const noop = () => undefined

  await t.test(
    'rendering shows the three ordered entries and the source/compile fallback without starting a quiz',
    () => {
      const onPractice = t.mock.fn(async () => 'started' as const)
      const markup = renderToStaticMarkup(
        createElement(ChapterWikiPractice, { concepts: 'Chapter card', onPractice }),
      )
      assert.match(
        markup,
        /Recall in one sentence.*See chapter concepts.*Test yourself on this chapter/,
      )
      assert.doesNotMatch(markup, /Chapter card/)
      const fallback = renderToStaticMarkup(
        createElement(ChapterWikiPractice, {
          concepts: null,
          onOpenSource: noop,
          onOpenCompile: noop,
        }),
      )
      assert.match(fallback, /disabled="">Test yourself on this chapter/)
      assert.match(
        fallback,
        /has no practice material.*Back to the chapter text.*Open knowledge build settings/,
      )
      assert.equal(onPractice.mock.callCount(), 0)
      assert.deepEqual(written, [])
      assert.deepEqual(requests, [])
    },
  )

  await t.test(
    'record and original passage feed the quiz, which starts with the summary gate',
    async () => {
      const practice = await startChapterPractice(book, target)
      assert.equal(practice.chapterCheckId, chapter.id)
      assert.equal(requests[0].chapterId, chapter.id)
      assert.deepEqual(requests[0].excerpts, [{ cfi: anchor, text: 'Verifiable chapter passage' }])
      assert.deepEqual(requests[0].keyPoints, record.keyPoints)
      const stored = written[0].args.questions as Array<{ recordId: string; keyPointId: string }>
      assert.deepEqual(
        stored.map((item) => [item.recordId, item.keyPointId]),
        [
          ['record-a', 'key'],
          ['record-a', 'key'],
        ],
      )
      const render = (session: typeof practice.session) =>
        renderToStaticMarkup(
          createElement(QuizPanel, { session, onClose: noop, onGoToSource: noop }),
        )
      const initial = render(practice.session)
      assert.match(initial, /Recall the chapter/)
      assert.match(initial, /disabled="">2<\/button>/)
      assert.doesNotMatch(initial, /Later question|Hidden rationale/)
      const afterSkip = render(skipCurrent(practice.session, Date.now()))
      assert.match(afterSkip, /Later question/)
      assert.doesNotMatch(afterSkip, /Hidden rationale/)
      await finishQuiz(practice.attemptId)
      await completeChapterPractice(book.id, practice.chapterCheckId, practice.attemptId)
      assert.deepEqual(
        written.map((item) => item.command),
        [
          'learning_quiz_save',
          'learning_quiz_start',
          'learning_chapter_check_set',
          'learning_quiz_finish',
          'learning_chapter_check_set',
        ],
      )
      for (const [index, status] of [
        [2, 'shown'],
        [4, 'completed'],
      ] as const) {
        assert.deepEqual(written[index].args.input, {
          bookId: book.id,
          chapterId: chapter.id,
          attemptId: practice.attemptId,
          status,
        })
      }
    },
  )

  await t.test(
    'without a record, a local chapter passage or anchored annotation can still start a quiz',
    async () => {
      hasRecord = false
      await startChapterPractice(book, target)
      assert.deepEqual(requests.at(-1)?.excerpts, [
        { cfi: anchor, text: 'Verifiable chapter passage' },
      ])
      assert.equal(requests.at(-1)?.keyPoints, undefined)
      hasChunk = false
      await startChapterPractice(book, target)
      assert.deepEqual(requests.at(-1)?.excerpts, [{ cfi: anchor, text: 'Anchored highlight' }])
    },
  )

  await t.test(
    'missing or wrong-chapter evidence stops before generation and learning writes',
    async () => {
      annotationCfi = '  '
      const before = { writes: written.length, requests: requests.length }
      await assert.rejects(startChapterPractice(book, target), ChapterQuizSourceUnavailable)
      await assert.rejects(
        startChapterPractice(book, { ...target, chapterId: 'deleted' }),
        ChapterQuizSourceUnavailable,
      )
      assert.deepEqual({ writes: written.length, requests: requests.length }, before)
    },
  )
})
