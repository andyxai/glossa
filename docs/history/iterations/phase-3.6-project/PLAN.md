# 3.6 期 · 阅读项目开发计划

- 状态：v0.4（2026-11-09），代码已提交（`6eaf565`，迁移 84）；自动检查全绿，人工出口已走查 7/10，余下 3 条受环境限制见 §7.3
- 定位：把 3.5 期「一层的文件夹合集」升级为「可层级展开的阅读项目」，为律师案卷、课程资料、多文档研究集这类「一个文件夹 = 一个项目」的用法提供统一入口；不改动 EPUB/PDF/TXT 阅读器与标注链路
- 上游：[分期总表](../README.md)、[3.5 期输入扩展](../phase-3.5-input/PLAN.md)、[四期连接与开放](../phase-4-connect/PLAN.md)
- 下游接缝：项目级 AI 整理目录、项目级知识分析（本期只留数据与界面接缝，不做 AI）

## 1. 一句话方案

书库顶层只有一种实体：**阅读项目**。项目可以是一本书、一组书、一个图片集或一组 Markdown/HTML/Word 文档；项目内部用 `project_nodes` 保存文件夹层级，书是叶子节点。单书项目点开直接进阅读器，多节点项目点开进项目树页，再按层级打开书。

| 输入 | 项目形态 | 点开后的行为 |
|---|---|---|
| 单个 EPUB / PDF / TXT / MOBI / CBZ 等 | 单书项目（一个根书节点） | 直接进阅读器 |
| 一组图片（单本图片书） | 单书项目 | 直接进 PDF 阅读器 |
| 一篇 Markdown / HTML / DOCX | 单书项目 | 直接进阅读器 |
| 一个带层级的文件夹 | 文件夹项目（多层文件夹 + 书叶子） | 进项目树页，逐层展开 |
| 文件夹里的图片子目录 | 该项目下的图片书叶子 | 在树里点开图片书 |
| 文件夹里的 Markdown 书稿目录（多篇 md 同目录） | 该项目下的一本书叶子 | 在树里点开 |

## 2. 范围与非目标

### 2.1 本期做

1. **统一项目模型**：新增 `projects` 与 `project_nodes`；所有书都必须归属一个项目；删除 3.5 期的「合集」独立概念。
2. **迁移 84**：`collections` 重命名为 `projects`，`books.collection_id` 重命名为 `project_id`；为历史书补建单书项目与根节点，为历史合集补建根层书节点。
3. **自动单书项目**：任何导入路径（书籍、文档、图片书、长尾格式、外部导入、备份恢复后的旧书）插入书籍时自动建立单书项目；已有书缺项目时自动补建。
4. **递归项目导入**：选择文件夹后递归扫描，保留目录层级；支持电子书、Markdown/HTML/DOCX、图片子目录；跳过隐藏目录与构建产物；限制深度、节点数与书数；失败项逐条报告，不落半本书。
5. **项目列表**：书库首页按项目展示；单书项目复用书籍卡片与菜单，多书项目显示封面堆叠与「N 本」；筛选、排序、搜索、备份、助手入口保持可用。
6. **项目树页**：多节点项目进入独立页面，面包屑返回书库；文件夹可展开/收起；书节点显示格式、进度、今天到期数，可直接打开阅读器；阅读器返回后仍停留在原项目。
7. **项目生命周期**：重复导入同一文件夹复用同一项目；书被移动到别的项目时清理旧节点；项目最后一本书被删除时项目自动消失；删除项目命令可批量删除项目内书籍并清理文件。
8. **i18n 与响应式**：中文源键改为「项目」，补齐 en / ja / zh-Hant；项目树在 ≤760px 下可用。

### 2.2 本期不做

