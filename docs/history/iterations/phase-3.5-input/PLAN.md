# 3.5 期 · 输入扩展开发计划

- 状态：v0.4（2026-11-07），代码已提交（e82179f）；自动检查 TS 409 项、Rust 140 项全绿；人工回归与 12 条出口待执行
- 定位：四期「连接与开放」之前插入的独立输入线，不改变四期范围；原样文档格式占用 migration 70，四期同步迁移已由 70 顺延到 72
- 上游：[分期总表](../README.md)、[三期计划](../phase-3-learning/PLAN.md)、[四期计划](../phase-4-connect/PLAN.md)
- 配套设计：[格式能力画像](FORMAT-CAPABILITIES.md)
- 目标：把「一组照片/板书」和「Markdown / HTML / DOCX」变成 Glossa 现有阅读器能直接打开的书，并让图片页可框选标注

## 1. 一句话方案

| 输入 | 产物 | 复用链路 |
|---|---|---|
| 一组 JPEG / PNG / WebP 图片 | 每图一页的标准 PDF | 现有 PDF 阅读、翻页缩放、进度、书签、`pdf-region` 标注、备份 |
| Markdown / HTML / DOCX | 标准 EPUB | 现有 EPUB 阅读、目录、搜索、标注、查词 |

两条都只新增「导入时转换」，不新增书籍格式、不新增渲染器、不改 `books.format` 的 `epub/pdf/txt` 取值，因此不占用四期预留的 migration 70。

## 2. 范围与非目标

### 2.1 本期做

1. 图片书导入：多选图片、选文件夹、导入前预览/排序/删除、自然排序、EXIF 方向校正、去重、封面取第一页。
2. 图片书阅读：复用 PDF 阅读器；不显示无意义的「扫描版 PDF」提示；进度、书签、笔记正常。
3. PDF 框选标注：无文字层页面可拖拽框选，保存为 `pdf-region`；框选标注可重开、可定位、可导出回导。
4. 页级笔记：在当前页创建整页笔记，不依赖文字选区。
5. Markdown → EPUB：标题、段落、列表、引用、代码、表格、链接、本地图片。
6. HTML → EPUB：正文抽取、标签白名单、脚本/样式剥离、本地图片、链接。
7. DOCX → EPUB：段落、标题、粗斜体、列表、表格、内嵌图片、超链接；复杂排版降级并提示。
8. 失败语义：损坏文件、空文件、超大图片、无权限、生成失败均不落半本书，给出可读错误。

### 2.2 本期不做

| 不做 | 原因 / 后续 |
|---|---|
| OCR、图片全文搜索、查词、问 AI、参与 wiki 编译 | 图片书没有文本层；先保证「能看能标」 |
| 图片文件跨设备同步 | 既定口径：图片不同步，只同步标注；同组图片在另一台设备重新导入后按同一 `book_id` 命中 |
| HEIC / HEIF | 解码依赖与许可后置；首版 JPEG / PNG / WebP |
| 移动端导入 | 本期只做桌面端；移动端沿用现有能力边界 |
| 自动相册分组、重复照片识别 | 首版按用户本次选择的一组图处理 |
| DOCX 公式、图表、SmartArt、文本框精确还原 | 有损转换，降级为可读文本/占位并提示 |
| 远程图片抓取 | 保持离线优先；远程图片不下载，保留链接或占位 |

## 3. 已定架构

### D0 格式能力画像（配套设计）

`format` 只表示存储格式与渲染器；另外两层信息单独建模：

- `origin`：怎么进来的（原生 EPUB/PDF/TXT、图片书、Markdown、HTML、DOCX），写入 `books/{id}.origin.json`，无 sidecar 时按 `format` 回退。
- `profile`：打开时由 provider 给出 `layout / text / chapters / selection / toc / blockText`，再由 `apps/desktop/src/lib/book-profile.ts` 统一派生按钮能力。

