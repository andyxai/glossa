export interface Book {
  id: string
  title: string
  author: string | null
  language: string | null
  format: string
  hasCover: boolean
  createdAt: number
  lastOpenedAt: number | null
  fraction: number
  cfi: string | null
  projectId: string | null
  favorite?: boolean
  readLater?: boolean
}

export type BookShelfFlag = 'favorite' | 'readLater'

export interface SavedPassageInput {
  bookId: string
  cfi: string
  quote: string
  section: number
  fraction: number
  chapter: string | null
  language: string | null
  anchor: string | null
  anchorKind: AnnotationAnchorKind | null
}

export interface SavedPassage extends SavedPassageInput {
  id: string
  createdAt: number
}

/** 阅读项目：书库唯一的顶层单位，单本书也是一个项目。 */
export interface ReadingProject {
  id: string
  title: string
  createdAt: number
  kind: 'single' | 'folder'
  sourcePath: string | null
  bookCount: number
}

export interface ReadingProjectNode {
  id: string
  projectId: string
  parentId: string | null
  kind: 'folder' | 'book'
  name: string
  relativePath: string
  bookId: string | null
  position: number
}

export interface ReadingProjectImportSkipped {
  name: string
  reason: string
}

export interface ReadingProjectImportReport {
  project: ReadingProject
  books: Book[]
  skipped: ReadingProjectImportSkipped[]
}

/** 文件夹扫描预览：只描述会导入成什么，不落库。 */
export interface ReadingFolderScanEntry {
  kind: 'folder' | 'book' | 'document' | 'image_book' | 'manuscript'
  name: string
  relativePath: string
  bookCount: number
  children?: ReadingFolderScanEntry[]
}

export interface ReadingFolderScan {
  scanId: string
  rootPath: string
  title: string
  kind: 'folder' | 'image_book' | 'manuscript'
  entries: ReadingFolderScanEntry[]
  bookCount: number
  skipped: ReadingProjectImportSkipped[]
}

export interface Progress {
  fraction: number
  cfi: string | null
  stablePage: number | null
}

export interface Bookmark {
  id: string
  bookId: string
  cfi: string
  fraction: number
  chapter: string | null
  label: string
  createdAt: number
}

export type AnnotationKind = 'highlight' | 'excerpt'
export type AnnotationStyle = 'highlight' | 'underline' | 'squiggly'
export type AnnotationColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple'
export type AnnotationAnchorKind = 'pdf-region' | 'txt-range'

export interface Annotation {
  id: string
  bookId: string
  cfi: string
  section: number
  fraction: number
  chapter: string | null
  quote: string
  quotePrefix: string | null
  quoteSuffix: string | null
  kind: AnnotationKind
  style: AnnotationStyle
  color: AnnotationColor
  note: string | null
  anchor: string | null
  anchorKind: AnnotationAnchorKind | null
  createdAt: number
  updatedAt: number
}

export interface NewAnnotation {
  bookId: string
  cfi: string
  section: number
  fraction: number
  chapter: string | null
  quote: string
  quotePrefix: string | null
  quoteSuffix: string | null
  kind: AnnotationKind
  style: AnnotationStyle
  color: AnnotationColor
  note: string | null
  anchor: string | null
  anchorKind: AnnotationAnchorKind | null
}

export interface AnnotationPatch {
  style: AnnotationStyle
  color: AnnotationColor
  note: string | null
}

export interface AnnotationImportSummary {
  imported: number
  skipped: number
  missingBooks: number
}

export interface ExternalImportConflict {
  id: string
  bookTitle: string
  chapter: string | null
  quote: string
  localQuote: string
}

export interface ExternalImportUnresolved {
  id: string
  bookTitle: string
  chapter: string | null
  quote: string
  reason: 'missing_book' | 'not_in_text'
}

export interface ExternalImportReport {
  imported: number
  rematched: number
  unresolved: number
  conflicts: number
  skipped: number
  missingBooks: number
  conflictsDetail: ExternalImportConflict[]
  unresolvedDetail: ExternalImportUnresolved[]
}

export interface LookupDictionary {
  id: string
  name: string
  source: string
  lang: string
  entryCount: number
  priority: number
  builtin: boolean
  path: string
  createdAt: number
}

export type {
  KnowledgeEntry,
  KnowledgeLookupResponse,
  LookupKnowledge,
  LookupResult,
  LookupSourceError,
  LookupSourceStatus,
  LookupResponse,
} from '@glossa/plugins-system'

export interface LookupHistoryEntry {
  id: number
  term: string
  bookId: string | null
  createdAt: number
}

export interface BackupSummary {
  formatVersion: number
  appVersion: string
  schemaVersion: number
  createdAt: number
  fileCount: number
  totalBytes: number
  bookCount: number
  annotationCount: number
  bookmarkCount: number
}

export interface Chapter {
  id: string
  bookId: string
  idx: number
  label: string
  href: string
  charStart: number
  charCount: number
  hiddenFlow: boolean
  extractVersion: number
  /** 章节正文 sha256，用于增量编译判定正文是否变化。 */
  textHash: string
}

export interface NewChapter {
  idx: number
  label: string
  href: string
  text: string
  hiddenFlow: boolean
}

export interface ChapterSearchHit {
  chapterId: string
  idx: number
  label: string
  charStart: number
  snippet: string
}

export interface NewChunk {
  chapterId: string
  ordinal: number
  cfi: string | null
  text: string
  charStart: number
  charEnd: number
}

export interface ChunkVectorInput {
  chunkId: string
  vector: number[]
}

export interface ChunkHit {
  chunkId: string
  chapterId: string | null
  chapterIndex: number | null
  charStart: number
  charEnd: number
  cfi: string | null
  score: number
  snippet: string
}

