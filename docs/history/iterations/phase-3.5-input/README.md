# 3.5 期：输入扩展

- **状态**：代码已提交（`e82179f`），11-08 追加长尾电子书格式（`ccc8324`，迁移 80）与文件夹多书合集（`6eaf565`，迁移 82，已在 3.6 期升级为阅读项目）；`e82179f` 时 `npm run typecheck` 通过、`npm test` 409 项全绿、`cargo test --features ai,local-infer` 140 项全绿；12 条出口的人工回归待执行，追加项未单独重跑 3.5 全量回归。
- **一句话目标**：一组照片/板书、Markdown/HTML/DOCX 能直接进书库，图片页可框选标注、可写页笔记。
- **详细文档**：[PLAN.md](PLAN.md)（开发计划与实现结果）· [FORMAT-CAPABILITIES.md](FORMAT-CAPABILITIES.md)（format / origin / profile 三层模型）
- **上游**：[分期总表](../README.md)、[三期计划](../phase-3-learning/PLAN.md)、[四期计划](../phase-4-connect/PLAN.md)
- **依赖**：一至三期的阅读器、PDF 框选锚点与标注存储；本期不新增渲染器，不改四期范围。

## 范围

### 本期做

| 能力 | 产物 | 复用链路 |
|---|---|---|
| 一组 JPEG / PNG / WebP | 每图一页的标准 PDF | 现有 PDF 阅读、翻页缩放、进度、书签、`pdf-region` 标注、备份 |
| Markdown / HTML / DOCX | 原样入库，或转成标准 EPUB | 原样：文档渲染链路；转 EPUB：现有 EPUB 阅读、目录、搜索、标注、查词 |
| PDF 框选 | `pdf-region` 标注 | 现有标注渲染、定位、导出与回导 |
| 页级笔记 | `excerpt + pdf-region` 整页锚点 | 现有笔记列表与编辑器 |
| 格式能力画像 | `origin` + `profile` + `BookCapabilities` | 书库来源徽标、搜索/查词/翻译/出题等入口按能力开合 |

### 本期不做

OCR、图片全文搜索、查词、问 AI、参与 wiki 编译；图片文件跨设备同步；HEIC/HEIF；移动端导入；DOCX 公式/图表/SmartArt 精确还原。

## 已落地（2026-11-06）

- **图片书**：多选图片或选文件夹（递归 3 层、跳过隐藏目录、自然排序）、导入预览与排序、EXIF 方向校正、集合哈希去重、自写最小 PDF、封面取第一页、来源 sidecar。
- **图片书阅读**：复用 PDF 阅读器；能力画像为 `text=none`，不出现「扫描版 PDF」提示；翻页、缩放、进度、书签、备份正常。
- **PDF 框选与页笔记**：工具条框选模式、坐标归一化、最小尺寸与 Esc 取消；页笔记复用 `excerpt + pdf-region`，不改表结构。
- **文档导入**：Markdown / HTML / DOCX 支持「原样导入」与「转成 EPUB」两种形态；原样形态使用 `format = md/html/docx`，转 EPUB 形态落 `epub`；导入对话框默认原样，阅读器内可再转 EPUB。
- **能力画像**：书库来源徽标；搜索、划词动作、框选、章末关卡、知识库入口统一读 `book-profile.ts` 派生能力。
- **schema**：migration 70 重建 `books` 表以允许 `md/html/docx`；migration 71 为知识库释义索引；四期同步迁移按 72 执行（后顺延至 81）。

## 追加落地（2026-11-08）

- **长尾格式**（`ccc8324`）：MOBI / AZW / AZW3 / FB2 / FBZ / CBZ 直接入库；migration 80 重建 `books` 表扩展 `format` 白名单。能力矩阵与只读边界见 [FORMAT-CAPABILITIES.md §3](FORMAT-CAPABILITIES.md#3-各格式的画像)，本阶段 PLAN 未单列该追加节。
- **文件夹多书合集**（`6eaf565`）：导入菜单新增「导入文件夹为合集」，扫描只到下一层，逐个直接子项判定为 Markdown 书稿目录 / 单本电子书 / 图片目录；migration 82 新建 `collections` 与 `books.collection_id`；图片书新增按文件名 / 修改时间排序。实现在 `collection.rs`，验证见 [PLAN.md §7.5](PLAN.md#75-追加文件夹多书合集与图片书排序2026-11-08)；Markdown 目录合并导入见 [PLAN.md §7.4](PLAN.md#74-追加markdown-目录合并导入2026-11-08)。
- 合集随后被 3.6 期「阅读项目」取代（migration 84 把 `collections` 重命名为 `projects`），3.5 只保留导入能力，书库呈现以 [3.6 期](../phase-3.6-project/README.md) 为准。

## 验收

12 条出口条件与手工检查清单见 [PLAN.md §7](PLAN.md#7-验收)。自动化部分已由 typecheck 与单测覆盖；图片页序/方向/重复导入、框选往返、中文文档与 DOCX 降级等仍需人工回归。

## 与计划的偏差

- 计划 v0.2 写「文档统一产出 EPUB、不改 schema」；实际实现为「原样入库 + 可选转 EPUB」，原样形态占用了 migration 70，`books.format` 取值扩展到六种。该偏差已回写 PLAN v0.3 与格式能力画像 v0.3。
- 计划中的 17 人日为估算；实际施工未单独记工时。