图片书是 `pdf + text=none`，扫描 PDF 是 `pdf + text=partial|none`，Markdown/HTML/DOCX 是 `epub + text=full`；搜索、划词动作、框选、章末关卡、知识库都按派生能力开合，不再新增 `format === 'pdf'` 分支。完整矩阵与代码改造点见[格式能力画像](FORMAT-CAPABILITIES.md)。

### D1 图片书 = 标准 PDF

导入时把每张图缩放、校正方向、编码为 JPEG，逐页写入 PDF。入库 `format='pdf'`，文件名为 `{id}.pdf`。阅读端零分支，现有 PDF 页码、进度、书签、标注、备份全部直接可用。

### D2 `book_id` = 图片集合哈希

对每个文件算 SHA-256，把哈希按字典序排序后拼接再算一次 SHA-256，得到集合哈希：

```
id = sha256( sort([sha256(file_i)]) . join("") )
```

- 同一组图片无论文件名、选择顺序、设备路径是否相同，都得到同一个 `id`。
- `books.file_hash` 存集合哈希，`books.id` 与文件名都用它；它是「逻辑身份」，不等于生成的 PDF 字节哈希。
- 去重沿用 `find_by_hash`：第二次导入同组图直接返回已有书。
- 页面顺序由导入对话框决定；顺序变化不改变 `id`，已有书不会被覆盖。

### D3 统一来源 sidecar；原样文档占用 migration 70

所有转换输入在 `books/{id}.origin.json` 写来源清单；原生 EPUB/PDF/TXT 不写，按 `format` 回退：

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

- 文档导入写 `origin: "markdown" | "html" | "docx"`，`detail` 记录原始文件名与降级项。
- 读取端用来源与 provider 画像派生能力；图片书据此直接得到 `text=none`，不启动逐页抽文。
- 备份按目录收集，sidecar 自动进备份；删除书籍时随书文件一起进 trash。
- 图片书与文档都不新增数据库列。文档「原样导入」需要把 `books.format` 的取值从三种扩到 `epub/pdf/txt/md/html/docx`，SQLite 不能修改 CHECK，只能重建表，因此占用 migration 70；「转 EPUB」形态仍落 `epub`，不新增取值。四期同步迁移顺延到 72。

### D4 PDF 生成器自写，图片按 JPEG 内嵌

- 单页尺寸取图片长边 842pt（A4 长边），短边按比例，页面与图片同比例、全出血。
- 图片统一转 RGB8、长边不超过 2400px、JPEG 质量 85，逐张处理，避免整本书同时驻留内存。
- JPEG 以 `DCTDecode` 直接写入 PDF；PNG / WebP 解码后重编码为 JPEG。
- EXIF Orientation（1–8）在导入时应用旋转/翻转；只解析 JPEG APP1。
- 首版约束：最多 500 张，单张不超过 50MB，生成 PDF 不超过 512MB；超限在导入前拒绝，不进入生成。

### D5 框选标注复用 `pdf-region`

- 锚点格式不变：`{ kind: 'pdf-region', page, rects: [[x,y,w,h], ...] }`，坐标 0–1 归一化。
- 新增「框选」模式：在 PDF 工具条开启后，页面内拖拽出矩形，松手生成 `glossa-text-selection` 事件；`quote` 用 `第 N 页框选`，`cfi` 用 `pdf::{page}::{rect}`。
- 已有 `drawAnnotations` 负责渲染、点击定位、闪烁，不改锚点消费方。
- 框选最小边长 1.5% 页面宽高；Esc 取消；拖拽期间禁用文本选择，避免与现有选区冲突。

### D6 页级笔记复用 `excerpt`

- 无文字层页面点「本页笔记」，创建 `kind='excerpt'`、`anchorKind='pdf-region'` 的标注。
- `quote` 固定为 `第 N 页`，`note` 为用户正文，锚点用整页矩形；不绘制底色。
- 笔记列表与编辑器按「`excerpt` + `pdf-region` + `quote` 匹配 `第 N 页`」显示为「页笔记」，不改表结构。

### D7 文档导入：原样入库 + 可选转 EPUB

