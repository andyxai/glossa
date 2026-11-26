#!/usr/bin/env node
/**
 * 用 Agent 撰写的书稿跑真实抽取，并对作者标注的真值打分。
 *
 * 与离线 run.mjs 的区别：这里真的调模型。提示词、管线、网关、超时策略
 * 全部走应用正式代码路径，只把宿主（Tauri/数据库）换成脚本注入。
 *
 * 度量口径（真值不是穷举清单，必须分清能测什么）：
 *   概念：只报召回。真值每章一个概念（章标题），管线会抽出章内全部知识点，
 *         因此精确率无意义，额外概念单列计数而不判误报。
 *   关系：真值是作者在关联段落显式断言的关系，报召回/方向/类型准确率；
 *         未命中的预测再分「作者提过但没断言」（命中 mentions）与「无据」两档。
 *
 * 用法：
 *   node tools/eval/knowledge/run-extraction.mjs --chapters 9,10,14,17 --dry-run
 *   node tools/eval/knowledge/run-extraction.mjs --chapters 9,10,14,17
 *   node tools/eval/knowledge/run-extraction.mjs --chapters 19,34 --replay runs/knowledge-layer/20261115-yi-v4
 *   GLOSSA_MODEL=qwen3.8:27b-dflash2-nvfp4 node tools/eval/knowledge/run-extraction.mjs --chapters 9
 *
 * 书稿是仓外输入：设 GLOSSA_BOOK_CORPUS 指向书仓根目录（真值里的 bookDir 相对它解析），
 * 或用 --book-dir 直接指向该书的 markdown 目录。报告默认落仓内 runs/。
 */
globalThis.window = { __TAURI_INTERNALS__: {}, onLine: true }

import fs from 'node:fs'
import path from 'node:path'

import { HttpClientGateway } from '../../../packages/assistant/src/index.ts'
import { aiCallPolicy } from '../../../apps/desktop/src/lib/ai-policy.ts'
import {
  runCompilePipeline,
  evaluateConceptExtraction,
  evaluateRelationExtraction,
  normalizeConceptKey,
} from '../../../packages/knowledge/src/index.ts'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..')

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === name) return argv[index + 1]
    if (argv[index].startsWith(`${name}=`)) return argv[index].slice(name.length + 1)
  }
  return fallback
}
const has = (name) => argv.includes(name)

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const goldPath = path.resolve(argOf('--gold', path.join(here, 'fixtures', 'agent-book-extraction.json')))
const outDir = path.resolve(argOf('--out', path.join(repoRoot, 'runs', 'knowledge-layer', `${stamp}-extraction`)))
const depth = argOf('--depth', 'standard')
const dryRun = has('--dry-run')
const rescore = has('--rescore')
/**
 * 回放历史 run 的原始模型输出，走当前管线与解析器重新打分。
 * 用途：管线修过之后，判断某次历史失败是否已被治好，不必再烧一遍模型时间。
 * 分段规则若变过，请求会找不到对应文件并直接报错——不静默当成空输出。
 */
const replayDir = argOf('--replay', '')
if (replayDir && path.resolve(replayDir) === outDir) {
  process.stderr.write('--replay 的源目录不能同时是 --out，否则会覆盖历史 run 的报告。\n')
  process.exit(1)
}
const BASE_URL = argOf('--base-url', 'http://127.0.0.1:11434/v1')
const MODEL = process.env.GLOSSA_MODEL ?? 'qwen3.8:27b-dflash2-nvfp4'

const gold = JSON.parse(fs.readFileSync(goldPath, 'utf8'))
const corpusRoot = process.env.GLOSSA_BOOK_CORPUS ?? ''
const bookDirArg = argOf('--book-dir', corpusRoot ? path.join(corpusRoot, gold.source.bookDir) : '')
if (!bookDirArg) {
  process.stderr.write('未指定书稿目录：设 GLOSSA_BOOK_CORPUS 指向书仓根目录，或用 --book-dir 指向该书的 markdown 目录。\n')
  process.exit(1)
}
const bookDir = path.resolve(bookDirArg)

