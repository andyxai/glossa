#!/usr/bin/env node
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const here = path.dirname(fileURLToPath(import.meta.url))
const manifestPath = path.join(here, 'manifest.json')
const { values } = parseArgs({ options: { cache: { type: 'string' }, output: { type: 'string' } } })
const cacheDir = path.resolve(values.cache ?? path.join(here, 'cache'))
const outputDir = path.resolve(
  values.output ?? path.join(here, '../../apps/desktop/src-tauri/resources/dicts'),
)

const WORDNET_FILES = ['data.noun', 'data.verb', 'data.adj', 'data.adv']
const POS_LABEL = { n: 'n.', v: 'v.', a: 'adj.', s: 'adj.', r: 'adv.' }
const WORDNET_ORDER = ['n.', 'v.', 'adj.', 'adv.']

const readTar = (buffer) => {
  const files = new Map()
  let cursor = 0
  while (cursor + 512 <= buffer.length) {
    const header = buffer.subarray(cursor, cursor + 512)
    if (header.every((byte) => byte === 0)) break
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim()
    const size = parseInt(sizeText || '0', 8)
    const type = String.fromCharCode(header[156] || 0)
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    const fullName = prefix ? `${prefix}/${name}` : name
    const dataStart = cursor + 512
    if (type === '0' || type === '\0' || type === '') {
      files.set(fullName, buffer.subarray(dataStart, dataStart + size))
    }
    cursor = dataStart + Math.ceil(size / 512) * 512
  }
  return files
}

const createEntries = (file) => {
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = DELETE;
    CREATE TABLE entries (
      headword TEXT PRIMARY KEY COLLATE NOCASE,
      body TEXT NOT NULL
    ) WITHOUT ROWID;
  `)
  const insert = db.prepare('INSERT OR IGNORE INTO entries (headword, body) VALUES (?, ?)')
  return {
    db,
    insert: (headword, body) => insert.run(headword, body),
  }
}

const splitWordnetLine = (line) => {
  const bar = line.indexOf('|')
  if (bar < 0) return null
  const gloss = line.slice(bar + 1).trim()
  const tokens = line.slice(0, bar).trim().split(/\s+/)
  if (tokens.length < 4) return null
  const pos = tokens[2]
  const count = parseInt(tokens[3], 16)
  if (!Number.isFinite(count) || count <= 0) return null
  const lemmas = []
  for (let index = 0; index < count; index += 1) {
    const word = tokens[4 + index * 2]
    if (!word) break
    lemmas.push(word.replace(/_/g, ' '))
  }
  return { pos, gloss, lemmas }
}

const buildWordnet = async (manifest, compressed) => {
  const archive = gunzipSync(compressed)
  const files = readTar(archive)
  const wanted = new Map()
  for (const name of WORDNET_FILES) {
    const match = [...files.keys()].find((key) => key.endsWith(name))
    if (!match) throw new Error(`${manifest.archive} 中缺少 ${name}`)
    wanted.set(name, files.get(match).toString('utf8'))
  }

  const entries = new Map()
  for (const name of WORDNET_FILES) {
    for (const line of wanted.get(name).split('\n')) {
      if (!line || line.startsWith('  ')) continue
      const parsed = splitWordnetLine(line)
      if (!parsed || !parsed.gloss) continue
      const label = POS_LABEL[parsed.pos] ?? ''
      const definition = label ? `${label} ${parsed.gloss}` : parsed.gloss
      for (const lemma of parsed.lemmas) {
        const key = lemma.toLowerCase()
        const current = entries.get(key) ?? { headword: lemma, lines: new Set() }
        current.lines.add(definition)
        entries.set(key, current)
      }
    }
  }

  const outPath = path.join(outputDir, manifest.output)
  await rm(outPath, { force: true })
  const database = createEntries(outPath)
  database.db.exec('BEGIN')
  for (const { headword, lines } of entries.values()) {
    const sorted = [...lines].sort(
      (left, right) =>
        WORDNET_ORDER.indexOf(left.slice(0, left.indexOf(' '))) -
        WORDNET_ORDER.indexOf(right.slice(0, right.indexOf(' '))),
    )
    database.insert(headword, sorted.join('\n'))
  }
  database.db.exec('COMMIT')
  database.db.close()
  return entries.size
}

const CEDICT_LINE = /^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\/(.*)\/$/

const buildCedict = async (manifest, compressed) => {
  const text = gunzipSync(compressed).toString('utf8')
  const entries = new Map()

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = CEDICT_LINE.exec(line)
    if (!match) continue
    const [, traditional, simplified, pinyin, definitions] = match
    const body = `拼音：${pinyin}\n释义：${definitions.split('/').join('；')}`
    for (const headword of new Set([traditional, simplified])) {
      const current = entries.get(headword) ?? { headword, lines: [] }
      current.lines.push(body)
      entries.set(headword, current)
    }
  }

  const outPath = path.join(outputDir, manifest.output)
  await rm(outPath, { force: true })
  const database = createEntries(outPath)
  database.db.exec('BEGIN')
  for (const { headword, lines } of entries.values()) {
    database.insert(headword, [...new Set(lines)].join('\n\n'))
  }
  database.db.exec('COMMIT')
  database.db.close()
  return entries.size
}

const main = async () => {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  const sources = await Promise.all(
    manifest.dictionaries.map(async (dictionary) => {
      const compressed = await readFile(path.join(cacheDir, dictionary.archive))
      if (createHash('sha256').update(compressed).digest('hex') !== dictionary.sha256) {
        throw new Error(`${dictionary.archive} 的 SHA-256 与源清单不符`)
      }
      return { dictionary, compressed }
    }),
  )
  await mkdir(outputDir, { recursive: true })
  for (const { dictionary, compressed } of sources) {
    const count =
      dictionary.id === 'wordnet'
        ? await buildWordnet(dictionary, compressed)
        : await buildCedict(dictionary, compressed)
    console.log(`生成 ${dictionary.output}：${count} 个词条`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