- **原样入库（默认）**：Markdown / HTML / DOCX 保留源文件，`format` 取 `md/html/docx`；阅读时由 `packages/reader/src/documents.ts` 解析为可重排 HTML，复用 TXT 的分章与阅读链路。
- **转 EPUB（可选）**：先转成 XHTML，再按标题或体积切章，打包为 EPUB 3；导入对话框可选，阅读器内也可再次转换。
- EPUB 结构：`mimetype`（不压缩）、`META-INF/container.xml`、`OEBPS/content.opf`、`nav.xhtml`、样式、章节、图片。
- 生成后走现有 `epub::parse` 提取标题/作者/封面，再按现有流程入库。
- 同一份源文件可以同时存在「原样」与「转 EPUB」两本书，原样形态的主键带 `:native` 后缀以避免冲突。
- 标题优先级：文档内标题 > 文件名；作者可空；语言默认 `zh`。
- 本地相对路径图片嵌入；远程图片不抓取；缺失图片保留 alt 文本；DOCX 公式、脚注、文本框、对象等降级项在导入结果中提示。

## 4. 工作包

工作量按 P0 计，单位人日。

| 编号 | 工作包 | 内容 | 估时 | 依赖 |
|---|---|---|---|---|
| I0-1 | 契约与夹具 | 固化集合哈希、sidecar、PDF 页尺寸、锚点 cfi；准备 JPEG/PNG/WebP、EXIF 旋转、损坏图、中文名、Markdown/HTML/DOCX 夹具 | 1.0 | — |
| I0-2 | 格式能力画像 | `BookProfile` / `BookCapabilities` 类型与派生函数；provider 返回画像；PDF 文字层采样；表驱动单测；先不改现有行为 | 1.0 | — |
| I1-1 | 图片校验与集合哈希 | 扩展名 + 魔数校验、自然排序、逐文件 SHA-256、集合哈希、数量/体积上限 | 0.5 | I0-1 |
| I1-2 | 图片解码与方向校正 | 接入 `image`；EXIF Orientation；长边缩放；统一 RGB8；逐张编码 JPEG；失败定位到文件 | 1.0 | I1-1 |
| I1-3 | 最小 PDF 写出 | 页对象、图片 XObject、内容流、xref/trailer；一图一页；长边 842pt | 1.0 | I1-2 |
| I1-4 | 图片书入库 | 生成到 `.part`、写 sidecar、封面、`insert_book`、失败清理、`find_by_hash` 去重、删除时清理 sidecar | 1.0 | I1-3 |
| I2-1 | 导入入口 | 工具条/书库入口：多选图片、选择文件夹；文件夹递归深度与隐藏目录规则；自然排序 | 0.5 | I1-1 |
| I2-2 | 导入预览对话框 | 缩略图、拖拽/按钮排序、删除、追加、标题、页数与体积提示、确认/取消 | 1.0 | I2-1、I1-4 |
| I2-3 | 批量与拖拽接线 | 图片文件/文件夹拖入弹预览；与 EPUB/PDF/TXT 混合拖入时分别处理；错误汇总 | 0.5 | I2-2 |
| I3-1 | 图片书识别与能力接线 | 读来源 sidecar；图片书画像 `text=none`；跳过章节抽取；扫描提示改由画像驱动；搜索/划词/学习入口按能力开合 | 1.0 | I0-2、I1-4 |
| I3-2 | 阅读回归 | 封面、标题、页码、进度恢复、书签、目录占位、备份恢复逐项验证 | 0.5 | I3-1 |
| I4-1 | PDF 框选模式 | 工具条开关、拖拽层、坐标归一化、最小尺寸、Esc 取消、与文本选区互斥 | 1.0 | I3-1 |
| I4-2 | 框选标注落库与重放 | 生成 selection detail、`pdf-region` cfi、去重、重开定位、闪烁 | 0.5 | I4-1 |
| I4-3 | 页级笔记 | 「本页笔记」入口、整页锚点、列表/编辑器显示「页笔记」 | 0.5 | I4-2 |
| I4-4 | 标注边界 | 同页多框、缩放/单双页切换后的坐标、导出/导入往返、删除 | 0.5 | I4-2 |
| I5-1 | Markdown → XHTML | `pulldown-cmark`；标题/列表/引用/代码/表格/链接；本地图片收集；原始 HTML 走白名单 | 1.0 | I0-1 |
| I5-2 | HTML → XHTML | `scraper` 解析；标签/属性白名单；脚本、样式、iframe 剥离；编码识别；正文抽取 | 1.0 | I0-1 |
| I5-3 | EPUB 打包与入库 | 章节切分、OPF/nav、图片资源、`epub::parse`、来源 sidecar、去重与错误提示 | 0.5 | I5-1、I5-2 |
| I6-1 | DOCX 解析 | `zip` + `roxmltree`；段落/标题/粗斜体/下划线/列表/表格/超链接/内嵌图片；关系表解析 | 1.0 | I0-1 |
| I6-2 | DOCX → EPUB | XHTML 生成、脚注降级、图片资源、复用 I5-3 打包 | 0.5 | I6-1、I5-3 |
| I6-3 | 有损降级提示 | 公式/图表/SmartArt/文本框/批注计数；导入结果提示「部分排版已简化」 | 0.5 | I6-2 |
| I7-1 | 自动检查 | `npm run typecheck`、`npm test`、`cargo test --features ai,local-infer`；新增 Rust 单测、TS 单测与能力矩阵测试 | 1.0 | 全部 |
| I7-2 | 人工回归 | 图片页序/方向/大图/重复导入/框选往返；中文 Markdown、图文 HTML、Word 长文/空文档/损坏文件 | 0.5 | I7-1 |

