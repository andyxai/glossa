# 3.5 期配套设计 · 格式能力画像

- 状态：v0.5（2026-11-08），已随 3.5 期代码落地（`e82179f`），并在 2026-11-08 补长尾格式 MOBI/AZW3/FB2/FBZ/CBZ（`ccc8324`，migration 80）；同日补 Markdown 目录合并导入（`6eaf565`，`origin = markdown-folder`）；实现结果见 [PLAN.md §7.3](PLAN.md#73-实现结果2026-11-06)、[§7.4](PLAN.md#74-追加markdown-目录合并导入2026-11-08)、[§7.5](PLAN.md#75-追加文件夹多书合集与图片书排序2026-11-08)
- 上游：[输入扩展计划](PLAN.md)、[四期计划](../phase-4-connect/PLAN.md)
- 解决的问题：新增图片书和文档格式后，「能不能搜、能不能译、能不能出题、能不能重排」不再由 `format` 一个字段决定；需要一套单一事实来源，避免 `format === 'pdf'` 继续扩散。

## 0. 已拍板口径

| 问题 | 决定 |
|---|---|
| 书库怎么区分新输入 | 加「来源」徽标；格式筛选为 EPUB / PDF / TXT / MOBI(AZW3) / FB2 / 漫画，长尾格式按渲染器归组 |
| 做不到的功能怎么呈现 | 天生不适用就隐藏；本书缺能力就置灰并说明原因；部分可用则可用 + 局部提示 |
| 图片书的文字动作 | 只保留标注动作（划线、批注、页笔记），不显示查词、翻译、问助手、出题、费曼 |
| 部分文字层 PDF | 按页判断：有文字的页可搜可译，并提示「部分页面是图片，结果可能不全」 |
| 长尾格式怎么落 | MOBI/AZW/AZW3/FB2/FBZ 与 EPUB 同样按重排电子书处理；CBZ 只读，给翻页与缩放，不给标注与文字动作 |

## 1. 现状：format 已经不够用了

改造前（2026-11-06 之前）代码把「格式」和「阅读能力」当成一回事，判断散落在多处：

| 位置 | 改造前判断 | 实际含义 |
|---|---|---|
| `apps/desktop/src/components/Reader.tsx` | `format === 'pdf'` 不发章末事件 | PDF 没有结构化章节 |
| `apps/desktop/src/components/Reader.tsx` | `format === 'pdf'` 稳定页 = 页码 | 固定版式 |
| `apps/desktop/src/components/Reader.tsx` | `format === 'pdf'` 跳过排版设置 | 固定版式 |
| `apps/desktop/src/components/Reader.tsx` | PDF 连续 3 页无文字才提示扫描件 | 缺文字层 |
| `apps/desktop/src/components/Reader.tsx` | PDF 才显示页码/缩放工具条 | 固定版式 |
| `apps/desktop/src/components/SearchPanel.tsx` | `format === 'pdf'` 走文字层搜索 | 可搜索性 |
| `apps/desktop/src/components/ReadingSettingsPanel.tsx` | `isPdf / isEpub / isTxt` | 排版能力 |
| `packages/learning/src/quiz/session.ts` | `format === 'pdf'` 不提供章末关卡 | 结构化章节 |
| `apps/desktop/src-tauri/src/export.rs` | PDF 稳定页 = `section + 1` | 页码语义 |
| `apps/desktop/src/components/LibraryToolbar.tsx` | 只有 EPUB / PDF / TXT 三种筛选 | 来源被格式吞掉 |
| `apps/desktop/src/App.tsx` | 只认 epub / pdf / txt | 导入入口 |

改造后这些入口统一读 `book-profile.ts` 派生的能力；上表仅保留作改造理由，不再指引当前行号。

新增输入后，同一个 `format` 会对应完全不同的能力：

- **图片书**：`format='pdf'`，但没有文字层，不能搜索、查词、翻译、出题、编译 wiki；可以翻页、缩放、框选、页笔记。
- **Markdown / HTML / DOCX**：原样入库时 `format='md'|'html'|'docx'`，转 EPUB 时 `format='epub'`；两种形态能力都接近 EPUB，但来源、可回溯的原始文件名不同，书库里不该只显示「EPUB」。
- **扫描版 PDF**：`format='pdf'`，文字能力可能是 `none` 或 `partial`，与原生 PDF 不同。
- **带文字层 PDF**：可以搜索、划词翻译、出题，但没有结构化章节，所以没有章末关卡。

结论：`format` 继续只表示**用哪个渲染器、文件怎么存**；阅读能力和来源信息必须单独建模。

## 2. 三层模型

### 2.1 存储格式 `format`

实际落地为 `epub | pdf | txt | md | html | docx | mobi | azw | azw3 | fb2 | fbz | cbz`，继续对应 `books.format`、`openBook` 的 provider、备份文件名。前三种是原生书与图片书；md/html/docx 是 Markdown / HTML / DOCX「原样导入」的渲染取值；后六种是长尾电子书（mobi/azw/azw3 共用 MOBI 渲染器，fb2/fbz 共用 FB2 渲染器，cbz 是漫画 ZIP）。SQLite 无法修改 CHECK，新增取值通过重建 `books` 表完成：migration 70 扩到六种，migration 80 扩到十二种。「转 EPUB」形态仍落 `epub`。四期同步迁移因此由 72 顺延到 81（79 编译发布、80 长尾格式已占用）。

### 2.2 来源 `origin`

表示这本书是「怎么进来的」，用于书库展示、筛选、同步策略和特定提示：

```ts
type BookOrigin =
  | 'epub'        // 原生 EPUB
  | 'pdf'         // 原生 PDF
  | 'txt'         // 原生 TXT
  | 'image-book'  // 一组图片生成的 PDF
  | 'markdown'    // Markdown 原样入库或转 EPUB
  | 'markdown-folder' // 一个 Markdown 目录合并成一本书（目录结构即章节树）
  | 'html'        // HTML 原样入库或转 EPUB
  | 'docx'        // Word 原样入库或转 EPUB
  | 'mobi'        // MOBI / AZW / AZW3（共用 MOBI 渲染器）
  | 'fb2'         // FB2 / FBZ（共用 FB2 渲染器）
  | 'cbz'         // 漫画 ZIP，只读固定版式
```

存量书籍按 `format` 回退，不需要迁移。

### 2.3 能力画像 `profile`

由 provider 在打开时给出，描述这本书实际具备的内容能力：

```ts
type Layout = 'reflow' | 'fixed'
type TextAvailability = 'full' | 'partial' | 'none'
type ChapterModel = 'structured' | 'page' | 'none'
type SelectionModel = 'text' | 'region' | 'both' | 'none'

interface BookProfile {
  layout: Layout
  text: TextAvailability
  chapters: ChapterModel
  selection: SelectionModel
  toc: boolean
  /** 选区是否带完整段落上下文；翻译按段进行时使用 */
  blockText: boolean
}
```

画像只描述事实，不描述按钮。按钮显示、置灰、隐藏由**能力派生函数**统一计算：

```ts
interface BookCapabilities {
  typography: boolean      // 字号 / 行距 / 段距 / 页边距
  columns: boolean         // 双栏
  flow: boolean            // 分页 / 滚动
  customCss: boolean
  zoom: boolean
  spread: boolean
  pageJump: boolean
  search: boolean
  textSelection: boolean
  regionSelection: boolean
  pageNote: boolean
  lookup: boolean
  translate: boolean
  ask: boolean
  quiz: boolean
  explain: boolean
  chapterCheck: boolean
  knowledge: boolean
  assistantBookScope: boolean
  stablePage: 'computed' | 'page'
  skipChapterExtraction: boolean
}
```

派生关系（单一实现，放在 `apps/desktop/src/lib/book-profile.ts`）：

| 能力 | 规则 |
|---|---|
| `typography / columns / flow / customCss` | `layout === 'reflow'`；其中 `columns / flow / customCss` 仅 foliate 电子书（EPUB / MOBI / FB2） |
| `zoom / spread / pageJump` | `layout === 'fixed'` |
| `search` | `text !== 'none'` |
| `textSelection` | `selection` 含 `text` |
| `regionSelection / pageNote` | `selection` 含 `region` |
| `lookup / translate / ask / quiz / explain` | `textSelection && text !== 'none'` |
| `chapterCheck` | `chapters === 'structured' && text === 'full'` |
| `knowledge / assistantBookScope` | `text !== 'none'` 且章节正文总量达到下限 |
| `stablePage` | `layout === 'fixed'` 用页码，否则按字符累计 |
| `skipChapterExtraction` | `text === 'none'`，图片书直接跳过逐页抽文 |

## 3. 各格式的画像

| 输入 | format | origin | layout | text | chapters | selection | toc | blockText |
|---|---|---|---|---|---|---|---|---|
| EPUB | epub | epub | reflow | full | structured | text | 有 | 是 |
| TXT | txt | txt | reflow | full | structured | text | 有 | 否（待补） |
| 文字型 PDF | pdf | pdf | fixed | full | page | both | 有则显示 | 否 |
| 扫描 PDF | pdf | pdf | fixed | partial / none | page | region | 有则显示 | 否 |
| 图片书 | pdf | image-book | fixed | none | page（空） | region | 无 | 否 |
| Markdown | epub | markdown | reflow | full | structured | text | 有 | 是 |
| Markdown 目录 | epub | markdown-folder | reflow | full | structured | text | 有（嵌套目录树） | 是 |
| HTML | epub | html | reflow | full | structured | text | 有 | 是 |
| DOCX | epub | docx | reflow | full | structured | text | 有 | 是 |
| MOBI / AZW / AZW3 | mobi / azw / azw3 | mobi | reflow | full | structured | text | 有 | 是 |
| FB2 / FBZ | fb2 / fbz | fb2 | reflow | full | structured | text | 有 | 是 |
| CBZ 漫画 | cbz | cbz | fixed | none | page | none | 有则显示 | 否 |

由此得到用户可见的差异：

| 功能 | EPUB / 文档 / MOBI / FB2 | TXT | 文字 PDF | 扫描 PDF | 图片书 | CBZ 漫画 |
|---|---|---|---|---|---|
| 字号 / 行距 / 页边距 | 有 | 有 | 无 | 无 | 无 | 无 |
| 双栏 / 滚动模式 / 自定义 CSS | 有 | 无 | 无 | 无 | 无 | 无 |
| 缩放 / 单双页 / 页码跳转 | 无 | 无 | 有 | 有 | 有 | 无（仅翻页） |
| 书内搜索 | 有 | 有 | 有 | 有，提示可能不全 | 无 | 无 |
| 划词查词 / 翻译 / 问助手 | 有 | 有 | 有 | 有文字的页可用 | 无 | 无 |
| 划词出题 / 费曼 | 有 | 有 | 有 | 有文字的页可用 | 无 | 无 |
| 文本高亮 | 有 | 有 | 有 | 有文字的页可用 | 无 | 无 |
| 框选标注 / 页笔记 | 无 | 无 | 有 | 有 | 有 | 无 |
| 章末关卡 | 有 | 有 | 无 | 无 | 无 | 无 |
| 知识库编译 / 整书问答 | 有 | 有 | 有 | 视正文量 | 无 | 无 |
| 标注导出稳定页 | 字符累计 | 字符累计 | 页码 | 页码 | 页码 | 页码 |

CBZ 目前是只读漫画：只能翻页（按钮与方向键），页码、缩放工具栏、标注与文字动作都未接；页目录来自压缩包自然排序。

## 4. 来源 sidecar

### 4.1 统一文件

把当前图片书的 `{id}.imgbook.json` 收敛为通用来源 sidecar：

```
books/{id}.origin.json
```

```json
{
  "version": 1,
  "origin": "image-book",
  "created_at": 1760000000000,
  "detail": {
    "page_count": 12,
    "sources": [{ "name": "IMG_001.jpg", "sha256": "…", "bytes": 123456 }]
  }
}
```

- 文档导入写 `origin: "markdown" | "html" | "docx" | "markdown-folder"`，`detail` 记录原始文件名和降级项；`markdown-folder` 额外记录 `file_count`。
- 原生 EPUB / PDF / TXT 不写 sidecar，读取时按 `format` 回退。
- 不新增数据库列，不占用四期 migration 70。
- 备份按目录收集，sidecar 自动纳入；删除书籍时随书进 trash。
- 书库列表需要来源时，Rust 侧读取 sidecar；文件很小，按书数量线性读取可接受。

### 4.2 图片书身份不变

`book_id` 仍是图片集合哈希（见 PLAN D2），sidecar 只补充来源事实，不参与去重。

## 5. 文字层探测

### 5.1 图片书直接确定

导入时写 `text: "none"`，打开时读 sidecar，不做逐页探测，也不启动章节抽取。

### 5.2 普通 PDF 采样探测

`pdf` provider 在 `openPdf` 后抽样页面（首页、第 2 页、中间页、末页），用 `getTextContent()` 统计非空白字符：

- 所有样本都有足量文字 → `full`
- 部分样本有文字 → `partial`
- 所有样本为空 → `none`

探测只读 PDF 文本层，不依赖 DOM，也不阻塞首屏超过一个短超时。超时按 `partial` 处理，后续页面加载时可以细化。

### 5.3 替换现有扫描提示

现在的 `checkScanned` 是「连续 3 页空文字才提示」，图片书也会误触发。改为：

- `text === 'none'`：图片书不显示横幅；原生扫描 PDF 显示「本书没有文字层，搜索与划词不可用」。
- `text === 'partial'`：只在搜索面板里提示「部分页面是图片，结果可能不全」，不弹全局横幅。
- `text === 'full'`：不提示。

## 6. UI 呈现规则

不能一律隐藏，也不能一律置灰。按「用户会不会找这个功能」分两类：

| 情况 | 处理 | 例子 |
|---|---|---|
| 这类书天然没有此功能 | 隐藏 | PDF 的字号/行距；图片书的双栏/滚动模式 |
| 这类书本该有，但这本不具备 | 置灰 + 原因 | 图片书的搜索、查词、翻译、出题；扫描 PDF 的整书问答 |
| 部分可用 | 可用 + 局部提示 | 部分文字层 PDF 的搜索 |

具体落点：

1. Reader 头部：搜索按钮在 `caps.search === false` 时置灰，`title` 说明「本书没有文字层」。
2. 选区工具条：框选产生的选区只显示「高亮 / 批注 / 页笔记」相关动作；查词、翻译、问助手、出题、费曼按 `selection` 能力隐藏，避免把「第 N 页框选」当正文发给模型。
3. 阅读设置：`typography === false` 时只保留主题；TXT 仍保留编码与分章。
4. 学习入口：`chapterCheck === false` 时不出现章末关卡；`quiz === false` 时「考 / 讲」隐藏；知识库入口置灰并说明「需要文字版」。
5. 命令面板与快捷键说明：用同一份 `caps` 过滤，避免面板里还能点到已禁用的命令。
6. 书库：格式筛选保留 EPUB / PDF / TXT，另加「来源」徽标（图片书 / Markdown / Markdown 目录 / HTML / Word）；不把来源塞进格式筛选，避免筛选项爆炸。
7. 首页与书库提示文案：从「支持 EPUB / PDF / TXT」更新为「EPUB / PDF / TXT / Word / Markdown / HTML / 图片书」。

## 7. 代码改造点

| 区域 | 改法 |
|---|---|
| `packages/reader/src/index.ts` | `OpenedBook` 增加 `profile` 与 `probeText?`；各 provider 返回自己的画像 |
| `packages/reader/src/pdf.ts` | 返回 `layout='fixed'`、`chapters='page'`、`selection='both'`；实现文字层采样 |
| `packages/reader/src/txt.ts` | 返回 `layout='reflow'`、`text='full'`、`chapters='structured'`、`selection='text'` |
| 新文件 `packages/reader/src/documents.ts` | 原样导入的 Markdown / HTML / DOCX 复用重排链路，提供 `reflow` 画像与 HTML 分章 |
| 新文件 `apps/desktop/src/lib/book-profile.ts` | 合并 provider 画像 + origin，派生 `BookCapabilities`；所有 UI 只读这里 |
| `apps/desktop/src/components/Reader.tsx` | 用 `caps` 替换散落的 `format ===`；图片书跳过章节抽取；框选/页笔记按 `caps` 接线 |
| `apps/desktop/src/components/SearchPanel.tsx` | 入参从 `format` 改为 `enabled` 或 `textAvailability` |
| `apps/desktop/src/components/ReadingSettingsPanel.tsx` | 用 `caps.typography / columns / flow / customCss` |
| `apps/desktop/src/lib/ui-slots.ts` | 选区动作上下文增加 `selectionKind / textCapable` |
| `apps/desktop/src/lib/commands.ts` | 命令项按 `caps` 过滤或置灰 |
| `apps/desktop/src/components/Library.tsx`、`LibraryToolbar.tsx`、`BookCard.tsx` | 来源徽标；格式筛选保持不变 |
| `apps/desktop/src-tauri/src/image_book.rs` | sidecar 改名并写入 `origin` |
| `apps/desktop/src-tauri/src/doc_import/*` | 文档导入写 sidecar |
| `apps/desktop/src-tauri/src/export.rs` | 稳定页判断继续按 `format`，无需改；图片书天然是 PDF |

## 8. 对 3.5 期计划的调整

1. W1 新增 **I0-2 能力画像契约**（1 人日）：类型、派生函数、provider 画像、文字层探测、表驱动单测；先不改行为。
2. I3-1 从「Reader 对图片书不显示扫描提示」升级为「接能力画像」：图片书 `text=none`、跳过抽章、搜索/学习入口按能力处理。
3. I4-1/I4-3 的框选与页笔记通过 `caps` 接线，不再写新的 `format === 'pdf'`。
4. I5/I6 文档导入支持原样入库与转 EPUB 两种形态，均写 sidecar；原样形态由 `documents.ts` 提供重排画像，转 EPUB 形态复用 EPUB 画像。
5. I7 新增能力矩阵测试：对每种画像断言搜索、划词、框选、章末关卡、知识库的开关。
6. 工作量从 16 人日调整为 17 人日，含缓冲 19 人日。
7. 出口条件新增：图片书的搜索/查词/翻译/出题入口要么隐藏、要么置灰并说明原因；普通 PDF 与 EPUB 行为不回退。

## 9. 验收

1. 原生 EPUB、TXT、文字 PDF、扫描 PDF、图片书、Markdown、HTML、DOCX、MOBI/AZW3、FB2、CBZ 各取一本，功能开关与能力矩阵一致。
2. 图片书打开时不出现扫描件横幅，搜索/查词/翻译/出题不可用且有原因；翻页、缩放、框选、页笔记、书签正常。
3. 扫描 PDF 的搜索仍可用，并明确提示「部分页面可能无文字」；不误伤文字 PDF。
4. 框选产生的选区不出现查词/翻译/问助手/出题入口。
5. Markdown / HTML / DOCX 导入后，EPUB 侧功能与原生 EPUB 一致；书库显示来源徽标。Markdown 目录导入后，一本书的目录树与文件夹层级一致（README/index 作为分组入口，纯分组目录取其首篇文章）。
6. 命令面板、快捷键说明与工具栏的可用状态一致。
7. `books.format` 为 `epub/pdf/txt/md/html/docx/mobi/azw/azw3/fb2/fbz/cbz`（migration 70 六种，migration 80 扩到十二种）；转 EPUB 形态落 `epub`；四期同步迁移现按 **85** 执行（81 为空号，见四期文档）。

## 10. 待定

| # | 待定 | 建议 |
|---|---|---|
| C1 | 图片书是否需要「整书问答」的替代入口（如用户手动输入问题） | 已定：首版不做，避免无正文时产生空回答 |
| C2 | 部分文字层 PDF 的阈值 | 先按「样本页有 20 个非空白字符」算有文字，跑真实样本再调 |
| C3 | DOCX 降级项是否要在书库可见 | 首版只在导入结果提示，不长期展示 |
| C4 | TXT 是否补 `blockText` | 建议补，翻译质量与 EPUB 对齐；可放到 3.5 后 |
| C5 | 来源 sidecar 是否同步到其他设备 | 图片不同步、只同步标注；sidecar 作为本机书籍文件的一部分随备份走 |

## 11. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.2 | 2026-11-06 | 首版：三层模型、能力矩阵、文字层探测、UI 呈现规则与代码改造点 |
| v0.3 | 2026-11-06 | 回写实现：`books.format` 扩展为六种（migration 70），文档导入分原样/转 EPUB 两形态；补 `documents.ts` 改造点；验收第 7 条按实际 schema 修正 |
| v0.4 | 2026-11-08 | 补长尾格式：`books.format` 扩到十二种（migration 80），新增 MOBI/AZW/AZW3、FB2/FBZ、CBZ 画像与能力行；`SelectionModel` 增加 `none`，`regionSelection/pageNote` 不再由 `fixed` 兜底；四期迁移改按 81 |
| v0.5 | 2026-11-08 | 新增来源 `markdown-folder`：一个 Markdown 目录合并成一本书、目录树即章节树；能力取 EPUB 画像，不新增 `books.format` 取值 |
