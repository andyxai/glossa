import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import type {
  Annotation,
  AnnotationPatch,
  AssistantMessage,
  AssistantSession,
  BackupSummary,
  Book,
  BookShelfFlag,
  Bookmark,
  Chapter,
  ChapterSearchHit,
  ChunkAnchor,
  ChunkContext,
  ChunkHit,
  ChunkIndexStatus,
  ChunkRecord,
  ChunkVectorInput,
  CompileEvent,
  CompileJob,
  CompileJobUpdate,
  ConceptCard,
  CrossBookConceptCard,
  EntitySummary,
  MergedEntitySummary,
  LibrarySearchHit,
  LookupDictionary,
  NewChapter,
  NewChunk,
  NewCompileJob,
  NewConceptCard,
  NewEntityRecord,
  NewRelationRecord,
  NewWikiPage,
  PendingWikiPage,
  SearchIndexHealth,
  LookupHistoryEntry,
  LookupResponse,
  KnowledgeLookupResponse,
  NewAnnotation,
  NewAssistantMessage,
  Progress,
  ReadingProject,
  ReadingFolderScan,
  ReadingProjectImportReport,
  ReadingProjectNode,
  SavedPassage,
  SavedPassageInput,
  WikiEntityFile,
  WikiIndexSections,
  WikiPage,
  WikiRelationFile,
  WikiVersion,
  WikiWriteOutcome,
} from './types'
import { translate } from './i18n/catalog.ts'

/** 运行在 Tauri 壳里（桌面或移动），不含浏览器预览。 */
export const isDesktop = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

const MOBILE_UA = /Android|iPhone|iPad|iPod/i

export const isAndroidShell = (): boolean =>
  isDesktop() && typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)

/** Tauri 移动壳。iPadOS 可能伪装成 Macintosh，用触点补判。 */
export const isMobileShell = (): boolean => {
  if (!isDesktop() || typeof navigator === 'undefined') return false
  return (
    MOBILE_UA.test(navigator.userAgent) ||
    (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  )
}

/** 桌面窗口能力（拖拽、窗口缩放、本机模型、Ollama）只在桌面壳可用。 */
export const isDesktopShell = (): boolean => isDesktop() && !isMobileShell()

export const listBooks = async (): Promise<Book[]> => {
  if (!isDesktop()) return []
  return invoke<Book[]>('list_books')
}

export const setBookShelfFlag = (
  id: string,
  flag: BookShelfFlag,
  enabled: boolean,
): Promise<void> => invoke('set_book_shelf_flag', { id, flag, enabled })

export const saveReaderPassage = (input: SavedPassageInput): Promise<void> =>
  invoke('save_reader_passage', { input })

export const listSavedPassages = (): Promise<SavedPassage[]> => invoke('list_saved_passages')

export const removeSavedPassage = (id: string): Promise<void> =>
  invoke('remove_saved_passage', { id })

export interface OriginManifest {
  version: number
  origin: string
  created_at: number
  detail: unknown
}

export const listBookOrigins = async (): Promise<Record<string, string>> => {
  if (!isDesktop()) return {}
  return invoke<Record<string, string>>('list_book_origins')
}

export const getBookOrigin = async (id: string): Promise<OriginManifest | null> => {
  if (!isDesktop()) return null
  return invoke<OriginManifest | null>('get_book_origin', { id })
}

export const pickBookPaths = async (): Promise<string[]> => {
  if (!isDesktop()) {
    throw new Error(translate('导入需要在桌面应用中进行'))
  }

  const selected = await open({
    multiple: true,
    directory: false,
    filters: [
      {
        name: translate('书籍与文档'),
        extensions: [
          'epub',
          'txt',
          'pdf',
          'mobi',
          'azw',
          'azw3',
          'fb2',
          'fbz',
          'cbz',
          'md',
          'markdown',
          'html',
          'htm',
          'docx',
          'jpg',
          'jpeg',
          'png',
          'webp',
        ],
      },
    ],
  })

  if (!selected) return []
  return Array.isArray(selected) ? selected : [selected]
}

export const importBookPath = async (path: string): Promise<Book> =>
  invoke<Book>('import_book', { path })

export type DocumentReadingMode = 'native' | 'epub'

export const importDocumentPath = async (
  path: string,
  mode: DocumentReadingMode = 'native',
): Promise<Book> => invoke<Book>('import_document', { path, mode })

export interface RenderedDocument {
  title: string | null
  author: string | null
  language: string | null
  html: string
  css: string
  degraded: string[]
}

export const renderDocument = async (id: string): Promise<RenderedDocument> =>
  invoke<RenderedDocument>('render_document', { id })

export const convertBookToEpub = async (id: string): Promise<Book> =>
  invoke<Book>('convert_book_to_epub', { id })

export interface ImageBookInfo {
  version: number
  created_at: number
  page_count: number
  sources: { name: string; sha256: string; bytes: number }[]
}

export const pickImagePaths = async (): Promise<string[]> => {
  if (!isDesktop()) {
    throw new Error(translate('导入图片书需要在桌面应用中进行'))
  }
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [
      { name: translate('图片'), extensions: ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'] },
    ],
  })
  if (!selected) return []
  return Array.isArray(selected) ? selected : [selected]
}