合计 17 人日；含联调缓冲按 19 人日排。

## 5. 顺序与并行

| 波次 | 内容 | 说明 |
|---|---|---|
| W1 | I0-1、I0-2、I1-1 | 契约、能力画像与夹具先行；不碰 UI |
| W2 | I1-2、I1-3、I1-4 | 后端串行，生成链路必须一次打通 |
| W3 | I2-1、I2-2、I2-3、I3-1、I3-2 | UI 与阅读接线；I2 独占导入对话框组件 |
| W4 | I4-1、I4-2、I4-3、I4-4 | 框选与页笔记；只改 PDF provider 与 Reader 的 PDF 分支 |
| W5 | I5-1、I5-2、I5-3 | 文档转换可与 I4 并行（文件不相交） |
| W6 | I6-1、I6-2、I6-3 | DOCX 最后做，复用 EPUB 打包 |
| W7 | I7-1、I7-2 | 全量自动检查 + 人工回归 |

单人顺序：I1 → I2 → I3 → I4 → I5 → I6 → I7。图片书先形成可用闭环，再做文档格式。

## 6. 文件所有权

| 区域 | 文件 | 归属 |
|---|---|---|
| Rust 新模块 | `apps/desktop/src-tauri/src/image_book.rs` | I1 |
| Rust 新模块 | `apps/desktop/src-tauri/src/doc_import/mod.rs`、`markdown.rs`、`html.rs`、`docx.rs`、`epub_build.rs` | I5 / I6 |
| Rust 共享 | `lib.rs`（命令注册、导入复用）、`Cargo.toml` | I1 统一接线，I5/I6 只提交模块与依赖，不并发改 `lib.rs` |
| Rust 既有 | `epub.rs`（复用，不改）、`backup.rs`（无需改） | 只读 |
| 前端新组件 | `apps/desktop/src/components/ImageBookDialog.tsx`、`image-book.css` | I2 |
| 前端能力层 | `apps/desktop/src/lib/book-profile.ts` | I0-2 |
| 前端共享 | `App.tsx`、`lib/api.ts`、`Reader.tsx` | I1/I2/I3/I4 串行小改，禁止整段重写 |
| Reader 包 | `packages/reader/src/pdf.ts`、`index.ts` | I4 独占 |
| 测试 | Rust `#[cfg(test)]` 放各模块；TS 放现有测试目录 | 各自工作包 |

## 7. 验收

### 7.1 出口条件

