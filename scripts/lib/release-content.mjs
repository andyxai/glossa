import path from 'node:path'

export const androidAbis = {
  aarch64: 'arm64-v8a',
  armv7: 'armeabi-v7a',
  i686: 'x86',
  x86_64: 'x86_64',
}

export const macArchitectures = {
  'aarch64-apple-darwin': ['arm64'],
  'x86_64-apple-darwin': ['x86_64'],
  'universal-apple-darwin': ['arm64', 'x86_64'],
}

const dictionaries = {
  all: ['cedict.sqlite3', 'wordnet.sqlite3'],
  en: ['wordnet.sqlite3'],
  zh: ['cedict.sqlite3'],
  none: [],
}

export function dictionaryFiles(selection) {
  if (!Object.hasOwn(dictionaries, selection)) {
    throw new Error('--dictionaries 支持 all、en、zh、none')
  }
  return dictionaries[selection]
}

export function packageResources(resources, selection) {
  const files = dictionaryFiles(selection)
  if (selection === 'all') return resources
  return resources.flatMap((resource) =>
    resource === 'resources/dicts/*' ? files.map((name) => `resources/dicts/${name}`) : [resource],
  )
}

export function sameEntries(actual, expected) {
  return [...actual].sort().join('\n') === [...expected].sort().join('\n')
}

export function androidContents(zipInfo) {
  const summary = { bytesByGroup: {}, architectures: [], dictionaries: [] }
  for (const line of zipInfo.split('\n')) {
    // Info-ZIP long listing: permissions, version, host, size, attrs, compressed size,
    // method, date, time, filename. The filename can contain spaces.
    const entry = /^\S+\s+\S+\s+\S+\s+\d+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(line)
    if (!entry || entry[2].endsWith('/')) continue
    const [, bytes, name] = entry
    const abi = /^(?:base\/)?lib\/([^/]+)\//.exec(name)?.[1]
    const dictionary = /^(?:base\/)?assets\/resources\/dicts\/([^/]+\.sqlite3)$/.exec(name)?.[1]
    if (abi && !summary.architectures.includes(abi)) summary.architectures.push(abi)
    if (dictionary) summary.dictionaries.push(dictionary)
    const group = abi ? `native/${abi}` : dictionary ? 'dictionaries' : 'other'
    summary.bytesByGroup[group] = (summary.bytesByGroup[group] ?? 0) + Number(bytes)
  }
  return summary
}

export function macContents(app, executable, treeBytes, readdir) {
  const contents = path.join(app, 'Contents')
  const dictDir = path.join(contents, 'Resources/resources/dicts')
  const dictBytes = treeBytes(dictDir)
  const nativeBytes = treeBytes(executable)
  return {
    dictionaries: readdir(dictDir).filter((entry) => entry.endsWith('.sqlite3')),
    bytesByGroup: {
      native: nativeBytes,
      dictionaries: dictBytes,
      other: treeBytes(app) - nativeBytes - dictBytes,
    },
  }
}