export const pickImageFolder = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('导入图片书需要在桌面应用中进行'))
  }
  const selected = await open({ multiple: false, directory: true })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export interface ImageFileEntry {
  path: string
  /** 修改时间（Unix 毫秒）；读取失败时为 0。 */
  modified: number
  /** EXIF 拍摄时间，无时区的值沿用本地时间。 */
  capturedAt?: string
}

export const listImageFiles = async (path: string): Promise<ImageFileEntry[]> =>
  invoke<ImageFileEntry[]>('list_image_files', { path })

export const statImageFiles = async (paths: string[]): Promise<ImageFileEntry[]> =>
  invoke<ImageFileEntry[]>('stat_image_files', { paths })

export const pickMarkdownFolder = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('导入文件夹需要在桌面应用中进行'))
  }
  const selected = await open({ multiple: false, directory: true })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

/** 文件夹里按阅读顺序排好的 Markdown；空数组表示不是书稿目录。 */
export const listMarkdownFiles = async (path: string): Promise<string[]> =>
  invoke<string[]>('list_markdown_files', { path })

export const pickProjectFolder = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('导入阅读项目需要在桌面应用中进行'))
  }
  const selected = await open({ multiple: false, directory: true })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export const listReadingProjects = async (): Promise<ReadingProject[]> =>
  invoke<ReadingProject[]>('list_projects')

export const listReadingProjectNodes = async (projectId: string): Promise<ReadingProjectNode[]> =>
  invoke<ReadingProjectNode[]>('list_project_nodes', { projectId })

/** 一个文件夹 = 一个阅读项目；目录层级原样保留，书仍是普通书籍行。 */
export const importProjectFolder = async (path: string): Promise<ReadingProjectImportReport> =>
  invoke<ReadingProjectImportReport>('import_project', { path })

/** 只读预览：扫描选中的文件夹，拿到 scanId 后再交给助手导入。 */
export const scanProjectFolder = async (path: string): Promise<ReadingFolderScan> =>
  invoke<ReadingFolderScan>('scan_project_folder', { path })

export const deleteReadingProject = async (projectId: string): Promise<void> =>
  invoke('delete_project', { projectId })

export const importImageBook = async (paths: string[], title?: string): Promise<Book> =>
  invoke<Book>('import_image_book', { paths, title: title ?? null })

export const readImageThumbnail = async (path: string, maxEdge = 320): Promise<ArrayBuffer> =>
  invoke<ArrayBuffer>('read_image_thumbnail', { path, maxEdge })

export const getImageBookInfo = async (id: string): Promise<ImageBookInfo | null> =>
  invoke<ImageBookInfo | null>('get_image_book_info', { id })

export const readFilePrefix = async (path: string, maxBytes = 64 * 1024): Promise<ArrayBuffer> =>
  invoke<ArrayBuffer>('read_file_prefix', { path, maxBytes })

export const chooseCoverFile = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('更换封面需要在桌面应用中进行'))
  }
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: translate('封面图片'), extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export const setCover = async (id: string, path: string): Promise<Book> =>
  invoke<Book>('set_cover', { id, path })

export const getBookFile = async (id: string, recordOpen = true): Promise<ArrayBuffer> =>
  invoke<ArrayBuffer>('get_book_file', { id, recordOpen })