1. 选中一组 JPEG/PNG/WebP 导入后只得到一本书，页序与对话框一致，封面为第一页。
2. 同一组图片再次导入（换文件名、换顺序、换目录）返回同一 `book_id`，不产生第二本。
3. 带 EXIF 旋转的照片显示方向正确；100 页导入不 OOM、生成时间可接受。
4. 图片书打开后不出现「扫描版 PDF」提示；页码、进度恢复、书签正常。
5. 在无文字层页面框选可创建标注；关闭重开、切单双页、缩放后位置一致；导出 JSON 再导入不重复。
6. 页级笔记可创建、编辑、删除，列表显示为「页笔记」。
7. Markdown / HTML / DOCX 均可导入为 EPUB；目录、中文、段落、列表、图片正常。
8. DOCX 公式/图表等复杂内容不导致导入失败，结果里有降级提示。
9. 损坏/空/超限文件给出可读错误，书库不出现半本书。
10. `books.format` 增加 `md/html/docx` 以支持原样导入（migration 70）；转 EPUB 形态仍落 `epub`；四期同步迁移按 72 执行。
11. `npm run typecheck`、`npm test`、`cargo test --features ai,local-infer` 全绿。
12. 图片书的搜索/查词/翻译/出题入口要么隐藏、要么置灰并说明原因；普通 PDF 与 EPUB 行为不回退。

### 7.2 手工检查清单

- 图片：横拍/竖拍/带 EXIF 旋转/中文文件名/重复图/文件夹含子目录/超过 500 张。
- 阅读：单页/双页、缩放、翻到末页、退出重开、备份恢复。
- 标注：同页多框、跨页切换、暗色主题、导出 JSON、删除书籍。
- 文档：中文标题、相对路径图片、缺图、超长文、空文档、HTML 含脚本、DOCX 含表格与图片。

### 7.3 实现结果（2026-11-06）

工作包 I0–I7 的代码均已落地并提交（`e82179f`）。

- **自动检查**：`npm run typecheck` 通过；`npm test` 共 409 项全绿；`cargo test --features ai,local-infer` 140 项全绿；`acceptance-phase2.sh` 与 `acceptance-phase3.sh` 均通过。
- **已实现范围**：图片校验/集合哈希/EXIF 校正/最小 PDF 写出、图片书入库与阅读、PDF 框选与页笔记、Markdown/HTML/DOCX 双形态导入、`origin` sidecar、`profile` 能力画像与书库来源徽标、能力驱动入口开合。
- **与 v0.2 的偏差**：文档导入从「统一产出 EPUB」改为「原样入库（默认）+ 可选转 EPUB」，因此 `books.format` 扩展到六种并占用 migration 70；其余架构决定（图片书 = PDF、集合哈希、`pdf-region`/`excerpt` 复用、sidecar）按计划执行。
- **代码位置**：图片书 `apps/desktop/src-tauri/src/image_book.rs`；文档导入 `apps/desktop/src-tauri/src/doc_import/`；来源 `apps/desktop/src-tauri/src/origin.rs`；能力画像 `apps/desktop/src/lib/book-profile.ts`、`packages/reader/src/profile.ts`、`packages/reader/src/documents.ts`；导入入口 `App.tsx`、`ImageBookDialog.tsx`、`DocumentImportDialog.tsx`。
- **未完成**：§7.2 人工回归与 12 条出口的真机/手工取证。

### 7.4 追加：Markdown 目录合并导入（2026-11-08）

