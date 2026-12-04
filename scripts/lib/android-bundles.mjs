import fs from 'node:fs'
import path from 'node:path'

export const androidOutputFolders = ['bundle/universalRelease', 'apk/universal/release']

const SDK_BIN = process.platform === 'win32' ? '.bat' : ''
const JAVA_BIN = process.platform === 'win32' ? '.exe' : ''
const hostJava = (name) =>
  process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', `${name}${JAVA_BIN}`) : name

export function parseAndroidManifest(xml) {
  const header = xml.match(/<manifest\b[^>]*>/s)?.[0]
  if (!header) return null
  const applicationId = /\bpackage="([^"]+)"/.exec(header)?.[1]
  const versionCode = Number(/\bandroid:versionCode="([0-9]+)"/.exec(header)?.[1])
  const versionName = /\bandroid:versionName="([^"]+)"/.exec(header)?.[1]
  const usesSdk = xml.match(/<uses-sdk\b[^>]*>/s)?.[0] ?? ''
  const minSdkVersion = Number(/\bandroid:minSdkVersion="([0-9]+)"/.exec(usesSdk)?.[1])
  return applicationId && Number.isSafeInteger(versionCode) && versionCode > 0 && versionName
    ? {
        applicationId,
        versionCode,
        versionName,
        minSdkVersion: Number.isSafeInteger(minSdkVersion) ? minSdkVersion : null,
      }
    : null
}

export function expectedAndroidVersion(config, explicit) {
  const code = explicit ?? config.bundle?.android?.versionCode
  if (typeof code === 'string' && !/^[1-9]\d*$/.test(code)) {
    throw new Error('Android versionCode 必须是 1 到 2,100,000,000 的整数。')
  }
  const [major, minor, patch] = config.version.split('.').map(Number)
  const version = code === undefined ? major * 1_000_000 + minor * 1000 + patch : Number(code)
  if (!Number.isSafeInteger(version) || version < 1 || version > 2_100_000_000) {
    throw new Error('Android versionCode 必须是 1 到 2,100,000,000 的整数。')
  }
  return version
}

export function expectedAndroidCertificate(value) {
  const fingerprint = value?.trim() ?? ''
  if (!/^(?:[\da-f]{64}|[\da-f]{2}(?::[\da-f]{2}){31})$/i.test(fingerprint)) {
    throw new Error(
      '--expected-android-certificate-sha256 须为 SHA-256 证书指纹，支持十六进制或冒号分隔格式',
    )
  }
  return fingerprint.replaceAll(':', '').toLowerCase()
}

export function verifyAndroidDistributionSigner(actual, expected) {
  if (actual?.toLowerCase() !== expected) {
    throw new Error('Android 安装包签名证书与指定的分发指纹不一致')
  }
}

function bundletool(run, args) {
  const jar = process.env.GLOSSA_BUNDLETOOL_JAR
  return jar ? run(hostJava('java'), ['-jar', jar, ...args]) : run('bundletool', args)
}

export function auditAndroidBundle(run, file) {
  const config = bundletool(run, ['dump', 'config', '--bundle', file])
  const cert = run(hostJava('keytool'), ['-J-Duser.language=en', '-printcert', '-jarfile', file])
  return {
    pageAlignment: config.ok && /\bPAGE_ALIGNMENT_16K\b/.test(config.out) ? '16 KiB' : null,
    certificateSha256: cert.ok
      ? (cert.out
          .match(/\bSHA256:\s*([\dA-F:]+)/i)?.[1]
          ?.replaceAll(':', '')
          ?.toLowerCase() ?? null)
      : null,
  }
}

function apkanalyzer(run, args) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  const generated = sdk
    ? path.join(sdk, 'cmdline-tools', 'latest', 'bin', `apkanalyzer${SDK_BIN}`)
    : null
  return run(generated && fs.existsSync(generated) ? generated : 'apkanalyzer', args)
}

// Android App Bundles use JAR signing. A successful jarsigner exit alone also accepts unsigned JARs.
export function inspectAndroidBundle(run, file) {
  const manifest = bundletool(run, ['dump', 'manifest', '--bundle', file])
  const validation = manifest.ok ? bundletool(run, ['validate', '--bundle', file]) : null
  const signature = run(hostJava('jarsigner'), [
    '-J-Duser.language=en',
    '-J-Duser.country=US',
    '-verify',
    file,
  ])
  const verified =
    signature.ok &&
    /\bjar verified\./i.test(signature.out) &&
    !/jar is unsigned|unsigned entries/i.test(signature.out)
  return {
    metadata: manifest.ok ? parseAndroidManifest(manifest.out) : null,
    valid: validation?.ok ?? null,
    signature: verified
      ? 'verified'
      : /jar is unsigned/i.test(signature.out)
        ? 'unsigned'
        : 'unverified',
  }
}

export const inspectAndroidApk = (run, file) => {
  const manifest = apkanalyzer(run, ['manifest', 'print', file])
  return manifest.ok ? parseAndroidManifest(manifest.out) : null
}
