# 一期技术方案：阅读器

- **状态**：开发中
- **对应需求**：[REQUIREMENTS.md](REQUIREMENTS.md)
- **总纲关系**：本文是 [TECHNICAL_REQUIREMENTS.md](../../../project/TECHNICAL_REQUIREMENTS.md) 在一期的可执行切片。一期范围以本文为准；总纲中 AI 网关、知识编译、向量索引、同步、格式转换、TTS 与插件分发生态（签名、Worker、市场）不在一期实施。冲突时先改本文与总纲的差异登记，不各自解释。

## 1. 范围与架构切片

### 1.1 本期构建

```
apps/desktop            Tauri v2 桌面壳（macOS / Linux / Windows）
（移动端由 apps/desktop 同一 crate 交叉编译，不单开壳目录）
packages/core           数据访问、锚定服务、搜索、设置解析、事件
packages/plugin-api     MIT 插件契约：manifest schema、槽位/权限/错误/版本常量
packages/reader          foliate-js 封装、排版、选区与标注覆盖层
packages/ui              组件库、书库、阅读器 chrome、笔记面板
packages/shared          类型、常量、文本归一化
```

Rust 侧（`apps/desktop/src-tauri`）承担：文件系统、哈希、解包、元数据解析、SQLite、备份打包、asset 协议作用域。WebView 侧承担：界面、排版、选区、渲染。

### 1.2 本期不构建

| 模块 | 原因 | 接缝 |
|---|---|---|
| `packages/infer` | 一期零模型、零网络 | 二期按总纲 §6.7 接入 |
| `packages/knowledge` | 编译、实体、图谱属二期 | 锚定服务已对外 |
| 独立 `packages/plugins` 包 | 宿主由 `packages/core` 的 host/broker + 桌面 glue 承载，不单开包 | 安装/加载/沙箱已在一期后期交付；市场、Worker、签名为四期 |
| AI 网关 | 一期无 LLM | 不在核心初始化 |
| 同步底座 | 四期 | 备份先满足迁移 |
| `raw/` `wiki/` `output/` 目录 | 一期不产生 | 目录契约保留，不提前创建 |

### 1.3 依赖方向

```
apps/* → packages/ui → packages/reader → packages/core → packages/shared
                     ↘ packages/core（数据/锚定/搜索）
```

- `packages/reader` 不直接读写 SQLite；所有持久化经 `packages/core` 的类型化命令。
- `packages/ui` 不感知文件系统路径与协议细节。
- `packages/plugin-api` 只含类型、常量与 manifest 校验函数，不依赖其他内部包；`packages/core` 与 `packages/ui` 依赖它，反向依赖禁止。
- Rust 侧不承载业务规则；它只做可验证的资源操作与事务。

## 2. 复用清单

### 2.1 直接 vendor

| 来源 | 路径 | 许可 | 用法 |
|---|---|---|---|
| foliate-js | `reference/foliate/src/foliate-js/` | MIT | 整包 vendor：`view.js`、`paginator.js`、`epubcfi.js`、`epub.js`、`pdf.js`、`search.js`、`tts.js`（一期不启用 TTS） |

vendor 纪律：

- 放在 `packages/reader/vendor/foliate-js/`，附 `UPSTREAM.md` 记录上游 commit 与补丁清单。
- 修改只允许放在 `patches/`，每个补丁说明原因与回归用例；不改上游文件本体。
- 升级按 commit 整体替换后重放补丁。

### 2.2 移植并改写

| 来源 | 路径 | 许可 | 一期用途 | 改写点 |
|---|---|---|---|---|
| Readest CFI 工具 | `reference/readest/apps/readest-app/src/utils/cfi.ts` | AGPL-3.0 | CFI 生成/解析/比较、章节内回退 | 去掉 Readest 的 book/config 领域类型，改为本仓 `BookRef`；`xcfi.ts` 留到二期跨版本映射 |
| Readest 标注服务 | `reference/readest/apps/readest-app/src/services/annotation/` | AGPL-3.0 | 标注 CRUD、筛选、导出结构 | 存储改本仓 schema，去掉云同步字段 |
| Readest 书库流程 | `reference/readest/apps/readest-app/src/services/libraryService.ts` | AGPL-3.0 | 导入、去重、元数据流程 | 重写为 Tauri 命令 + 本仓 schema |
| Readest TXT 与 ZipWriter | `reference/readest/apps/readest-app/src/utils/txt.ts`（ZipWriter 约 823 行） | AGPL-3.0 | TXT 分章后打包 EPUB | 保留打包器；分章规则本仓自定 |
| ReadAny TXT→EPUB | `reference/ReadAny/packages/core/src/utils/txt-to-epub.ts` | GPL-3.0 | EPUB 结构与章节切分参考 | 只取结构，不引入其 app 依赖 |
| ReadAny EPUB 工具 | `reference/ReadAny/packages/core/src/epub/` | GPL-3.0 | EPUB 读写与元数据 | 与 foliate-js 解析结果对齐 |
| Readest 词典 | `reference/readest/apps/readest-app/src/services/dictionaries/` | AGPL-3.0 | StarDict/Dictzip 解析、词形还原 | 改为 `action.lookup` 的 provider 实现，去掉网络词典 |

移植文件头保留来源、许可与改写说明；不复制其 UI 容器、同步服务与配置模型。

### 2.3 只借结构

| 来源 | 路径 | 用途 |
|---|---|---|
| KOReader exporter | `reference/koreader/plugins/exporter.koplugin/target/*.lua` | Markdown 导出按 target 拆分，一期只实现一个 target |
| KOReader pagemap | `reference/koreader/frontend/document/` | 进度百分比与章节偏移的思路；一期不实现稳定页码 |

### 2.4 外部依赖

| 依赖 | 许可 | 用途 | 约束 |
|---|---|---|---|
| PDF.js（`pdfjs-dist`） | Apache-2.0 | PDF 渲染与文字层 | 随包固定版本；worker 本地加载；不使用 CDN |
| SQLite（via `rusqlite`） | Public Domain | 主库 | 启用 FTS5；WAL |
| `chardetng` | MIT/Apache-2.0 | TXT 编码猜测 | 仅在 Rust 侧使用 |
| CC-CEDICT | CC BY-SA 4.0 | 中英词典 | 随包附许可与来源；可替换 |
| WordNet | WordNet License | 英文词典 | 随包附许可与来源 |

## 3. 运行形态与进程模型