- **目标**：一个 Markdown 文件夹（如一本书的 `书稿md-英文/`，含 74 个 md、多级子目录）导入为**一本书**，目录树与文件夹层级一致，而不是 N 本散书。
- **实现**：`apps/desktop/src-tauri/src/doc_import/folder.rs` 递归收集 md → 逐篇转正文（跨文件相对链接重写为生成的 `chapter-N.xhtml`）→ 按目录结构生成嵌套 TOC → 打成一个 EPUB，`origin = "markdown-folder"`、`books.format = "epub"`，侧车 `detail.file_count` 记录篇数。纯分组目录（无自身正文）的目录项指向其首篇文章，保证目录可点；README/index 作为分组入口。
- **边界**：跳过隐藏目录与常见非正文目录，单次导入上限 5000 篇 / 12 层 / 512MB，按章节号自然排序（`ch02` 在 `ch10` 前），按内容哈希去重。
- **前端**：书库导入菜单新增「导入 Markdown 文件夹」，选目录后先探测 md 数量，≥2 篇（或目录内只有 1 篇 md 且无其他格式）才按整书导入；来源徽标显示「Markdown 目录」。
- **验证**：Rust 单测与 `#[ignore]` 真实目录端到端用例通过；在 dev 应用里对上述 74 篇书稿实跑 `list_markdown_files` + `import_document`，书库出现 1 张新卡片，打开后目录面板显示 7 章 + Appendix A–E 的嵌套结构。
- **已知小缺口**：生成封面沿用 Markdown 单篇的简化封面，长书名会截断；同一章下多个子目录的 README 因 H1 相同而同名显示，自动按目录名区分待补。

### 7.5 追加：文件夹多书合集与图片书排序（2026-11-08）

- **目标**：一个文件夹里放多本书时，导入为**一个合集**（书库里一张卡片，点开只看该合集的成员书）；同时图片书要能选「按文件名」或「按修改时间」排页序。
- **已定取舍**：合集用「合集卡片」呈现而非书库平铺；扫描范围**只到下一层**——每个直接子文件夹按 Markdown 书稿目录 / 单本电子书 / 图片目录判定为一本书，根层只收电子书文件，不做更深递归。
- **实现**：`apps/desktop/src-tauri/src/collection.rs` 逐项判定并复用已有导入器（`doc_import::import`、`import_book_path`、`image_book::import`），成功后统一挂到合集；命令 `import_collection`、`list_collections`。DB 占 migration 82：新建 `collections(id, title, created_at)`、`books.collection_id`（`ON DELETE SET NULL`）与索引；合集 id 取规范化路径 sha256 前 24 位（`collection-…`），同一文件夹重复导入复用同一合集。
- **边界**：跳过隐藏项与 `.git/node_modules/target` 等目录；子文件夹里超过 1 个电子书文件时报错要求拆分；根层散图与 Markdown/HTML/Word 不收，提示改用单本导入；根层已有 ≥2 篇 Markdown 时视为「一本书稿目录」，提示改用「导入 Markdown 文件夹」；一本都没导入成功时整次失败并列出跳过原因。
- **前端**：书库导入菜单新增「导入文件夹为合集」；主书库只显示合集卡片（带「N 本」徽标、成员封面叠放），点开后进入合集视图，仅列成员书并可「返回书库」；导入完成提示「已导入合集《标题》：N 本」，被跳过的条目单独提示。成员书仍按 `origin` sidecar 显示各自来源徽标。
- **图片排序**：`list_image_files` 改为返回 `{ path, modified }`，新增 `stat_image_files` 供文件选择器多选后补取修改时间；`ImageBookDialog` 增加分段开关「按文件名 / 按修改时间」，文件名用自然排序（`scan-2` 在 `scan-10` 前），时间排序按毫秒升序、同刻回退文件名；追加图片 / 追加文件夹 / 拖拽导入都遵循当前排序。页序在导入时固化成 PDF 页序，导入后仍可用上移/下移手工调整。
- **验证**：`npm run typecheck` 通过；`npm test` 88 项、i18n 10 项全绿；`cargo test --lib` 246 项通过（2 项忽略），含合集扫描与图片修改时间的单测。dev 应用实测：对临时夹具（Markdown 书稿目录 + 图片目录 + 根层 txt）跑 `import_collection`，书库出现 1 张合集卡片「3 本」，进入后只有 3 本成员书且可返回；图片书对话框在同一夹具上切换两种排序，文件名序为 `scan-2 / scan-03 / scan-10`，时间序为 `scan-10 / scan-2 / scan-03`，与文件触摸时间一致。验证数据与临时夹具已清理。
- **已知缺口**：删光合集内所有书后 `collections` 行不会自动清（`list_collections` 以 JOIN 计数，UI 上不可见，重新导入同目录会复用）；合集暂不支持改名、删除或手动往里加书；排序开关是对话框内的一次性选择，不记忆偏好。

