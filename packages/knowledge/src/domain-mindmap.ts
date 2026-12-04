/**
 * 领域思维导图的确定性投影：领域 → 主题 → 实体 → 来源书（markmap 兼容 Markdown）。
 *
 * 纯函数：无 IO、无时间戳、无随机；结构与顺序只由输入决定。
 * 与书级导图（mindmap.ts）保持同样的单行清理规则，避免标题里的换行破坏层级。
 */

/** 每个主题最多投影的实体数。 */
export const DOMAIN_MINDMAP_ENTITY_LIMIT = 8
/** 每个实体最多投影的来源书数。 */
export const DOMAIN_MINDMAP_BOOK_LIMIT = 3
/** 导图深度：领域（1）→ 主题（2）→ 实体（3）；来源书是实体下的第四级标题。 */
export const DOMAIN_MINDMAP_DEPTH = 3
/** 主题没有任何可解析实体时的占位文案。 */
export const DOMAIN_MINDMAP_EMPTY_TOPIC = '证据不足'

/** `entityOf` 可以只给名称，也可以带上该实体的来源书。 */
export interface DomainMindmapEntity {
  name: string
  bookIds?: readonly string[]
}

export type DomainMindmapEntitySource = DomainMindmapEntity | string | null | undefined

export interface DomainMindmapTopicInput {
  slug?: string
  title: string
  entityIds?: readonly string[]
  /** 实体没有声明 bookIds 时，用主题的来源书作为三级节点。 */
  bookIds?: readonly string[]
  /** 重要度，越大越靠前；缺省按 0 处理。 */
  weight?: number
}

export interface DomainMindmapInput {
  domainTitle: string
  topics?: readonly DomainMindmapTopicInput[]
  /** 实体 id → 实体名（可选带来源书）；查不到时退回实体 id。 */
  entityOf?: (entityId: string) => DomainMindmapEntitySource
  /** 书 id → 书名；查不到时退回书 id。 */
  bookOf?: (bookId: string) => string | null | undefined
}

/** 单行化：标题里的换行会破坏 Markdown 结构，统一压成空格。 */
const oneLine = (value: string): string =>
  value
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** 按码点比较，避免不同 ICU/locale 下的排序差异。 */
const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const finiteWeight = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0

interface ResolvedEntity {
  id: string
  name: string
  bookIds: readonly string[]
}

const resolveEntity = (
  entityId: string,
  topic: DomainMindmapTopicInput,
  entityOf: DomainMindmapInput['entityOf'],
): ResolvedEntity | null => {
  const id = entityId.trim()
  if (!id) return null
  const source = entityOf ? entityOf(id) : null
  const name =
    typeof source === 'string'
      ? oneLine(source)
      : source && typeof source === 'object'
        ? oneLine(source.name)
        : ''
  const books =
    source && typeof source === 'object' && source.bookIds ? source.bookIds : (topic.bookIds ?? [])
  return {
    id,
    // 名称缺失时用 id 兜底，宁可在图里看到 id，也不凭空编一个名字。
    name: name || id,
    bookIds: books,
  }
}

const resolveEntities = (
  topic: DomainMindmapTopicInput,
  entityOf: DomainMindmapInput['entityOf'],
): ResolvedEntity[] => {
  const seenIds = new Set<string>()
  const candidates: ResolvedEntity[] = []
  for (const entityId of topic.entityIds ?? []) {
    const resolved = resolveEntity(entityId, topic, entityOf)
    if (!resolved || seenIds.has(resolved.id)) continue
    seenIds.add(resolved.id)
    candidates.push(resolved)
  }
  candidates.sort(
    (left, right) => compareText(left.name, right.name) || compareText(left.id, right.id),
  )
  const seenNames = new Set<string>()
  const unique: ResolvedEntity[] = []
  for (const entity of candidates) {
    if (seenNames.has(entity.name)) continue
    seenNames.add(entity.name)
    unique.push(entity)
    if (unique.length >= DOMAIN_MINDMAP_ENTITY_LIMIT) break
  }
  return unique
}

interface ResolvedBook {
  id: string
  title: string
}

const resolveBooks = (
  bookIds: readonly string[],
  bookOf: DomainMindmapInput['bookOf'],
): ResolvedBook[] => {
  const seenIds = new Set<string>()
  const books: ResolvedBook[] = []
  for (const rawId of bookIds) {
    const id = rawId.trim()
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    const title = bookOf ? bookOf(id) : null
    books.push({ id, title: oneLine(typeof title === 'string' ? title : '') || id })
  }
  books.sort(
    (left, right) => compareText(left.title, right.title) || compareText(left.id, right.id),
  )
  return books.slice(0, DOMAIN_MINDMAP_BOOK_LIMIT)
}

const compareTopics = (
  left: { topic: DomainMindmapTopicInput; title: string; slug: string; order: number },
  right: { topic: DomainMindmapTopicInput; title: string; slug: string; order: number },
): number => {
  const byWeight = finiteWeight(right.topic.weight) - finiteWeight(left.topic.weight)
  if (byWeight !== 0) return byWeight
  const bySlug = compareText(left.slug, right.slug)
  if (bySlug !== 0) return bySlug
  const byTitle = compareText(left.title, right.title)
  if (byTitle !== 0) return byTitle
  return left.order - right.order
}

/**
 * 生成领域思维导图 Markdown。
 * 缺主题时只输出领域根节点；主题没有可解析实体时给「证据不足」，不抛错。
 */
export function buildDomainMindmap(input: DomainMindmapInput): string {
  const domainTitle = oneLine(input.domainTitle) || '未命名领域'
  const lines = [`# ${domainTitle}`]

  const topics = (input.topics ?? [])
    .filter((topic): topic is DomainMindmapTopicInput => Boolean(topic))
    .map((topic, order) => {
      const slug = oneLine(topic.slug ?? '')
      const title = oneLine(topic.title) || slug || '未命名主题'
      return { topic, title, slug, order }
    })
    .sort(compareTopics)

  for (const { topic, title } of topics) {
    lines.push(`## ${title}`)
    const entities = resolveEntities(topic, input.entityOf)
    if (entities.length === 0) {
      lines.push(`### ${DOMAIN_MINDMAP_EMPTY_TOPIC}`)
      continue
    }
    for (const entity of entities) {
      lines.push(`### ${entity.name}`)
      for (const book of resolveBooks(entity.bookIds, input.bookOf)) {
        lines.push(`#### ${book.title}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}
