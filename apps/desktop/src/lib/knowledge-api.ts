/**
 * 知识域 IPC 包装：领域、检索、变更单、冲突、概念笔记与领域包。
 * 只做 invoke 类型收口；规则校验、事务与审计在 Rust 侧。
 */
import { invoke } from '@tauri-apps/api/core'

export type KnowledgeScope = 'book' | 'domain' | 'library'

export interface KnowledgeHit {
  path: string
  title: string
  snippet: string
  bookId: string | null
  domainId: string | null
  stale: boolean
  notIndexed: boolean
  /** 来自骨架召回（章还没编出 wiki 页），载体是论点/要点。 */
  record: boolean
  /** 骨架命中的证据锚点（命中原文块 cfi）；页级命中为 null。 */
  cfi: string | null
}

export interface KnowledgePage {
  path: string
  title: string
  content: string
  anchors: string[]
  stale: boolean
  truncated: boolean
  originalChars: number
  folded: boolean
}

export interface DomainRow {
  id: string
  name: string
  description: string
  rules: unknown
  rulesVersion: number
  status: 'active' | 'archived'
  createdBy: 'user' | 'assistant'
  createdAt: number
  updatedAt: number
  bookCount: number
  coreBookCount: number
  topicCount: number
  pageCount: number
  stalePageCount: number
}

export interface DomainBookRow {
  bookId: string
  title: string
  role: 'core' | 'adjacent'
  weight: number
}

export interface DomainConceptRow {
  entityId: string
  entityName: string
  mode: 'pin' | 'exclude'
  note: string | null
}

export interface DomainTopicRow {
  id: string
  slug: string
  title: string
  summary: string
  entityIds: string[]
  bookIds: string[]
  weight: number
  version: number
}

export interface DomainPageRow {
  id: string
  domainId: string
  path: string
  kind: 'index' | 'topic' | 'comparison' | 'open_questions'
  title: string | null
  content: string
  version: number
  stale: boolean
  updatedAt: number
}

export interface DomainJobRow {
  id: string
  domainId: string
  status: 'estimated' | 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  stage: string
  progress: number
  warnings: string[]
  error: string | null
  createdAt: number
  updatedAt: number
}

export interface DomainCompileBookRow {
  id: string
  title: string
  role: 'core' | 'adjacent'
  weight: number
  wikiVersion: number | null
}

export interface DomainCompileEntityRow {
  id: string
  name: string
  type: string
  bookIds: string[]
  importance: number | null
  mode: 'pin' | 'exclude' | null
}

export interface DomainCompileRelationRow {
  from: string
  to: string
  type: string
  weight: number
}

export interface DomainCompileEvidenceRow {
  id: string
  entityId: string
  bookId: string
  definition: string
  points: string[]
}

export interface DomainCompileSnapshotRow {
  domain: {
    id: string
    name: string
    description: string
    rules: unknown
    pinnedEntityIds: string[]
    excludedEntityIds: string[]
  }
  books: DomainCompileBookRow[]
  entities: DomainCompileEntityRow[]
  relations: DomainCompileRelationRow[]
  previousTopics: DomainTopicRow[]
  evidence: DomainCompileEvidenceRow[]
}

export interface DomainCompileTopicInput {
  slug: string
  title: string
  summary: string
  entityIds: string[]
  bookIds: string[]
  weight?: number
}

export interface DomainCompilePageInput {
  path: string
  kind: DomainPageRow['kind']
  topicId?: string
  title?: string
  sourceBookIds: string[]
  entityIds: string[]
  content: string
}

export interface DomainCompileCommitResult {
  topics: DomainTopicRow[]
  pages: DomainPageRow[]
  removedPages: number
  job: DomainJobRow
}

export interface NewDomainJobInput {
  domainId: string
  status: 'estimated' | 'queued'
  stage: string
  costEstimate?: number
  version: number
  inputHash?: string
}

export interface DomainJobUpdateInput {
  status: DomainJobRow['status']
  stage: string
  progress: number
  costActual?: number
  warnings?: unknown[]
  checkpoint?: unknown
  error?: string
}

export type KnowledgeOp =
  | {
      op: 'domain.create'
      name: string
      description?: string
      rules?: Record<string, unknown>
      books?: Array<{ id: string; role?: 'core' | 'adjacent'; weight?: number }>
    }
  | { op: 'domain.update'; domain: string; patch: Record<string, unknown> }
  | { op: 'domain.archive'; domain: string }
  | {
      op: 'domain.add_books'
      domain: string
      books: Array<{ id: string; role?: 'core' | 'adjacent'; weight?: number }>
    }
  | { op: 'domain.remove_books'; domain: string; bookIds: string[] }
  | {
      op: 'domain.pin_concepts'
      domain: string
      mode: 'pin' | 'exclude' | 'clear'
      entities: string[]
    }
  | { op: 'topic.rename'; topic: string; title: string }
  | { op: 'topic.merge'; sourceTopics: string[]; targetTopic: string }
  | { op: 'entity.merge'; source: string; target: string }
  | {
      op: 'entity.split'
      entity: string
      newName: string
      aliases: string[]
      sources: string[]
      cards?: string[]
    }
  | {
      op: 'entity.update'
      entity: string
      name?: string
      aliases?: string[]
      description?: string
    }
  | {
      op: 'relation.upsert'
      src: string
      dst: string
      type: string
      weight: number
      provenance: string[]
    }
  | { op: 'relation.delete'; relationId: string }
  | {
      op: 'page.update'
      scope: KnowledgeScope
      ownerId: string
      path: string
      content: string
      baseHash: string
    }
  | {
      op: 'concept_card.upsert'
      entity: string
      book: string
      definition: string
      points: string[]
      cfis: string[]
    }
  | { op: 'compile.start'; scope: KnowledgeScope; ownerId: string }

