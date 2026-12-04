import {
  type DomainSynthesisPort,
  type DomainCompileProgress,
  type DomainRules,
  buildDomainSynthesisPrompt,
  parseDomainSynthesis,
  compileDomainPages,
  wikiPath,
} from '@glossa/knowledge'
import {
  type DomainCompileSnapshotRow,
  getDomainCompileSnapshot,
  createDomainJob,
  updateDomainJob,
  commitDomainCompile,
} from '../../lib/knowledge-api'
import { checkAiGate } from '../ai/settings.ts'
import { translate } from '../../lib/i18n/catalog.ts'
import { resolveOutputLanguageFromSettings } from '../../lib/language-settings'
import { streamText } from '../learning/model.ts'

export interface CompileDomainOutcome {
  jobId: string
  pages: number
  topics: number
  removedPages: number
  warnings: string[]
}

export interface CompileDomainOptions {
  port?: DomainSynthesisPort
  onProgress?: (progress: DomainCompileProgress) => void
}

const snapshotForCompile = (snapshot: DomainCompileSnapshotRow) => ({
  domain: {
    id: snapshot.domain.id,
    name: snapshot.domain.name,
    description: snapshot.domain.description,
    rules: (snapshot.domain.rules ?? {}) as DomainRules,
    pinnedEntityIds: snapshot.domain.pinnedEntityIds,
    excludedEntityIds: snapshot.domain.excludedEntityIds,
  },
  books: snapshot.books.map((book) => ({
    id: book.id,
    title: book.title,
    role: book.role,
    weight: book.weight,
    ...(book.wikiVersion !== null ? { wikiVersion: book.wikiVersion } : {}),
  })),
  entities: snapshot.entities.map((entity) => ({
    id: entity.id,
    name: entity.name,
    type: entity.type,
    bookIds: entity.bookIds,
    ...(entity.importance !== null ? { importance: entity.importance } : {}),
    ...(entity.mode ? { mode: entity.mode } : {}),
  })),
  relations: snapshot.relations,
  previousTopics: snapshot.previousTopics.map((topic) => ({
    slug: topic.slug,
    title: topic.title,
    entityIds: topic.entityIds,
    bookIds: topic.bookIds,
    weight: topic.weight,
  })),
  evidence: snapshot.evidence,
})

/**
 * 一次领域编译：概览页确定性生成，主题页走模型且每条论断必须带证据。
 * 任务在开跑前建档，成功时与页面同一事务完成；失败保留错误信息，页面不半写。
 * 模型端口可替换，供测试与离线夹具复用；默认走统一 AI 闸门与网关。
 */
export async function compileDomain(
  domainId: string,
  options: CompileDomainOptions = {},
): Promise<CompileDomainOutcome> {
  const snapshot = await getDomainCompileSnapshot(domainId)
  const gate = await checkAiGate()
  if (!gate.allowed || !gate.providerId || !gate.provider) {
    throw new Error(gate.message ?? translate('AI 服务不可用'))
  }
  const providerId = gate.providerId
  const provider = gate.provider
  const job = await createDomainJob({
    domainId,
    status: 'queued',
    stage: translate('准备编译'),
    version: 1,
  })
  await updateDomainJob(job.id, {
    status: 'running',
    stage: translate('规划主题'),
    progress: 0.05,
    warnings: [],
    checkpoint: null,
    error: '',
  })

  const port: DomainSynthesisPort = options.port ?? {
    synthesize: async (request) => {
      const prompt = buildDomainSynthesisPrompt(request, {
        language: await resolveOutputLanguageFromSettings(),
      })
      const text = await streamText({
        providerId,
        provider,
        task: 'compile',
        system: prompt.system,
        prompt: prompt.user,
        runId: `domain:${job.id}`,
      })
      return parseDomainSynthesis(text)
    },
  }

  try {
    const result = await compileDomainPages({
      snapshot: snapshotForCompile(snapshot),
      port,
      onProgress: (progress) => {
        options.onProgress?.(progress)
        if (progress.total <= 0) return
        const ratio = Math.min(1, Math.max(0, progress.done / progress.total))
        void updateDomainJob(job.id, {
          status: 'running',
          stage:
            progress.stage === 'overview'
              ? translate('生成概览')
              : translate('综合主题 {done}/{total}', {
                  done: progress.done,
                  total: progress.total,
                }),
          progress: Math.min(0.9, 0.1 + 0.8 * ratio),
        }).catch(() => undefined)
      },
    })
    if (result.pages.length === 0) throw new Error(translate('没有生成任何领域页'))
    const topicBySlug = new Map(result.topics.map((topic) => [topic.slug, topic]))
    const bookIds = snapshot.books.map((book) => book.id)
    const commit = await commitDomainCompile({
      domainId,
      jobId: job.id,
      topics: result.topics.map((topic) => ({
        slug: topic.slug,
        title: topic.title,
        summary: '',
        entityIds: [...topic.entityIds],
        bookIds: [...topic.bookIds],
        weight: topic.weight,
      })),
      pages: result.pages.map((page) => {
        const topic = page.slug ? topicBySlug.get(page.slug) : undefined
        return {
          path: page.path,
          kind: page.kind,
          ...(topic ? { topicId: topic.slug } : {}),
          ...(page.title ? { title: page.title } : {}),
          sourceBookIds: topic ? [...topic.bookIds] : bookIds,
          entityIds: topic ? [...topic.entityIds] : [],
          content: page.content,
        }
      }),
      warnings: result.warnings.map((warning) => ({
        code: warning.code,
        ...(warning.topicSlug ? { topicSlug: warning.topicSlug } : {}),
        ...(warning.entityId ? { entityId: warning.entityId } : {}),
        message: warning.message,
      })),
    })
    return {
      jobId: job.id,
      pages: commit.pages.length,
      topics: commit.topics.length,
      removedPages: commit.removedPages,
      warnings: result.warnings.map((warning) => warning.message),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await updateDomainJob(job.id, {
      status: 'failed',
      stage: translate('编译失败'),
      progress: 0.9,
      error: message,
    }).catch(() => undefined)
    throw error
  }
}

/** 概念节点的知识页路径；与编译产物同名，避免图谱另建一套链接。 */
export const entityWikiPath = (entityId: string): string => wikiPath('concept', entityId)
