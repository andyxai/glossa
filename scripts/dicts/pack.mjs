import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'

const here = path.dirname(fileURLToPath(import.meta.url))
const { values } = parseArgs({
  options: {
    input: { type: 'string' },
    output: { type: 'string' },
    version: { type: 'string' },
    'base-url': { type: 'string' },
  },
})
const { input, output, version, 'base-url': baseUrl } = values
if (!input || !output || !baseUrl || !/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  throw new Error(
    '使用 --input <词典目录> --output <新目录> --version X.Y.Z --base-url <版本化附件目录>',
  )
}
const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`)
if (
  base.username ||
  base.password ||
  base.search ||
  base.hash ||
  (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1'))
) {
  throw new Error('词典附件使用 HTTPS 或本机测试地址')
}

const { dictionaries } = JSON.parse(await readFile(path.join(here, 'manifest.json'), 'utf8'))
const licenses = {
  wordnet: 'wordnet-LICENSE.txt',
  cedict: 'cedict-ATTRIBUTION.txt',
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const destination = path.resolve(output)
await mkdir(path.dirname(destination), { recursive: true })
const staging = await mkdtemp(path.join(path.dirname(destination), '.dicts-'))

try {
  const packages = []
  const sums = []
  for (const dictionary of dictionaries) {
    const databasePath = path.join(input, dictionary.output)
    const database = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const { count } = database.prepare('SELECT COUNT(*) AS count FROM entries').get()
      if (count === 0) throw new Error(`${dictionary.title} 没有词条`)
    } finally {
      database.close()
    }
    const sqlite = await readFile(databasePath)
    const bytes = gzipSync(sqlite, { level: 9 })
    const filename = `${dictionary.id}-v${version}.sqlite3.gz`
    const licenseFile = `${dictionary.id}-v${version}-LICENSE.txt`
    await writeFile(path.join(staging, filename), bytes)
    await copyFile(
      path.join(here, '../licenses', licenses[dictionary.id]),
      path.join(staging, licenseFile),
    )
    sums.push(`${sha256(bytes)}  ${filename}`)
    packages.push({
      id: dictionary.id,
      version,
      url: new URL(filename, base).href,
      bytes: bytes.length,
      sha256: sha256(bytes),
      sqliteBytes: sqlite.length,
      sqliteSha256: sha256(sqlite),
      sourceSha256: dictionary.sha256,
      license: dictionary.license,
      licenseUrl: new URL(licenseFile, base).href,
    })
  }
  const catalog = JSON.stringify({ formatVersion: 1, packages }, null, 2) + '\n'
  await writeFile(path.join(staging, 'dictionary-catalog.json'), catalog)
  sums.push(`${sha256(catalog)}  dictionary-catalog.json`)
  await writeFile(path.join(staging, 'SHA256SUMS'), `${sums.join('\n')}\n`)
  await rename(staging, destination)
  console.log(destination)
} finally {
  await rm(staging, { recursive: true, force: true })
}
