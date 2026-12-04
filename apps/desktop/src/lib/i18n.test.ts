import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'
import { fileURLToPath } from 'node:url'
import {
  applyDocumentLocale,
  formatUiPercent,
  setActiveUiLocale,
  type UiLocale,
} from './language.ts'
import { ar } from './i18n/ar.ts'
import { aiSourcesEnglish, en, featureHintEnglish, supplementalEnglish } from './i18n/en.ts'
import { es } from './i18n/es.ts'
import { ko } from './i18n/ko.ts'
import { ptBR } from './i18n/pt-BR.ts'
import {
  formatUiClockDate,
  selectPlural,
  translate,
  uiDetailSeparator,
  uiListSeparator,
  uiSentenceEnd,
} from './i18n/catalog.ts'
import { UI_CATALOG_LOCALES, uiCatalog } from './i18n/locales.ts'

const CATALOGS = Object.fromEntries(
  UI_CATALOG_LOCALES.filter((locale) => locale !== 'zh-Hans').map((locale) => [
    locale,
    uiCatalog(locale).messages,
  ]),
)
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url))

test('shared presentation keeps the baseline locales and Arabic punctuation', () => {
  const friday = new Date(2026, 10, 20, 12)
  try {
    setActiveUiLocale('zh-Hans', 'zh-CN')
    assert.equal(formatUiClockDate(friday), '2026 年 11 月 20 日 · 星期五')
    assert.deepEqual([uiListSeparator(), uiDetailSeparator(), uiSentenceEnd()], ['、', '；', '。'])

    setActiveUiLocale('en', 'en-US')
    assert.equal(formatUiClockDate(friday), 'Friday, November 20, 2026')
    assert.deepEqual([uiListSeparator(), uiDetailSeparator(), uiSentenceEnd()], [', ', '; ', '.'])

    setActiveUiLocale('ar', 'ar-AE-u-nu-arab')
    assert.deepEqual([uiListSeparator(), uiDetailSeparator(), uiSentenceEnd()], ['، ', '؛ ', '.'])
  } finally {
    setActiveUiLocale('en')
  }
})

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

test('every catalog covers the shared source keys', () => {
  const isShared = (key: string) =>
    !Object.hasOwn(featureHintEnglish, key) &&
    !Object.hasOwn(aiSourcesEnglish, key) &&
    !Object.hasOwn(supplementalEnglish, key)
  const sourceKeys = Object.keys(en).filter(isShared).sort()
  for (const [locale, catalog] of Object.entries(CATALOGS)) {
    assert.deepEqual(Object.keys(catalog).filter(isShared).sort(), sourceKeys, `${locale} key set`)
  }
  assert.ok(sourceKeys.length > 800)
})

test('feature hint keys use the Chinese source and fall back to English', () => {
  const source = '从今天最值得做的一项开始。'
  try {
    setActiveUiLocale('zh-Hans')
    assert.equal(translate(source), source)
    for (const locale of UI_CATALOG_LOCALES) {
      if (locale === 'zh-Hans' || Object.hasOwn(uiCatalog(locale).messages, source)) continue
      setActiveUiLocale(locale)
      assert.equal(translate(source), en[source])
      assert.equal(translate('关于{feature}', { feature: 'Review' }), 'About Review')
    }
  } finally {
    setActiveUiLocale('en')
  }
})

test('translations keep placeholders and never render empty', () => {
  for (const [locale, catalog] of Object.entries(CATALOGS)) {
    for (const [source, value] of Object.entries(catalog)) {
      const variants = typeof value === 'string' ? value.split('|') : Object.values(value)
      if (typeof value === 'string') {
        assert.ok(variants.length <= 2, `${locale} has too many plural variants for ${source}`)
      } else {
        assert.deepEqual(
          Object.keys(value).sort(),
          new Intl.PluralRules(locale).resolvedOptions().pluralCategories.sort(),
        )
      }
      const expected = [...new Set(placeholders(source))].sort()
      for (const variant of variants) {
        assert.ok(variant.trim(), `${locale} has an empty value for ${source}`)
        assert.deepEqual(
          [...new Set(placeholders(variant))].sort(),
          expected,
          `${locale} placeholders for ${source}`,
        )
      }
    }
  }
})