export const getCover = async (id: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('get_cover', { id })
}

export const getProgress = async (id: string): Promise<Progress | null> => {
  if (!isDesktop()) return null
  return invoke<Progress | null>('get_progress', { id })
}

export const saveProgress = async (
  id: string,
  cfi: string | undefined,
  fraction: number,
  stablePage?: number,
): Promise<void> => {
  if (!isDesktop()) return
  await invoke('save_progress', {
    id,
    cfi: cfi ?? null,
    fraction,
    stablePage: stablePage ?? null,
  })
}

export const updateBook = async (
  id: string,
  title: string,
  author: string | null,
  language: string | null,
): Promise<Book> => invoke<Book>('update_book', { id, title, author, language })

export const deleteBook = async (id: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('delete_book', { id })
}

export type TrashedBook = Book & { trashedAt: number }

export const listTrashedBooks = (): Promise<TrashedBook[]> => invoke('list_trashed_books')

export const restoreTrashedBook = (id: string): Promise<Book> =>
  invoke('restore_trashed_book', { id })

export const permanentlyDeleteTrashedBook = (id: string): Promise<void> =>
  invoke('permanently_delete_trashed_book', { id })

export const listBookmarks = async (bookId: string): Promise<Bookmark[]> => {
  if (!isDesktop()) return []
  return invoke<Bookmark[]>('list_bookmarks', { bookId })
}

export interface NewBookmark {
  bookId: string
  cfi: string
  fraction: number
  chapter: string | null
  label: string
}

export const addBookmark = async (bookmark: NewBookmark): Promise<Bookmark> =>
  invoke<Bookmark>('add_bookmark', { ...bookmark })

export const renameBookmark = async (id: string, label: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('rename_bookmark', { id, label })
}

export const deleteBookmark = async (id: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('delete_bookmark', { id })
}

export const replaceChapters = async (
  bookId: string,
  extractVersion: number,
  chapters: NewChapter[],
): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('replace_chapters', { bookId, extractVersion, chapters })
}

export const listChapters = async (bookId: string): Promise<Chapter[]> => {
  if (!isDesktop()) return []
  return invoke<Chapter[]>('list_chapters', { bookId })
}

export const chapterText = async (chapterId: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('chapter_text', { chapterId })
}

export const searchChapters = async (
  bookId: string,
  query: string,
  limit = 20,
): Promise<ChapterSearchHit[]> => {
  if (!isDesktop()) return []
  return invoke<ChapterSearchHit[]>('search_chapters', { bookId, query, limit })
}

export const replaceChunks = async (
  bookId: string,
  splitVersion: number,
  modelVersion: string,
  chunks: NewChunk[],
): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('replace_chunks', {
    bookId,
    splitVersion,
    modelVersion,
    chunks,
  })
}

export const upsertChunkVectors = async (
  modelVersion: string,
  vectors: ChunkVectorInput[],
): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('upsert_chunk_vectors', { modelVersion, vectors })
}

export const searchChunksFts = async (
  bookId: string,
  query: string,
  limit = 20,
): Promise<ChunkHit[]> => {
  if (!isDesktop()) return []
  return invoke<ChunkHit[]>('search_chunks_fts', { bookId, query, limit })
}

export const searchChunksVector = async (
  bookId: string,
  query: number[],
  limit = 20,
): Promise<ChunkHit[]> => {
  if (!isDesktop()) return []
  return invoke<ChunkHit[]>('search_chunks_vector', { bookId, query: [...query], limit })
}

export const chunksByIds = async (chunkIds: string[]): Promise<ChunkRecord[]> => {
  if (!isDesktop() || chunkIds.length === 0) return []
  return invoke<ChunkRecord[]>('chunks_by_ids', { chunkIds })
}

export const listChunkAnchors = async (bookId: string): Promise<ChunkAnchor[]> => {
  if (!isDesktop()) return []
  return invoke<ChunkAnchor[]>('list_chunk_anchors', { bookId })
}

export const chunkContext = async (
  bookId: string,
  cfi: string,
  before = 600,
  after = 900,
): Promise<ChunkContext | null> => {
  if (!isDesktop()) return null
  return invoke<ChunkContext | null>('chunk_context', { bookId, cfi, before, after })
}

