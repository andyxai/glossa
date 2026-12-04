import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath } from 'vite'
import { CHROME_MESSAGES } from './src/messages.ts'

const app = import.meta.dirname
const root = resolve(app, '../..')
const desktop = resolve(root, 'apps/desktop')
const locales = resolve(desktop, 'src/lib/i18n')
const catalogExports = new Map([
  ['ar', 'ar'],
  ['en', 'en'],
  ['es', 'es'],
  ['ja', 'ja'],
  ['ko', 'ko'],
  ['pt-BR', 'ptBR'],
  ['zh-Hant', 'zhHant'],
])
const manifestLocales = new Map([
  ['zh_CN', 'zh-Hans'],
  ['zh_TW', 'zh-Hant'],
  ['en', 'en'],
  ['ja', 'ja'],
  ['ko', 'ko'],
  ['ar', 'ar'],
  ['es', 'es'],
  ['pt_BR', 'pt-BR'],
])

async function loadMessages(locale: string) {
  const exportName = catalogExports.get(locale)
  if (!exportName) throw new Error(`Missing Chrome catalog for ${locale}`)
  const file = pathToFileURL(resolve(locales, locale + '.ts')).href
  const { [exportName]: messages } = await import(file)
  return messages
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'glossa-chrome',
      async load(id) {
        const catalog = [...catalogExports].find(
          ([locale]) => id === normalizePath(resolve(locales, locale + '.ts')),
        )
        if (!catalog) return
        const [locale, exportName] = catalog
        const messages = await loadMessages(locale)
        const selected = Object.fromEntries(
          CHROME_MESSAGES.map((message) => {
            if (!Object.hasOwn(messages, message)) {
              throw new Error(`Missing Chrome translation in ${locale}: ${message}`)
            }
            return [message, messages[message]]
          }),
        )
        return `export const ${exportName} = ${JSON.stringify(selected)}`
      },
      transform(code, id) {
        // Chrome supports iframe events without the WebKit allow-scripts workaround.
        if (!/\/foliate-js\/(paginator|fixed-layout)\.js$/.test(id)) return
        const sandbox = 'allow-same-origin allow-scripts'
        if (!code.includes(sandbox)) throw new Error(`Review book iframe sandbox in ${id}`)
        return code.replaceAll(sandbox, 'allow-same-origin')
      },
      async writeBundle({ dir }) {
        const out = resolve(app, dir ?? 'dist')
        const manifest = JSON.parse(readFileSync(resolve(app, 'manifest.json'), 'utf8'))
        const { version } = JSON.parse(readFileSync(resolve(app, 'package.json'), 'utf8'))
        writeFileSync(
          resolve(out, 'manifest.json'),
          JSON.stringify({ ...manifest, version }, null, 2),
        )
        for (const [chromeLocale, locale] of manifestLocales) {
          const label = locale === 'zh-Hans' ? '书库' : (await loadMessages(locale))['书库']
          const folder = resolve(out, '_locales', chromeLocale)
          mkdirSync(folder, { recursive: true })
          writeFileSync(
            resolve(folder, 'messages.json'),
            JSON.stringify({ description: { message: `${label} · EPUB / PDF` } }),
          )
        }
        cpSync(resolve(desktop, 'public/pdfjs'), resolve(out, 'pdfjs'), { recursive: true })
        mkdirSync(resolve(out, 'icons'), { recursive: true })
        for (const size of [32, 128]) {
          cpSync(
            resolve(desktop, `src-tauri/icons/${size}x${size}.png`),
            resolve(out, `icons/glossa-${size}.png`),
          )
        }
        for (const file of ['LICENSE', 'LICENSE-EXCEPTION', 'NOTICE']) {
          cpSync(resolve(root, file), resolve(out, file))
        }
        cpSync(
          resolve(root, 'packages/reader/vendor/foliate-js/LICENSE'),
          resolve(out, 'LICENSE-foliate'),
        )
        cpSync(resolve(root, 'scripts/licenses/fflate-MIT.txt'), resolve(out, 'LICENSE-fflate.txt'))
        cpSync(
          resolve(root, 'scripts/licenses/docx-preview-APACHE-2.0.txt'),
          resolve(out, 'LICENSE-docx-preview.txt'),
        )
      },
    },
  ],
  build: { target: 'chrome120' },
})
