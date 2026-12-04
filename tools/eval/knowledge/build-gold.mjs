#!/usr/bin/env node
/**
 * 从 Agent 撰写的书稿构建抽取评测真值。
 *
 * 书稿每章一个概念，章内 [[双链]] 后面跟一句关系说明（「— 长任务搭档」），
 * 这是作者自己标的关系，可当概念/关系抽取的真值。
 *
 * 分层：上下文断言了语义的进 relations（应当被抽出）；裸引用进 mentions
 * （管线提示词明确禁止把并列提及当关系，混入召回会冤枉模型）。
 *
 * 用法：
 *   GLOSSA_BOOK_CORPUS=/path/to/书仓根 node tools/eval/knowledge/build-gold.mjs
 *   node tools/eval/knowledge/build-gold.mjs --book-dir /path/to/md --out /path/gold.json
 *
 * 书稿是仓外输入、不随本仓分发，照 GLOSSA_MD_FOLDER 的做法用环境变量注入。
 * 写进真值的 bookDir 是相对书仓根的子路径，不含本机绝对路径。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const repoRoot = path.resolve(here, '..', '..', '..')

/** 真值对应的书，相对书仓根（GLOSSA_BOOK_CORPUS）的子路径。 */
const CORPUS_BOOK = 'knowladge/书籍/agent-kaifa-gongcheng'
const corpusRoot = process.env.GLOSSA_BOOK_CORPUS ?? ''
const DEFAULT_OUT = path.join(here, 'fixtures', 'agent-book-extraction.json')

const argv = process.argv.slice(2)
const argOf = (name, fallback) => {
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === name) return argv[index + 1]
    if (argv[index].startsWith(`${name}=`)) return argv[index].slice(name.length + 1)
  }
  return fallback
}
const bookDirArg = argOf('--book-dir', corpusRoot ? path.join(corpusRoot, CORPUS_BOOK) : '')
if (!bookDirArg) {
  process.stderr.write('未指定书稿目录：设 GLOSSA_BOOK_CORPUS 指向书仓根目录，或用 --book-dir 指向该书的 markdown 目录。\n')
  process.exit(1)
}
const bookDir = path.resolve(bookDirArg)
const outPath = path.resolve(argOf('--out', DEFAULT_OUT))
// 原文摘录只在本地诊断时带上；入库夹具只留结构事实与出处指针。
const withEvidence = argv.includes('--with-evidence')

if (!fs.existsSync(bookDir)) {
  process.stderr.write(`书稿目录不存在：${bookDir}\n检查 GLOSSA_BOOK_CORPUS 是否指向书仓根，或用 --book-dir 指向 Agent 书稿的 markdown 目录。\n`)
  process.exit(1)
}