/** 与 build-gold 同一套键规整，保证链接目标能解析到章标题。 */
const normalizeKey = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’()（）[\]【】]/g, '')
    .replace(/[\s·:：\-—_/、，,。.!！?？;；+&*`\\]/g, '')

const displayByKey = new Map()
for (const concept of gold.concepts) {
  for (const alias of [concept.name, ...(concept.aliases ?? [])]) {
    const key = normalizeKey(alias)
    if (key && !displayByKey.has(key)) displayByKey.set(key, concept.name)
  }
}

const orderByFile = new Map(gold.concepts.map((concept) => [concept.sourceFile, concept.order]))
const wanted = argOf('--chapters', '')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0)

const selected = gold.concepts
  .filter((concept) => (wanted.length === 0 ? true : wanted.includes(concept.order)))
  .sort((left, right) => left.order - right.order)

if (selected.length === 0) {
  process.stderr.write(`没有选中任何章节。真值章号：${gold.concepts.map((c) => c.order).join(',')}\n`)
  process.exit(1)
}

/**
 * 书稿正文 → 渲染态文本。双链换成目标章的显示名，与 epub 成品一致
 * （成品里 [[L2-01-LangGraph]] 渲染为「L2-01 · LangGraph」）。
 * 保留 Related 段落：关系断言就写在那里，删掉等于把答案藏起来。
 */
const renderBody = (raw) =>
  raw
    .replace(/^---\n[\s\S]*?\n---\n?/m, '')
    .replace(/^<!--[\s\S]*?-->\s*/m, '')
    .replace(/!\[\[[^\]]+\]\]/g, '')
    .replace(/\[\[([^\]]+)\]\]/g, (_whole, inner) => {
      const [targetRaw, alias] = inner.split('|')
      if (alias?.trim()) return alias.trim()
      const target = targetRaw.split('#')[0].trim()
      return displayByKey.get(normalizeKey(target)) ?? target
    })

/**
 * 锚点：书稿是 markdown，没有 epub CFI。按段落合成 cfi 形状字符串，
 * 偏移是正文里的真实字符位置。这一层是捷径——只影响溯源字符串长相，
 * 不影响概念/关系抽取本身；报告里显式标注。
 */
const anchorSpansOf = (text) => {
  const spans = []
  const blocks = text.split(/\n{2,}/)
  let cursor = 0
  for (const block of blocks) {
    const start = text.indexOf(block, cursor)
    if (start < 0) continue
    const end = start + block.length
    cursor = end
    if (block.trim().length === 0) continue
    spans.push({
      cfi: `epubcfi(/6/${spans.length * 2 + 2}[md]!/4/${spans.length * 2 + 2}:0)`,
      start,
      end,
    })
  }
  return spans
}

const chapters = selected.map((concept) => {
  const raw = fs.readFileSync(path.join(bookDir, concept.sourceFile), 'utf8')
  const text = renderBody(raw).trim()
  const anchorSpans = anchorSpansOf(text)
  return {
    id: `ch:${concept.order}`,
    index: concept.order,
    title: concept.name,
    text,
    anchors: anchorSpans.map((span) => span.cfi),
    anchorSpans,
    sourceFile: concept.sourceFile,
  }
})

const anchorChapter = new Map()
for (const chapter of chapters) {
  for (const cfi of chapter.anchors) anchorChapter.set(cfi, chapter.id)
}

/** 真值范围：断言写在被编译章节里的那些关系。 */
const selectedFiles = new Set(selected.map((concept) => concept.sourceFile))
const goldRelations = gold.relations.filter((relation) => selectedFiles.has(relation.sourceFile))
const goldMentions = gold.mentions.filter((mention) => selectedFiles.has(mention.sourceFile))
const goldConcepts = selected.map((concept) => ({ name: concept.name, aliases: concept.aliases }))

const aliasTable = Object.fromEntries(gold.concepts.map((concept) => [concept.name, concept.aliases ?? []]))

const PROVIDER = { id: 'ollama-local', kind: 'openai', baseUrl: BASE_URL, model: MODEL, noKey: true }

const gatewayFor = (task) => {
  const policy = aiCallPolicy(task, { baseUrl: BASE_URL })
  return new HttpClientGateway(PROVIDER, {
    fetch: (input, init) => fetch(input, init),
    thinking: policy.thinking,
    timeoutMs: policy.timeoutMs,
    firstTokenTimeoutMs: policy.firstTokenTimeoutMs,
    idleTimeoutMs: policy.idleTimeoutMs,
    getKey: async () => null,
    isOnline: () => true,
  })
}

const calls = []

async function complete(request) {
  const started = Date.now()
  let text = ''
  let usage = null
  // 网关丢弃 reasoning 内容，且超时走不到 finish，usage 恒 null。首字/末字时刻是
  // 区分「思考吃满预算」与「出字中途卡住」的唯一可得判据。
  let firstTextMs = null
  let lastTextMs = null
  const label = `${request.stage}-ch${request.chapter.index}-s${request.segmentIndex}-a${request.attempt}`
  // 失败尝试也要留痕：超时那次原本既不记账也不落产物，无法归因是思考失控还是服务卡住。
  const record = (error) => {
    const entry = {
      stage: request.stage,
      chapter: request.chapter.index,
      segment: `${request.segmentIndex + 1}/${request.segmentCount}`,
      attempt: request.attempt,
      ms: Date.now() - started,
      promptChars: request.system.length + request.user.length,
      outputChars: text.length,
      firstTextMs,
      lastTextMs,
      usage,
      ...(replayDir ? { replayed: true } : {}),
      ...(error ? { error: String(error?.message ?? error) } : {}),
    }
    calls.push(entry)
    process.stdout.write(
      `  ${entry.stage} ch${entry.chapter} ${entry.segment}#${entry.attempt} ${entry.ms}ms 首字${firstTextMs ?? '无'}ms 出${entry.outputChars}字${error ? ` 失败：${entry.error}` : ''}\n`,
    )
    if (replayDir) return
    fs.writeFileSync(
      path.join(outDir, 'raw', `${label}.txt`),
      `# system\n${request.system}\n\n# user\n${request.user}\n\n# output\n${text}\n` +
        (error ? `\n# error\n${entry.error}\n` : ''),
    )
  }
  if (replayDir) {
    const file = path.join(replayDir, 'raw', `${label}.txt`)
    if (!fs.existsSync(file)) {
      const error = new Error(`回放缺少 ${label}.txt：分段或提示词已变，历史输出不可比`)
      record(error)
      throw error
    }
    const body = fs.readFileSync(file, 'utf8')
    const marker = body.indexOf('\n# output\n')
    const tail = marker < 0 ? '' : body.slice(marker + '\n# output\n'.length)
    const errorAt = tail.indexOf('\n# error\n')
    text = (errorAt < 0 ? tail : tail.slice(0, errorAt)).trim()
    record()
    return text
  }
  try {
    for await (const chunk of gatewayFor('compile').stream({
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      tools: [],
      signal: request.signal ?? new AbortController().signal,
      task: 'compile',
      // 与 phase2 的抽取端口同口径：只有 concepts 继承任务默认思考。
      thinking: request.stage === 'concepts' ? undefined : false,
    })) {
      if (chunk.type === 'text') {
        if (firstTextMs === null) firstTextMs = Date.now() - started
        lastTextMs = Date.now() - started
        text += chunk.text
      }
      // 网关发的是扁平字段，不是嵌套 usage 对象；读错会让所有调用的 token 明细恒为 null。
      if (chunk.type === 'usage') {
        usage = { inputTokens: chunk.inputTokens, outputTokens: chunk.outputTokens }
      }
    }
  } catch (error) {
    record(error)
    throw error
  }
  record()
  return text
}