test('Korean copy keeps destructive actions, scan states and text directions distinct', () => {
  assert.match(ko['删除 Key'], /삭제/)
  assert.match(ko['新增服务商'], /추가/)
  assert.match(ko['保存 Key'], /저장/)
  assert.match(ko['扫描中…'], /중…$/)
  assert.match(ko['扫描文件夹失败'], /실패/)
  assert.match(ko['跟随原书'], /책 설정/)
  assert.match(ko['从左到右'], /^왼쪽에서 오른쪽/)
  assert.match(ko['从右到左'], /^오른쪽에서 왼쪽/)
})

test('Korean annotation export labels name the action, scope and failure separately', () => {
  assert.equal(ko['导出标注'], '주석 내보내기')
  assert.match(ko['导出全库标注'], /모든 책/)
  assert.match(ko['导出标注失败'], /못했습니다/)
  assert.match(ko['正在统计…'], /항목을 세는 중/)
  assert.match(ko['导入词典需要在桌面应用中进行。'], /사전.*데스크톱/)
  assert.notEqual(ko['关闭查词'], ko['关闭搜索'])
  assert.equal(ko['讲一遍'], '내 말로 설명하기')
})

test('library progress and saved reading selections use the intended action', () => {
  assert.equal(ar['正在打开书库…'], 'جارٍ فتح المكتبة…')
  assert.equal(es['正在打开书库…'], 'Abriendo la biblioteca…')
  assert.equal(ptBR['正在打开书库…'], 'Abrindo a biblioteca…')
  assert.equal(ar['清除筛选'], 'مسح عوامل التصفية')
  assert.equal(es['清除筛选'], 'Borrar filtros')
  assert.equal(es['收藏词句'], 'Guardar fragmento')
  assert.equal(es['词句已收藏'], 'Fragmento guardado')
  assert.equal(ptBR['收藏词句'], 'Salvar trecho')
  assert.equal(ptBR['词句已收藏'], 'Trecho salvo')
})

test('Spanish and Brazilian Portuguese reading labels distinguish configuration from playback', () => {
  assert.equal(es['朗读设置'], 'Configuración de lectura en voz alta')
  assert.equal(es['恢复'], 'Restaurar')
  assert.equal(es['选中文字动作'], 'Acciones para el texto seleccionado')
  assert.equal(es['书内搜索失败：{detail}'], 'No se pudo buscar en el libro: {detail}')
  assert.equal(ptBR['朗读设置'], 'Configurações de leitura em voz alta')
  assert.match(String(es['仅对本书单独设置']), /solo este libro/)
  assert.match(String(ptBR['仅对本书单独设置']), /apenas este livro/)
  assert.equal(ptBR['这本书读完了'], 'Você terminou este livro')
  assert.equal(ptBR['选中文字动作'], 'Ações para o texto selecionado')
  assert.match(
    String(ptBR['把已掌握、有漏洞和待复习的概念整理成一份理解地图，保存到 output/reports。']),
    /output\/reports/,
  )
})

test('Spanish web search distinguishes the action from a failed launch', () => {
  assert.equal(es['打开搜索结果'], 'Abrir resultados de búsqueda')
  assert.equal(es['无法打开浏览器'], 'No se pudo abrir el navegador')
  assert.equal(es['无法打开其他应用'], 'No se pudo abrir la aplicación')
})

