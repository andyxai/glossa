import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const releaseTag = 'v0.2.0-rc.1'
const releaseUrl = `https://github.com/andyxai/glossa/releases/download/${releaseTag}`
const manifestHash = 'cd2ae12390b97b5732b44e40081f1f1b1f54350462a6e99310b812341b9405a9'
const windowsHash = '8cd8ac35506e09bb9d654acc3e65fc7c984e28c1a2672b12b496f64b2ade81b0'

// The published manifest stays in the test so neither the test nor its shell needs a network.
const manifest = `b8fb22f9b9bf300f5413e76593aeba13c90787532e44049ab9aac32ab4547c07  glossa-${releaseTag}-android-arm64-vc2000-dicts-all.apk
604a563a9af9bd70e75e36148ad0ab51602c29c858d4a053876b361b2c11b316  glossa-${releaseTag}-chrome.zip
fae115999ea5d2d06d203b7e5c0c37b319dabf26f762df5aa8797d0bc61b2485  glossa-${releaseTag}-linux-arm64-dicts-all.deb
f1b64b22ace1873b895c8e6cdd658082599b30f6216395e3c74a0495be38518a  glossa-${releaseTag}-linux-x86_64-dicts-all.deb
fd91cb449f07c902fe8a040d66453c1b353441f653fef570371130cd963d6ea0  glossa-${releaseTag}-macos-arm64-dicts-all.dmg
fb1fda506336f4ad89d447198d9068e96818d2177bcbfa6b14dbdc44ea977f4a  glossa-${releaseTag}-macos-x86_64-dicts-all.dmg
${windowsHash}  glossa-${releaseTag}-windows-x64-setup.exe
`

const bash =
  process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
        .filter(Boolean)
        .map((directory) => path.join(directory, 'Git', 'bin', 'bash.exe'))
        .find(existsSync)
    : 'bash'
const hasBash = Boolean(bash && spawnSync(bash, ['--version'], { stdio: 'ignore' }).status === 0)

function runInstaller(
  t,
  {
    os,
    arch,
    tamperManifest = false,
    standalone = false,
    sourceBuild = false,
    verifyMockInstaller = false,
  },
) {
  const directory = mkdtempSync(path.join(tmpdir(), 'glossa-install-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = (name) => path.join(directory, name)
  mkdirSync(file('bin'))
  copyFileSync(new URL('../install.sh', import.meta.url), file('install.sh'))
  writeFileSync(file('fixture-manifest'), tamperManifest ? manifest + '\n' : manifest)
  assert.equal(createHash('sha256').update(manifest).digest('hex'), manifestHash)

  const shellFile = (name, body) => {
    writeFileSync(file(name), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 })
  }

  shellFile(
    'bin/uname',
    `
case "\${1-}" in
  -s) printf '%s\\n' "$GLOSSA_TEST_OS" ;;
  -m) printf '%s\\n' "$GLOSSA_TEST_ARCH" ;;
  *) exit 64 ;;
esac`,
  )

  shellFile(
    'bin/curl',
    `
output='' url=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output|-o) output=$2; shift ;;
    https://*) url=$1 ;;
  esac
  shift
done
printf '%s\\n' "$url" >> downloads.log
[[ -n "$output" && "$url" == "${releaseUrl}/"* ]]
case "\${url##*/}" in
  SHA256SUMS) cp fixture-manifest "$output" ;;
  *.exe) cp mock-setup.exe "$output"; chmod +x "$output" ;;
  *) printf 'tampered archive\\n' > "$output" ;;
esac`,
  )

  shellFile('mock-setup.exe', `printf '%s|%s\\n' "$*" "\${MSYS2_ARG_CONV_EXCL-}" >> installs.log`)
  for (const command of ['hdiutil', 'apt-get', 'sudo']) {
    shellFile(`bin/${command}`, `printf '%s\\n' '${command}' >> installs.log\nexit 99`)
  }
  if (sourceBuild) {
    mkdirSync(file('scripts'))
    shellFile(
      'scripts/install-desktop-source.sh',
      'build_desktop_from_source() { artifact="$work/glossa.deb"; touch "$artifact"; }',
    )
    shellFile('bin/sudo', 'exec "$@"')
    shellFile('bin/apt-get', 'printf "%s\\n" "$*" >> installs.log')
  }

  // Only the positive dispatch test substitutes a digest for its executable stub.
  // Manifest and tamper tests hash the bytes the downloader actually wrote.
  writeFileSync(
    file('hash.mjs'),
    `
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
const bytes = readFileSync(0)
const digest = process.env.GLOSSA_TEST_MOCK_INSTALLER === '1' &&
  bytes.equals(readFileSync('mock-setup.exe'))
  ? '${windowsHash}'
  : createHash('sha256').update(bytes).digest('hex')
console.log(digest + '  -')
`,
  )
  shellFile('bin/sha256sum', 'exec node ./hash.mjs "$@"')
  shellFile('bin/shasum', 'exec node ./hash.mjs "$@"')

  const result = spawnSync(
    bash,
    [
      '--noprofile',
      '--norc',
      '-c',
      `
export PATH="$PWD/bin:$PATH" GLOSSA_INSTALL_APP_DIR="$PWD/Applications"
${standalone ? 'exec /bin/bash -c "$(cat ./install.sh)"' : `exec /bin/bash ./install.sh${sourceBuild ? ' --source' : ''}`}
`,
    ],
    {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        GLOSSA_TEST_OS: os,
        GLOSSA_TEST_ARCH: arch,
        GLOSSA_TEST_MOCK_INSTALLER: verifyMockInstaller ? '1' : '0',
      },
      timeout: 15_000,
    },
  )
  assert.ifError(result.error)
  const log = (name) =>
    existsSync(file(name)) ? readFileSync(file(name), 'utf8').trim().split('\n') : []
  return { ...result, downloads: log('downloads.log'), installs: log('installs.log') }
}