| 执行体 | 一期职责 | 约束 |
|---|---|---|
| Rust 主进程 | 文件、哈希、解包、元数据、SQLite、备份、asset 协议 | 单写连接；重活不阻塞 UI |
| WebView 主线程 | React 界面、foliate-js 排版、选区 | 单帧工作 ≤16ms；重活下沉 Worker |
| Web Worker | 搜索原文扫描、正则/邻近匹配、词典导入解析 | 可取消；内存上限 128MB |
| PDF.js Worker | PDF 解析与文字层 | 与主线程隔离；页面缓存上限 |

- SQLite：WAL、`synchronous=NORMAL`、`foreign_keys=ON`、`busy_timeout=5000`。写操作串行；读连接池上限 4。
- 不引入 Python sidecar、不启动本地模型进程；一期没有后台常驻服务。
- 移动端复用同一套命令，不新增平台分支；差异只在文件选择器与分享入口。

### 3.1 IPC 原则

- 不使用通用 SQL IPC。每个操作是类型化命令，例如 `import_book`、`list_books`、`save_annotation`、`search_book`、`create_backup`。
- 命令入参做边界校验：ID 格式、路径必须位于数据目录、文本长度上限、JSON schema 校验。
- WebView 只拿到 `book_id` 与展示所需字段，不拿任意文件系统路径。
- 用户选择的导入/导出路径由系统对话框返回，单次使用，不持久化为可执行路径。

### 3.2 网络封闭

- 生产构建 CSP：`default-src 'self'; connect-src 'self' asset: blob:; img-src 'self' asset: blob: data:; style-src 'self' 'unsafe-inline' blob:; font-src 'self' asset: blob:; worker-src 'self' blob:; frame-src 'self' blob:`。asset 协议按各桌面平台的实际 scheme 放行（Windows 为 `http://asset.localhost`），它只映射本地 `books/`，不是外联。
- 不引入遥测、崩溃上报、更新检查 SDK；一期不写任何 `fetch`/`XMLHttpRequest` 外部地址。
- EPUB 内的远程资源（`http(s)` 图片、字体、样式）一律阻断并提示；外链点击经确认后交给系统浏览器，应用自身不发请求。
- 验收时在断网环境运行，并用代理/防火墙确认无外联。

## 4. 数据模型

### 4.1 目录

```
<dataDir>/
├── library.db
├── books/<file_hash>/
│   ├── source.epub | source.pdf | source.txt
│   ├── render.epub          # 仅 TXT 转换产物
│   ├── cover.jpg
│   └── meta.json            # 原始元数据快照，便于排错
├── dicts/                   # 用户导入词典（内置词典在应用资源中）
├── cache/
│   └── pages/<file_hash>/<typography_hash>/
├── staging/                 # 导入/恢复临时区，启动时清理
└── logs/
```

- `books/<file_hash>` 与数据库 `file_hash` 一致，去重即路径去重。
- 一期不创建 `raw/`、`wiki/`、`output/`、`plugins/`、`plugin-data/`；总纲目录契约保留。
- `cache/` 可随时删除；`books/` 为用户资产，删除书必须经确认并走事务。

### 4.2 表

| 表 | 用途 | 一期关键点 |
|---|---|---|
| `schema_migrations` | 迁移记录 | 版本 + 校验和；启动自动执行 |
| `books` | 书库 | 内容哈希唯一；索引状态 |
| `chapters` | 章节 | 与 spine 对齐；TXT 章节由分章产生 |
| `chapter_text` | 正文与检索文本 | 原文 + CJK 单字切分文本 |
| `chapter_fts` | 全文索引 | FTS5 外部内容表 |
| `annotations` | 划线/批注/书签 | 软删除；`source` 预留 |
| `reading_progress` | 进度 | 每书一条；定位 JSON |
| `page_index` | 分页缓存 | 按排版哈希失效 |
| `settings` | 配置 | `global` 或书籍 ID 作用域 |
| `dictionaries` | 词典元数据 | 内置与用户导入 |
| `lookup_history` | 查词历史 | 可清空 |

### 4.3 DDL

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE schema_migrations (
  version    INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL,
  checksum   TEXT NOT NULL
);