| 不做 | 原因 / 后续 |
|---|---|
| 项目内拖拽排序、重命名文件夹 | 目录结构来自文件系统；重命名会与源目录失去对应，后续做「项目快照」时再议 |
| 项目级 AI 整理目录、项目级知识编译 | 需要先有稳定项目树与书级知识产物；本期只保证 `project_nodes` 与接口可被助手读取 |
| 项目级统一全文搜索 / 跨书问答 | 现有搜索按书返回命中；项目上下文只做导航，不改变检索口径 |
| 项目内新建文档、编辑 Markdown | 本期是「导入并阅读」，不是文档管理器 |
| OCR、扫描件文字层 | 沿用 3.5 边界；图片书仍是 `text=none` |
| 项目跨设备同步 | 四期同步范围；本期迁移只保证本地结构稳定 |
| 空文件夹保留 | 项目是书的容器，没有书的项目不展示 |

## 3. 已定架构

### D1 一切皆项目

- `projects` 是书库唯一顶层实体；不存在「散书」状态。
- 单书项目：`projects.kind = 'single'`，只有一个根层 `book` 节点。项目 id 固定为 `project-{book_id}`，书 id 不变。
- 文件夹项目：`projects.kind = 'folder'`，`source_path` 记录导入时的绝对路径（仅用于展示/去重，不作为身份）；项目 id 由规范化路径哈希得到（`project-` + sha256(path)[..24]）。
- 图片集 / Markdown 集不是特殊项目类型：它们是文件夹项目里的书叶子；如果用户只导入一组图或一个 md 文件，则得到单书项目。这样不需要第四种顶层实体。

### D2 项目树只描述结构，不复制书

`project_nodes` 每行是一个文件夹或一本已入库的书：

```sql
CREATE TABLE project_nodes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES project_nodes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'book')),
  name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, relative_path)
);
```

- `relative_path` 用 `/` 分隔、相对项目根目录、不含根目录名；文件夹与书共用命名空间，因此唯一约束能防止同一路径重复建节点。
- 书节点只保存 `book_id`，标题、封面、进度、格式仍从 `books` 读；树接口不复制这些字段。
- 文件夹节点先落库再递归其子项，导入中途失败会留下已成功的部分；报告里逐条列出失败项，不伪装成完整导入。
- `parent_id ON DELETE CASCADE`；删除书前先删书节点，删除项目级联删除全部节点。

### D3 迁移 84 与历史数据

- 迁移号说明：83 已被并行开发中的「学习项目」（`learning_projects`）占用，本期顺延为 84，`SCHEMA_VERSION = 84`。学习项目与阅读项目是两个概念：学习项目只存目标与书单，阅读项目是书库的目录结构。

迁移在同一个事务里执行：

1. `ALTER TABLE collections RENAME TO projects`；保留 id/title/created_at。
2. `ALTER TABLE books RENAME COLUMN collection_id TO project_id`；重建索引 `idx_books_project`。
3. `projects` 增加 `source_path TEXT` 与 `kind TEXT NOT NULL DEFAULT 'folder'`；历史合集都按 `folder` 处理。
4. 建 `project_nodes` 与三个索引（project / parent / book）。
5. 历史合集里的书：在根层补 `book` 节点，`relative_path` 用 `books.file_name`，`name` 用书名。
6. 没有项目的书：逐本建 `project-{book_id}`、`kind='single'`、标题取书名，再补根书节点，最后回填 `books.project_id`。

`SCHEMA_VERSION` 从 82 升到 84（83 为学习项目迁移）。SQLite 的 `RENAME COLUMN` 依赖 bundled 版本，项目已使用 bundled rusqlite，可在 82→84 直接执行。迁移后 `PRAGMA foreign_key_check` 应无孤儿。

### D4 导入规则（递归）

项目导入以「用户选中的文件夹」为根，根目录本身是项目，不生成根节点：