test('backup confirmations and restored bookmark totals use localized copy', () => {
  const restoreSummary = '已恢复 {books} 本书、{annotations} 条标注与 {bookmarks} 个书签。'
  const counts = { books: 1, annotations: 0, bookmarks: 2 }
  assert.equal(es['恢复这份备份？'], '¿Restaurar esta copia de seguridad?')
  assert.equal(es['恢复中…'], 'Restaurando…')
  assert.equal(ptBR['标注 / 书签'], 'Anotações / marcadores')
  setActiveUiLocale('es')
  assert.equal(
    translate(restoreSummary, counts),
    'Restauración completada. Libros (1) · Anotaciones (0) · Marcadores (2).',
  )
  setActiveUiLocale('pt-BR')
  assert.equal(
    translate(restoreSummary, counts),
    'Restauração concluída. Livros (1) · Anotações (0) · Marcadores (2).',
  )
  assert.match(
    translate('恢复会用备份覆盖当前书库、阅读进度、标注与设置。恢复过程出错会自动回滚到当前数据。'),
    /Se a restauração falhar, os dados atuais serão preservados\./,
  )
})

test('Arabic reading controls name the save action and the typography setting', () => {
  assert.equal(ar['保存'], 'حفظ')
  assert.equal(ar['自动保存'], 'الحفظ التلقائي')
  assert.equal(ar['保存中…'], 'جارٍ الحفظ…')
  assert.equal(ar['版式'], 'تنسيق الصفحة')
  assert.equal(ar['对齐方式'], 'المحاذاة')
  assert.match(String(ar['左对齐']), /بداية السطر/)
  assert.equal(ar['放大'], 'تكبير')
  assert.equal(ar['缩小'], 'تصغير')
})

test('translation settings preserve the glossary and API key meanings', () => {
  const saved = '翻译设置已保存到本书，术语表 {count} 条。'
  try {
    setActiveUiLocale('ar', 'ar-SA-u-nu-arab')
    for (const [count, number] of [
      [0, '٠'],
      [2, '٢'],
      [11, '١١'],
    ] as const) {
      assert.equal(
        translate(saved, { count }),
        `حُفظت إعدادات ترجمة هذا الكتاب. عدد مصطلحات المسرد: ${number}.`,
      )
    }
    assert.equal(ar['本地模型，无需 API Key'], 'نموذج محلي بلا مفتاح API')

    setActiveUiLocale('es')
    assert.equal(
      translate(saved, { count: 1 }),
      'Se guardó la configuración de traducción de este libro. Glosario: 1 término.',
    )
    assert.equal(es['粘贴 API Key'], 'Pega la clave de API')

    setActiveUiLocale('pt-BR')
    assert.equal(
      translate(saved, { count: 2 }),
      'Configurações de tradução deste livro salvas. Glossário: 2 termos.',
    )
    assert.equal(ptBR['删除 Key'], 'Excluir chave')
  } finally {
    setActiveUiLocale('en')
  }
})

test('localized desktop shortcuts retain the command key and label the right action', () => {
  assert.equal(ar['命令面板'], 'لوحة الأوامر')
  assert.equal(ar['命令面板（⌘/Ctrl+K）'], 'لوحة الأوامر \u2066(⌘/Ctrl+K)\u2069')
  assert.equal(ar['⌘/Ctrl + Enter 保存'], 'حفظ باستخدام \u2066⌘/Ctrl + Enter\u2069')
  for (const catalog of [ar, es, ptBR, ko]) {
    assert.match(String(catalog['命令面板（⌘/Ctrl+K）']), /⌘\/Ctrl\+K/)
    assert.match(String(catalog['搜索书库（⌘/Ctrl K）']), /⌘\/Ctrl K/)
    assert.match(String(catalog['⌘/Ctrl + Enter 保存']), /⌘\/Ctrl \+ Enter/)
    assert.match(String(catalog['问助手（⌘J）']), /⌘J/)
  }
})

