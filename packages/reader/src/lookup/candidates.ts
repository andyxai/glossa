// 候选词与词形还原规则参考 Readest（AGPL-3.0）
// https://github.com/readest/readest/blob/main/apps/readest-app/src/services/dictionaries/lookupCandidates.ts

const CJK = /[\u3400-\u9fff]/

const IRREGULAR: Record<string, string> = {
  went: 'go',
  gone: 'go',
  goes: 'go',
  was: 'be',
  were: 'be',
  been: 'be',
  being: 'be',
  am: 'be',
  is: 'be',
  are: 'be',
  had: 'have',
  has: 'have',
  having: 'have',
  did: 'do',
  does: 'do',
  done: 'do',
  made: 'make',
  took: 'take',
  taken: 'take',
  came: 'come',
  saw: 'see',
  seen: 'see',
  said: 'say',
  got: 'get',
  gotten: 'get',
  ran: 'run',
  wrote: 'write',
  written: 'write',
  read: 'read',
  left: 'leave',
  felt: 'feel',
  found: 'find',
  thought: 'think',
  told: 'tell',
  became: 'become',
  began: 'begin',
  begun: 'begin',
  brought: 'bring',
  bought: 'buy',
  held: 'hold',
  kept: 'keep',
  meant: 'mean',
  met: 'meet',
  paid: 'pay',
  put: 'put',
  sat: 'sit',
  stood: 'stand',
  understood: 'understand',
  won: 'win',
  lost: 'lose',
  children: 'child',
  men: 'man',
  women: 'woman',
  people: 'person',
  feet: 'foot',
  teeth: 'tooth',
  mice: 'mouse',
  geese: 'goose',
}

const dedupe = (values: string[]): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    if (!value || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

const stripDiacritics = (word: string): string =>
  word.normalize('NFD').replace(/[\u0300-\u036f]/g, '')

const trimWord = (word: string): string => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

const dropDoubleConsonant = (stem: string): string => {
  if (stem.length < 3) return stem
  const last = stem[stem.length - 1]
  const previous = stem[stem.length - 2]
  return last && last === previous && !/[aeiou]/.test(last) ? stem.slice(0, -1) : stem
}

const inflections = (word: string): string[] => {
  const lower = word.toLowerCase()
  const forms: string[] = []
  if (IRREGULAR[lower]) forms.push(IRREGULAR[lower])
  if (lower.endsWith('ies') && lower.length > 3) forms.push(`${lower.slice(0, -3)}y`)
  if (lower.endsWith('ves') && lower.length > 3) {
    forms.push(`${lower.slice(0, -3)}f`, `${lower.slice(0, -3)}fe`)
  }
  if (lower.endsWith('ied') && lower.length > 3) forms.push(`${lower.slice(0, -3)}y`)
  if (lower.endsWith('ing') && lower.length > 4) {
    const stem = lower.slice(0, -3)
    forms.push(stem, `${stem}e`, dropDoubleConsonant(stem))
  }
  if (lower.endsWith('ed') && lower.length > 3) {
    const stem = lower.slice(0, -2)
    forms.push(stem, `${stem}e`, dropDoubleConsonant(stem))
  }
  if (lower.endsWith('ier') && lower.length > 4) forms.push(`${lower.slice(0, -3)}y`)
  if (lower.endsWith('iest') && lower.length > 5) forms.push(`${lower.slice(0, -4)}y`)
  if (lower.endsWith('er') && lower.length > 3) {
    const stem = lower.slice(0, -2)
    forms.push(stem, `${stem}e`, dropDoubleConsonant(stem))
  }
  if (lower.endsWith('est') && lower.length > 4) {
    const stem = lower.slice(0, -3)
    forms.push(stem, `${stem}e`, dropDoubleConsonant(stem))
  }
  if (lower.endsWith('es') && lower.length > 3) forms.push(lower.slice(0, -2))
  if (lower.endsWith('s') && !lower.endsWith('ss') && !lower.endsWith('es') && lower.length > 2) {
    forms.push(lower.slice(0, -1))
  }
  return forms.filter((form) => form.length > 1 && form !== lower)
}

export const lemmatize = (word: string): string[] => dedupe(inflections(word))

export const buildLookupCandidates = (raw: string): string[] => {
  const trimmed = raw.trim().normalize('NFC')
  if (!trimmed) return []
  const base = trimWord(trimmed) || trimmed
  const candidates: string[] = [trimmed, base]

  if (CJK.test(base)) {
    candidates.push(base.replace(/\s+/g, ''))
    for (const token of base.split(/\s+/)) {
      if (CJK.test(token)) candidates.push(token)
    }
  } else {
    candidates.push(base.toLowerCase())
    const ascii = stripDiacritics(base)
    candidates.push(ascii, ascii.toLowerCase())
    for (const form of [...candidates]) {
      for (const lemma of lemmatize(form)) candidates.push(lemma)
    }
  }

  return dedupe(candidates).slice(0, 16)
}

export const isLookupText = (raw: string): boolean => {
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 64 && !/\n/.test(trimmed)
}