export const assistantSessionEnsure = async (
  id: string,
  scope: 'book' | 'library',
  bookId: string | null,
  title: string | null = null,
): Promise<AssistantSession | null> => {
  if (!isDesktop()) return null
  return invoke<AssistantSession>('assistant_session_ensure', { id, scope, bookId, title })
}

export const assistantMessageAppend = async (
  message: NewAssistantMessage,
): Promise<AssistantMessage | null> => {
  if (!isDesktop()) return null
  return invoke<AssistantMessage>('assistant_message_append', { message })
}

export const assistantMessagesList = async (
  sessionId: string,
  limit = 500,
): Promise<AssistantMessage[]> => {
  if (!isDesktop()) return []
  return invoke<AssistantMessage[]>('assistant_messages_list', { sessionId, limit })
}

export const assistantSessionModeStateGet = async (sessionId: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('assistant_session_mode_state_get', { sessionId })
}

export const assistantSessionModeStateSet = async (
  sessionId: string,
  modeStateJson: string | null,
): Promise<void> => {
  if (!isDesktop()) return
  await invoke('assistant_session_mode_state_set', { sessionId, modeStateJson })
}

export interface AssistantEpisode {
  sessionId: string
  coveredUntil: string
  coveredCount: number
  sourceHash: string
  summary: string
  updatedAt: number
}

export interface NewAssistantEpisode {
  sessionId: string
  coveredUntil: string
  coveredCount: number
  sourceHash: string
  summary: string
  updatedAt: number
}

export interface AssistantMemory {
  id: string
  scope: 'book' | 'library'
  bookId: string | null
  kind: 'fact' | 'preference'
  content: string
  sourceSessionId: string | null
  sourceMessageId: string | null
  confidence: number
  status: 'active' | 'archived' | 'deleted'
  createdAt: number
  lastUsedAt: number | null
  useCount: number
}

export interface NewAssistantMemory {
  id: string
  scope: 'book' | 'library'
  bookId: string | null
  kind: 'fact' | 'preference'
  content: string
  sourceSessionId: string | null
  sourceMessageId: string | null
  confidence: number
  createdAt: number
}

export const assistantEpisodeGet = async (sessionId: string): Promise<AssistantEpisode | null> => {
  if (!isDesktop()) return null
  return invoke<AssistantEpisode | null>('assistant_episode_get', { sessionId })
}

export const assistantEpisodeUpsert = async (
  episode: NewAssistantEpisode,
): Promise<AssistantEpisode | null> => {
  if (!isDesktop()) return null
  return invoke<AssistantEpisode>('assistant_episode_upsert', { episode })
}

export const assistantMemoriesList = async (
  scope: 'book' | 'library',
  bookId: string | null,
  limit = 20,
): Promise<AssistantMemory[]> => {
  if (!isDesktop()) return []
  return invoke<AssistantMemory[]>('assistant_memories_list', { scope, bookId, limit })
}

export const assistantMemoriesListDeleted = async (
  scope: 'book' | 'library',
  bookId: string | null,
  limit = 50,
): Promise<AssistantMemory[]> => {
  if (!isDesktop()) return []
  return invoke<AssistantMemory[]>('assistant_memories_list_deleted', { scope, bookId, limit })
}

export const assistantMemoryUpsert = async (
  memory: NewAssistantMemory,
): Promise<AssistantMemory | null> => {
  if (!isDesktop()) return null
  return invoke<AssistantMemory>('assistant_memory_upsert', { memory })
}

export const assistantMemoryDelete = async (id: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('assistant_memory_delete', { id })
}

export const assistantMemoriesTouch = async (ids: string[], now = Date.now()): Promise<number> => {
  if (!isDesktop() || ids.length === 0) return 0
  return invoke<number>('assistant_memories_touch', { ids, now })
}

export const assistantMemoriesArchive = async (before: number, maxUse = 1): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('assistant_memories_archive', { before, maxUse })
}

export interface AssistantConsolidationJob {
  sessionId: string
  bookId: string | null
  scope: 'book' | 'library'
  dueAt: number
  attempts: number
  lastError: string | null
  updatedAt: number
}

export interface AssistantConsolidationStats {
  pending: number
  failed: number
  lastError: string | null
}