const stripMd = (text) => text.replace(/\*\*/g, '').replace(/`/g, '').replace(/\s+/g, ' ').trim()

/**
 * 上下文 → 关系语义。顺序即优先级，与书稿关联段落的写法对齐。
 * type=null 表示管线的八种偏好类型表达不了，只参与存在性评测。
 *
 * 只在「去掉双链目标名之后的散文」上匹配：目标名里的「基础」「对比」等字
 * 不是关系断言，早期版本据此把整张路由表判成了前置与对比。
 *
 * reverse：作者写「[[X]] — …基础/载体」是在说 X 对本章的角色，
 * 因此前置/应用的箭头是 X → 本章，不是本章 → X。
 */
const LABEL_RULES = [
  { label: '归属', pattern: /所属知识域|所属层|所属篇|知识域/, type: '包含', direction: 'directed', reverse: true },
  { label: '前置', pattern: /依赖|前提|先读|基础(?!设施)|前置/, type: '前置', direction: 'directed', reverse: true },
  { label: '对比', pattern: /对比|区别|差异|替代|versus|\bvs\b/i, type: '对比', direction: 'symmetric' },
  { label: '协作', pattern: /衔接|配合|搭档|联动|协同|搭配|组合/, type: '协作', direction: 'symmetric' },
  { label: '实现', pattern: /载体|实现|落地|工程化|落到/, type: '应用', direction: 'directed', reverse: true },
  { label: '扩展', pattern: /扩展|延伸|补充|补足|深入/, type: '扩展', direction: 'symmetric' },
  { label: '风险', pattern: /失败|风险|坑|陷阱|反例|失控|过载|合规/, type: '风险', direction: 'symmetric' },
]

/** 被否定的断言不是真值：「不需要先掌握 X」不能推出前置关系。 */
const NEGATION = /不需要|不必|无需|不用先|不能|不是|并非|不构成|不算|无须/

/** 少数句子反过来写明「本章是目标的前置/基础」，此时不反向。 */
const SELF_IS_SOURCE = /本文[^。]{0,12}是其(前置|基础)|本章[^。]{0,12}是其(前置|基础)|是[^。]{0,20}(方法论基础|共性基础)/

/**
 * 只有作者显式的关系段落才产出带类型真值。正文散文里的「落地」「基础」
 * 大量用于生产实践、小节名（§落地第一坑）与状态表（落地中），
 * 靠词面判关系会稳定误判，因此散文一律降为提及。
 */
const isRelationSection = (section) => /^Related$/i.test(section) || /关系|关联/.test(section)

/** 参考文献段落不是概念关系。 */
const isBibliography = (section) => /^Sources$/i.test(section) || /参考文献|资料来源/.test(section)

/** 作者写角色的句式：[[目标]] — 角色说明。表格与句内引用没有这个破折号。 */
const ROLE_SYNTAX = /\[\[[^\]]+\]\]\s*[—–-]\s*\S/

const labelOf = (context) => {
  for (const rule of LABEL_RULES) {
    const match = rule.pattern.exec(context)
    if (!match) continue
    // 只看命中词前后的窗口，避免跨句否定误伤同段其他关系。
    const window = context.slice(Math.max(0, match.index - 24), match.index + 24)
    if (NEGATION.test(window)) return { label: '引用', type: null, direction: 'symmetric', downgraded: 'negated' }
    const reverse = rule.reverse && !SELF_IS_SOURCE.test(context)
    return { ...rule, reverse, downgraded: null }
  }
  return { label: '引用', type: null, direction: 'symmetric', downgraded: null }
}

const parseChapter = (file) => {
  const raw = fs.readFileSync(path.join(bookDir, file), 'utf8')
  const comment = raw.match(/篇：\s*(.*?)\s+章：\s*(\d+)/)
  const frontMatter = raw.match(/^---\n([\s\S]*?)\n---/m)?.[1] ?? ''
  const yamlTitle = frontMatter.match(/^title:\s*"?(.*?)"?\s*$/m)?.[1]?.trim() ?? ''
  const docType = frontMatter.match(/^type:\s*(\S+)\s*$/m)?.[1]?.trim() ?? ''
  const tags = (frontMatter.match(/^tags:\s*\[(.*?)\]/m)?.[1] ?? '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
  const h1 = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? ''
  const fileTitle = file.replace(/\.md$/, '').replace(/^\d+-\s*/, '').trim()
  const title = yamlTitle || h1 || fileTitle
  const code = title.match(/^(L\d+-\d+)/)?.[1] ?? ''
  const name = title.replace(/^L\d+-\d+\s*[·:：-]\s*/, '').trim() || title
  const altName = fileTitle.replace(/_/g, '/')
  // 作者把英文名写在 H1 括号里（「# 上下文工程（Context Engineering）」），管线照抽，
  // 真值不收就判未命中。只收纯拉丁名：CJK 括号是范围说明（「含熔断与审批阈值」）
  // 或流派列举（「Trace2Skill / EvoSkill / SkillOpt」），不是章名别名。
  const paren = /[（(]([^）)]+)[）)]/.exec(h1)?.[1]?.trim() ?? ''
  const latinAlias =
    /[A-Za-z]/.test(paren) &&
    !/[぀-ヿ㐀-䶿一-鿿]/.test(paren) &&
    !paren.includes('/')
      ? paren
      : ''
  const order = Number(comment?.[2] ?? file.match(/^(\d+)/)?.[1] ?? 0)
  const body = raw
    .replace(/^---\n[\s\S]*?\n---\n?/m, '')
    .replace(/^<!--[\s\S]*?-->\s*/m, '')

  const links = []
  let section = '正文'
  for (const line of body.split('\n')) {
    if (/^##\s+/.test(line)) section = stripMd(line.replace(/^##\s+/, ''))
    if (isBibliography(section)) continue
    // 负向前瞻排除 ![[...]] 图片与附件嵌入
    const found = [...line.matchAll(/(?<!!)\[\[([^\]]+)\]\]/g)]
    // 一行三个以上链接的表格是路线/索引表，不是关系断言。
    const routingTable = /^\s*\|/.test(line) && found.length >= 3
    // 判据文本剥掉双链本身：目标名里的「基础」「对比」不是关系语义。
    const cue = stripMd(line.replace(/(?<!!)\[\[[^\]]+\]\]/g, ' '))
    const relationSection = isRelationSection(section)
    const roleSyntax = ROLE_SYNTAX.test(line)
    for (const match of found) {
      const inner = match[1]
      if (inner.startsWith('#')) continue
      const [targetRaw, alias] = inner.split('|')
      const target = targetRaw.split('#')[0].trim()
      if (!target || /\.(svg|png|jpe?g|webp|gif|pdf|mp4)$/i.test(target)) continue
      links.push({
        target,
        alias: alias?.trim() ?? '',
        context: stripMd(line),
        cue,
        routingTable,
        relationSection,
        roleSyntax,
        section,
      })
    }
  }

  const aliases = [
    ...new Set(
      [title, name, altName, code, code ? `${code}-${name}` : '', fileTitle, latinAlias]
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ]
  return { file, title, name, code, order, docType, tags, aliases, links }
}

const allChapters = fs
  .readdirSync(bookDir)
  .filter((file) => file.endsWith('.md'))
  .map(parseChapter)
  .sort((left, right) => left.order - right.order || left.file.localeCompare(right.file))

/**
 * 只有概念章进真值：topic/comparison 是总览与横向对比页，正文是路线表，
 * 管线提示词明确禁止把章节安排当概念关系，收进来会直接污染召回。
 * 缺 type 的章按内容章处理，但带 navigation 标签的一律排除。
 */
const isConceptChapter = (chapter) =>
  !chapter.tags.includes('navigation') &&
  (chapter.docType === 'concept' || chapter.docType === '')

/**
 * 题库/速查/术语表是学习材料而非知识点。管线提示词明确拒绝连向这类书籍栏目，
 * 真值集必须同口径，否则会把管线的正确行为判成漏召。
 */
const STUDY_MATERIAL = /题库|八股|速查|术语表|工具箱|思考题|习题/

const isStudyMaterial = (chapter) => STUDY_MATERIAL.test(chapter.name)

const conceptChapters = allChapters.filter(isConceptChapter)
const chapters = conceptChapters.filter((chapter) => !isStudyMaterial(chapter))
const excludedChapters = allChapters
  .filter((chapter) => !isConceptChapter(chapter))
  .map((chapter) => ({ file: chapter.file, reason: chapter.docType || '（缺 type）' }))
const studyMaterialChapters = conceptChapters
  .filter(isStudyMaterial)
  .map((chapter) => ({ file: chapter.file, name: chapter.name }))

const normalizeKey = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[《》「」『』"'“”‘’()（）[\]【】]/g, '')
    .replace(/[\s·:：\-—_/、，,。.!！?？;；+&*`\\]/g, '')

