#!/usr/bin/env node
// 插件打包与签名工具；直接 `node scripts/plugin-pack.mjs <dir>` 运行。
// 摘要与签名消息必须与 apps/desktop/src-tauri/src/plugin_trust.rs 保持一致。

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { validatePluginManifestLocalization } from '../packages/plugin-api/src/localization.ts'

const SIGNATURE_FILE = 'signature.json'
const SIGNING_PREFIX = 'glossa-plugin-v1'
const EXCLUDED = new Set(['.DS_Store', 'node_modules', SIGNATURE_FILE])

const fail = (message) => {
  console.error(`plugin-pack: ${message}`)
  process.exit(1)
}

const parseArgs = (argv) => {
  const options = {
    dir: null,
    out: null,
    key: null,
    generateKey: null,
    publisher: 'dev',
    legacyI18n: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg.startsWith('--') && !options.dir) {
      options.dir = arg
      continue
    }
    if (arg === '--legacy-i18n') {
      options.legacyI18n = true
      continue
    }
    const value = argv[index + 1]
    if (arg === '--out') options.out = value
    else if (arg === '--key') options.key = value
    else if (arg === '--generate-key') options.generateKey = value
    else if (arg === '--publisher') options.publisher = value
    else fail(`未知参数：${arg}`)
    index += 1
  }
  if (!options.dir)
    fail(
      '用法：node scripts/plugin-pack.mjs <插件目录> [--out <zip>] [--key <pem>] [--generate-key <pem>] [--publisher <name>] [--legacy-i18n]',
    )
  return options
}

const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const base64url = (bytes) => Buffer.from(bytes).toString('base64url')

const comparePaths = (left, right) =>
  Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))

const collectFiles = (root, dir = root, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!EXCLUDED.has(entry.name)) collectFiles(root, full, out)
      continue
    }
    if (!entry.isFile() || EXCLUDED.has(entry.name)) continue
    const relative = path.relative(root, full).split(path.sep).join('/')
    out.push({ path: relative, bytes: fs.readFileSync(full) })
  }
  return out
}

const contentDigest = (files) => {
  const included = files
    .filter((file) => file.path !== SIGNATURE_FILE)
    .sort((left, right) => comparePaths(left.path, right.path))
  const outer = crypto.createHash('sha256')
  for (const file of included) {
    outer.update(Buffer.from(file.path, 'utf8'))
    outer.update(Buffer.from([0]))
    outer.update(Buffer.from(sha256Hex(file.bytes), 'utf8'))
    outer.update(Buffer.from([0]))
    outer.update(Buffer.from(String(file.bytes.length), 'utf8'))
    outer.update(Buffer.from('\n', 'utf8'))
  }
  return outer.digest('hex')
}

const signingMessage = (manifestSha256, digest, id, version) =>
  `${SIGNING_PREFIX}\n${manifestSha256}\n${digest}\n${id}@${version}`

const utcTimestamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

const rawPublicKey = (pem) => {
  const der = crypto.createPublicKey(pem).export({ type: 'spki', format: 'der' })
  if (der.length < 32) fail('无法从私钥导出公钥')
  return der.subarray(der.length - 32)
}

const loadSigningKey = (options) => {
  if (options.key && options.generateKey) fail('--key 与 --generate-key 只能二选一')
  if (options.generateKey) {
    const { privateKey } = crypto.generateKeyPairSync('ed25519')
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' })
    fs.writeFileSync(options.generateKey, pem, { mode: 0o600 })
    fs.chmodSync(options.generateKey, 0o600)
    console.log(`已生成 Ed25519 私钥：${options.generateKey}`)
    return crypto.createPrivateKey(pem)
  }
  if (options.key) {
    if (!fs.existsSync(options.key)) fail(`私钥不存在：${options.key}`)
    return crypto.createPrivateKey(fs.readFileSync(options.key))
  }
  return null
}