export const assistantConsolidationEnqueue = async (input: {
  sessionId: string
  bookId: string | null
  scope: 'book' | 'library'
  dueAt: number
}): Promise<void> => {
  if (!isDesktop()) return
  await invoke('assistant_consolidation_enqueue', input)
}

export const assistantConsolidationDue = async (
  now = Date.now(),
  limit = 5,
): Promise<AssistantConsolidationJob[]> => {
  if (!isDesktop()) return []
  return invoke<AssistantConsolidationJob[]>('assistant_consolidation_due', { now, limit })
}

export const assistantConsolidationFinish = async (sessionId: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('assistant_consolidation_finish', { sessionId })
}

export const assistantConsolidationRetry = async (input: {
  sessionId: string
  error: string
  retryAt: number
}): Promise<void> => {
  if (!isDesktop()) return
  await invoke('assistant_consolidation_retry', input)
}

export const assistantConsolidationStats = async (): Promise<AssistantConsolidationStats> => {
  if (!isDesktop()) return { pending: 0, failed: 0, lastError: null }
  return invoke<AssistantConsolidationStats>('assistant_consolidation_stats')
}

export const compileCacheRead = async (jobId: string, key: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('compile_cache_read', { jobId, key })
}

export const compileCacheWrite = async (
  jobId: string,
  key: string,
  content: string,
): Promise<void> => {
  if (!isDesktop()) return
  await invoke('compile_cache_write', { jobId, key, content })
}

export const compileCacheClear = async (jobId: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('compile_cache_clear', { jobId })
}

/** 单章产物落库；hash 不匹配视为过期，续跑重新抽取。 */
export const compileUnitRead = async (
  runId: string,
  unitId: string,
  unitHash: string,
): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('compile_unit_read', { runId, unitId, unitHash })
}

export const compileUnitWrite = async (input: {
  runId: string
  unitId: string
  bookId: string
  unitHash: string
  artifactJson: string
}): Promise<void> => {
  if (!isDesktop()) return
  await invoke('compile_unit_write', input)
}

export const compileUnitClear = async (runId: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('compile_unit_clear', { runId })
}

export interface CompilePublishPayload {
  bookId: string
  jobId: string
  version: number
  depth: string
  entities: NewEntityRecord[]
  conceptCards: NewConceptCard[]
  relations: NewRelationRecord[]
  wikiPages: NewWikiPage[]
  counts: Record<string, number>
}

/** 实体/卡片/关系/wiki 页与版本指针在同一事务里提交。 */
export const compilePublish = async (input: CompilePublishPayload): Promise<number> => {
  if (!isDesktop()) throw new Error(translate('知识库需要在桌面应用中使用'))
  return invoke<number>('compile_publish', { input })
}

export const chunkIndexStatus = async (bookId: string): Promise<ChunkIndexStatus | null> => {
  if (!isDesktop()) return null
  return invoke<ChunkIndexStatus>('chunk_index_status', { bookId })
}

export const searchLibrary = async (query: string, limit = 30): Promise<LibrarySearchHit[]> => {
  if (!isDesktop()) return []
  return invoke<LibrarySearchHit[]>('search_library', { query, limit })
}

export const searchIndexHealth = async (): Promise<SearchIndexHealth | null> => {
  if (!isDesktop()) return null
  return invoke<SearchIndexHealth>('search_index_health')
}

export const rebuildSearchIndex = async (): Promise<SearchIndexHealth> => {
  if (!isDesktop()) throw new Error(translate('重建索引需要在桌面应用中使用'))
  return invoke<SearchIndexHealth>('rebuild_search_index')
}

export const upsertWikiPage = async (page: NewWikiPage): Promise<WikiPage> => {
  if (!isDesktop()) throw new Error(translate('知识库需要在桌面应用中使用'))
  return invoke<WikiPage>('upsert_wiki_page', { page })
}

export const listWikiPages = async (bookId: string): Promise<WikiPage[]> => {
  if (!isDesktop()) return []
  return invoke<WikiPage[]>('list_wiki_pages', { bookId })
}

export const listWikiEdits = async (bookId: string): Promise<string[]> => {
  if (!isDesktop()) return []
  return invoke<string[]>('list_wiki_edits', { bookId })
}

export interface ChapterRecordEntityLink {
  entityId: string
  role: 'core' | 'support' | 'mention'
  weight: number
  firstCfi?: string | null
}