1. 跳过隐藏文件/目录与 `.git`、`node_modules`、`target`、`__pycache__`、`dist`、`build`。
2. 目录分类：
   - **书稿目录**：直接包含 ≥2 篇 Markdown，且没有电子书文件、没有图片、没有子目录 → 用 `doc_import` 合成一本书，目录名作为书节点。
   - **图片目录**：整棵子树只有图片、没有电子书/文档 → 用 `image_book` 合成一本图片书，目录名作为书节点；图片顺序沿用图片书导入的自然排序。
   - **普通目录**：建 `folder` 节点并递归；本层文件作为该节点的子项。
3. 文件分类：
   - 电子书扩展名（epub/pdf/txt/mobi/azw/azw3/fb2/fbz/cbz）→ 单本导入，书节点名取文件 stem。
   - Markdown / HTML / DOCX → `doc_import` 转 EPUB 单本导入，书节点名取文件 stem。
   - 图片 → 同一目录下的直接图片合并为一本图片书，节点名取「目录名 图片」；根目录的直接图片合并为「图片」。
   - 其他文件 → 记入 `skipped`，不影响其他书。
4. 限制：递归深度 ≤ 8，项目节点 ≤ 2000，书 ≤ 500；超限停止并报告，不继续扫描。
5. 重复导入：项目 id 由规范化路径哈希稳定；同一路径下的书按 hash 去重。已存在的书重新挂到本项目并更新节点，不重复入库。
6. 导入结束后若项目没有书，删除项目并返回错误（不留下空项目）。

### D5 单书项目与自动补建

- `db::insert_book` 在同一事务里：插入 `books` → `ensure_single_project` → 建根书节点。导入代码不需要各自处理。
- 单书导入遇到 hash 重复时不会走 `insert_book`：导入方调用 `ensure_book_project`，保证返回的书一定带项目。
- `db::attach_book_to_project` 用于文件夹导入：
  - 更新 `books.project_id`；
  - 删除该书在其它项目下的节点；
  - 在目标项目内按 `(project_id, relative_path)` upsert 书节点；
  - 若旧项目已没有书，删除旧项目（级联清节点）。
- `db::delete_book` 在同一事务里先删书节点再删书：`project_nodes.book_id` 是 `ON DELETE SET NULL`，顺序反了会把节点留成没有书的孤儿（树里计数虚高又点不开）。书删完后逐层剪掉已空的文件夹节点，最后清理已无书的项目，这样删除最后一本书时项目自然消失。

### D6 接口

| 命令 | 入参 | 返回 |
|---|---|---|
| `list_projects` | — | `Project { id, title, createdAt, kind, sourcePath, bookCount }` |
| `list_project_nodes` | `projectId` | `ProjectNode { id, projectId, parentId, kind, name, relativePath, bookId, position }` |
| `import_project` | `path` | `ProjectImportReport { project, books, skipped }` |
| `delete_project` | `projectId` | `()`；逐本调用现有删除清理，再删项目 |

- `Book` 的 `collectionId` 改为 `projectId`；前端类型同步。
- 旧的 `list_collections` / `import_collection` 命令移除，不做兼容别名，避免两个概念长期并存。

### D7 前端

- **书库首页**：项目网格/列表。单书项目直接复用 `BookCard` / `BookRow`（含编辑、删除、知识库菜单）；多书项目用 `ProjectCard` / `ProjectRow`，显示封面堆叠、书名、`N 本书`、聚合进度。
- **筛选与排序**：项目命中条件为「项目内任一本书满足状态/格式筛选」；排序按项目内最近阅读时间、创建时间、标题、平均进度。进入项目后不再二次筛选，保证树结构完整。
- **打开**：单书项目直接打开阅读器；多书项目进入项目树页。项目选择状态提升到 `App`，阅读器关闭后回到原项目。
- **项目树页**：顶部返回书库 + 项目名 + 统计；正文为可展开树；文件夹行显示子项书籍数，书行显示封面缩略、格式徽标、进度、待复习数；点击书打开阅读器。默认全部展开，另提供「展开全部 / 收起全部」。顶部另有「删除项目」入口，逐本走现有删除清理。
- **删除**：书删除沿用现有确认框；删除后刷新项目树；项目变空时自动返回书库。
- **i18n**：`合集` 相关键改为 `项目`；新增 `阅读项目`、`导入阅读项目文件夹`、`打开项目《{title}》`、`展开全部`、`收起全部`、`删除项目`、`项目里还没有书` 等键，en/ja/zh-Hant 同步。
- **样式**：项目卡片沿用 `.book-card`；新增 `.project-page`、`.project-tree`、`.project-tree-row`、`.project-row` 等；≤760px 时树行纵向收缩、隐藏次要列。