for (const [os, arch, asset] of [
  ['Darwin', 'arm64', 'macos-arm64-dicts-all.dmg'],
  ['Darwin', 'x86_64', 'macos-x86_64-dicts-all.dmg'],
  ['MINGW64_NT-10.0', 'x86_64', 'windows-x64-setup.exe'],
  ['MSYS_NT-10.0', 'x86_64', 'windows-x64-setup.exe'],
  ['Linux', 'x86_64', 'linux-x86_64-dicts-all.deb'],
  ['Linux', 'aarch64', 'linux-arm64-dicts-all.deb'],
]) {
  test(
    `the installer selects ${asset} on ${os} ${arch} and rejects modified bytes`,
    { skip: !hasBash },
    (t) => {
      const result = runInstaller(t, { os, arch })
      const name = `glossa-${releaseTag}-${asset}`
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /checksum mismatch/i)
      assert.ok(result.stderr.includes(name), result.stderr)
      assert.deepEqual(result.downloads, [`${releaseUrl}/SHA256SUMS`, `${releaseUrl}/${name}`])
      assert.deepEqual(result.installs, [])
    },
  )
}

test('a modified manifest stops before the installer download', { skip: !hasBash }, (t) => {
  const result = runInstaller(t, { os: 'Darwin', arch: 'arm64', tamperManifest: true })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /checksum mismatch.*SHA256SUMS/i)
  assert.deepEqual(result.downloads, [`${releaseUrl}/SHA256SUMS`])
  assert.deepEqual(result.installs, [])
})

test(
  'the standalone installer invokes a verified Windows package with an unconverted silent-install flag',
  { skip: !hasBash },
  (t) => {
    const result = runInstaller(t, {
      os: 'MINGW64_NT-10.0',
      arch: 'x86_64',
      standalone: true,
      verifyMockInstaller: true,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.downloads, [
      `${releaseUrl}/SHA256SUMS`,
      `${releaseUrl}/glossa-${releaseTag}-windows-x64-setup.exe`,
    ])
    assert.deepEqual(result.installs, ['/S|/S'])
  },
)

test('a Linux source install replaces a package with the same version', { skip: !hasBash }, (t) => {
  const result = runInstaller(t, { os: 'Linux', arch: 'x86_64', sourceBuild: true })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.downloads, [])
  assert.equal(result.installs.length, 1)
  assert.match(result.installs[0], /^install --no-remove -y --reinstall .*\/glossa\.deb$/)
})
