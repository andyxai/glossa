import { spawn } from 'node:child_process'
import profiles from '../../apps/desktop/platform-profiles.json' with { type: 'json' }

async function* unzipChunks(args) {
  const child = spawn('unzip', args, { stdio: ['ignore', 'pipe', 'ignore'] })
  const finished = new Promise((resolve) => {
    child.once('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
  })
  yield* child.stdout
  if (!(await finished)) throw new Error('unzip failed')
}

export async function inspectAndroidProfile(archive, unzip = unzipChunks) {
  const result = { verified: false, forbiddenEntries: [], forbiddenNative: [] }
  const listing = []
  try {
    for await (const chunk of unzip(['-Z1', archive])) listing.push(chunk)
  } catch {
    return result
  }
  const entries = Buffer.concat(listing).toString('utf8').trim().split(/\r?\n/)
  const patterns = profiles.android.forbiddenArchiveEntries.map(
    (pattern) => new RegExp(pattern, 'i'),
  )
  result.forbiddenEntries = entries.filter((entry) =>
    patterns.some((pattern) => pattern.test(entry)),
  )
  const native = entries.filter((entry) => /(?:^|\/)lib\/[^/]+\/libglossa_lib\.so$/.test(entry))
  const markers = profiles.android.forbiddenNativeMarkers
  const overlap = Math.max(0, ...markers.map((marker) => Buffer.byteLength(marker) - 1))
  result.verified = native.length > 0
  for (const entry of native) {
    const remaining = new Set(markers)
    let tail = Buffer.alloc(0)
    try {
      for await (const chunk of unzip(['-p', archive, entry])) {
        if (!remaining.size) continue
        const block = Buffer.concat([tail, chunk])
        for (const marker of remaining) {
          if (!block.includes(marker)) continue
          result.forbiddenNative.push(entry + ': ' + marker)
          remaining.delete(marker)
        }
        tail = block.subarray(Math.max(0, block.length - overlap))
      }
    } catch {
      result.verified = false
    }
  }
  return result
}