/** id 取语义键哈希：新增一条提及不该让别的关系改号，否则跨 run 的漏抽清单对不上。 */
const stableId = (key) => `r${createHash('sha1').update(key).digest('hex').slice(0, 10)}`

/** 章名/编码/文件名都指向同一章；歧义别名保留首个，避免放大召回。 */
const targetIndex = new Map()
for (const chapter of chapters) {
  const canonical = chapter.name
  for (const alias of chapter.aliases) {
    const key = normalizeKey(alias)
    if (key && !targetIndex.has(key)) targetIndex.set(key, canonical)
  }
  const bare = normalizeKey(chapter.file.replace(/\.md$/, ''))
  if (bare && !targetIndex.has(bare)) targetIndex.set(bare, canonical)
}

const relations = []
const mentions = []
const seen = new Set()
const skipped = { layerOrExternal: 0, selfLoop: 0, duplicate: 0, contradiction: 0 }
const downgraded = { negated: 0, routingTable: 0, prose: 0, noRoleSyntax: 0 }

/** 带类型真值只认「关系段落 + 角色句式」；其余降为提及，不计入召回。 */
const ruleFor = (link) => {
  if (link.routingTable) return { label: '引用', type: null, direction: 'symmetric', downgraded: 'routingTable' }
  if (!link.relationSection) return { label: '引用', type: null, direction: 'symmetric', downgraded: 'prose' }
  if (!link.roleSyntax) return { label: '引用', type: null, direction: 'symmetric', downgraded: 'noRoleSyntax' }
  return labelOf(link.cue)
}