## 8. 风险与待定项

| # | 风险 / 待定 | 处理 |
|---|---|---|
| R1 | `image` 解码增加构建体积与编译时间 | 只开 `jpeg/png/webp` 特性；不引入 PDF 生成大库 |
| R2 | 大量高分辨率照片导入慢/占内存 | 逐张处理、长边 2400px、导入上限；必要时后台任务化（后置） |
| R3 | 框选与文本选区互相干扰 | 框选模式显式开关，拖拽期间禁用文本选择；Esc 退出 |
| R4 | 生成 PDF 的字节哈希与集合哈希不同 | 明确 `file_hash` 存逻辑身份；不使用字节哈希做去重 |
| R5 | DOCX 排版有损 | 只承诺可读；降级计数并在导入结果提示 |
| R6 | HTML 含恶意脚本 | 标签/属性白名单，剥离 `script/iframe/style` 与危险 URL scheme |
| R7 | 图片书被误当扫描 PDF | sidecar 标记 + 读取端识别；sidecar 缺失时退回现有提示 |
| R8 | 能力判断再次散落回 `format ===` | 所有 UI 只读 `book-profile.ts`；I7 用表驱动矩阵测试守住 |
| T1 | 页级笔记是否新增 `kind='note'` | 本期用 `excerpt + pdf-region` 规避迁移；四期后如开 schema 再评估 |
| T2 | 是否支持 HEIC | 后置；先确认 `image` 解码与许可 |
| T3 | 是否支持远程图片/网络抓取 | 本期不做，保持离线 |
| T4 | 图片书页面尺寸是否可选 | 本期固定长边 842pt；有真实需求再加设置 |
| T5 | 文件夹是否递归 | 首版递归 3 层，跳过隐藏目录；超过上限给提示 |

## 9. 开工检查

- [x] 确认 `books.format` 只允许 `epub/pdf/txt`，图片书可落 `pdf`、文档可落 `epub`
- [x] 确认 `import_book` 的 sha256/去重/入库流程可复用
- [x] 确认 PDF `pdf-region` 锚点渲染与点击定位已存在
- [x] 确认 `ExportTarget` 与标注导入不改
- [x] 确认备份按目录收集，sidecar 自动纳入
- [x] I0-1 冻结集合哈希与 sidecar 字段后开始编码（已按 D2/D3 落地；文档原样形态另占 migration 70，见 §7.3）

## 10. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-11-06 | 建立图片书与文档导入独立计划：D1–D7、I0–I7、16 人日、11 条出口、5 项风险与 5 个待定 |
| v0.2 | 2026-11-06 | 增加 D0 格式能力画像与配套设计；来源 sidecar 统一为 `origin.json`；新增 I0-2；I3-1 改为能力接线；17 人日、12 条出口、6 项风险 |
| v0.3 | 2026-11-06 | 回写实现结果：文档导入改为「原样入库（默认）+ 可选转 EPUB」，`books.format` 扩到六种并占用 migration 70；图片书、框选、页笔记、能力画像均已落地；自动检查 TS 329 项全绿，Rust 未复跑；人工回归待做 |
| v0.4 | 2026-11-07 | 代码随 `e82179f` 提交入库；复跑 typecheck、TS 409 项、Rust 140 项与两期验收脚本均通过；剩余 §7.2 人工回归与 12 条出口取证 |
| v0.5 | 2026-11-08 | 追加 §7.4：Markdown 目录合并导入（一书一目录树），来源 `markdown-folder`，前端入口与来源徽标；能力矩阵同步 FORMAT-CAPABILITIES v0.5 |
| v0.6 | 2026-11-08 | 追加 §7.5：文件夹多书导入为合集（migration 82，合集卡片 + 合集视图，只扫下一层）；图片书新增按文件名/修改时间排序；TS 88 项、Rust 246 项全绿，dev 应用实测通过 |