CREATE TABLE books (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  author       TEXT,
  format       TEXT NOT NULL CHECK (format IN ('epub','pdf','txt')),
  file_hash    TEXT NOT NULL UNIQUE,
  file_path    TEXT NOT NULL,              -- 相对 dataDir
  render_path  TEXT,                       -- TXT 的 render.epub
  file_size    INTEGER NOT NULL,
  cover_path   TEXT,
  language     TEXT,
  publisher    TEXT,
  description  TEXT,
  index_status TEXT NOT NULL DEFAULT 'pending'
               CHECK (index_status IN ('pending','indexing','ready','failed')),
  indexed_at   INTEGER,
  added_at     INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE chapters (
  id         TEXT PRIMARY KEY,
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  idx        INTEGER NOT NULL,
  title      TEXT,
  href       TEXT,
  word_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (book_id, idx)
);
CREATE INDEX idx_chapters_book ON chapters(book_id, idx);

CREATE TABLE chapter_text (
  chapter_id  TEXT PRIMARY KEY REFERENCES chapters(id) ON DELETE CASCADE,
  book_id     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  search_text TEXT NOT NULL
);
CREATE INDEX idx_chapter_text_book ON chapter_text(book_id);

CREATE VIRTUAL TABLE chapter_fts USING fts5(
  search_text,
  content = 'chapter_text',
  content_rowid = 'rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER chapter_text_ai AFTER INSERT ON chapter_text BEGIN
  INSERT INTO chapter_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;
CREATE TRIGGER chapter_text_ad AFTER DELETE ON chapter_text BEGIN
  INSERT INTO chapter_fts(chapter_fts, rowid, search_text)
  VALUES ('delete', old.rowid, old.search_text);
END;
CREATE TRIGGER chapter_text_au AFTER UPDATE ON chapter_text BEGIN
  INSERT INTO chapter_fts(chapter_fts, rowid, search_text)
  VALUES ('delete', old.rowid, old.search_text);
  INSERT INTO chapter_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
END;

CREATE TABLE annotations (
  id            TEXT PRIMARY KEY,
  book_id       TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id    TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  type          TEXT NOT NULL CHECK (type IN ('highlight','note','bookmark')),
  style         TEXT,
  color         TEXT,
  text          TEXT,
  note          TEXT,
  label         TEXT,
  anchor_kind   TEXT NOT NULL CHECK (anchor_kind IN ('epub','pdf')),
  cfi           TEXT,
  cfi_end       TEXT,
  text_quote    TEXT,
  text_prefix   TEXT,
  text_suffix   TEXT,
  page          INTEGER,
  pboxes        TEXT,
  anchor_status TEXT NOT NULL DEFAULT 'ok'
                CHECK (anchor_status IN ('ok','rematched','unresolved')),
  source        TEXT NOT NULL DEFAULT 'local',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX idx_annotations_book ON annotations(book_id, deleted_at, chapter_id);

CREATE TABLE reading_progress (
  book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT,
  locator    TEXT NOT NULL,
  percent    REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE page_index (
  book_id         TEXT NOT NULL,
  typography_hash TEXT NOT NULL,
  chapter_id      TEXT NOT NULL,
  column_count    INTEGER NOT NULL,
  cfi_map         TEXT NOT NULL,
  percent         REAL NOT NULL,
  PRIMARY KEY (book_id, typography_hash, chapter_id)
);

CREATE TABLE settings (
  key        TEXT NOT NULL,
  scope      TEXT NOT NULL DEFAULT 'global',
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);

CREATE TABLE dictionaries (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('builtin','stardict')),
  location TEXT NOT NULL,
  enabled  INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 100
);

CREATE TABLE lookup_history (
  id         INTEGER PRIMARY KEY,
  term       TEXT NOT NULL,
  normalized TEXT NOT NULL,
  book_id    TEXT,
  chapter_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_lookup_history_time ON lookup_history(created_at DESC);
```

词典条目不进主库：内置词典随应用资源提供，用户 StarDict 导入为 `<dataDir>/dicts/<hash>.db`，结构为：

```sql
CREATE TABLE entries (
  headword   TEXT NOT NULL,
  normalized TEXT NOT NULL,
  pos        TEXT,
  definition TEXT NOT NULL
);
CREATE INDEX idx_entries_norm ON entries(normalized);
```

`dictionaries.location` 存资源相对路径或数据目录相对路径；查询时只读打开，连接缓存上限 2。

### 4.4 迁移

- 迁移前若存在待应用版本，先用 `VACUUM INTO` 快照到 `staging/migrate-v<current>-<nanos>.db`；快照名带纳秒，避免并发测试撞名。
- 所有待应用版本在同一个 `unchecked_transaction` 内按序执行：每版 DDL/回填后写入 `schema_migrations`，任一步失败整条链回滚。
- 迁移脚本只前进不后退；启动时 schema 高于当前应用，直接拒绝并提示升级应用。
- 迁移测试：从 v1 建库升级到最新并逐项断言；注入失败迁移，断言整链回滚且数据库仍可打开使用。

### 4.5 删除与保留

- 删除书：先把书文件与封面重命名到 `staging/trash-<id>-<millis>/`，再在事务内删 `books`（级联 chapters/annotations/progress）；任一步失败把暂存文件搬回，不留半删状态。
- 启动时清理 `books/*.part`；`staging/trash-*` 若库内仍有该书记录（删除在落库前中断）则搬回原位，记录已删则直接丢弃。
- 标注删除为软删除（`deleted_at`），UI 提供 5 秒撤销；一期不做自动清理。
- 用户原文件不受影响；导入始终为拷贝。

## 5. 锚定模型

### 5.1 锚点类型

| 格式 | 主锚 | 辅助锚 | 说明 |
|---|---|---|---|
| EPUB | CFI（起止） | 原文引用 + 前后缀 + 章节 | 主锚精确；辅助锚用于 CFI 失效 |
| TXT | 转换后 EPUB 的 CFI | 同上 | TXT 先转 EPUB，锚定模型与 EPUB 完全一致 |
| PDF | 页码 + 归一化区域（0–1） | 原文引用 + 前后缀 | 缩放、重排后按区域重绘 |

XPointer 属二期能力：一期导入的是不可变文件，CFI 已跨排版稳定；跨版本映射与外部标注导入在二期引入 XPointer，届时加列并迁移。

### 5.2 生成

- 选区结束时由 foliate-js 取起止 CFI；同时取选区原文，向前后各取 32 个字符作为前缀/后缀。
- 文本归一化：NFKC、空白折叠、HTML 实体解码、去掉脚注标记与零宽字符。归一化规则放在 `packages/shared/text.ts`，搜索与锚定共用一份。
- PDF 选区由文字层矩形计算：取选区覆盖的矩形并集，按页面宽高归一化为 `pboxes`；同时取选中文本。
- 书签是 `type='bookmark'` 的锚点，只有位置与 `label`，没有 `text_quote`。

### 5.3 解析与回退

```
CFI 解析成功 → anchor_status=ok
CFI 失败 → 章节内原文匹配（容错）→ 成功则 rematched
章节内失败 → 全书匹配 → 成功则 rematched
仍失败 → 保留记录，anchor_status=unresolved，UI 显示“无法定位”
```

- 原文匹配使用归一化文本；允许少量字符差异；返回最佳区间与置信分数。
- 重复文本用原 CFI 邻域消歧；没有邻域时取章节内最接近原位置的命中。
- PDF 区域直接按页绘制；页面不存在时降级为“仅笔记”视图，不丢内容。
- 任何情况下不得静默删除标注；`unresolved` 在笔记面板可见。

### 5.4 黄金用例

每个 EPUB/TXT fixture 固定一组锚点：章首、章中、章尾、重复句、脚注附近。分别执行：

1. 字号 16 → 24；
2. 窗口 800 → 1200 宽；
3. 分页 ↔ 滚动切换；
4. 重启应用；
5. 关闭重开书。

断言：章节 ID 不变、原文区间偏移不漂移、批注仍在同一条标注上。PDF 用例在 100%、200%、适宽三种缩放下断言区域 IoU ≥0.8。

## 6. 关键链路

### 6.1 导入

```
选择/拖拽
  → 扩展名 + 魔数校验（EPUB=zip+mimetype，PDF=%PDF-，TXT=可解码文本）
  → 按扩展名经 reader.format 选 provider（epub/pdf/txt）
  → 流式 SHA-256
  → file_hash 命中 → 提示已存在，结束
  → 复制到 books/<hash>.<ext>.part
  → provider 解析元数据与封面（EPUB: OPF；PDF: Info/XMP；TXT: 文件名）
  → provider 建立章节（EPUB: spine；PDF: 每页；TXT: 分章）
  → 原子重命名为 books/<hash>.<ext>
  → 事务写 books + chapters
  → 启动后台索引任务（chapter_text + search_text + FTS）
```

- 失败清理 `.part` 与已落盘文件，数据库不产生半条记录；启动时再清一次遗留 `.part`。
- 元数据缺失时用文件名兜底，不阻塞导入。
- 索引失败不回滚导入；`index_status=failed`，书可读、搜索提示重建。
- 5MB EPUB 目标 ≤10s 入库；50MB EPUB 允许先入库后索引。

### 6.2 EPUB 渲染与位置恢复

- 文件经 Tauri asset 协议读取，作用域限定 `books/`；EPUB 内部资源由 foliate-js 解包为 blob URL。
- 分页用 CSS multi-column；滚动模式用连续流；两种模式共用同一 CFI 定位。
- 章节懒加载；邻章预排；`page_index` 按 `typography_hash` 缓存列数与 CFI→列号。
- `typography_hash` = 影响排版的设置 + 视口尺寸档位的规范化 JSON 哈希；任一项变化即失效。
- 恢复顺序：进度 CFI → `page_index` 列号 → 章节起点。失败不回退到书首，至少落在原章节。
- 改字号/窗口：100ms 防抖重排，重排前记录 CFI，重排后 `goTo` 恢复；恢复失败走文本回退。

### 6.3 PDF

- 使用 PDF.js 渲染与文字层；`pdfjs-dist` 与 worker 随包固定版本。
- 支持单页/双页、50%–300% 缩放、适宽、页码跳转；只渲染当前页与相邻页，页面 canvas 池上限 3。
- 打开 50MB PDF 首页 ≤3s；大文件允许先显示首页再后台解析目录。
- 有文字层：PDF.js text layer 提供选区；标注用页码 + 归一化区域 + 原文引用。
- 无文字层（扫描件）：正常阅读与缩放，选区时提示“无文字层，暂不支持划线”；不做 OCR（二期起）。
- 目录：读 PDF outline；缺失时按页生成“第 N 页”占位，不伪造章节。
- 搜索：读取每页文字缓存到 `chapter_text`（chapter=页），检索路径与 EPUB 一致。

### 6.4 TXT

```
字节流 → BOM/编码检测（chardetng）→ 分块解码
  → 章节切分（第X章/卷/节、Chapter N、数字标题）
  → 预览分章结果（可手动调整规则）
  → 逐章写 XHTML → ZipWriter 打包 render.epub
  → 以 EPUB 路径导入书库
```

- 编码识别置信度低时先按 UTF-8 显示，并在阅读器顶部提供“换编码重载”；重载不重导、不丢进度。
- 20MB 文件不整体进内存：按块解码，章节文本流式写入 zip。
- 分章规则只做可解释的规则集；识别率以 fixture 验收，不承诺通用语义分章。
- 转换产物保留 `source.txt`，用户可回退到原文。

### 6.5 搜索

索引：

- `search_text` 在写入时做 CJK 单字切分：每个汉字之间插空格，拉丁词保留整词，数字与标点按 tokenizer 规则处理。
- 这样 2 字中文词可作短语查询（`"学 习"`），不依赖 trigram；英文整词天然成立。
- FTS5 只做候选章节预筛；精确计数、偏移与高亮在 Worker 中扫描 `chapter_text.text` 得到。

查询：

| 查询类型 | 路径 |
|---|---|
| 普通词/短语 | FTS5 预筛 → Worker 原文扫描计数与偏移 |
| 邻近词 | FTS5 `NEAR` 预筛 → Worker 按字符/词距复核 |
| 正则 | Worker 直接扫描（跳过 FTS），结果上限 500，可取消 |
| 大小写敏感 | FTS5 预筛后，用原文逐命中复核大小写 |
| 1 字符/短词 | Worker 直接扫描，避免 FTS 短语开销 |

- 结果按章节分组，显示命中数、上下文片段；点击跳转用原文偏移换算 CFI，再 `goTo` 并临时高亮。
- 非法正则返回语法错误，不崩溃。
- 100 万字 fixture 普通词查询 ≤1s；正则最坏情况允许 2s 超时并返回部分结果，但验收只按普通词计时。

### 6.6 标注与笔记

- 选区工具条：划线（3 样式 × 5 色）、批注、摘录、复制、删除；工具条位置避开系统手势区。
- 新建标注：先写内存态并即时渲染，300ms 防抖提交；面板关闭、应用失焦、切书时强制 flush。
- 批注编辑：450ms 防抖 + 串行 Promise 队列，保证最后一次输入最终落库；编辑器用 `aria-live` 提示「正在自动保存 / 已自动保存」，关闭、Esc、卸载前同步 flush。
- 提交走事务；失败保留草稿并提示重试。
- 删除是软删除 + 5 秒撤销；撤销恢复原记录，不新建 ID。
- 笔记面板按章节分组；筛选维度：颜色、样式、有无批注、类型；筛选状态不持久化。
- 恢复顺序：`annotations` 按 chapter 批量取 → 逐条 CFI 解析 → 失败走 §5.3 回退 → 批量绘制覆盖层。
- 导出/回导见 §6.8。

### 6.7 本地查词

```ts
interface LookupProvider {
  id: string;
  lookup(term: string, ctx: { bookId?: string; chapterId?: string }): Promise<LookupResult[]>;
}
```

- 一期只有 `builtin` provider：按 `dictionaries.priority` 依次查询内置与用户词典。
- 英文：先精确匹配，再词形还原（Readest lemmatize 移植）后匹配。
- 中文：先精确，再前缀匹配；不做分词猜测。
- 查询在 Worker 中执行，只读打开词典 DB；连接缓存 2 个，空闲 60s 关闭。
- 查词历史写 `lookup_history`；可清空，不参与备份之外的上传。
- 目标：选中到出释义 p95 ≤300ms（词典已导入、冷连接除外）。
- 该接口即 `action.lookup` provider 的实现；二期只加 provider 与设置界面，不改调用方。

### 6.8 导出

Markdown：

- 顶部元信息：导出时间、标注数；单书导出时附书名。
- 按书分 `##`、按章分 `###`（无章节归入“未分章”）；原文用 `>` 引用，批注用 `**批注：**`，末尾一行记录类型 / 样式 / 颜色。
- 文件名为 `<书名>-标注.md`，非法字符替换为空格；Obsidian 可直接打开。

JSON（自有格式，可回导）：

```json
{
  "app": "glossa",
  "type": "annotations",
  "version": 1,
  "exportedAt": 0,
  "books": [{ "id": "", "title": "", "author": null, "format": "epub" }],
  "annotations": [
    {
      "id": "",
      "bookId": "",
      "cfi": "",
      "section": 0,
      "fraction": 0.5,
      "chapter": "",
      "quote": "",
      "quotePrefix": null,
      "quoteSuffix": null,
      "kind": "highlight",
      "style": "underline",
      "color": "yellow",
      "note": null,
      "anchor": "{\"kind\":\"txt-range\",\"chapter\":0,\"start\":0,\"end\":12}",
      "anchorKind": "txt-range",
      "createdAt": 0,
      "updatedAt": 0
    }
  ]
}
```

- `anchor` 为 provider 自定义 JSON 字符串：EPUB 留空并用 `cfi`；PDF 为 `pdf-region`（页码 + 归一化矩形）；TXT 为 `txt-range`（章序号 + 字符偏移）。`anchorKind` 与 `anchor.kind` 必须一致。
- 回导接受 `{ "annotations": [...] }` 或裸数组；逐条校验 id / bookId / cfi / quote / kind / style / color、锚点类型与体积上限，单文件上限 10 万条。书籍不存在的条目计入 `missingBooks`，不写库。
- 同 ID 记录不覆盖也不生成新 ID，计入 `skipped`；因此重复导入不会产生重复标注。回导结果以 `imported` / `skipped` / `missingBooks` 三项计数返回。

### 6.9 备份与恢复

- 备份内容：`library.db` 快照、`books/`、用户词典（可选，默认包含）；不含 `cache/`、`logs/`、`staging/`。
- 数据库快照用 `VACUUM INTO`，避免 WAL 未落盘导致的不一致。
- 包内 `manifest.json` 记录 `format_version`、`app_version`、`schema_version`、`created_at`、每个文件的 `sha256` 与大小。
- 恢复流程：校验 manifest 与校验和 → 检查 schema 不高于当前应用 → 解压到 `staging/restore-<uuid>/` → 写 `.restore-in-progress` 标记 → 关闭数据库 → 现有目录改名 `staging/old-<uuid>/` → 新目录就位 → 重开数据库并做完整性检查 → 成功后删旧目录与标记。
- 启动时读取恢复标记：若上次恢复中断，按标记把旧目录滚回；回滚失败保留现场并记录错误。
- 任一步失败：回滚到旧目录并保留现场；不删除用户选择的备份文件。
- 启动时同时执行 `recover_staging`：清 `books/*.part`，并按库记录恢复或丢弃 `staging/trash-*`（见 §4.5）。
- zip 安全：拒绝绝对路径、`..`、符号链接、解压后总大小超限与压缩比异常。

### 6.10 设置

- 解析顺序：内置默认 → `scope='global'` → `scope=<book_id>`。
- 键名稳定，值用 JSON；一期键：`reader.typography`、`reader.mode`、`reader.pdf`、`txt.import`、`ui.theme`、`ui.home`、`library.view`、`library.sort`、`plugins.enabled`。
- `plugins.enabled` 存资源级启停覆盖，形如 `{ "version": 1, "enabled": { "pluginId/resourceId": boolean } }`；启动时应用，未注册资源的状态保留但忽略。
- `reader.typography` 字段：字号、字体、行距、边距、字距、首行缩进、对齐、主题、双栏、双页、自定义 CSS。
- 自定义 CSS：长度上限 32KB；拒绝 `@import` 与外部 `url()`；解析失败回退默认样式并提示，不影响正文。
- 单书“恢复全局”删除该书作用域键，不写空对象。
- 二期插件配置复用同一解析顺序；本期不实现配置 UI 的动态 schema。

### 6.11 键盘与可达性

- `?` 或 `Cmd/Ctrl + /` 在书库与阅读器打开快捷键面板；Esc 先关最上层弹层。
- 阅读器：`→` / `PageDown` / `空格` 下一页，`←` / `PageUp` 上一页，`Alt + ←/→` 书内历史前进后退，`Cmd/Ctrl + F` 书内搜索（EPUB/TXT/PDF），`Cmd/Ctrl + Enter` 保存批注。
- 弹层焦点循环在自身内部，Esc 可退出；按钮、输入框有可见焦点环；触控目标最小 44×44px。
- 正文与次要文字达到 WCAG AA：`scripts/contrast-check.py` 解析 `styles.css` 双主题 token，逐对计算 20 组文本/底色组合（共 40 组），全部 ≥4.5:1，已纳入 `scripts/acceptance.sh`。2026-11-04 修正两处不达标：暗色主按钮文字改为 `--on-accent`（原 `#fdfbf6` 对 `#6fb59c` 仅 2.32:1，现 7.61:1）；浅色 `--warm` 由 `#b07d3c` 压深到 `#8a5f27`（对 `--bg` 3.16:1 → 4.92:1）。该检查只覆盖 token 文本配对，不含透明度叠加、渐变、禁用态与第三方内容；渲染态人工核对仍属出口 8。动效在 `prefers-reduced-motion: reduce` 下关闭。
- 书库支持 Tab 顺序与 Enter/空格打开书籍；只做桌面验收，移动端仅冒烟。

## 7. 性能预算

总目标见需求 §3；以下是实现预算，M0 实测后校准并写回本文。总纲与设计验收写 P90，一期验收取更严的 P95，二者不冲突；总纲的"开书 ≤1s"对应中小书，50MB 大书按 ≤2s 档验收。

| 场景 | 总预算 | 分解 |
|---|---|---|
| 冷启动 | ≤2s | Rust 初始化 ≤200ms；DB 打开/迁移 ≤200ms；首屏 ≤400ms；书库查询 ≤150ms；余量 |
| 导入 5MB EPUB | ≤10s | 哈希/复制 ≤2s；OPF/封面 ≤1s；章节落库 ≤2s；索引后台化 |
| 导入 20MB TXT | ≤15s | 解码 ≤6s；分章 ≤2s；EPUB 打包 ≤5s；落库 ≤2s |
| 打开 50MB EPUB | ≤2s | asset 读取/OPF ≤300ms；首章解析 ≤600ms；首次排版 ≤500ms；封面 ≤100ms；进度恢复 ≤300ms |
| 翻页 | p95 ≤100ms | 排版 ≤50ms；绘制 ≤30ms；IPC/状态 ≤20ms |
| 1M 字搜索 | ≤1s | FTS 预筛 ≤100ms；原文扫描 ≤600ms；分组/片段 ≤100ms；余量 |
| 打开 50MB PDF 首页 | ≤3s | 文件读取 ≤300ms；首页解析 ≤1.2s；文字层 ≤800ms；绘制 ≤300ms |
| 单书内存 | ≤300MB | WebView 基线 ≤120MB；正文 DOM/文本 ≤120MB；缓存 ≤60MB |

- 分页缓存只存列数、CFI 映射与百分比，不序列化布局树。
- 邻章预排上限 1 章；滚动模式按视口 ±2 屏加载。
- PDF canvas 池上限 3；超出释放最旧页。
- 搜索 Worker 单次结果上限 500，超出截断并提示缩小范围。

## 8. 测试策略

### 8.1 fixture 书库

| # | fixture | 覆盖点 |
|---|---|---|
| 1 | 中文小说 EPUB | 分章、脚注、长段落 |
| 2 | 英文小说 EPUB | 整词、大小写、连字符 |
| 3 | RTL EPUB | 翻页方向、目录 |
| 4 | 学术 PDF（文字层） | 目录、选区、区域标注 |
| 5 | 扫描 PDF | 无文字层提示、缩放 |
| 6 | GBK TXT | 编码识别、分章、手动换编码 |
| 7 | 脚注密集 EPUB | 弹注、回跳、锚定 |
| 8 | 50MB 合成 EPUB | 打开性能、索引后台化 |
| 9 | 100 万字合成 EPUB | 搜索性能、内存 |

fixture 来源：公版文本合成 + 自建最小结构；不把受版权保护的整书入库。生成器在 `tools/fixtures/generate.py`，产物写 `tools/fixtures/out/`（不入库），映射见同目录 README。

### 8.2 单元与集成

- Rust（19 项）：路径校验、zip 安全、哈希、迁移与回滚、备份清单、恢复回滚、设置键与取值校验、词典解析、中断删除与导入恢复、性能日志转义。
- TypeScript（39 项，`node --test`）：文本归一化与检索查询（17）、词典候选与词形（6）、插件注册表（8）、manifest 契约与槽位解析（14）。
- 契约覆盖：合法/非法 manifest、冻结槽位、未知权限、engines/apiVersion 区间；注册与槽位解析顺序见注册表测试。
- 集成：导入 → 索引 → 搜索 → 标注 → 重启恢复，使用临时数据目录，不触碰真实数据。
- 前端链路：浏览器 mock E2E（`tools/e2e/`）覆盖导入、阅读、搜索、标注自动保存、设置与快捷键；不启动 Rust 壳，桌面端无组件单测。
- 未覆盖：CFI 生成与定位由 vendored foliate-js 承担，无自研解析器；标注 JSON 导入只有真机/流程验证，无单测。
- 自动入口：`scripts/acceptance.sh` 依次跑类型检查、TypeScript 与 Rust 测试、前端生产构建；设置 `GLOSSA_FIXTURES=1` 时同时生成验收 fixture。仓库暂无 CI 流水线，脚本需本地执行。

### 8.3 黄金锚点

- 当前以真机手工用例执行，没有 JSON 用例文件或自动回放器；`resolveAnnotationTarget` 的文本前后缀回退为代码实现，未单独单测。
- 锚点回归失败必须定位到具体操作，不允许只报“数量不一致”。
- 已真机（2026-11-04，macOS release 包）：以应用保存的 EPUB 范围 CFI 注入划线，字号 17→18 重排后高亮落在同一文本，重启后仍对齐；双击标题栏把窗口宽度从 1150 改到 1223 px 后，划线随重排仍覆盖同一段文本（`runs/exit3-window-20261104/reader-width-1223-highlight.png`）。
- 未真机：窗口边缘拖拽缩放（合成拖拽被系统忽略）；更大范围缩放仍建议人工复测。

### 8.4 性能

- `log_perf` 命令把每行 JSON 追加到应用数据目录 `logs/perf.log`，字段：`at`（毫秒时间戳）、`kind`、`ms`、`detail`。
- 前端埋点：`startup`（页面加载到书库就绪）、`open`（解码与排版完成，detail 含格式与字节数）、`page-turn`（每次 next/prev 往返）、`search`（执行到完成，不含 300 ms 防抖，detail 含命中数与查询长度）。
- 已真机冒烟（2026-11-04，release 包）：一次启动、打开 1.67MB EPUB、两次翻页、一次 `whale` 搜索（1701 命中）四类记录均落盘，分别为 8.0ms / 69.0ms / 101.0ms×2 / 706.0ms；样本归档 `runs/exit4-perf-smoke-20261104/perf-smoke.log`。冒烟只验证通路与字段，不作为出口 4 指标判定；四项指标仍需在 50MB / 百万字 fixture 上按口径采样。
- 汇总：`python3 scripts/perf-summary.py` 按 kind 输出样本数、min/p50/p95/max 与出口阈值；翻页样本不足 20 时标注“仅供参考”。

- 口径限制：启动以页面 `timeOrigin` 为起点，不含进程冷启动；连续滚动模式不产生 `page-turn` 记录；日志只落本地，不上报。
- 当前没有 CI：性能采样由人工在 release 包上按需执行，记录绝对值与 p50/p95；样本量不足 20 次翻页时不判定 p95。
- 内存用系统工具采样整包进程 RSS 之和；30 分钟阅读后采样。

### 8.5 零网络

- 断网运行完整验收清单。
- 开发构建用代理拒绝外联；生产构建检查 CSP 与依赖清单，确保无遥测/更新 SDK。
- 静态扫描 `fetch(`、`XMLHttpRequest`、`new WebSocket` 的外部地址；白名单仅 asset/blob。
- 已真机（2026-11-04）：release 主进程运行期间无 TCP/UDP socket；WebKit 网络子进程未按应用归属，包级抓包与断网运行仍未执行。

### 8.6 崩溃与迁移

- 崩溃：编辑批注后 0.5s/1s/2s 三个时点 `kill -9`，重启断言批注存在或缺上次编辑但数据一致；不得出现半条标注。
- 导入中断：在 staging/事务各阶段杀进程，重启后无半条记录、无阻塞。
- 迁移：用上一构建数据库快照升级，逐表比对；故意注入失败迁移，断言回滚后可继续使用。
- 已自动化：v1→最新升级断言、失败迁移整链回滚、中断删除/导入的启动恢复（`cargo test`，共 19 项）。
- 已真机（2026-11-04，macOS release 包）：用 11-03 旧库（schema v1/v2）启动，迁移至 v6，两本书与阅读进度保留，CC-CEDICT 与 WordNet 入库；批注失焦自动保存落库后 1.2s `kill -9`，重启回到 Chapter 9、批注与笔记仍在。
- 未真机：0.5s/1s/2s 三时点全矩阵、恢复中断备份的桌面演练。

### 8.7 E2E 与人工验收

- 桌面 E2E 用 `tauri-driver` + WebDriverIO 覆盖导入、阅读、搜索、标注、导出、备份。
- 浏览器前端链路用 `tools/e2e/` 的 Vite 构建 + mock 运行时验证（导入、阅读、搜索、标注自动保存、设置、快捷键）；它不启动 Rust 壳，不能替代桌面 E2E。
- 移动端只跑冒烟：导入一本 EPUB、翻章、重启恢复位置。
- 人工验收按需求 §6 十一项逐条签字；键盘全流程必须真人只用键盘走一遍。
- 当前状态：浏览器链路已跑通；macOS release 包已真机跑通旧库升级、打开书、书内搜索（253 处分组）、标注创建、笔记失焦自动保存与 `kill -9` 重启恢复、UI 导出备份（zip 内容与库快照核对一致，样本存 `runs/exit7-backup-20261104/`）；应用内恢复的文件点选受阻于 macOS 打开面板的 XPC 进程隔离，自动化无法选中行，与备份往返相关的后端由 `backup_and_restore_roundtrip` 等测试覆盖；`tauri-driver` 桌面 E2E 尚未接入，列入遗留。

## 9. 交付顺序

| 里程碑 | 技术内容 | 通过标准 |
|---|---|---|
| M0 壳与数据层 | workspace、Tauri 壳、数据目录、SQLite + 迁移、导入命令、asset 协议、`plugin-api` 骨架、manifest 校验与槽位注册表、CI | 导入 EPUB 落库；迁移与回滚用例通过；manifest 用例通过；零网络基线 |
| M1 EPUB 渲染 | vendor foliate-js、EPUB 注册为 `reader.format` provider、分页/滚动、目录、排版设置、位置恢复、page_index | 排版正确；设置即时生效；重启位置一致 |
| M2 书库与导航 | 书库列表/网格、元数据编辑、封面、书签、进度、脚注、插图 | 书库操作完整；导航与恢复一致 |
| M3 标注与笔记 | 锚定服务、选区工具条、覆盖层、笔记面板、`export.target` 槽位与 Markdown/JSON target | 黄金锚点全过；导出可回导 |
| M4 PDF/TXT 与搜索 | PDF/TXT 注册为 `reader.format` provider、PDF.js 渲染/文字层/区域标注、TXT 解码/分章/转 EPUB、索引与搜索 | 三类格式可读；搜索性能达标 |
| M5 查词、备份与收口 | `action.lookup` 槽位与内置词典、StarDict 导入、备份恢复、契约测试、可达性、性能与稳定性 | 出口条件 1–11 全过 |

每个里程碑结束时同步更新需求与本文；发现预算不成立先改预算并说明，不静默放宽验收。

## 10. 接缝

| 接缝 | 一期形态 | 二期起 |
|---|---|---|
| 锚定服务 | `createAnchor(selection)` / `resolveAnchor(anchor)` / `rematch(anchor)` | 编译、图谱直接调用，不改签名 |
| 搜索 | `indexBook` / `searchBook`，返回章节与偏移 | 同一接口后挂向量检索与 RRF |
| 格式 | `reader.format` 槽位（keyed），EPUB/PDF/TXT 注册为内置 provider | 长尾格式与第三方解析器仍走同一槽位，打开流程不改 |
| 查词 | `action.lookup` 槽位（ordered），内置 provider 注册 | 增加网络/多源 provider 与设置界面 |
| 标注存储 | `annotations.source` 默认 `local` | 导入 Readwise/微信读书写 `source` |
| 设置 | `global` + 书籍作用域 | 插件配置复用解析顺序 |
| 事件 | 类型化内部事件（进度、标注、书库变化） | 插件订阅同一事件，加版本号 |
| 导出 | `export.target` 槽位（fanout），内置 Markdown/JSON 为两个 target | 增加第三方 target 与选择界面 |
| 插件契约 | `packages/plugin-api` 冻结 manifest/槽位/权限/版本/错误语义 | 宿主直接消费，不重新定义 |

### 10.1 插件契约与宿主底座（一期）

一期原计划只交付契约与内置消费者，实际在后期提前交付了宿主底座：锁文件、内置优先加载、离线 zip 安装/卸载/回滚、sandbox iframe（`glossa.frame/v1`）、能力代理与插件存储。仍未交付签名与信任分级、Worker 隔离、git/registry 来源、插件市场与移动端数据型导入，统一归四期。契约优先的目标不变：先把“能力可选、可替换”的边界定下来，后续宿主与生态只做实现，不改调用方。

**冻结内容**

| 项 | 一期冻结值 |
|---|---|
| 契约包 | `packages/plugin-api`，MIT，独立发布（包名 `@glossa/plugin-api`） |
| manifest 字段 | `id`、`name`、`version`、`apiVersion`（整数）、`engines.glossa`（semver 区间）、`license`（SPDX）、`entry`、`provides`、`contributes`、`permissions`（required/optional 对象） |
| 槽位 | 一期落地 `reader.format`（keyed，按扩展名分发）、`action.lookup`（ordered）、`export.target`（fanout）；v1.1 契约共 12 个能力槽位，宿主仍只实现这 3 个 |
| 权限 | 一期只注册格式解析、查词与导出所需子集；语法 `<domain>:<action>[:<resource>][@<scope>]`，未声明即拒绝 |
| 版本语义 | 契约 `apiVersion` 整数单调递增，支持 N/N-1；`engines.glossa` 不满足即拒绝 |
| 失败语义 | manifest 非法、权限未知、槽位未知、冲突未解一律 fail-loud，不静默降级、不自动切换 provider |
| 解析顺序 | 内置默认 < 全局设置 < 书籍作用域设置；冲突按槽位基数规则处理 |

后期 v1.1 在 manifest 上增补 `type`、`resources`、`platforms`、`execution`、`dependencies` 与 UI 入口，扩展细节以 [PLUGIN_ARCHITECTURE.md](../../../PLUGIN_ARCHITECTURE.md) 为准。

**内置消费者**

- 格式解析：EPUB/PDF/TXT 各注册为 `reader.format` provider，打开流程只按扩展名取 provider，不直接 import 具体解析器；不支持的扩展名返回明确错误。
- 本地查词：CC-CEDICT/WordNet 与用户 StarDict 各自注册为 `action.lookup` provider，经同一解析接口被阅读器调用。
- 标注导出：Markdown 与 JSON 注册为两个 `export.target`，导出面板只依赖槽位接口。
- 三者都不直接引用彼此实现，替换 provider 不改调用方。

**本期明确不做**

Worker/进程沙箱、签名与信任等级、热重载、插件市场、动态配置表单、Agent/工具/记忆/事件运行时、git/registry 来源、第三方插件在移动端的执行。

安装/卸载 UI、sandbox iframe 与能力代理已随宿主底座交付；iframe 在运行中应用内的真实渲染仍待实测（见 [ACCEPTANCE.md](ACCEPTANCE.md) 出口 10）。

**平台边界**

契约与内置消费者四端共用；桌面端已可安装并运行 iframe 插件；移动端本期不执行第三方代码，数据型插件导入归四期。

**契约测试**

- manifest 合法/非法样例集：缺字段、类型错误、未知权限、未知槽位、`engines` 不匹配、`apiVersion` 超界。
- 解析测试：默认、全局覆盖、书籍覆盖、provider 失败不自动切换。
- 格式分发：EPUB/PDF/TXT 各命中正确 provider；未知扩展名报错；替换 provider 不改打开流程。
- 边界测试：构造含第三方 `plugins/` 目录的安装包，断言启动不读取、不执行。
- 兼容测试：N-1 契约样例在当期实现下仍可解析。

## 11. 技术决策记录

| # | 决策 | 理由 | 代价 |
|---|---|---|---|
| D1 | TXT 统一转 EPUB 后渲染 | 一套渲染、一套锚定、一套搜索；避免第二套定位模型 | 导入多一次转换；原文与渲染件需同时保留 |
| D2 | 正文抽取与索引在 Rust 侧 | WebView 不因大书卡顿；解包与文本处理可测 | Rust 与前端需共享归一化规则 |
| D3 | 搜索用 CJK 单字切分 + FTS5，原文扫描出偏移 | 2 字中文词可用；不依赖 trigram 或自定义 tokenizer；计数与高亮准确 | 索引体积约 2 倍；查询多一次原文扫描 |
| D4 | SQLite 单写连接 + WAL | 事务简单、崩溃恢复明确 | 写入串行；重导入需排队 |
| D5 | 词典独立 DB 文件 | 主库与备份不膨胀；内置词典只读 | 查询需 ATTACH/多连接管理 |
| D6 | PDF 复用 PDF.js，不引入第二套引擎 | 文字层、选区、worker 成熟；与 foliate-js 兼容 | 包体增大；需固定版本与 worker 配置 |
| D7 | 备份用 `VACUUM INTO` 快照 | 避免 WAL 未落盘导致备份不一致 | 备份瞬时占用额外磁盘 |
| D8 | 标注软删除 + 撤销 | 误删可恢复；导出与筛选简单 | 表长期保留已删记录 |
| D9 | 不使用通用 SQL IPC | 数据一致性边界在 Rust；减少注入面 | 每类查询都要写命令 |
| D10 | 远程资源一律阻断 | 一期零网络可验证 | 少数依赖在线字体/图片的书显示不完整，需提示 |
| D11 | 一期冻结插件契约、不建宿主；格式/查词/导出先走槽位 | 二期宿主不返工调用方；契约被真实消费者验证，避免纸上设计 | 一期多一个契约包与测试成本；槽位冻结需克制，只定已验证的三个 |

## 12. 风险

| 风险 | 影响 | 对策 |
|---|---|---|
| foliate-js 分页在移动 WebView 差异 | 移动端排版不一致 | 桌面验收；移动只冒烟；差异记录到二期 |
| PDF.js 文字层与 foliate-js 封装磨合 | 选区/高亮偏移 | M4 前做最小验证；必要时直接用 `pdfjs-dist` 替换封装层，保留锚定接口 |
| CJK 单字索引体积与写入耗时 | 导入变慢、库变大 | 后台索引；50MB 书允许先读后索引；实测后调块大小 |
| 原文扫描在超大书上超时 | 搜索卡顿 | FTS 预筛 + 结果上限 + 可取消；超时返回部分结果 |
| 重复文本导致回退歧义 | 标注错位 | 前后缀 + CFI 邻域；黄金用例覆盖重复句 |
| PDF 大文件内存 | 打开失败 | 页面池上限、按需渲染、超限提示 |
| asset 协议在移动端行为差异 | 移动打不开书 | M0 移动冒烟先验；失败则 EPUB 走 ArrayBuffer + blob，PDF 走分块读取 |
| 词典数据许可与体积 | 不能内置商业词典 | 只内置 CC-CEDICT/WordNet；用户词典自行导入 |
| 备份/恢复跨版本 | 升级后无法恢复 | manifest 校验 + schema 版本门槛 + 迁移测试 |
| 契约冻结过窄或过早 | 二期宿主需改契约，调用方返工 | 只冻结内置消费者验证过的 `reader.format` / `action.lookup` / `export.target` 与最小权限子集；N/N-1 演进；其余槽位留二期 |
| 范围蔓延 | 一期拖长 | 新需求进下一期清单；出口条件不因实现难度改写 |

## 13. 安全与隐私

- 全部数据在本机；一期无账号、无遥测、无崩溃上报。
- asset 协议作用域仅 `books/`，处理器做路径归一化与越界拒绝，不提供目录列表。
- 导入/恢复的 zip 解压做路径、符号链接、大小与压缩比校验。
- JSON 回导与备份 manifest 做 schema 校验与数量上限；不执行任何脚本。
- 自定义 CSS 阻断外部资源与 `@import`；CSP 兜底。
- EPUB 内脚本不执行：渲染容器禁用脚本，只保留排版与交互所需能力。
- 插件代码只在 sandbox iframe 中执行：启动只按锁文件加载已登记版本，不扫描未登记目录；manifest 字段不参与路径拼接、命令执行或动态导入；能力经 broker 校验，越权拒绝。签名纯验签已于 2026-11-08 落地（`plugin_trust.rs`，9 例）；安装链路接入、信任分级与分发属四期，尚未实现。
- 日志不含正文与批注原文；排错需要时由用户主动导出诊断包。