const validateManifest = (manifest, options) => {
  if (!manifest || typeof manifest !== 'object') fail('manifest.json 必须是对象')
  if (typeof manifest.id !== 'string' || !/^[a-z0-9]+([.-][a-z0-9]+)*$/.test(manifest.id)) {
    fail('manifest.id 不合法')
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+([-+].*)?$/.test(manifest.version)) {
    fail('manifest.version 必须是 semver')
  }
  if (manifest.apiVersion !== 1) fail('仅支持 apiVersion 1')
  if (!['builtin', 'iframe', 'worker', 'data'].includes(manifest.execution)) {
    fail('manifest.execution 必须显式声明')
  }
  if (
    manifest.execution !== 'data' &&
    (typeof manifest.entry !== 'string' || manifest.entry.includes('..'))
  ) {
    fail('manifest.entry 必须是安全的相对路径')
  }
  if (manifest.i18n === undefined && !options.legacyI18n) {
    fail(
      'manifest.i18n is required for new packages; use --legacy-i18n to repackage an existing plugin',
    )
  }
  const localizationErrors = validatePluginManifestLocalization(manifest)
  if (localizationErrors.length > 0) fail(localizationErrors.join('\n'))
  return manifest
}

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

const crc32 = (bytes) => {
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** 固定时间戳与排序的确定性 zip；不写目录条目与扩展字段。 */
const buildZip = (files) => {
  const locals = []
  const centrals = []
  let offset = 0
  for (const file of [...files].sort((left, right) => comparePaths(left.path, right.path))) {
    const name = Buffer.from(file.path, 'utf8')
    const compressed = zlib.deflateRawSync(file.bytes, { level: 9 })
    const crc = crc32(file.bytes)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(file.bytes.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(file.bytes.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)
    offset += local.length + name.length + compressed.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, directory, end])
}

const main = () => {
  const options = parseArgs(process.argv.slice(2))
  const root = path.resolve(options.dir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`插件目录不存在：${root}`)

  const manifestPath = path.join(root, 'manifest.json')
  if (!fs.existsSync(manifestPath)) fail('插件目录缺少 manifest.json')
  const manifestBytes = fs.readFileSync(manifestPath)
  const manifest = validateManifest(JSON.parse(manifestBytes.toString('utf8')), options)

  const files = collectFiles(root)
  if (!files.some((file) => file.path === 'manifest.json')) fail('打包文件缺少 manifest.json')
  const digest = contentDigest(files)
  const manifestSha256 = sha256Hex(manifestBytes)

  const signingKey = loadSigningKey(options)
  if (signingKey) {
    const publicKey = rawPublicKey(signingKey)
    const fingerprint = sha256Hex(publicKey).slice(0, 32)
    const message = signingMessage(manifestSha256, digest, manifest.id, manifest.version)
    const signature = crypto.sign(null, Buffer.from(message, 'utf8'), signingKey)
    if (
      !crypto.verify(
        null,
        Buffer.from(message, 'utf8'),
        crypto.createPublicKey(signingKey),
        signature,
      )
    ) {
      fail('签名自检失败')
    }
    const envelope = {
      formatVersion: 1,
      algorithm: 'ed25519',
      publisher: options.publisher,
      keyId: `sha256:${fingerprint}`,
      publicKey: base64url(publicKey),
      signature: base64url(signature),
      signedAt: utcTimestamp(),
    }
    files.push({
      path: SIGNATURE_FILE,
      bytes: Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, 'utf8'),
    })
    console.log(
      `已签名：${manifest.id}@${manifest.version} · ${options.publisher} · sha256:${fingerprint}`,
    )
  }

  const output = path.resolve(options.out ?? `${path.basename(root)}.glossa.zip`)
  fs.writeFileSync(output, buildZip(files))
  console.log(`contentDigest: ${digest}`)
  console.log(`已写入：${output}（${files.length} 个文件）`)
}

main()
