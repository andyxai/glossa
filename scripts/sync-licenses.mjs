#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const dest = path.join(root, 'apps/desktop/src-tauri/resources/licenses')

const LICENSES = [
  { title: 'Glossa 主许可证（AGPL-3.0）', from: 'LICENSE', to: 'AGPL-3.0.txt' },
  { title: '插件链接例外（AGPL §7）', from: 'LICENSE-EXCEPTION', to: 'AGPL-EXCEPTION.txt' },
  { title: '第三方组件声明（NOTICE）', from: 'NOTICE', to: 'NOTICE.txt' },
  {
    title: 'foliate-js（MIT）',
    from: 'packages/reader/vendor/foliate-js/LICENSE',
    to: 'foliate-js-MIT.txt',
  },
  { title: 'fflate（MIT）', from: 'scripts/licenses/fflate-MIT.txt', to: 'fflate-MIT.txt' },
  {
    title: 'PDF.js（Apache-2.0）',
    from: 'apps/desktop/public/pdfjs/LICENSE-pdfjs.txt',
    to: 'PDF.js-Apache-2.0.txt',
  },
  {
    title: 'PDF.js cmaps',
    from: 'apps/desktop/public/pdfjs/cmaps/LICENSE',
    to: 'PDF.js-cmaps.txt',
  },
  {
    title: 'Liberation 字体（SIL OFL 1.1）',
    from: 'apps/desktop/public/pdfjs/standard_fonts/LICENSE_LIBERATION',
    to: 'Liberation-OFL-1.1.txt',
  },
  {
    title: 'Foxit 标准字体（PDFium BSD）',
    from: 'apps/desktop/public/pdfjs/standard_fonts/LICENSE_FOXIT',
    to: 'Foxit-PDFium-BSD.txt',
  },
  {
    title: 'WordNet 3.0（WordNet License）',
    from: 'scripts/licenses/wordnet-LICENSE.txt',
    to: 'WordNet-LICENSE.txt',
  },
  {
    title: 'CC-CEDICT（CC BY-SA 4.0）',
    from: 'scripts/licenses/cedict-ATTRIBUTION.txt',
    to: 'CC-CEDICT-ATTRIBUTION.txt',
  },
  {
    title: 'Readest 候选词规则（AGPL-3.0）',
    from: 'scripts/licenses/readest-ATTRIBUTION.txt',
    to: 'Readest-ATTRIBUTION.txt',
  },
  {
    title: 'docx-preview（Apache-2.0）',
    from: 'scripts/licenses/docx-preview-APACHE-2.0.txt',
    to: 'docx-preview-Apache-2.0.txt',
  },
  {
    title: 'kamadak-exif / mutate_once（BSD-2-Clause）',
    from: 'scripts/licenses/kamadak-exif-BSD-2-Clause.txt',
    to: 'kamadak-exif-BSD-2-Clause.txt',
  },
]

const missing = LICENSES.filter((item) => !existsSync(path.join(root, item.from)))
if (missing.length > 0) {
  console.error(`许可源文件缺失：${missing.map((item) => item.from).join(', ')}`)
  process.exit(1)
}

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
for (const item of LICENSES) {
  copyFileSync(path.join(root, item.from), path.join(dest, item.to))
}
writeFileSync(
  path.join(dest, 'manifest.json'),
  `${JSON.stringify(
    LICENSES.map(({ title, to }) => ({ title, file: to })),
    null,
    2,
  )}\n`,
)
console.log(`许可文本已同步到 ${path.relative(root, dest)}（${LICENSES.length} 项）`)