const pairKey = (left, right) => {
  const a = normalizeConceptKey(left)
  const b = normalizeConceptKey(right)
  return a < b ? `${a}|${b}` : `${b}|${a}`
}
const orderedKey = (left, right) => `${normalizeConceptKey(left)}|${normalizeConceptKey(right)}`

const plan = {
  model: MODEL,
  baseUrl: BASE_URL,
  depth,
  bookDir,
  replay: replayDir ? path.resolve(replayDir) : null,
  gold: path.relative(repoRoot, goldPath),
  chapters: chapters.map((chapter) => ({
    index: chapter.index,
    title: chapter.title,
    chars: chapter.text.length,
    anchors: chapter.anchors.length,
    sourceFile: chapter.sourceFile,
  })),
  scope: {
    goldConcepts: goldConcepts.length,
    goldRelations: goldRelations.length,
    goldRelationsByType: goldRelations.reduce((acc, item) => {
      const key = item.type ?? '（管线无此类型）'
      acc[key] = (acc[key] ?? 0) + 1
      return acc
    }, {}),
    goldMentions: goldMentions.length,
    fullBookGold: { concepts: gold.concepts.length, relations: gold.relations.length },
  },
  shortcuts: [
    '锚点为 markdown 段落合成的 cfi 形状字符串，偏移真实；非 epub DOM 生成的真 CFI。',
    '双链按成品 epub 的渲染规则替换为目标章显示名。',
    '章标题用真值净名（如「ReAct」），应用实际用 epub 目录标签（如「9　ReAct：最经典的 Agent 循环」）。'
      + '净名会与模型抽出的同名概念合并，目录标签不会，故本 harness 测不出章标题实体劈裂，概念/关系召回相对应用偏乐观。',
    '只编译选中章节，真值范围随之收缩为「断言写在这些章节里」的关系。',
  ],
}