/** 同一对概念的有向关系不能两个方向都进真值，否则自相矛盾。 */
const directedSeen = new Map()

for (const chapter of chapters) {
  for (const link of chapter.links) {
    const dst = targetIndex.get(normalizeKey(link.target))
    if (!dst) {
      skipped.layerOrExternal += 1
      continue
    }
    const src = chapter.name
    if (normalizeKey(src) === normalizeKey(dst)) {
      skipped.selfLoop += 1
      continue
    }
    const rule = ruleFor(link)
    const srcKey = normalizeKey(rule.reverse ? dst : src)
    const dstKey = normalizeKey(rule.reverse ? src : dst)
    const pair = srcKey < dstKey ? `${srcKey}|${dstKey}` : `${dstKey}|${srcKey}`
    const key = rule.direction === 'symmetric' ? `${pair}|${rule.label}` : `${srcKey}|${dstKey}|${rule.label}`
    if (seen.has(key)) {
      skipped.duplicate += 1
      continue
    }
    if (rule.direction === 'directed') {
      const prior = directedSeen.get(pair)
      if (prior && prior !== `${srcKey}|${dstKey}`) {
        skipped.contradiction += 1
        continue
      }
      directedSeen.set(pair, `${srcKey}|${dstKey}`)
    }
    seen.add(key)
    if (rule.downgraded) downgraded[rule.downgraded] += 1
    const entry = {
      id: stableId(key),
      src: rule.reverse ? dst : src,
      dst: rule.reverse ? src : dst,
      label: rule.label,
      type: rule.type,
      direction: rule.direction,
      sourceFile: chapter.file,
      section: link.section,
    }
    if (withEvidence) entry.evidence = link.context.slice(0, 200)
    if (rule.label === '引用') mentions.push(entry)
    else relations.push(entry)
  }
}

const countBy = (items, pick) => {
  const out = {}
  for (const item of items) {
    const key = pick(item)
    out[key] = (out[key] ?? 0) + 1
  }
  return out
}

const gold = {
  schemaVersion: 1,
  kind: 'agent-book-extraction-gold',
  source: {
    bookDir: corpusRoot ? path.relative(corpusRoot, bookDir) : path.basename(bookDir),
    note: 'bookDir 相对 GLOSSA_BOOK_CORPUS（书仓根，仓外输入）；relations 为断言了语义的关系，mentions 为裸引用。',
  },
  concepts: chapters.map((chapter) => ({
    name: chapter.name,
    aliases: chapter.aliases,
    order: chapter.order,
    sourceFile: chapter.file,
  })),
  relations,
  mentions,
  stats: {
    chapters: chapters.length,
    concepts: chapters.length,
    relations: relations.length,
    mentions: mentions.length,
    relationsByLabel: countBy(relations, (item) => item.label),
    relationsByType: countBy(relations, (item) => item.type ?? '（管线无此类型）'),
    skipped,
    downgraded,
    excludedChapters,
    studyMaterialChapters,
  },
}

fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(gold, null, 2)}\n`)

const lines = [
  `真值集：${path.relative(repoRoot, outPath)}`,
  `  概念 ${gold.stats.concepts} 个（每章一个）`,
  `  语义关系 ${gold.stats.relations} 条 ${JSON.stringify(gold.stats.relationsByLabel)}`,
  `  裸引用 ${gold.stats.mentions} 条（不计入召回）`,
  `  类型分布 ${JSON.stringify(gold.stats.relationsByType)}`,
  `  丢弃 ${JSON.stringify(gold.stats.skipped)}`,
]
process.stdout.write(`${lines.join('\n')}\n`)