export interface ChapterRecordRelationLink {
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  origin?: 'authored' | 'body' | 'manual'
  provenanceCfis: string[]
}

export interface NewChapterRecord {
  id: string
  bookId: string
  chapterId: string
  recordVersion: number
  schemaVersion: number
  status: 'uncompiled' | 'partial' | 'complete' | 'skipped' | 'stale'
  sourceHash: string
  extractVersion: string
  promptVersion: string
  model?: string | null
  thesis?: string | null
  thesisCfi?: string | null
  structure: unknown
  keyPoints: unknown
  concepts: unknown
  layers: unknown
  coverage: unknown
  contentHash: string
  compiledAt: number
  entities?: ChapterRecordEntityLink[]
  relations?: ChapterRecordRelationLink[]
}

export interface ChapterRecord extends Omit<NewChapterRecord, 'entities'> {
  updatedAt: number
  /** 章节-实体归属（`chapter_record_entities`）；概念归属以此为准，不再从正文重推。 */
  entities: ChapterRecordEntityLink[]
}

export const upsertChapterRecord = async (record: NewChapterRecord): Promise<ChapterRecord> => {
  if (!isDesktop()) throw new Error(translate('知识库需要在桌面应用中使用'))
  return invoke<ChapterRecord>('upsert_chapter_record', { record })
}

export const getChapterRecord = async (chapterId: string): Promise<ChapterRecord | null> => {
  if (!isDesktop()) return null
  return invoke<ChapterRecord | null>('get_chapter_record', { chapterId })
}

export const listChapterRecords = async (bookId: string): Promise<ChapterRecord[]> => {
  if (!isDesktop()) return []
  return invoke<ChapterRecord[]>('list_chapter_records', { bookId })
}

export const markChapterRecordStale = async (chapterId: string): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('mark_chapter_record_stale', { chapterId })
}

export const getWikiPage = async (bookId: string, path: string): Promise<WikiPage | null> => {
  if (!isDesktop()) return null
  return invoke<WikiPage | null>('get_wiki_page', { bookId, path })
}

export const markWikiStale = async (bookId: string, paths: string[]): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('mark_wiki_stale', { bookId, paths })
}

export const writeWikiFile = async (
  bookId: string,
  path: string,
  content: string,
  lastSyncedAt: number | null = null,
  preserveUserEdit = true,
): Promise<WikiWriteOutcome> => {
  if (!isDesktop()) throw new Error(translate('知识库写入需要在桌面应用中进行'))
  return invoke<WikiWriteOutcome>('write_wiki_file', {
    bookId,
    path,
    content,
    lastSyncedAt,
    preserveUserEdit,
  })
}

export const readWikiFile = async (bookId: string, path: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('read_wiki_file', { bookId, path })
}

export const listPendingWiki = async (bookId: string): Promise<PendingWikiPage[]> => {
  if (!isDesktop()) return []
  return invoke<PendingWikiPage[]>('list_pending_wiki', { bookId })
}

export const readPendingWiki = async (bookId: string, path: string): Promise<string | null> => {
  if (!isDesktop()) return null
  return invoke<string | null>('read_pending_wiki', { bookId, path })
}

export const clearPendingWiki = async (bookId: string, path: string): Promise<boolean> => {
  if (!isDesktop()) return false
  return invoke<boolean>('clear_pending_wiki', { bookId, path })
}

export const writeCompileRaw = async (bookId: string, content: string): Promise<string> => {
  if (!isDesktop()) return ''
  return invoke<string>('write_compile_raw', { bookId, content })
}

export const revealDataFolder = async (): Promise<void> => {
  if (!isDesktop()) return
  await invoke('reveal_data_folder')
}

export const listWikiVersions = async (bookId: string, path: string): Promise<WikiVersion[]> => {
  if (!isDesktop()) return []
  return invoke<WikiVersion[]>('list_wiki_versions', { bookId, path })
}

export const restoreWikiVersion = async (
  bookId: string,
  path: string,
  id: string,
): Promise<void> => {
  if (!isDesktop()) throw new Error(translate('知识库版本恢复需要在桌面应用中进行'))
  await invoke('restore_wiki_version', { bookId, path, id })
}