export interface ChangePreview {
  id: string
  opsHash: string
  impact: {
    pages: number
    books: number
    entities: number
    relationsNeedReview: number
  }
  baseHash: string
  requiresConfirm: boolean
  warnings: string[]
  status: string
}

export interface ConflictRow {
  id: string
  scope: KnowledgeScope
  ownerId: string
  kind:
    | 'definition_divergence'
    | 'relation_contradiction'
    | 'attribution_mismatch'
    | 'alias_collision'
    | 'entity_identity'
  severity: 'low' | 'medium' | 'high'
  status: 'open' | 'resolved' | 'dismissed'
  subjectKey: string
  leftJson: string
  rightJson: string
  resolutionJson: string | null
  detectedAt: number
}

export interface ConceptNote {
  entityId: string
  bookId: string
  definition: string | null
  example: string | null
  updatedAt: number
}

export interface ChangeApplyResult {
  id: string
  status: string
  appliedOps: number
}

export interface ChangeRevertResult {
  id: string
  status: string
  revertedOps: number
}

export interface DomainPackReport {
  domainId: string
  domainName: string
  importedPages: number
  importedBooks: number
  missingBooks: Array<{
    fileHash: string
    title: string
    readonlyMissingSource: boolean
  }>
  warnings: string[]
}

export interface DomainMasteryEntity {
  entityId: string
  name: string
  bookId: string | null
  value: number | null
  confidence: number
  state: 'untested' | 'weak' | 'learning' | 'solid' | 'mastered'
  evidenceCount: number
  lowConfidence: boolean
}

export interface DomainMastery {
  domainId: string
  total: number
  buckets: {
    untested: number
    weak: number
    learning: number
    solid: number
    mastered: number
  }
  entities: DomainMasteryEntity[]
}

export interface DomainReviewItem {
  id: string
  entityId: string
  entityName: string
  bookId: string | null
  state: string
  dueAt: number
  intervalDays: number
  reps: number
}

export interface QuestionPreferences {
  focus: string[]
  avoid: string[]
}

export const searchKnowledge = (input: {
  scope: KnowledgeScope
  ownerId?: string | null
  query: string
  limit?: number
}): Promise<KnowledgeHit[]> =>
  invoke('knowledge_search', {
    scope: input.scope,
    ownerId: input.ownerId ?? null,
    query: input.query,
    limit: input.limit ?? 20,
  })

export const readKnowledgePage = (input: {
  scope: KnowledgeScope
  ownerId?: string | null
  path: string
  readerCfi?: string | null
  readingProgress?: number | null
}): Promise<KnowledgePage> =>
  invoke('knowledge_page_read', {
    scope: input.scope,
    ownerId: input.ownerId ?? null,
    path: input.path,
    readerCfi: input.readerCfi ?? null,
    readingProgress: input.readingProgress ?? null,
  })

export const createDomain = (input: {
  name: string
  description?: string
  rulesJson?: string
}): Promise<DomainRow> =>
  invoke('domain_create', {
    name: input.name,
    description: input.description ?? '',
    rulesJson: input.rulesJson ?? null,
  })

export const listDomains = (includeArchived = false): Promise<DomainRow[]> =>
  invoke('domain_list', { includeArchived })

export const getDomain = (domainId: string): Promise<DomainRow> =>
  invoke('domain_get', { domainId })

export const updateDomainRules = (input: {
  domainId: string
  rulesJson: string
}): Promise<DomainRow> =>
  invoke('domain_rules_update', {
    domainId: input.domainId,
    rulesJson: input.rulesJson,
  })

export const archiveDomain = (domainId: string, archived = true): Promise<DomainRow> =>
  invoke('domain_archive', { domainId, archived })

export const deleteDomain = (domainId: string): Promise<void> =>
  invoke('domain_delete', { domainId })

export const addDomainBook = (input: {
  domainId: string
  bookId: string
  role?: 'core' | 'adjacent'
  weight?: number
}): Promise<DomainBookRow> =>
  invoke('domain_book_add', {
    domainId: input.domainId,
    bookId: input.bookId,
    role: input.role ?? 'core',
    weight: input.weight ?? 1,
  })

export const removeDomainBook = (domainId: string, bookId: string): Promise<void> =>
  invoke('domain_book_remove', { domainId, bookId })

export const listDomainBooks = (domainId: string): Promise<DomainBookRow[]> =>
  invoke('domain_book_list', { domainId })