## 4. 工作包

单位人日，P0。

| 编号 | 工作包 | 内容 | 人日 |
|---|---|---|---|
| P-1 | 迁移 84 与数据层 | 重命名、`projects`/`project_nodes`、回填、单书项目、attach/delete 生命周期、查询 | 2.0 |
| P-2 | 项目导入 | `project.rs` 递归扫描、目录分类、图片/Markdown 合并、限额与报告、命令接线 | 2.5 |
| P-3 | 书库项目化 | 类型/API 改名、项目聚合、卡片/列表、筛选排序、导入入口与提示 | 1.5 |
| P-4 | 项目树页 | 树构建、展开收起、书行、返回、空态、响应式 | 1.5 |
| P-5 | 生命周期与导航 | App 级项目选择、阅读器返回、搜索命中、删除后回落 | 0.5 |
| P-6 | i18n 与文案 | 四语种键、项目相关提示、错误文案 | 0.5 |
| P-7 | 测试与验收 | Rust 迁移/导入/删除测试、TS 项目分组测试、typecheck、npm test、cargo test、dev 应用走查 | 1.5 |
| 合计 | | | **10.0** |

## 5. 验收

### 5.1 自动检查

1. `npm run typecheck` 通过。
2. `npm test` 全绿（桌面包新增项目分组测试，原有用例不回归）。
3. `cargo test --lib` 全绿，至少覆盖：
   - 82→84 迁移后每本书都有项目与根节点，旧合集变成 `folder` 项目；
   - 递归导入保留两层文件夹，图片子目录成为图片书叶子；
   - 重复导入同一文件夹不重复建项目/书；
   - 删除最后一本书后项目消失；删除项目清空其书籍记录。
4. `acceptance-phase2.sh`、`acceptance-phase3.sh` 通过（迁移号断言为 `>=`，不应因 84 失败）。

### 5.2 人工出口

1. 导入单本 EPUB/PDF → 书库出现单书项目，点开直接进阅读器。
2. 导入一组图片 → 单书项目，封面为第一页，点开是 PDF 阅读。
3. 拖入一个三层案卷文件夹 → 出现一个项目卡；点开看到三层目录；展开/收起正常。
4. 项目树里点开 PDF/Markdown/图片书 → 阅读器正常；关闭后回到该项目的树页。
5. 项目里删除一本书 → 树中该节点消失，其他书不受影响。
6. 删除项目最后一本书 → 项目从书库消失，回到书库首页。
7. 再次导入同一文件夹 → 不新增项目与重复书。
8. 筛选「未读」「PDF」→ 项目卡按项目内是否命中显示；清除筛选恢复。
9. 搜索命中项目内的书 → 打开阅读器后返回仍在项目页。
10. 中文/英文/日文/繁体界面下项目文案完整，≤760px 项目树可操作。

### 5.3 数据安全

- 迁移前自动备份由用户现有备份机制负责；迁移事务失败整体回滚，数据库停留在 82。
- 删除项目复用逐本删除与 staging/trash 流程，原始用户文件不受影响。
- `project_nodes.relative_path` 只存相对路径，不拼接用户输入到文件系统操作。

## 6. 风险与待定