export const writeWikiIndex = async (
  bookId: string,
  bookTitle: string,
  sections: WikiIndexSections,
  lastSyncedAt: number | null = null,
  preserveUserEdit = true,
): Promise<WikiWriteOutcome> => {
  if (!isDesktop()) throw new Error(translate('知识库写入需要在桌面应用中进行'))
  return invoke<WikiWriteOutcome>('write_wiki_index', {
    bookId,
    bookTitle,
    sections,
    lastSyncedAt,
    preserveUserEdit,
  })
}

export const writeWikiEntities = async (
  bookId: string,
  entities: WikiEntityFile[],
): Promise<void> => {
  if (!isDesktop()) return
  await invoke('write_wiki_entities', { bookId, entities })
}

export const writeWikiRelations = async (
  bookId: string,
  relations: WikiRelationFile[],
): Promise<void> => {
  if (!isDesktop()) return
  await invoke('write_wiki_relations', { bookId, relations })
}

export const cleanupWikiFiles = async (bookId: string): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('cleanup_wiki_files', { bookId })
}

export const createCompileJob = async (job: NewCompileJob): Promise<CompileJob> => {
  if (!isDesktopShell()) throw new Error(translate('编译需要在桌面应用中进行'))
  return invoke<CompileJob>('create_compile_job', { job })
}

export const updateCompileJob = async (
  id: string,
  update: CompileJobUpdate,
): Promise<CompileJob> => {
  if (!isDesktopShell()) throw new Error(translate('编译需要在桌面应用中进行'))
  return invoke<CompileJob>('update_compile_job', { id, update })
}

export const getCompileJob = async (id: string): Promise<CompileJob | null> => {
  if (!isDesktop()) return null
  return invoke<CompileJob | null>('get_compile_job', { id })
}

export const listCompileJobs = async (bookId: string): Promise<CompileJob[]> => {
  if (!isDesktop()) return []
  return invoke<CompileJob[]>('list_compile_jobs', { bookId })
}

/** 编译阶段时间线：只记录阶段/状态变化，用来算每段耗时与断点位置。 */
export const listCompileEvents = async (jobId: string): Promise<CompileEvent[]> => {
  if (!isDesktop()) return []
  return invoke<CompileEvent[]>('compile_events_list', { jobId })
}

export const upsertEntities = async (entities: NewEntityRecord[]): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('upsert_entities', { entities })
}

export const upsertRelations = async (relations: NewRelationRecord[]): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('upsert_relations', { relations })
}

export const upsertConceptCards = async (cards: NewConceptCard[]): Promise<number> => {
  if (!isDesktop()) return 0
  return invoke<number>('upsert_concept_cards', { cards })
}

export const listEntities = async (bookId: string): Promise<EntitySummary[]> => {
  if (!isDesktop()) return []
  return invoke<EntitySummary[]>('list_entities', { bookId })
}

export const listMergedEntities = async (bookId: string): Promise<MergedEntitySummary[]> => {
  if (!isDesktop()) return []
  return invoke<MergedEntitySummary[]>('list_merged_entities', { bookId })
}

export const undoEntityMerge = async (bookId: string, id: string): Promise<boolean> => {
  if (!isDesktop()) throw new Error(translate('撤销实体合并需要在桌面应用中进行'))
  return invoke<boolean>('undo_entity_merge', { bookId, id })
}

export const listConceptCards = async (bookId: string): Promise<ConceptCard[]> => {
  if (!isDesktop()) return []
  return invoke<ConceptCard[]>('list_concept_cards', { bookId })
}

export const listCrossBookConceptCards = async (
  bookId: string,
): Promise<CrossBookConceptCard[]> => {
  if (!isDesktop()) return []
  return invoke<CrossBookConceptCard[]>('list_cross_book_concept_cards', { bookId })
}

export const listAnnotations = async (bookId: string): Promise<Annotation[]> => {
  if (!isDesktop()) return []
  return invoke<Annotation[]>('list_annotations', { bookId })
}

export const addAnnotation = async (annotation: NewAnnotation): Promise<Annotation> =>
  invoke<Annotation>('add_annotation', { ...annotation })

export const updateAnnotation = async (id: string, patch: AnnotationPatch): Promise<void> => {
  if (!isDesktop()) return
  await invoke('update_annotation', {
    id,
    style: patch.style,
    color: patch.color,
    note: patch.note,
  })
}