fs.mkdirSync(path.join(outDir, 'raw'), { recursive: true })
fs.writeFileSync(path.join(outDir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`)

process.stdout.write(
  [
    `模型 ${MODEL} @ ${BASE_URL}　深度 ${depth}`,
    ...(replayDir ? [`回放 ${path.resolve(replayDir)} 的原始输出，不调模型；耗时与 token 非真实值`] : []),
    `章节 ${chapters.length} 个：${chapters.map((c) => `${c.index}·${c.title}(${c.text.length}字)`).join('、')}`,
    `真值范围：概念 ${goldConcepts.length}，关系 ${goldRelations.length}（全书 ${gold.relations.length}），提及 ${goldMentions.length}`,
    `产物 ${outDir}`,
  ].join('\n') + '\n',
)

if (dryRun) {
  process.stdout.write('--dry-run：只输出计划，未调用模型。\n')
  process.exit(0)
}

const started = Date.now()
const previous = rescore
  ? JSON.parse(fs.readFileSync(path.join(outDir, 'report.json'), 'utf8'))
  : null
const result = rescore
  ? JSON.parse(fs.readFileSync(path.join(outDir, 'pipeline-result.json'), 'utf8'))
  : await runCompilePipeline(
      {
        jobId: `extract-eval-${stamp}`,
        bookId: 'agent-book',
        version: 1,
        depth,
        chapters: chapters.map(({ sourceFile, ...chapter }) => chapter),
        bookTitle: 'Agent 开发工程 v1.9',
      },
      {
        extract: complete,
        resolveAnchor: (cfi) => anchorChapter.has(cfi),
        now: () => Date.now(),
      },
    )
const elapsedMs = rescore ? previous.elapsedMs : Date.now() - started

/**
 * 同一实体在书里写法不止一种，合并后规范名取「证据条数最多」的那条
 * （entities.ts 的 mergeEntities），章标题实体常输给正文概念：
 * 真值写「Agent Skills 生态」，管线规范名是「Agent Skills」。
 * 真值只认自己的写法，按名字硬比会把正确端点判成未命中。
 * 这里把管线自己声明的「这些名字是同一实体」接到真值概念上，严格口径另行保留。
 */
const goldKeyToName = new Map()
for (const concept of gold.concepts) {
  for (const alias of [concept.name, ...(concept.aliases ?? [])]) {
    const key = normalizeConceptKey(alias)
    if (key && !goldKeyToName.has(key)) goldKeyToName.set(key, concept.name)
  }
}
const identityAliases = {}
for (const entity of result.entities) {
  const names = [entity.canonicalName, ...(entity.aliases ?? [])].filter(Boolean)
  const goldName = names.map((name) => goldKeyToName.get(normalizeConceptKey(name))).find(Boolean)
  if (!goldName) continue
  identityAliases[goldName] = [...new Set([...(identityAliases[goldName] ?? []), ...names])]
}
const scoringAliasTable = {}
for (const concept of gold.concepts) {
  scoringAliasTable[concept.name] = [
    ...new Set([...(concept.aliases ?? []), ...(identityAliases[concept.name] ?? [])]),
  ]
}

const entityName = new Map(result.entities.map((entity) => [entity.id, entity.canonicalName]))
const predictedConcepts = result.concepts.map((concept) => concept.name)
const predictedRelations = result.relations.map((relation) => ({
  src: entityName.get(relation.srcEntityId) ?? relation.srcEntityId,
  dst: entityName.get(relation.dstEntityId) ?? relation.dstEntityId,
  type: relation.type,
}))

const conceptMetrics = evaluateConceptExtraction(goldConcepts, predictedConcepts, { aliases: scoringAliasTable })
const relationMetrics = evaluateRelationExtraction(goldRelations, predictedRelations, { aliases: scoringAliasTable })
/** 严格口径：只用真值自带别名，不吃管线合并声明，便于看清身份归并贡献了多少分。 */
const strictConceptMetrics = evaluateConceptExtraction(goldConcepts, predictedConcepts, { aliases: aliasTable })
const strictRelationMetrics = evaluateRelationExtraction(goldRelations, predictedRelations, { aliases: aliasTable })

/**
 * 未命中的预测分档。注意「真值未覆盖」不等于「模型编造」：
 * 真值按设计排除了知识域导航页，并把散文里的断言降级为提及，
 * 因此模型从散文或指向导航页的正确抽取也会落在这一档，须回查原文再判。
 */
const mentionUnordered = new Set(goldMentions.map((item) => pairKey(item.src, item.dst)))
const mentionOrdered = new Set(goldMentions.map((item) => orderedKey(item.src, item.dst)))
const goldUnordered = new Set(goldRelations.map((item) => pairKey(item.src, item.dst)))
const goldOrdered = new Set(goldRelations.map((item) => orderedKey(item.src, item.dst)))
const unmatched = relationMetrics.extra.map((item) => {
  const unordered = pairKey(item.src, item.dst)
  const ordered = orderedKey(item.src, item.dst)
  const bucket =
    goldUnordered.has(unordered) || goldOrdered.has(ordered)
      ? '真值同端点已命中'
      : mentionUnordered.has(unordered) || mentionOrdered.has(ordered)
        ? '作者提过未断言'
        : '真值未覆盖'
  return { ...item, bucket }
})
const extraBuckets = unmatched.reduce((acc, item) => {
  acc[item.bucket] = (acc[item.bucket] ?? 0) + 1
  return acc
}, {})

/**
 * 关系召回分层。总召回把三类不可测样本混进分母，会低估抽取质量：
 *   词表缺口——真值 type 为 null 或不在管线八种偏好类型内，且提示词明写
 *     「无法归入以上关系类型时不要输出」，拒绝输出是正确行为。
 *     协作/风险/扩展已进词表，当前真值 33 条全部可表达，此档应为空。
 *   批外章节未编——跨章 Related 的端点章不在本次批次里，清单只能标「不要连」，
 *     模型沉默是正确行为；要测它得把端点章一并编译。
 *   阶段失败阻断——断言所在章的概念/关系阶段失败，模型没拿到那段正文。
 * 只有类型可表达、端点章在批次内且相关阶段跑完的样本才计入可测召回。
 */
const EXPRESSIBLE_TYPES = new Set(['前置', '包含', '对比', '因果', '应用', '协作', '风险', '扩展'])
const chapterIdByOrder = new Map(chapters.map((chapter) => [chapter.index, chapter.id]))
const selectedOrders = new Set(selected.map((concept) => concept.order))
const orderByConceptKey = new Map()
for (const concept of gold.concepts) {
  for (const name of [concept.name, ...(concept.aliases ?? [])]) {
    const key = normalizeConceptKey(name)
    if (key && !orderByConceptKey.has(key)) orderByConceptKey.set(key, concept.order)
  }
}

/** 失败后重试成功的段不算阻断；只有始终没跑成的段才让模型拿不到正文。 */
const succeededSegments = new Set()
const succeededStages = new Set()
for (const call of rescore ? previous.calls : calls) {
  const chapterId = chapterIdByOrder.get(call.chapter)
  const segmentIndex = Number(call.segment.split('/')[0]) - 1
  succeededSegments.add(`${chapterId}|${call.stage}|${segmentIndex}`)
  succeededStages.add(`${chapterId}|${call.stage}`)
}
const blockedStages = new Map()
for (const failure of result.failures) {
  if (failure.stage !== 'concepts' && failure.stage !== 'relations') continue
  if (succeededSegments.has(`${failure.chapterId}|${failure.stage}|${failure.segmentIndex}`)) continue
  const partial = succeededStages.has(`${failure.chapterId}|${failure.stage}`)
  const list = blockedStages.get(failure.chapterId) ?? []
  list.push(`${failure.stage} 段${failure.segmentIndex}${partial ? '（同阶段其他段已成功）' : '（该阶段全段失败）'}`)
  blockedStages.set(failure.chapterId, list)
}
const verifyDegradedChapters = new Set(
  result.failures.filter((item) => item.stage === 'verify').map((item) => item.chapterId),
)
const orderBySourceFile = new Map(gold.concepts.map((concept) => [concept.sourceFile, concept.order]))
const missedIds = new Set(relationMetrics.missed.map((item) => item.id))

const strata = goldRelations.map((relation) => {
  const order = orderBySourceFile.get(relation.sourceFile)
  const chapterId = chapterIdByOrder.get(order)
  const blocked = blockedStages.get(chapterId) ?? []
  // 端点所在章不在本批次时，清单只会写「不要连」，模型沉默不算漏抽。
  const outsideOrders = [relation.src, relation.dst]
    .map((name) => orderByConceptKey.get(normalizeConceptKey(name)))
    .filter((value) => Number.isFinite(value) && !selectedOrders.has(value))
  const bucket =
    relation.type === null || !EXPRESSIBLE_TYPES.has(relation.type)
      ? '词表缺口'
      : outsideOrders.length > 0
        ? '批外章节未编'
        : blocked.length > 0
          ? '阶段失败阻断'
          : '可测'
  return {
    id: relation.id,
    chapter: order,
    src: relation.src,
    dst: relation.dst,
    label: relation.label,
    type: relation.type,
    bucket,
    outsideOrders,
    matched: !missedIds.has(relation.id),
    blockedStages: blocked,
    verifyDegraded: verifyDegradedChapters.has(chapterId),
  }
})
const strataCounts = strata.reduce((acc, item) => {
  acc[item.bucket] = (acc[item.bucket] ?? 0) + 1
  return acc
}, {})
const measurable = strata.filter((item) => item.bucket === '可测')
const measurableMatched = measurable.filter((item) => item.matched).length
const measurableRecall = measurable.length === 0 ? null : measurableMatched / measurable.length

const report = {
  schemaVersion: 1,
  kind: 'agent-book-extraction-run',
  generatedAt: new Date().toISOString(),
  rescored: rescore,
  plan,
  elapsedMs,
  calls: rescore ? previous.calls : calls,
  pipeline: {
    report: result.report,
    failures: result.failures,
    discarded: result.discarded.length,
    needsReview: result.needsReview.length,
    reviewMerges: result.reviewMerges.length,
    entities: result.entities.length,
    pages: result.pages.length,
    pendingPages: result.pendingPages.length,
    adjudication: result.adjudication,
  },
  concepts: {
    gold: conceptMetrics.gold,
    predicted: conceptMetrics.predicted,
    matched: conceptMetrics.matched,
    recall: conceptMetrics.recall,
    missed: conceptMetrics.missed,
    extraCount: conceptMetrics.extra.length,
    note: '真值每章一个概念，非穷举清单；额外概念不判误报，精确率不适用。',
    extraSample: conceptMetrics.extra.slice(0, 40),
    strict: {
      matched: strictConceptMetrics.matched,
      recall: strictConceptMetrics.recall,
      missed: strictConceptMetrics.missed,
    },
  },
  relations: {
    gold: relationMetrics.gold,
    predicted: relationMetrics.predicted,
    matched: relationMetrics.matched,
    recall: relationMetrics.recall,
    strata: {
      counts: strataCounts,
      measurable: measurable.length,
      measurableMatched,
      measurableRecall,
      items: strata,
      note: '总召回含不可测样本：词表缺口是管线按提示词正确拒绝，批外章节未编是端点章不在本批次、清单只能标「不要连」，阶段失败阻断是模型没拿到断言正文。可测召回才是抽取质量口径，样本量小时不足以评质量。',
    },
    typeChecked: relationMetrics.typeChecked,
    typeCorrect: relationMetrics.typeCorrect,
    typeAccuracy: relationMetrics.typeAccuracy,
    reversed: relationMetrics.reversed,
    byLabel: relationMetrics.byLabel,
    missed: relationMetrics.missed,
    extraBuckets,
    unmatched,
    note: '真值非穷举：知识域导航页按设计排除、散文断言降级为提及，故「真值未覆盖」不等于编造，须回查原文；以召回与分档为主，精确率仅供参考。',
    precisionRaw: relationMetrics.precision,
    strict: {
      matched: strictRelationMetrics.matched,
      recall: strictRelationMetrics.recall,
      missed: strictRelationMetrics.missed.map((item) => item.id),
    },
  },
  identity: {
    links: Object.entries(identityAliases).map(([name, names]) => ({ gold: name, names })),
    note: '评分把管线合并声明里的同义名接到真值概念上（同一实体、不同写法）；严格口径见 concepts.strict / relations.strict，两者差值即身份归并的贡献。',
  },
  predicted: { concepts: predictedConcepts, relations: predictedRelations },
}

fs.writeFileSync(path.join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
if (!rescore) {
  fs.writeFileSync(
    path.join(outDir, 'pipeline-result.json'),
    `${JSON.stringify({ ...result, pages: result.pages.map((page) => page.path) }, null, 2)}\n`,
  )
}

const pct = (value) => `${(value * 100).toFixed(1)}%`
const callCount = rescore ? previous.calls.length : calls.length
process.stdout.write(
  [
    '',
    `${rescore ? '重打分（未调模型）　' : ''}耗时 ${(elapsedMs / 1000).toFixed(1)}s，模型调用 ${callCount} 次`,
    `概念召回 ${conceptMetrics.matched}/${conceptMetrics.gold} = ${pct(conceptMetrics.recall)}（另抽出 ${conceptMetrics.extra.length} 个真值外概念，不判误报）`,
    `  未命中：${conceptMetrics.missed.join('、') || '无'}　严格口径 ${strictConceptMetrics.matched}/${strictConceptMetrics.gold}`,
    `关系总召回 ${relationMetrics.matched}/${relationMetrics.gold} = ${pct(relationMetrics.recall)}（含不可测样本，仅参考）　方向写反 ${relationMetrics.reversed}　严格口径 ${strictRelationMetrics.matched}/${strictRelationMetrics.gold}`,
    ...(Object.keys(identityAliases).length
      ? [
          `  身份归并 ${Object.entries(identityAliases)
            .map(([name, names]) => `${name}＝${names.filter((alias) => alias !== name).join('/')}`)
            .join('；')}`,
        ]
      : []),
    `  分层 ${JSON.stringify(strataCounts)}`,
    `  可测召回 ${measurableMatched}/${measurable.length}${measurableRecall === null ? '（无可测样本）' : ` = ${pct(measurableRecall)}`}`,
    ...strata
      .filter((item) => item.bucket !== '可测')
      .map(
        (item) =>
          `    ${item.id} ch${item.chapter} ${item.src}→${item.dst} [${item.label}] ${item.bucket}${item.outsideOrders.length ? `：端点章 ${item.outsideOrders.join('、')} 不在批次` : ''}${item.blockedStages.length ? `：${item.blockedStages.join('、')}` : ''}`,
      ),
    `类型准确率 ${relationMetrics.typeCorrect}/${relationMetrics.typeChecked} = ${pct(relationMetrics.typeAccuracy)}`,
    `  分组召回 ${relationMetrics.byLabel.map((item) => `${item.label} ${item.matched}/${item.gold}`).join('、')}`,
    `  未命中预测分档 ${JSON.stringify(extraBuckets)}`,
    `管线：实体 ${result.entities.length}，复核 ${result.needsReview.length}，丢弃 ${result.discarded.length}，失败 ${result.failures.length}，wiki 页 ${result.pages.length}`,
    `报告 ${path.join(outDir, 'report.json')}`,
  ].join('\n') + '\n',
)