test('translate interpolates parameters for the active locale', () => {
  setActiveUiLocale('en')
  assert.equal(translate('共 {count} 处', { count: 12 }), '12 matches')
  assert.equal(translate('已找到 {count} 处', { count: 3 }), 'Found 3')

  setActiveUiLocale('ja')
  assert.equal(translate('共 {count} 处', { count: 12 }), '合計 12 件')

  setActiveUiLocale('zh-Hant')
  assert.equal(translate('共 {count} 处', { count: 12 }), '共 12 處')

  setActiveUiLocale('zh-Hans')
  assert.equal(translate('共 {count} 处', { count: 12 }), '共 12 处')
})

test('book progress uses the region’s digits and percent sign after a language switch', () => {
  try {
    setActiveUiLocale('ar', 'ar-SA')
    const arabic = formatUiPercent(0.42)
    assert.match(arabic, /٤٢٪/)
    assert.equal(translate('已读 {percent}', { percent: arabic }), `تمت قراءة ${arabic}`)
    setActiveUiLocale('en', 'en-US')
    assert.equal(translate('已读 {percent}', { percent: formatUiPercent(0.42) }), '42% read')
  } finally {
    setActiveUiLocale('en')
  }
})

test('english selects singular or plural from the count parameter', () => {
  setActiveUiLocale('en')
  assert.equal(translate('{count} 本书', { count: 1 }), '1 book')
  assert.equal(translate('{count} 本书', { count: 2 }), '2 books')
  assert.equal(
    translate('今天的 {count} 张复习完成了。', { count: 1 }),
    "Today's 1 review is done.",
  )
  assert.equal(
    translate('今天的 {count} 张复习完成了。', { count: 3 }),
    'All 3 reviews for today are done.',
  )
  assert.equal(translate('{count} 本书'), '{count} books')
  assert.equal(translate('本', { count: 1 }), 'book')
  assert.equal(translate('本', { count: 9 }), 'books')

  setActiveUiLocale('ja')
  assert.equal(translate('{count} 本书', { count: 1 }), '1 冊')

  setActiveUiLocale('zh-Hans')
})

test('Arabic uses every plural category and selects other when the count is missing', () => {
  const forms = { zero: 'zero', one: 'one', two: 'two', few: 'few', many: 'many', other: 'other' }
  assert.deepEqual(
    [0, 1, 2, 3, 11, 100, undefined].map((count) => selectPlural(forms, count, 'ar')),
    ['zero', 'one', 'two', 'few', 'many', 'other', 'other'],
  )
  setActiveUiLocale('ar', 'ar-SA-u-nu-arab')
  assert.equal(translate('{count} 本书', { count: 2 }), 'كتابان (٢)')
  assert.equal(translate('{count} 本书', { count: 11 }), '١١ كتابًا')
  setActiveUiLocale('en')
})

test('the stable translate follows locale switches without rebinding', () => {
  const t = translate
  setActiveUiLocale('en')
  assert.equal(t('设置'), 'Settings')
  setActiveUiLocale('ja')
  assert.equal(t('设置'), '設定')
  setActiveUiLocale('ko')
  assert.equal(t('设置'), '설정')
  assert.equal(t('书房'), '서재')
  assert.equal(t('学习'), '학습')
  assert.equal(t('开始朗读'), '낭독 시작')
  setActiveUiLocale('ar')
  assert.equal(t('回收站'), 'سلة المحذوفات')
  setActiveUiLocale('es')
  assert.equal(t('备份数据'), 'Crear copia de seguridad')
  setActiveUiLocale('pt-BR')
  assert.equal(t('查看新文件'), 'Ver arquivos novos')
  setActiveUiLocale('zh-Hans')
})

test('Korean interface text has no leftover Chinese or Japanese glyphs', () => {
  for (const [key, value] of Object.entries(ko)) {
    assert.doesNotMatch(value, /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, key)
  }
})