export const deleteAnnotation = async (id: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('delete_annotation', { id })
}

export interface LookupRequest {
  candidates: string[]
  lang?: string | null
  prefix?: boolean
  bookId?: string | null
}

export const lookupWord = async (request: LookupRequest): Promise<LookupResponse> => {
  if (!isDesktop()) {
    return { term: request.candidates[0] ?? '', results: [], missing: true }
  }
  return invoke<LookupResponse>('lookup', {
    candidates: request.candidates,
    lang: request.lang ?? null,
    prefix: request.prefix ?? false,
    bookId: request.bookId ?? null,
  })
}

export interface KnowledgeLookupRequest {
  candidates: string[]
  bookId?: string | null
  limit?: number
}

export const knowledgeLookup = async (
  request: KnowledgeLookupRequest,
): Promise<KnowledgeLookupResponse> => {
  if (!isDesktop()) {
    return { term: request.candidates[0] ?? '', entries: [], currentBookCompiled: false }
  }
  return invoke<KnowledgeLookupResponse>('knowledge_lookup', {
    candidates: request.candidates,
    bookId: request.bookId ?? null,
    limit: request.limit ?? null,
  })
}

export const listDictionaries = async (): Promise<LookupDictionary[]> => {
  if (!isDesktop()) return []
  return invoke<LookupDictionary[]>('list_dictionaries')
}

export interface DictionaryPackage {
  id: string
  name: string
  lang: string
  version: string
  bytes: number
}

export const availableDictionaryPackages = (): Promise<DictionaryPackage[]> =>
  isDesktop() ? invoke('available_dictionary_packages') : Promise.resolve([])

export const installDictionaryPackage = (id: string): Promise<void> =>
  invoke('install_dictionary_package', { id })

export const cancelDictionaryPackage = (id: string): Promise<boolean> =>
  invoke('cancel_dictionary_package', { id })

export interface LicenseEntry {
  title: string
  body: string
}

export const listLicenses = async (): Promise<LicenseEntry[]> => {
  if (!isDesktop()) return []
  return invoke<LicenseEntry[]>('list_licenses')
}

export const setDictionaryPriority = async (ids: string[]): Promise<void> => {
  if (!isDesktop()) return
  await invoke('set_dictionary_priority', { ids })
}

export const deleteDictionary = async (id: string): Promise<void> => {
  if (!isDesktop()) return
  await invoke('delete_dictionary', { id })
}

export const importDictionary = async (): Promise<LookupDictionary | null> => {
  if (!isDesktop()) {
    throw new Error(translate('导入词典需要在桌面应用中进行'))
  }
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: translate('StarDict 词典'), extensions: ['ifo'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return invoke<LookupDictionary>('import_dictionary', { path: selected })
}

export const listLookupHistory = async (limit = 20): Promise<LookupHistoryEntry[]> => {
  if (!isDesktop()) return []
  return invoke<LookupHistoryEntry[]>('list_lookup_history', { limit })
}

export const clearLookupHistory = async (): Promise<void> => {
  if (!isDesktop()) return
  await invoke('clear_lookup_history')
}

export const chooseBackupDestination = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('备份需要在桌面应用中进行'))
  }
  const selected = await save({
    defaultPath: `glossa-backup-${new Date().toISOString().slice(0, 10)}.zip`,
    filters: [{ name: translate('Glossa 备份'), extensions: ['zip'] }],
  })
  return selected ?? null
}

export const chooseBackupFile = async (): Promise<string | null> => {
  if (!isDesktop()) {
    throw new Error(translate('恢复需要在桌面应用中进行'))
  }
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: translate('Glossa 备份'), extensions: ['zip'] }],
  })
  if (!selected || Array.isArray(selected)) return null
  return selected
}

export const createBackup = async (path: string): Promise<BackupSummary> =>
  invoke<BackupSummary>('create_backup', { path })

export const inspectBackup = async (path: string): Promise<BackupSummary> =>
  invoke<BackupSummary>('inspect_backup', { path })

export const restoreBackup = async (path: string): Promise<BackupSummary> =>
  invoke<BackupSummary>('restore_backup', { path })

export const releaseBackupPreview = async (path: string): Promise<void> => {
  if (isAndroidShell()) await invoke('release_backup_preview', { path })
}
