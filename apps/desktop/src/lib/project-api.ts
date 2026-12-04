/**
 * 学习项目 IPC 包装：项目只存目标与书单，进度/到期/掌握度由 Rust 侧实时汇总。
 * 前端不拼 SQL，也不在本地复制一套统计口径。
 */
import { invoke } from '@tauri-apps/api/core'
import { isDesktop } from './api'

export type ProjectKind = 'single' | 'multi'
export type ProjectStatus = 'active' | 'archived'
export type ProjectBookRole = 'core' | 'reference'

export interface ProjectBookRow {
  bookId: string
  title: string
  author: string | null
  format: string
  role: ProjectBookRole
  position: number
  fraction: number
  chapterCount: number
  readChapters: number
  conceptCount: number
  solidPlus: number
  due: number
  pendingChecks: number
  nextChapterId: string | null
  nextChapterLabel: string | null
}

export interface MasteryDistribution {
  untested: number
  weak: number
  learning: number
  solid: number
  mastered: number
}

export interface ProjectRow {
  id: string
  title: string
  goal: string
  kind: ProjectKind
  status: ProjectStatus
  revision: string
  domainId: string | null
  domainName: string | null
  createdAt: number
  updatedAt: number
  bookCount: number
  chapterCount: number
  readChapters: number
  conceptCount: number
  solidPlus: number
  due: number
  pendingChecks: number
  mastery: MasteryDistribution
  books: ProjectBookRow[]
}

export interface ProjectActivityRow {
  id: string
  kind: 'chapter' | 'evidence' | 'session' | 'project'
  projectId: string | null
  projectTitle: string | null
  bookId: string | null
  title: string
  detail: string
  at: number
}

export interface ProjectBookInput {
  bookId: string
  role?: ProjectBookRole
}

export interface ProjectCreateInput {
  title: string
  goal?: string
  domainId?: string | null
  books: ProjectBookInput[]
}

export interface ProjectUpdateInput {
  id: string
  title: string
  goal?: string
  domainId?: string | null
  status?: ProjectStatus
}

export const listProjects = (includeArchived = false): Promise<ProjectRow[]> =>
  invoke('learning_projects_list', { includeArchived })

export const getProject = (projectId: string): Promise<ProjectRow> =>
  invoke('learning_project_get', { projectId })

export const createProject = (input: ProjectCreateInput): Promise<ProjectRow> =>
  invoke('learning_project_create', { input })

export const updateProject = (input: ProjectUpdateInput): Promise<ProjectRow> =>
  invoke('learning_project_update', { input })

export const setProjectBooks = (
  projectId: string,
  books: ProjectBookInput[],
): Promise<ProjectRow> => invoke('learning_project_books_set', { input: { projectId, books } })

export const deleteProject = (projectId: string): Promise<void> =>
  invoke('learning_project_delete', { projectId })

export const listProjectActivity = (
  projectId?: string | null,
  limit = 12,
): Promise<ProjectActivityRow[]> =>
  invoke('learning_project_activity', { projectId: projectId ?? null, limit })

export interface ProjectScopeBook {
  bookId: string
  title: string
  sourceRevision: string
}

export interface ProjectScopeSnapshot {
  snapshotId: string
  kind: 'project' | 'book' | 'library'
  projectId: string | null
  projectRevision: string | null
  boundChapterIndex: number | null
  digest: string
  createdAt: number
  projectExists: boolean
  archived: boolean
  /** 项目 revision 已变化：读取可继续，发布必须重新规划。 */
  stale: boolean
  books: ProjectScopeBook[]
}

export const createProjectScope = (
  projectId: string,
  bookIds?: string[],
  boundChapterIndex?: number,
): Promise<ProjectScopeSnapshot | null> => {
  if (!isDesktop()) return Promise.resolve(null)
  return invoke('project_scope_create', {
    projectId,
    bookIds: bookIds ?? null,
    boundChapterIndex: boundChapterIndex ?? null,
  })
}

export const getProjectScope = (snapshotId: string): Promise<ProjectScopeSnapshot | null> => {
  if (!isDesktop()) return Promise.resolve(null)
  return invoke('project_scope_get', { snapshotId })
}

/** 写入前校验：过期返回 SCOPE_CHANGED，归档/删除分别拒绝。 */
export const assertProjectScopeCurrent = (snapshotId: string): Promise<ProjectScopeSnapshot> =>
  invoke('project_scope_assert_current', { snapshotId })