| 风险 | 处理 |
|---|---|
| 旧合集没有源路径，无法还原真实目录 | 迁移只补根层书节点；用户可重新导入原文件夹得到完整树（同书 hash 命中，不重复占空间） |
| 书被重复放进两个项目 | 书只有一个 `project_id`，文件夹导入以最新一次为准；项目节点不跨项目复用 |
| 超大文件夹导入耗时长 | 深度/节点/书数上限 + 逐项报告；不阻塞界面（沿用现有 importing 状态） |
| 文件夹里的 md 既有书稿又有独立文档 | 只有「≥2 md 且无其他内容」才合并；否则按单文件逐本导入，避免误合并 |
| 备份恢复旧库（82） | 打开时自动走 84 迁移，与普通启动一致 |
| 删除项目需要逐本清理文件，半途失败 | 先移动文件到 trash，再删数据库；失败回滚已移动文件，与单本删除同语义 |

待定（不阻塞本期）：

1. 项目重命名、项目封面自定义。
2. 项目级搜索与项目级知识编译的入口形态。
3. 项目树的拖拽排序与「仅显示未读」开关。

## 7. 实现结果（2026-11-08）

### 7.1 落地文件

| 层 | 文件 | 内容 |
|---|---|---|
| 数据 | `src-tauri/src/db.rs` | `SCHEMA_VERSION = 84`；迁移 84（重命名、`source_path`/`kind`、`project_nodes`、索引、历史合集与孤书回填）；`Project` / `ProjectNode`；`list_projects` / `get_project` / `ensure_project` / `ensure_single_project` / `ensure_book_project` / `attach_book_to_project` / `ensure_folder_node` / `list_project_nodes` / `delete_project`；`insert_book` 自动建单书项目；`delete_book` 先删节点、再删书、逐层剪空目录、清空项目 |
| 导入 | `src-tauri/src/reading_project.rs` | 递归扫描与四类目录分类、图片目录合成图片书、Markdown 书稿目录合成一本书、同目录散图合并、隐藏/构建目录跳过、深度/节点/书数限额、逐项 `skipped`、重复导入复用项目、空项目回滚 |
| 命令 | `src-tauri/src/lib.rs` | `list_projects`、`list_project_nodes`、`import_project`、`delete_project`；删除逻辑抽成 `delete_book_inner` 供单本/整项目复用；重复导入命中时补建项目归属 |
| 类型/API | `src/lib/types.ts`、`src/lib/api.ts` | `Book.projectId`；`ReadingProject` / `ReadingProjectNode` / `ReadingProjectImportReport`；`listReadingProjects` / `listReadingProjectNodes` / `importProjectFolder` / `deleteReadingProject` / `pickProjectFolder`；旧 `list_collections` / `import_collection` 包装删除 |
| 派生逻辑 | `src/lib/reading-projects.ts` | 项目-书籍归组（孤书合成单书项目）、单书判定、聚合进度与最近打开、节点树重建、树内书数 |
| 界面 | `src/App.tsx`、`src/components/Library.tsx`、`src/components/ProjectView.tsx`、`src/components/BookCard.tsx` | 项目状态提升到 `App`；书库按项目渲染（单书复用书籍卡片/行，多书用项目卡片/行）；项目树页；项目删除确认；树内每本书带删除按钮（悬停显示、复用单本删除确认）；筛选/排序按项目聚合；筛选空态改为「没有符合条件的项目」 |
| 文案/样式 | `src/lib/i18n/{en,ja,zh-Hant}.ts`、`src/styles.css` | 合集键改为项目键并补 15 条新文案；`.project-*` 卡片、列表与树样式；`.project-book-delete` 悬停删除按钮；≤760px 收缩并常显删除按钮 |

### 7.2 自动检查