test('unknown keys and missing parameters fall back safely', () => {
  setActiveUiLocale('en')
  assert.equal(translate('这是一条尚未翻译的文案'), '这是一条尚未翻译的文案')
  assert.equal(translate('共 {count} 处'), '{count} matches')
  assert.equal(translate('共 {count} 处', {}), '{count} matches')
  assert.equal(translate('共 {count} 处', { other: 1 }), '{count} matches')
  assert.equal(translate('设置', { unused: 1 }), 'Settings')
})

test('newline-containing source keys resolve correctly', () => {
  setActiveUiLocale('en')
  const key = '解释这段原文，并说明它在本书论证中的作用：\n「{text}」'
  assert.equal(
    translate(key, { text: '原文' }),
    "Explain this passage and its role in the book's argument:\n“原文”",
  )
})

const sourceFiles = (): string[] => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'i18n') walk(full)
      } else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        files.push(full)
      }
    }
  }
  walk(path.resolve(SRC_DIR, '..'))
  return files
}

test('every t()/translate() source key has a catalog entry', () => {
  const call = /\b(?:t|translate)\(\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/g
  const table = /\b(?:title|label|hint|description|name):\s*(['"])((?:\\.|(?!\1)[^\\])*)\1/g
  const keys = new Set<string>()
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, 'utf8')
    for (const pattern of [call, table]) {
      for (const match of text.matchAll(pattern)) {
        const raw = match[2]
        if (!/[\u4e00-\u9fa5]/.test(raw)) continue
        keys.add(
          raw
            .replace(/\\(['"\\])/g, '$1')
            .replace(/\\n/g, '\n')
            .replace(/\\t/g, '\t'),
        )
      }
    }
  }
  const missing = [...keys].filter((key) => !(key in en)).sort()
  assert.deepEqual(missing, [])
  assert.ok(keys.size > 1000, `expected a broad key set, got ${keys.size}`)
})

test('English catalog values contain no hard-coded Han text', () => {
  for (const [key, value] of Object.entries(en)) {
    assert.doesNotMatch(JSON.stringify(value), /\p{Script=Han}/u, key)
  }
})

test('JSX text and conditional translation keys use the English catalog', () => {
  const issues: string[] = []
  for (const file of sourceFiles().filter((name) => name.endsWith('.tsx'))) {
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    const checkKey = (node: ts.Node): void => {
      if (ts.isConditionalExpression(node)) {
        checkKey(node.whenTrue)
        checkKey(node.whenFalse)
      }
      if (
        ts.isStringLiteralLike(node) &&
        /\p{Script=Han}/u.test(node.text) &&
        !Object.hasOwn(en, node.text)
      ) {
        issues.push(`${path.basename(file)}: ${node.text}`)
      }
    }
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node) && /\p{Script=Han}/u.test(node.text)) {
        issues.push(`${path.basename(file)}: ${node.text.trim()}`)
      }
      if (
        ts.isCallExpression(node) &&
        /^(t|translate)$/.test(node.expression.getText()) &&
        node.arguments[0]
      ) {
        checkKey(node.arguments[0])
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  assert.deepEqual(issues, [])
})

test('locale formatting never hard-codes zh-CN', () => {
  const hardCoded = sourceFiles().flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8')
    return /toLocale(?:Date|Time)?String\(\s*'zh-CN'/.test(text)
      ? [path.relative(SRC_DIR, file)]
      : []
  })
  assert.deepEqual(hardCoded, [])
})

test('applying a locale updates html lang and dir, including RTL', () => {
  const root = { lang: '', dir: '' }
  ;(globalThis as { document?: unknown }).document = { documentElement: root }
  try {
    applyDocumentLocale('ar' as UiLocale)
    assert.equal(root.lang, 'ar')
    assert.equal(root.dir, 'rtl')
    applyDocumentLocale('en')
    assert.equal(root.dir, 'ltr')
  } finally {
    delete (globalThis as { document?: unknown }).document
  }
})