export const setDomainConcept = (input: {
  domainId: string
  entityId: string
  mode: 'pin' | 'exclude'
  note?: string | null
}): Promise<DomainConceptRow> =>
  invoke('domain_concept_set', {
    domainId: input.domainId,
    entityId: input.entityId,
    mode: input.mode,
    note: input.note ?? null,
  })

export const removeDomainConcept = (domainId: string, entityId: string): Promise<void> =>
  invoke('domain_concept_remove', { domainId, entityId })

export const listDomainConcepts = (domainId: string): Promise<DomainConceptRow[]> =>
  invoke('domain_concept_list', { domainId })

export const listDomainTopics = (domainId: string): Promise<DomainTopicRow[]> =>
  invoke('domain_topic_list', { domainId })

export const listDomainPages = (domainId: string): Promise<DomainPageRow[]> =>
  invoke('domain_page_list', { domainId })

export const getDomainPage = (domainId: string, path: string): Promise<DomainPageRow> =>
  invoke('domain_page_get', { domainId, path })

export const listDomainJobs = (domainId: string): Promise<DomainJobRow[]> =>
  invoke('domain_job_list', { domainId })

export const createDomainJob = (input: NewDomainJobInput): Promise<DomainJobRow> =>
  invoke('domain_job_create', { input })

export const updateDomainJob = (id: string, update: DomainJobUpdateInput): Promise<DomainJobRow> =>
  invoke('domain_job_update', { id, update })

export const getDomainCompileSnapshot = (domainId: string): Promise<DomainCompileSnapshotRow> =>
  invoke('domain_compile_snapshot', { domainId })

export const commitDomainCompile = (input: {
  domainId: string
  jobId: string
  topics: DomainCompileTopicInput[]
  pages: DomainCompilePageInput[]
  warnings: unknown[]
}): Promise<DomainCompileCommitResult> => invoke('domain_compile_commit', { input })

export const previewKnowledgeChanges = (input: {
  scope: KnowledgeScope
  ownerId?: string
  title: string
  intent?: string
  ops: KnowledgeOp[]
  actor?: 'user' | 'assistant'
}): Promise<ChangePreview> =>
  invoke('knowledge_change_preview', {
    scope: input.scope,
    ownerId: input.ownerId ?? '',
    title: input.title,
    intent: input.intent ?? '',
    ops: input.ops,
    actor: input.actor ?? 'user',
  })

export const applyKnowledgeChanges = (input: {
  id: string
  baseHash: string
  confirmed: boolean
}): Promise<ChangeApplyResult> =>
  invoke('knowledge_change_apply', {
    id: input.id,
    baseHash: input.baseHash,
    confirmed: input.confirmed,
  })

export const revertKnowledgeChanges = (id: string): Promise<ChangeRevertResult> =>
  invoke('knowledge_change_revert', { id })

export const listKnowledgeConflicts = (input: {
  scope: KnowledgeScope
  ownerId?: string
  status?: 'open' | 'resolved' | 'dismissed'
}): Promise<ConflictRow[]> =>
  invoke('knowledge_conflict_list', {
    scope: input.scope,
    ownerId: input.ownerId ?? '',
    status: input.status ?? 'open',
  })

export const resolveKnowledgeConflict = (input: {
  id: string
  resolutionJson: string
}): Promise<ConflictRow> =>
  invoke('knowledge_conflict_resolve', {
    id: input.id,
    resolutionJson: input.resolutionJson,
  })

export const getConceptNote = (entityId: string, bookId: string): Promise<ConceptNote | null> =>
  invoke('concept_note_get', { entityId, bookId })

export const setConceptNote = (input: {
  entityId: string
  bookId: string
  definition?: string | null
  example?: string | null
}): Promise<ConceptNote | null> =>
  invoke('concept_note_set', {
    entityId: input.entityId,
    bookId: input.bookId,
    definition: input.definition ?? null,
    example: input.example ?? null,
  })

export const deleteConceptNote = (entityId: string, bookId: string): Promise<void> =>
  invoke('concept_note_delete', { entityId, bookId })

export const listConceptNotes = (bookId: string): Promise<ConceptNote[]> =>
  invoke('concept_note_list', { bookId })

export const exportDomainPack = (domainId: string): Promise<string> =>
  invoke('knowledge_pack_export', { domainId })

export const importDomainPack = (input: {
  json: string
  mode?: 'error' | 'rename'
}): Promise<DomainPackReport> =>
  invoke('knowledge_pack_import', {
    json: input.json,
    mode: input.mode ?? 'rename',
  })

export const getDomainMastery = (domainId: string): Promise<DomainMastery> =>
  invoke('domain_mastery_view', { domainId })

export const listDomainReviewQueue = (input: {
  domainId: string
  limit?: number
}): Promise<DomainReviewItem[]> =>
  invoke('domain_review_queue', {
    domainId: input.domainId,
    limit: input.limit ?? 50,
  })

/** 实体所属活动领域的出题偏好；只读，合并去重后最多各 12 条。 */
export const getDomainQuestionPreferences = (entityId: string): Promise<QuestionPreferences> =>
  invoke('domain_question_preferences', { entityId })