/** 宿主按 chunk id 回读的记录，用于核验插件候选来源。 */
export interface ChunkRecord {
  chunkId: string
  bookId: string
  chapterId: string | null
  chapterIndex: number | null
  charStart: number
  charEnd: number
  cfi: string | null
  text: string
}

export interface ChunkContext {
  chunkId: string | null
  chapterId: string | null
  chapterIndex: number | null
  cfi: string
  charStart: number
  charEnd: number
  text: string
}

export interface ChunkAnchor {
  chapterId: string | null
  cfi: string
  /** 相对章节正文的字符偏移，左闭右开。 */
  charStart: number
  charEnd: number
}

export interface ChunkIndexStatus {
  chunkCount: number
  indexedCount: number
  splitVersion: number
  modelVersion: string
}

export type CompileStatus =
  'estimated' | 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

export type CompileStage =
  'extract' | 'chunk' | 'concepts' | 'merge' | 'relations' | 'wiki' | 'verify'

export interface WikiPage {
  id: string
  bookId: string
  path: string
  title: string | null
  sourceCfis: string[]
  version: number
  anchorsHash: string | null
  compiledAt: number | null
  stale: boolean
  updatedAt: number
  /** 应用最后一次写该页文件的时间；用户手改检测以它为基线。 */
  fileSyncedAt: number | null
}

export interface WikiVersion {
  id: string
  size: number
  savedAt: number
}

export interface NewWikiPage {
  id: string
  bookId: string
  path: string
  title: string | null
  sourceCfis: string[]
  version: number
  anchorsHash: string | null
  compiledAt: number | null
  /** 应用写入文件的时间；保留用户版本时传旧值，不能推进。 */
  fileSyncedAt?: number | null
  /** 页正文（含 front matter），用于全库搜索片段；旧数据迁移后为空串。 */
  content: string
}

export interface CompileJob {
  id: string
  bookId: string
  status: CompileStatus
  stage: CompileStage
  progress: number
  costEstimate: number | null
  costActual: number | null
  version: number
  checkpoint: unknown
  error: string | null
  createdAt: number
  updatedAt: number
}

export interface NewCompileJob {
  id: string
  bookId: string
  status: 'estimated' | 'queued'
  stage: CompileStage
  costEstimate: number | null
  version: number
}

export interface CompileJobUpdate {
  status: CompileStatus
  stage: CompileStage
  progress: number
  costActual: number | null
  checkpoint: unknown
  error: string | null
}

/** 编译阶段时间线：阶段或状态变化时留一条，进度刷新不落事件。 */
export interface CompileEvent {
  jobId: string
  stage: CompileStage
  status: CompileStatus
  progress: number
  at: number
}

export interface NewEntityRecord {
  id: string
  canonicalName: string
  type: 'concept' | 'person' | 'term' | 'theory'
  description: string | null
  aliases: string[]
  bookId: string
  firstCfi: string | null
  /** 非空表示该实体被并入目标实体，可撤销。 */
  mergedInto: string | null
}

export interface NewRelationRecord {
  id: string
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  provenanceCfis: string[]
  version: number
}

export interface NewConceptCard {
  id: string
  entityId: string
  bookId: string
  definition: string
  points: string[]
  sourceCfis: string[]
  version: number
}

export interface EntitySummary {
  id: string
  canonicalName: string
  type: string
}

export interface MergedEntitySummary extends EntitySummary {
  mergedInto: string
  mergedIntoName: string
}

export interface ConceptCard {
  id: string
  entityId: string
  bookId: string
  definition: string
  points: string[]
  sourceCfis: string[]
  version: number
  stale: boolean
  createdAt: number
  updatedAt: number
}

export interface CrossBookConceptCard {
  id: string
  entityId: string
  entityName: string
  bookId: string
  bookTitle: string
  definition: string
  points: string[]
  sourceCfis: string[]
  version: number
}

export interface AssistantSession {
  id: string
  scope: 'book' | 'library'
  bookId: string | null
  title: string | null
  createdAt: number
  updatedAt: number
}

export type AssistantMessageRole = 'user' | 'assistant' | 'tool' | 'summary'

export interface AssistantMessage {
  id: string
  sessionId: string
  parentId: string | null
  role: AssistantMessageRole
  contentJson: string
  uiJson: string | null
  createdAt: number
}

export interface NewAssistantMessage {
  id: string
  sessionId: string
  parentId: string | null
  role: AssistantMessageRole
  contentJson: string
  uiJson: string | null
}

export type LibrarySearchKind = 'book' | 'chapter' | 'annotation' | 'note' | 'wiki'

export interface LibrarySearchHit {
  kind: LibrarySearchKind
  bookId: string
  bookTitle: string
  title: string
  snippet: string
  cfi: string | null
  chapterId: string | null
  path: string | null
  score: number
  stablePage: number | null
}

export interface SearchIndexHealth {
  ok: boolean
  chapters: number
  indexedChapters: number
  chunks: number
  indexedChunks: number
  detail: string | null
}

export type WikiWriteOutcome = 'written' | 'skipped-user-edit'

/** 因用户手改而被跳过的编译版本，等待用户选择采用或合并。 */
export interface PendingWikiPage {
  path: string
  savedAt: number
}

export interface WikiIndexEntry {
  title: string
  path: string
}

export interface WikiIndexSections {
  chapters: WikiIndexEntry[]
  concepts: WikiIndexEntry[]
  entities: WikiIndexEntry[]
  relations: WikiIndexEntry[]
}

export interface WikiEntityFile {
  id: string
  canonicalName: string
  type: string
  aliases: string[]
  sourceCfis: string[]
}

export interface WikiRelationFile {
  srcEntityId: string
  dstEntityId: string
  type: string
  weight: number
  provenanceCfis: string[]
}