| 检查 | 结果 |
|---|---|
| `npm run typecheck` | 通过 |
| `npm test` | 95 通过 / 0 失败（含 i18n 键集合、占位符一致性与源码键覆盖检查，并行「学习项目」键已补齐） |
| `node --test src/lib/reading-projects.test.ts` | 5 条通过（归组、孤书、树形与排序、孤儿节点回落、聚合进度/最近打开） |
| `cargo test --lib` | 253 通过 / 2 忽略；本期含 `reading_project` 4 条、迁移回填 1 条、删书节点与空目录 1 条 |

### 7.3 人工出口走查（2026-11-08）

走查方式：独立 `.app` 包（独立 bundle id + 临时 HOME）+ 预置项目数据，经 Computer Use 操作真实界面，数据库逐条核对。

| 出口 | 结果 | 说明 |
|---|---|---|
| 1 单书项目直接进阅读器 | 通过 | 书库卡片点开即阅读器，无中间页 |
| 2 图片集单书项目 | 部分 | 数据层与卡片路径由 Rust 测试覆盖；导入 UI 未用真实图片目录走查 |
| 3 三层文件夹 → 项目卡 + 三层树 | 通过 | 项目卡显示封面堆叠与「2 本书」；树按 3 层展开 |
| 4 树里打开书 → 返回仍在项目页 | 通过 | EPUB/PDF 打开正常，关闭后回到原项目树 |
| 5 删除项目里一本书 | 通过（修复后） | 首次走查发现节点残留：删书后树里书行消失但目录仍计 1 本。原因是 `project_nodes.book_id` 的 `ON DELETE SET NULL` 先于清节点执行；已改为先删节点、再删书，并逐层剪空目录；修复后实测节点消失、其他书不受影响 |
| 6 删除最后一本书 | 通过 | 项目从书库消失并回到书库首页；DB 中 books/projects/project_nodes 均为 0 |
| 7 重复导入同一文件夹 | 部分 | Rust `reading_project` 测试覆盖；真实系统文件对话框无法自动选中，未在界面走查 |
| 8 筛选「未读」「PDF」 | 通过 | 项目命中条件为「任一本书命中全部筛选」；清除筛选恢复 |
| 9 搜索命中 → 阅读器 → 返回项目页 | 通过 | 返回落回原项目，不停在书库 |
| 10 多语言 + ≤760px | 部分 | 简体 / 繁體 / 日本語 / English 界面均实测切换（项目卡片、树、空态文案完整）；桌面窗口 minWidth 860，≤760px 布局无法在桌面壳里实测 |

补充实测：项目删除确认框 + toast + 数据库清理通过；筛选空态新文案（「没有符合条件的项目」）在四种语言下渲染正常。

观察（不属本期改动，未修改）：语言设置里 AI 输出语言的「跟随界面（…）」前缀是 `language.ts` 硬编码中文，繁體/日本語界面下仍显示简体。

### 7.4 未完成

- 出口 2/7/10 的真实图片目录导入、系统文件对话框导入与 ≤760px 布局待端上/移动壳补测。
- `跟随界面（…）` 标签待语言设置分区所属会话补翻译。
- 项目级 AI 整理目录与整体分析仍只留数据接缝，未进入本期实现。

## 8. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-11-08 | 初版：确立「一切皆项目」、迁移 83、递归导入规则、项目树页与 10 人日工作包 |
| v0.2 | 2026-11-08 | 实施回写：迁移号顺延 84、默认全展开、项目页删除入口、汇总行改为项目数、自动检查结果与未完成项 |
| v0.3 | 2026-11-08 | 走查回写：自动检查全绿（TS 95、Rust 253）；补树内单本书删除入口与筛选空态文案；修复删书后项目节点残留（先删节点、剪空目录）；人工出口 7/10 通过、3 条部分覆盖；记录「跟随界面」硬编码标签观察项 |
| v0.4 | 2026-11-09 | 口径回写：代码随 `6eaf565` 提交（迁移 84，`SCHEMA_VERSION = 84`），「未提交代码」项移除；状态由工作树改为已提交 |
