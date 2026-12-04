/**
 * 学习入口：总览 ↔ 项目工作台。
 * 领域筛选仍走原学习工作台，避免把领域范围塞进项目。
 */
import { useState } from 'react'
import type { AppView } from '../AppHeader'
import type { Book } from '../../lib/types'
import { LearningOverview } from './LearningOverview'
import { LearningView } from './LearningView'
import { ProjectWorkspace } from './ProjectWorkspace'

interface Props {
  books: Book[]
  projectId: string | null
  /** 助手写入后递增；透传给总览与工作台，触发重新拉数据。 */
  refreshToken?: number
  onOpenProject(projectId: string | null): void
  onNavigate(view: AppView): void
  onOpenSettings(): void
  onOpenAt?(bookId: string, cfi: string): void
  onOpenChapter?(bookId: string, chapterId: string): void
  onOpenWiki?(bookId: string, path: string): void
  domainScope?: { domainId: string; name: string; entityIds: string[] } | null
  onClearDomainScope?(): void
}

export const LearningHubView = ({
  books,
  projectId,
  refreshToken,
  onOpenProject,
  onNavigate,
  onOpenSettings,
  onOpenAt,
  onOpenChapter,
  onOpenWiki,
  domainScope,
  onClearDomainScope,
}: Props) => {
  const [todayEntry, setTodayEntry] = useState<{ projectId: string | null } | null>(null)
  const openProject = (id: string | null) => {
    setTodayEntry(null)
    onOpenProject(id)
  }
  if (domainScope) {
    return (
      <LearningView
        books={books}
        key={domainScope.domainId}
        domainScope={domainScope}
        onClearDomainScope={onClearDomainScope}
        onNavigate={onNavigate}
        onOpenSettings={onOpenSettings}
        onOpenAt={onOpenAt}
        onOpenChapter={onOpenChapter}
        onOpenWiki={onOpenWiki}
      />
    )
  }

  if (projectId) {
    return (
      <ProjectWorkspace
        key={projectId}
        projectId={projectId}
        initialSection={todayEntry?.projectId === projectId ? 'review' : 'overview'}
        books={books}
        refreshToken={refreshToken}
        onBack={() => openProject(null)}
        onNavigate={onNavigate}
        onOpenSettings={onOpenSettings}
        onOpenAt={onOpenAt}
        onOpenChapter={onOpenChapter}
        onOpenWiki={onOpenWiki}
      />
    )
  }

  if (todayEntry && todayEntry.projectId === null) {
    return (
      <LearningView
        books={books}
        onBack={() => openProject(null)}
        onNavigate={onNavigate}
        onOpenSettings={onOpenSettings}
        onOpenAt={onOpenAt}
        onOpenChapter={onOpenChapter}
        onOpenWiki={onOpenWiki}
      />
    )
  }

  return (
    <LearningOverview
      books={books}
      refreshToken={refreshToken}
      onNavigate={onNavigate}
      onOpenSettings={onOpenSettings}
      onOpenProject={openProject}
      onStartToday={(id) => {
        setTodayEntry({ projectId: id })
        onOpenProject(id)
      }}
    />
  )
}
