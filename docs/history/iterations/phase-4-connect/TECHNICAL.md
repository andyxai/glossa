# 四期：连接与开放 · 技术设计

- **状态**：设计稿；W0 已提交（`6eaf565`，2026-11-08），S7-1 签名格式与纯验签、S2-1 导出契约与二进制落盘、S2-2 Anki CSV、S2-3 Obsidian zip 已落地；2026-11-09 追加 S2-4 Readwise CSV（导出格式累计 11 例）与 S2-5 统计/共享导出对话框/JSON 回导入口（`export_stats`、Rust 7 例，验收 9/7/11 通过），这批改动在工作树、尚未提交。同步、MCP、弱提醒、插件分发与 Worker 未开工。2026-11-06 基于 `SCHEMA_VERSION = 69` 与当前代码逐项核对；此后代码已到 **84**（79 编译发布、80 长尾格式、82 合集、83 学习项目、84 阅读项目，81 空号），四期迁移编号按 **85** 执行（见 §3 编号说明）。
- **上游文档**：产品需求见 [REQUIREMENTS.md](REQUIREMENTS.md)，范围与出口见 [README.md](README.md)。
- **本文只回答**：怎么改、改哪里、数据长什么样、失败怎么收场、怎么证明做对了。产品口径不在这里重复。

## 0. 结论摘要

| 决策 | 选择 | 不选另一条的理由 |
|---|---|---|
| 变更交换 | 每台设备只发布自己的变更，对端按游标拉取；没有"推送 / 写入对端"接口 | 避免远端写权限、写冲突和双向确认；离线队列天然只在本机 |
| 变更捕获 | 显式 `sync_outbox`，在业务写入同一事务内追加 | 不依赖 `updated_at` 猜变化；硬删除也能留下删除事件；比全表触发器可控 |
| 字段级合并 | 三路合并：上次同步基线 + 本地 + 远端，按字段哈希判断谁改过 | 不给每张表加 N 个字段时间戳，也不把整条记录一刀切覆盖 |
| 删除 | 保留现有硬删除，删除前写 `sync_tombstone` | `annotations.deleted_at` 虽存在，但主列表 / 导出查询不过滤；改软删要扫全部读路径，风险更大 |
| 时钟 | HLC（物理毫秒 + 计数器 + 设备后缀） | 纯 `updated_at` 受系统时钟回拨影响；纯逻辑时钟无法做可读排序 |
| 冲突策略 | 标注 / 书签 / 设置值可见冲突；进度、复习项按规则自动合并；证据与日志做并集 | 每类数据的产品语义不同，统一弹冲突会制造噪声 |
| 书不在本机 | 变更进入 `sync_parked`，导入同哈希书籍后自动落库 | 书籍文件不同步是既定口径，不能因此丢标注或证据 |
| 导出二进制 | 契约扩展 `renderBinary`，宿主用 base64 调 `write_binary_file`；内置格式在 Rust 生成 | 现有 `save + write_text_file` 只能写文本（`apps/desktop/src/lib/export.ts:6`、`lib.rs:1417`） |
| MCP / CLI | 复用桌面端同一个二进制，`--mcp-stdio`、`--mcp-http`、`glossa list/search/...` 三种入口；只读连接 | 另起 crate 会复制 `db.rs` 与数据目录解析；同二进制最省接缝 |
| 插件签名 | Ed25519，签"manifest 哈希 + 内容摘要"；签名文件放包内，摘要排除签名自身 | 直接签 zip 哈希会因加入签名文件而自相矛盾 |
| Worker | 独立隐藏 WebView 承载 Web Worker，能力调用全部回 Rust broker | 宿主页面里的 Worker 仍共享页面上下文，不满足隔离要求 |

## 1. 现状核对

### 1.1 可以直接复用的接缝

| 能力 | 现有落点 | 四期怎么用 |
|---|---|---|
| 稳定书籍 ID | `import_book` 以文件 sha256 作为 `books.id` 与 `file_hash` | 同文件跨设备同 ID，可直接关联进度与标注；不同版本视为不同书 |
| 标注字段 | `annotations` 已有 `id / updated_at / created_at / deleted_at / chapter_id / cfi_end / pboxes`；稳定页由导出时按位置计算 | 作为首选同步实体；`deleted_at` 列暂不启用 |
| JSON 回导幂等 | `insert_imported_annotation` 使用 `INSERT OR IGNORE`，`ImportSummary` 有 `imported/skipped/missingBooks`（`export.rs:45`） | 保持 `version: 1` 载荷，不新增字段即可满足"重复导入跳过" |
| 复习证据幂等 | `mastery_evidence.idempotency_key` 为 `UNIQUE`（`db.rs:639`） | 并集合并时按该键去重，天然抗重复包 |
| 复习日志 | `review_logs` 只有 `reviewed_at`，无更新时间 | 作为 append-only 实体做并集，不参与字段合并 |
| 插件安装 / 回滚 | 版本目录 `plugins/<id>/<version>`；锁文件记录 `activeVersion / previousVersion`；`rollback` 已可用（`plugins.rs:778`） | 签名作为 `inspect` 后的新增校验层；来源信息扩展进锁文件 v2 |
| 插件槽位 | `sync.provider / export.target` 已在一期声明；`export.target` 已承载内置导出 | 导出 target 继续走槽位；WebDAV 作为内置传输，不塞进插件槽位 |
| 数据库基础 | WAL、`busy_timeout=5s`、迁移整链单事务（`db.rs:175-181`、`db.rs:254-261`） | 迁移 70 沿用同一机制；同步写批次沿用 `Mutex<Connection>` |
| 主界面能力 | CSP 已允许 `worker-src 'self' blob:`、`frame-src ... glossa-plugin:` 与本地 HTTP | Worker 执行面与本地 MCP 不需要放宽 CSP |

### 1.2 必须补的缺口

| 缺口 | 证据 | 影响 |
|---|---|---|
| 标注删除是硬删除 | `db.rs:1405` 直接 `DELETE`；搜索查询会过滤 `deleted_at`（`db.rs:3713`），但主列表与导出查询不过滤（`db.rs:1251`） | 同步收不到删除；四期改为"删除前写墓碑"，不动读查询 |
| 书签无更新时间 / 墓碑 | `db.rs:288` 只有 `created_at`；改标签不更新时间 | 无法判定哪边更新；迁移 70 补列并在写点维护 |
| 关系表无更新时间 | `db.rs:422` 只有 `version / created_at` | 编译产物同步无法 LWW；迁移 70 补 `updated_at` |
| 设置删除是硬删除 | `db.rs:4490` 直接 `DELETE` | 删除不传播；用墓碑补 |
| 进度只有单行 | `reading_progress` 主键 `book_id`，无设备维度 | 需要定义"最远进度 + 最后位置"的合并规则 |
| 无设备身份 / 同步表 | 全仓无 `device_id`、无 sync 模块、无 mDNS / HTTP / 加密依赖 | 四期新增 |
| 无单实例保护 | `Cargo.toml` 无 `tauri-plugin-single-instance` | 两个进程会抢同一 DB 与端口 |
| 钥匙串仅 macOS | `keychain.rs:169-197` 非 macOS 直接返回"暂不支持" | Windows 上 WebDAV 密码、同步身份、MCP token 无处可存；跨平台是硬前置 |
| 导出只能写文本 | `ExportTarget.render` 返回 `string`，`write_text_file` 只收 `String` | Obsidian zip 无法落盘 |
| 插件只有完整性校验 | 锁文件 `version: 1`，只有 `manifestSha256`；`trust_tier` 恒为 `tofu`（`plugins.rs:664`） | 无发布者、无签名、无信任分级 |
| Worker 只是类型声明 | `EXECUTION_SURFACES` 含 `worker`（`plugin-api/src/index.ts:405`），运行时只加载 iframe | 需要新增执行面与生命周期管理 |
| 手动安装仅开发构建 | `manual_install_allowed()` = debug 或 `GLOSSA_PLUGIN_DEV_INSTALL=1` | 正式构建走 registry / git 来源，本地 zip 仍限开发 |
| 无 MCP 入口 | 无 `mcp` 模块、无 CLI 参数分支 | 新增，复用同一二进制 |

## 2. 模块与运行时

### 2.1 新增模块

| 模块 | 位置 | 职责 |
|---|---|---|
| 同步引擎 | `src-tauri/src/sync/` | 调度、游标、包编解码、合并、状态 |
| HLC | `src-tauri/src/sync/hlc.rs` | 生成 / 观察 / 持久化单调时钟 |
| 实体注册表 | `src-tauri/src/sync/records.rs` | 表名、主键、字段白名单、依赖顺序、读写 SQL |
| 合并内核 | `src-tauri/src/sync/merge.rs` | 三路字段合并、墓碑判定、冲突产出 |
| 局域网传输 | `src-tauri/src/sync/lan.rs` | 发现、监听、拉取、分页、重试 |
| 配对与加密 | `src-tauri/src/sync/pairing.rs`、`crypto.rs` | SPAKE2 配对、X25519/HKDF、XChaCha20-Poly1305 帧 |
| WebDAV | `src-tauri/src/sync/webdav.rs` | PROPFIND / MKCOL / GET / PUT / DELETE 与诊断 |
| 导出格式 | `src-tauri/src/export_formats.rs` | Anki CSV、Obsidian zip、Readwise CSV、统计 |
| MCP / CLI | `src-tauri/src/mcp/` | JSON-RPC、五个工具、stdio / HTTP、审计 |
| 插件信任 | `src-tauri/src/plugin_trust.rs` | 签名验签、信任库、来源索引、锁文件 v2 |
| Worker 宿主 | `src-tauri/src/plugin_worker.rs` | 隐藏 WebView 生命周期、消息桥、超时与崩溃处理 |
| 前端 | `src/lib/sync-api.ts`、`src/components/sync/*`、`src/components/learning/WeakConceptsCard.tsx`、`src/components/plugins/PluginInstallDialog.tsx` | 状态面板、配对、冲突处理、弱提醒、安装确认 |
| 导出 target | `src/lib/export-targets/{anki,obsidian,readwise}.ts` | 只做参数与预览，内容生成交给 Rust |

### 2.2 并发模型

- 现有命令路径锁 `AppState.db: Mutex<Connection>`；同步引擎**不得**在持锁期间做网络 I/O。
- 同步循环跑在 `tauri::async_runtime`；阻塞网络 `ureq` / `tiny_http` 放 `spawn_blocking`。
- 一个包的落库是"一次加锁、一个事务"，单包上限 500 条，目标持锁 < 100 ms；超时退避而不是扩大事务。
- 同步引擎与 UI 共用同一个连接锁，不新开写连接，避免 WAL 单写者争抢导致的 `database is locked`。
- 单实例插件作为 builder 的第一个插件注册；第二个实例只聚焦已有窗口，避免同机双进程共享 DB。

### 2.3 依赖新增

| crate | 用途 | 说明 |
|---|---|---|
| `tauri-plugin-single-instance` | 单实例 | 必选，先于其他初始化 |
| `keyring` | Windows / Linux 钥匙串 | 保留现有 macOS 实现为 `cfg` 分支；先用它统一三平台，失败保留原实现 |
| `mdns-sd` | 局域网发现 | 只广播"在线 + 设备名 + 端口"，不广播密钥 |
| `tiny_http` | 局域网 / MCP 本地 HTTP | 同步阻塞模型，够用，避免引入完整 Web 框架 |
| `spake2` | 6 位配对码 | 若 crate 与当前 `rand` 版本冲突，回退方案见 §4.5 |
| `x25519-dalek` | 设备长期密钥 | 静态-静态 ECDH |
| `chacha20poly1305` | 同步包加密 | XChaCha20-Poly1305，24 字节随机 nonce |
| `hkdf` | 派生会话密钥 | 绑定双方设备 ID 与协议版本 |
| `ed25519-dalek` | 插件验签 | 只验签，不生成发布者私钥 |
| `dirs` | CLI 数据目录 | 无 Tauri AppHandle 时定位 `com.glossa.reader` |
| `tar` | git 源 tarball | 与已有 `flate2` 组合 |
| `zeroize` | 密钥清理 | 私钥、空间密钥离开作用域即清零 |

不新增：自建云 SDK、WebSocket、完整 RPC 框架、SQLite 之外的存储。

## 3. 数据层：migration 85

> 编号说明（2026-11-09）：本节写作时 70 为空号，此后 70（原版文档格式）、71（知识库查词索引）、72–73（助手运行时）、74–77（知识层）、78（学习质量）、79（编译发布）、80（长尾格式）、82（合集）、83（学习项目）、84（阅读项目）已依次占用，当前 `SCHEMA_VERSION = 84`。四期这条迁移整体顺延为 **85**，下文凡写「migration 70 / migration 72 / migration 81 / 迁移 70 / v70」处均按 85 理解，表结构与顺序不变。
>
> **81 是空号且不可补写**：`migrate()` 只执行 `current < item.version` 的迁移；任何已被 84 版本应用打开过的库（`schema_migrations` 最大值 84）升级后都会永久跳过 81。因此 81 不能再分配给四期，新迁移从 85 起。开工前仍回查 `SCHEMA_VERSION`；若 85 又被占用，整体后移。

### 3.1 新增表与补列

```sql
ALTER TABLE bookmarks ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bookmarks ADD COLUMN deleted_at INTEGER;
UPDATE bookmarks SET updated_at = created_at WHERE updated_at = 0;

ALTER TABLE relations ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
UPDATE relations SET updated_at = created_at WHERE updated_at = 0;

CREATE TABLE sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- 本地变更只追加，不更新；seq 只用于本地分页
CREATE TABLE sync_outbox (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    record_id TEXT NOT NULL,
    book_id TEXT,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    hlc TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_sync_outbox_hlc ON sync_outbox(hlc);
CREATE INDEX idx_sync_outbox_entity ON sync_outbox(entity, record_id);

-- 上次同步时的字段基线，用于三路合并
CREATE TABLE sync_base (
    entity TEXT NOT NULL,
    record_id TEXT NOT NULL,
    hlc TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('live', 'deleted')),
    field_hashes_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (entity, record_id)
);

CREATE TABLE sync_tombstone (
    entity TEXT NOT NULL,
    record_id TEXT NOT NULL,
    book_id TEXT,
    hlc TEXT NOT NULL,
    deleted_at INTEGER NOT NULL,
    origin TEXT NOT NULL,
    PRIMARY KEY (entity, record_id)
);
CREATE INDEX idx_sync_tombstone_deleted ON sync_tombstone(deleted_at);

CREATE TABLE sync_peer (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    platform TEXT NOT NULL,
    public_key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    address TEXT,
    port INTEGER,
    paired_at INTEGER NOT NULL,
    last_seen_at INTEGER,
    last_hlc TEXT NOT NULL DEFAULT '',
    revoked_at INTEGER
);

CREATE TABLE sync_conflict (
    id TEXT PRIMARY KEY,
    entity TEXT NOT NULL,
    record_id TEXT NOT NULL,
    book_id TEXT,
    field TEXT NOT NULL,
    local_value_json TEXT,
    remote_value_json TEXT,
    local_hlc TEXT NOT NULL,
    remote_hlc TEXT NOT NULL,
    peer_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolution TEXT
);
CREATE INDEX idx_sync_conflict_open ON sync_conflict(resolved_at, created_at);

-- 书不在本机的变更；导入同哈希书籍后重放
CREATE TABLE sync_parked (
    entity TEXT NOT NULL,
    record_id TEXT NOT NULL,
    book_id TEXT NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    hlc TEXT NOT NULL,
    payload_json TEXT,
    origin TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (entity, record_id)
);
CREATE INDEX idx_sync_parked_book ON sync_parked(book_id);

CREATE TABLE sync_journal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
    event TEXT NOT NULL,
    detail_json TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_sync_journal_created ON sync_journal(created_at DESC);
```

`sync_meta` 只放非机密配置：`device_id / device_name / enabled / provider / scope_json / webdav_url / webdav_dir / last_success_at / last_pack_hlc`。密钥类一律进钥匙串。

### 3.2 实体注册表

| 实体 | 表 | 主键 | 依赖 | 合并方式 |
|---|---|---|---|---|
| `progress` | `reading_progress` | `book_id` | 书 | `fraction` 取最大；位置字段取较新 HLC |
| `annotation` | `annotations` | `id` | 书 | 字段三路合并 |
| `bookmark` | `bookmarks` | `id` | 书 | 字段三路合并 |
| `setting` | `settings` | `key + scope` | 无 | 值整体三路合并 |
| `entity` | `entities` | `id` | 无 | LWW；学习数据所需实体即使编译产物关闭也同步 |
| `evidence` | `mastery_evidence` | `id` | entity、book | append-only 并集，`idempotency_key` 去重 |
| `review_item` | `review_items` | `id`（同步主键用 `entity_id`） | entity、book | LWW by HLC；墓碑优先 |
| `review_log` | `review_logs` | `id` | review_item | append-only 并集 |
| `wiki_page` | `wiki_pages` | `id` | 书 | LWW（编译产物开关，默认关） |
| `relation` | `relations` | `id` | entity | LWW（同上） |
| `concept_card` | `concept_cards` | `id` | entity、book | LWW（同上） |

`annotations` / `bookmarks` / `settings` 的删除写 `sync_tombstone`；`review_items` 本身有 `deleted_at`，同时写墓碑；`reading_progress` 不删除。

`settings` 的 `record_id` 编码为 `scope + "\u{1f}" + key`，避免分隔符与键名冲突；其余实体直接用主键值。

两条特殊键：

- `review_items.entity_id` 有 UNIQUE 约束，而 `id` 是设备本地生成。同步按 `entity_id` 匹配：本地已有该实体的项就按 HLC 合并到现有行，不插入第二个 ID；远端 `review_log.item_id` 在应用时映射到本地该实体的项 ID。
- 实体 ID 由名称与类型确定性生成（`entityId(name, type)`），同书同概念的证据可跨设备对齐；若两机抽取出的名称不同，视为不同实体，不做静默合并。

### 3.3 变更捕获

- 新增 `sync::capture::record_change(conn, entity, id, book_id, op, hlc)`，只在业务写事务内调用。
- 所有可同步写点改为 `with_transaction`：先写业务行，再分配 HLC 并写 `sync_outbox`；回滚时 HLC 可能被跳过，不回收，保持单调。
- 删除路径：先 `sync_tombstone`，再执行原 `DELETE`；同一事务。
- 导入 JSON 时：`insert_imported_annotation` 命中新 ID 才捕获；重复导入不产生变更。
- 远端应用路径**不写 outbox**；否则变更会在两台设备之间来回反弹。
- 用户处理冲突后写入的结果属于本地决定，必须写 outbox（新 HLC），让对端收敛。
- 写点清单以调用方审计为准；验收脚本增加"每个可同步写点后 outbox 必须 +1"的 Rust 测试，防止漏接。

### 3.4 HLC

格式固定 28 字符，可字典序比较：

```
<13 位毫秒>-<5 位计数器>-<8 位设备短 ID>
000001931234567-00003-a1b2c3d4
```

- `device_id` 为首次启动生成的 32 位十六进制随机串，存 `sync_meta`；短 ID 取前 8 位。
- 生成：`physical = max(now, last.physical)`；同毫秒 `counter += 1`；计数器溢出时 `physical += 1, counter = 0`。
- 观察远端：`physical = max(local.physical, remote.physical)`；若相等则 `counter = max(local.counter, remote.counter) + 1`，否则 `counter = 0`。
- 持久化：`sync_meta.hlc_last` 每次生成后随业务事务写入；启动时以 DB 值为准。
- 相等时用完整 `device_id` 字典序破平；HLC 只用于排序与审计，**是否两边都改过以基线哈希为准**。

### 3.5 书不在本机：parked

- 接收 `annotation / bookmark / progress / evidence / review_item / review_log / wiki_page` 时，若 `book_id` 不存在：
  - `evidence / review_item` 先确保 `entity` 存根存在；
  - 其余写入 `sync_parked`，游标照常前进，不阻塞其他数据。
- `import_book` 成功后按 `books.id` 调用 `sync::apply_parked(book_id)`；一个事务内重放，失败保留并记日志。
- 状态面板显示"等待对应书籍的变更 N 条"；MCP 不返回 parked 数据。
- 书籍删除是设备本地行为，不产生同步墓碑；对端书籍保留。

### 3.6 设置同步白名单

只同步"阅读与界面偏好"，不同步依赖本机安装状态或机密的键：

| 处理 | 键 |
|---|---|
| 同步 | `reader.typography`、`reader.mode`、`reader.pdf`、`translate.target`、`translate.glossary`、`ui.theme`、`library.view`、`library.sort`、`learning.review`、`learning.mastery`、`learning.quiz`、`learning.feynman` |
| 不同步 | `ui.home`（屏幕布局与设备尺寸相关）、`plugins.enabled`、`plugins.slots`、`ai.*`、`compile.depth`、`kb.snapshot`、`txt.import`、`lookup.order`（依赖本机词典）、`learning.reminder`（本机提醒历史）、`sync.*`、`mcp.*` |

实现上在 `settings` 实体读取时按上述白名单过滤；新键默认不同步，必须显式加白名单。

### 3.7 同步范围开关

| 开关（默认） | 纳入的实体 |
|---|---|
| 阅读进度（开） | `progress` |
| 划线、笔记、标注（开） | `annotation` |
| 书签（开） | `bookmark` |
| 阅读与界面设置（开） | `setting`（按 §3.6 白名单） |
| 掌握度与复习队列（开） | `entity`（依赖实体）、`evidence`、`review_item`、`review_log` |
| 编译产物（关） | `wiki_page`、`entity`（全量）、`relation`、`concept_card` |
| 书籍文件（关） | 不同步；`chunks / chunk_vectors / compile_jobs` 永远不同步 |

`entity` 的取舍：学习数据开启时，只同步被证据 / 复习项引用的实体（保证外键与名称可用）；编译产物开启时同步全部实体。两个开关都关时不发实体。

### 3.8 清理与容量

| 数据 | 保留 | 清理条件 |
|---|---|---|
| `sync_outbox` | 90 天 | 启动时与每日任务 |
| `sync_tombstone` | 90 天 | 同上；清理后老游标触发全量重同步 |
| `sync_conflict` | 解决后 30 天 | 未解决不清理 |
| `sync_parked` | 180 天 | 到期记 warn 日志并保留计数 |
| `sync_journal` | 最近 5000 条 | 每日 |
| `sync_base` | 与活记录同寿命 | 记录删除且墓碑过期后清理 |

单包 500 条或 4 MiB，先到者为准；outbox 超过 20 万行时停止接收新的远端包并提示全量重同步，避免无限膨胀。

## 4. 同步协议 v1

### 4.1 拉取模型

每台设备只暴露"我自己的变更"：

```
A: GET  B /v1/changes?since=<A 记录的 B 游标>&limit=500
B -> {changes:[...], next:"<hlc>", more:true, oldest:"<hlc>"}
A: 应用变更 -> 更新 peer(B).last_hlc = next -> 重复直到 more=false
```

- 没有 `POST /apply`；A 的变更由 B 主动拉取。
- 游标是"该对端最后一条已应用变更的 HLC"，按对端分别保存。
- 响应中的 `oldest` 是该设备 outbox 仍保留的最小 HLC；若 `since < oldest`，返回 `410` 与 `{resync:true}`，转入全量重同步。
- 分页游标用该页最后一条变更的 HLC；同 HLC 不会跨设备重复，设备内计数器保证唯一。

### 4.2 包与记录信封

```json
{
  "format": 1,
  "from": "d-7f3a...",
  "to": "d-1c9e...",
  "generatedAt": 1790000000000,
  "more": false,
  "changes": [
    {
      "entity": "annotation",
      "id": "a-123",
      "bookId": "sha256...",
      "op": "upsert",
      "hlc": "000001931234567-00003-a1b2c3d4",
      "data": { "quote": "...", "note": "...", "updatedAt": 1790000000000 }
    },
    {
      "entity": "annotation",
      "id": "a-124",
      "bookId": "sha256...",
      "op": "delete",
      "hlc": "000001931234568-00000-a1b2c3d4"
    }
  ]
}
```

- `data` 为该实体注册表声明的列，JSON 值为 SQLite 值；时间字段保持毫秒整数。
- 删除信封不带 `data`，接收端从本地墓碑或 `sync_tombstone` 取元数据。
- 同一记录在一次拉取中多次出现时，发送端按 `MAX(hlc)` 去重，只发最新状态。
- 包加密后不含明文实体名；仅调试日志记录条数与实体计数。

### 4.3 合并算法

基线 `B`、本地 `L`、远端 `R` 均为字段哈希表；`B` 缺失表示首次见到该记录。

```
merge(B, L, R):
  if B == null:
    if L == null: apply R
    else:
      for field:
        if hash(L) == hash(R): keep
        else: conflict(field, L, R)   # 无基线，保守判冲突
  else:
    for field in mergeable(L):
      localChanged  = hash(L) != hash(B)
      remoteChanged = hash(R) != hash(B)
      if remoteChanged and not localChanged: take R
      if localChanged and not remoteChanged: keep L
      if localChanged and remoteChanged:
        if value(L) == value(R): keep L
        else: conflict(field, L, R); keep L
  base = hashes(result); base.hlc = max(L.hlc, R.hlc); base.state = live
```

- 合并字段：`annotation` 的 `quote / quote_prefix / quote_suffix / note / style / color / kind / anchor / anchor_kind`；`bookmark` 的 `label`；`setting` 的 `value`。
- `setting` 的值若双方都是 JSON 对象，按顶层键再分一次字段；嵌套对象整体比较，不递归。
- 非合并字段（`cfi / section / fraction / chapter / book_id` 等）整体取 HLC 较大者；相等按设备 ID。
- 本地记录当前版本 HLC = 该记录最后一条 `sync_outbox` 的 HLC；没有 outbox 时取 `sync_base.hlc`；两者都没有按 0 处理。远端 HLC 在应用时同时喂给本地 HLC 观察。
- `fraction` 特殊：进度实体始终 `max(local, remote)`，不因 HLC 较小而回退阅读位置。
- 远端值写入冲突表时保留 JSON 原文；单字段上限 64 KiB，超出截断并标记 `truncated`。
- 合并结果写回业务表，再写 `sync_base`；不写 outbox。

### 4.4 冲突与删除

| 场景 | 处理 |
|---|---|
| 字段两边都改且值不同 | 写 `sync_conflict`，保留本地值；对端值供用户选择 |
| 本地未改、远端删除 | 直接删除并写墓碑；不提示 |
| 本地改过、远端删除 | 冲突："删除 vs 修改"；默认保留本地，用户可选删除 |
| 本地删除、远端改过 | 冲突："本地删除 vs 远端修改"；默认删除，用户可选恢复远端 |
| 远端 upsert 命中本地较新墓碑 | 丢弃 upsert，更新基线为 deleted，不复活 |
| 进度 / 复习项 | 自动合并，不弹冲突；复习日志保留双方记录 |
| 证据 / 日志 | 并集；证据按 `idempotency_key` 去重；不同 ID 同键记 warn |

用户选择后：

- "保留本地"：把选择结果写回业务表，生成新的本地变更（新 HLC），更新基线。
- "使用远端"：写入远端值，生成新的本地变更。
- "两边都留"：仅 `note` 可用，按 `本地\n\n---\n来自 <设备> <时间>\n远端` 拼接，生成本地变更。
- 未处理冲突不阻塞其他实体；状态面板按实体计数。

删除墓碑在 `sync_tombstone` 保留 90 天；过期后若老设备仍持旧记录，需要全量重同步，不用无限期墓碑解决。

### 4.5 局域网：发现与配对

**发现**

- mDNS 服务类型 `_glossa-sync._tcp.local.`，TXT：`v=1`、`id=<device_id>`、`name=<device_name>`、`os=macos|windows|linux`、`port=<port>`。
- 默认监听 `0.0.0.0:47831`；端口占用时用临时端口并在 TXT 通告，界面显示实际端口供手动输入。
- 发现结果只用于展示与连接，不建立信任；未配对设备请求一律 401。
- mDNS 不可用（防火墙 / 容器）时，界面提供"手动 IP:端口"。

**配对**

1. 发起方生成 6 位数字码，TTL 5 分钟；接收方输入。
2. 双方在该码上跑 SPAKE2（Ed25519 群），派生 32 字节配对密钥；失败 5 次锁 5 分钟（按来源 IP + 全局）。
3. 用配对密钥加密交换：`deviceId / name / platform / x25519PublicKey`。
4. 双方生成并保存长期 X25519 身份密钥（私钥进钥匙串 `com.glossa.sync` / `identity-<deviceId>`）。
5. 若任一方已有同步空间密钥，则加密传给对方；否则发起方生成 32 字节空间密钥并传递。空间密钥进钥匙串 `com.glossa.sync` / `space-key`。
6. 写入 `sync_peer`，指纹 = `sha256(publicKey)` 前 16 字节 hex；界面展示指纹。
7. 撤销：置 `revoked_at`；本机不再接受该设备的请求，也不再主动拉取它；对方下次请求得到 `403 {revoked:true}` 后同样停止。使用 WebDAV 时，撤销必须同时轮换空间密钥（见 §4.6），否则被撤销设备仍能解密共享目录里的新包。

SPAKE2 若因依赖版本不可用，回退方案：X25519 交换后双方显示同一 6 位校验码，要求用户在两端确认一致再落信任；该方案仍受在线猜测限制（5 次 / 5 分钟），但不如 SPAKE2 抗主动中间人，需在发布说明标注。

**会话加密**

- 双方静态 X25519 私钥 + 对端公钥 → ECDH → HKDF-SHA256（salt = 双方 device_id 排序拼接，info = `glossa-sync-v1`）→ 32 字节会话密钥。
- 每个 HTTP 请求 / 响应体用 XChaCha20-Poly1305 加密，24 字节随机 nonce；AAD = `v1|from|to|timestamp|method|path?query`，查询参数也受保护。
- 请求头：`X-Glossa-Proto: 1`、`X-Glossa-Device`、`X-Glossa-Timestamp`、`X-Glossa-Nonce`。
- 时间戳允许 ±5 分钟；每对端保留最近 4096 个 nonce 拒绝重放；请求体上限 4 MiB。
- 所有比较使用常量时间；私钥、空间密钥 `zeroize`。

**端点**

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/v1/hello` | 返回协议版本、设备名、是否需要配对 |
| POST | `/v1/pair/start` | SPAKE2 第一步 |
| POST | `/v1/pair/finish` | SPAKE2 第二步 + 身份交换 |
| GET | `/v1/changes?since=&limit=` | 拉取变更（加密响应） |
| GET | `/v1/status` | 版本、outbox 最小 HLC、条数（加密） |

配对端点在前 5 分钟内接受明文 JSON（SPAKE2 消息本身不含秘密）；其余端点必须已配对。

### 4.6 WebDAV 兜底

**配置**

- `sync_meta`：`webdav_url`、`webdav_dir`；钥匙串：`com.glossa.sync` / `webdav-password`、`webdav-user`。
- 只允许 HTTPS；用户显式勾选"允许 HTTP（仅限本机/内网）"才放行 `http://`。
- 同一时刻只启用一个传输后端；切换只改 `provider`，不清空 outbox 与 peer 游标。

**布局**

```
<remote>/<webdav_dir>/glossa-v1/
  devices/<device_id>/p-<hlc>-<seq>.pack
  devices/<device_id>/probe.txt        # 测试连接写入后删除
```

- 每台设备只写自己的目录；不写共享索引，避免写冲突。
- 包用空间密钥加密（同 XChaCha20-Poly1305），AAD = 相对路径；服务端只能看到文件名与大小。
- 上传：本次有 outbox 变更时生成包，文件名含起始 HLC 与序号；先 PUT 到临时名 `.tmp`，再 MOVE 到正式名（服务器不支持 MOVE 时直接 PUT 正式名，失败重试）。
- 拉取：`PROPFIND Depth: 1` 列对端目录，按文件名 HLC 过滤 > 游标，GET、解密、应用；单次最多 20 个包。
- 清理：只删自己 90 天前的包；不碰对端目录。
- 撤销设备：生成新的空间密钥，通过仍配对的局域网通道分发给其余设备；新包只用新密钥，旧设备无法解密。离线对端下次上线时补发；补发前该对端也读不到新包，状态面板提示"等待密钥更新"。
- 测试连接按阶段报错：DNS / TLS / 认证 / 目录不存在 / 无写权限 / PROPFIND 不支持。

**WebDAV 最小方法集**：`PROPFIND`、`MKCOL`、`GET`、`PUT`、`DELETE`；不支持 `LOCK`、`COPY`、`MOVE` 也能工作。

### 4.7 状态机、重试与可观测

```
idle -> discovering -> pulling -> merging -> idle
idle -> pairing (用户动作)
任意 -> paused (用户暂停)
任意 -> error -> backoff -> idle
```

- 触发：启动后 5 秒、 本地变更后 3 秒防抖、发现对端上线、用户"立即同步"。
- 退避：5s / 15s / 60s / 5m / 15m 封顶；失败不弹窗，只在状态浮层与日志体现。
- 失败不影响本地读写；同步循环异常被捕获，不 panic 宿主。
- `sync_status` 返回：`state / provider / lastSuccessAt / pendingChanges / openConflicts / parked / lastError / peers[]`。
- `pendingChanges` = 本地 outbox 中未过期条数；不假装知道对端已读位置。
- 进度：拉取阶段按"已应用 / 本页总数"展示；合并阶段按实体计数。
- 日志：`sync_journal` 只记实体名、条数、HLC、错误码，不记正文。

### 4.8 全量重同步

触发：对端返回 `410`、本地 outbox 被清空、用户手动"重新同步"。

1. 发送端生成快照包：所有活记录 + 未过期墓碑，按实体分页，带 `snapshot: true` 与 `baseHlc`。
2. 接收端按普通合并应用；快照中缺失的本地记录**不删除**（可能来自第三方设备）。
3. 应用完成后把该 peer 的游标设为快照 `baseHlc`。
4. 冲突照常进入待处理；不因快照自动覆盖用户改过的字段。

### 4.9 安全边界

- 局域网明文只出现在配对握手的第一步；配对完成后全部加密。
- mDNS 不暴露公钥指纹，避免钓鱼者仿冒展示；指纹只在配对完成后的设备详情出现。
- 同步日志、错误信息不含笔记正文、token、密钥。
- 撤销设备只阻止新变更；已落本地数据不回收，符合"数据归用户"。WebDAV 场景必须轮换空间密钥，不能只删 `sync_peer` 记录。
- 同步引擎不下载可执行内容；编译产物是文本 / JSON，不是插件。

## 5. 学习资产导出

### 5.1 契约扩展

```ts
export interface ExportStats {
  books: number
  annotations: number
  withNotes: number
  from: number | null
  to: number | null
}

export interface ExportTarget {
  id: string
  label: string
  extension: string
  binary?: boolean
  render(bookId: string | null): Promise<string>
  renderBinary?(bookId: string | null): Promise<Uint8Array>
  stats?(bookId: string | null): Promise<ExportStats>
  count?(content: string | Uint8Array): number
}
```

- 只读目标的第三方实现保持 `render(): string` 不变；`binary` 目标必须提供 `renderBinary`。
- 宿主流程：选择 target → `stats()` → 确认对话框 → `save()` → 生成内容 → 落盘。
- 文本：沿用 `write_text_file`（`lib.rs:1694`）。
- 二进制：base64 编码后调用新增 `write_binary_file(path, dataBase64)`；上限 64 MiB；先写 `.partial` 再原子重命名；路径必须是用户通过保存对话框选择的绝对路径。
- 内置 Anki / Obsidian / Readwise 的 `render` 走新增 Rust 命令 `render_export(book_id, format)`；Anki 返回 CSV 文本，Obsidian 返回 zip 的 base64 与条数；JSON / Markdown 继续用 `render_annotations`，避免回归。
- 标题与文件名：单书 `<书名>-标注-YYYY-MM-DD.<ext>`，全库 `Glossa-标注-YYYY-MM-DD.<ext>`；书名经 `safeName` 清洗。
- 无标注时仍生成合法文件：Anki 写"暂无标注"，Obsidian 生成 `_index.md` 并写"暂无标注"，Readwise 只输出表头并在界面提示条数为 0。

实现状态（2026-11-08）：契约与二进制落盘已按本节落地——`export-contract.ts` 提供 `binary/renderBinary/stats`、`renderExportPayload`、base64 编解码与 64 MiB 校验；Rust `write_binary_file` 走 `export::write_binary_atomic`（绝对路径、拒绝 `..`、`.partial` 原子重命名）；`render_export` 已接 §5.2 Anki、§5.3 Obsidian 与 §5.4 Readwise（2026-11-09）。`stats()` 确认对话框已随 §5.6 落地（2026-11-09）；JSON 回导已在阅读器笔记面板与书库「更多操作」提供入口，并有往返幂等单测。

### 5.2 Anki CSV

```
#separator:Comma
#html:true
#tags column:3
Front,Back,Tags
"原文","批注<br>——《书名》 · 第 3 章 · 稳定页 42","glossa::book-slug type::highlight"
```

- 三列固定；首行指令行让 Anki 2.1 直接识别分隔符与标签列。
- 正面只放原文；背面 = 批注（无批注写"（无批注）"）+ 来源行；HTML 只转义 `& < > "`，换行转 `<br>`。
- 标签：`glossa::<书名 slug>`、`type::<kind>` 与 `color::<color>`；空格与非法字符替换为 `-`。
- CSV 转义：字段含逗号、引号、换行时加双引号，内部 `"` 写 `""`；UTF-8 无 BOM。
- 无标注时仍写指令行 + 表头，并在 Front 写"暂无标注"。

实现状态（2026-11-08）：`apps/desktop/src-tauri/src/export_formats.rs` 的 `render_anki_csv` 已按本节落地，复用 `export::export_rows` 取数；HTML 转义只处理 `& < > "`，换行转 `<br>`；CSV 加引号规则与标签 slug 有单测覆盖（4 例）。真实 Anki 导入尚未人工验证。

### 5.3 Obsidian zip

```
Glossa-2026-11-06/
  _index.md
  <书名 slug>/
    第-3-章.md
    未分章.md
```

- 每章一个 Markdown；同一章节名冲突加 `-2`。
- frontmatter 至少包含：

```yaml
---
title: "书名"
author: "作者"
chapter: "第 3 章"
cfi: "epubcfi(/6/14!/4/2/2)"
stablePage: 42
annotationId: "a-123"
type: "highlight"
color: "yellow"
createdAt: "2026-11-01T10:00:00Z"
updatedAt: "2026-11-02T10:00:00Z"
---
```

- 正文：引用块原文 + 可选批注段落；章节按 `section` 升序。
- `_index.md`：书名、作者、标注数、含笔记数、生成时间、各章节链接。
- zip 由 Rust 生成，deflate，文件名 UTF-8；不打包图片附件（本期不做）。
- YAML 字符串统一双引号并转义 `\` 与 `"`；换行折叠为空格。

实现状态（2026-11-08）：`render_obsidian_zip` 已按本节落地——根目录 `Glossa-<日期>/`，`_index.md` 汇总书名/作者/标注数与章节链接；每书每章一个 Markdown，frontmatter 顶层 `title/author/chapter`、`annotations:` 逐条保留 `annotationId/cfi/stablePage/type/color/createdAt/updatedAt`；章节与书籍目录重名追加 `-2`，空章节写 `未分章.md`；zip 为 deflate + UTF-8，不打包图片。4 例单测覆盖条目、frontmatter、重名、未分章与空导出；真实 Obsidian 打开尚未验证。

### 5.4 Readwise CSV

固定列：

```
Highlight,Title,Author,URL,Note,Location,Highlighted at,Category
```

- `Highlight` 原文；`Title` 书名（必填）；`Author` 作者或空；`URL` 空；`Note` 批注或空；`Location` 优先 `stable:<page>`，否则 CFI / TXT 区间；`Highlighted at` ISO 8601 UTC；`Category` 固定 `books`。
- 列名以 Readwise 当前导入页为准，上线前用真实导入页校验一次；若模板变更，只改表头映射，不改数据准备逻辑。
- Readwise 模板没有类型 / 颜色列：类型与颜色不出现在 CSV 中，界面说明这一格式限制；验收第 4 条按需求列出的原文、批注、书名、作者、章节、位置、稳定页、时间逐项检查。
- 空书名用文件名兜底，仍为空则跳过并计入 warn。
- CSV 转义同 Anki；UTF-8 无 BOM。

实现状态（2026-11-09）：`render_readwise_csv` 已按本节落地——固定 8 列；`Location` 优先 `stable:<page>`，非 PDF 回落 CFI；`Highlighted at` 用 `created_at` 转 ISO 8601 UTC；`Category` 固定 `books`；CSV 转义复用 Anki 规则、无 BOM。书名缺失时用 `books.file_name` 兜底，仍为空则跳过该行并由 `render_export` 返回 `skipped`，前端在导出提示中显示跳过条数。前端注册 `export.readwise` target（`renderWithCount` 取精确条数与跳过行数），笔记面板提示「Readwise 不含类型与颜色」。5 例单测覆盖固定列与转义、书名兜底/跳过、CFI 回落与空导出。T10 真实导入页列名核对与真实上传仍未做。

### 5.5 JSON 回导

- 载荷保持 `version: 1`，字段不变；`insert_imported_annotation` 的 `INSERT OR IGNORE` 已保证重复导入跳过。
- 清空标注再导入：现删除是硬删除，ID 可重新插入，符合验收 5。
- 缺少书籍计入 `missingBooks`，界面显示"缺少书籍 N 本"，不静默丢弃。
- 回导不触发同步 outbox 之外的特殊逻辑；已存在 ID 不更新（保持一期行为），避免"导入旧文件覆盖新笔记"。

### 5.6 统计与入口

- `export_stats(bookId)` 返回书数、标注数、含笔记数、时间范围；全库时 `books` 为有标注的书数。
- 阅读器笔记面板：当前书；书库工具栏：全库。两处共用 `ExportDialog`。
- 导出前提示"导出文件包含笔记原文"；完成提示条数与路径，提供"打开所在文件夹"。

实现状态（2026-11-09）：

- Rust `export::export_stats` + 命令 `export_stats` 返回 `books/annotations/withNotes/from/to`；单书固定 `books = 1`，全库按有标注的书去重；库中无标注时 `from/to` 为 `null`；缺书返回错误。`reveal_export_file` 只接受已存在绝对路径文件的父目录。
- 前端 `getExportStats` / `revealExportFile`（非桌面端直接返回零值/空操作）；共享 `ExportDialog` 负责统计摘要、日期范围、笔记原文警告、格式单选、结果视图（条数、跳过数、路径、打开所在文件夹）。
- 入口：阅读器笔记面板传入当前书 `bookId`；书库 HeaderMenu 新增「导出全库标注」，传入 `bookId = null`。
- JSON 回导：阅读器笔记面板「导入 JSON」与书库「更多操作 → 导入 JSON 标注」都复用 `importAnnotations`（`import_annotations`）；导入后刷新书库并提示导入/跳过/缺书条数。
- 测试：Rust `export::tests::` 7 例（统计计数、空库、缺书、导出→导入往返与二次导入全部跳过）；桌面 TS 全量 96 例；`acceptance-phase4.sh` 已加 `export_stats`/`reveal_export_file`/`ExportDialog`/书库回导接缝断言与 7 例阈值。
- 未做：真实 Tauri 保存对话框与导入对话框端到端、真实 Readwise 上传仍待验证。

## 6. MCP / CLI

### 6.1 入口与数据目录

复用 `glossa` 可执行文件，在 Tauri builder 之前分流：

```
glossa --mcp-stdio [--data-dir <path>]
glossa --mcp-http [--port 39117] [--data-dir <path>]
glossa list|search|wiki|mastery|due [--json] [--data-dir <path>]
```

- 数据目录默认按平台：macOS `~/Library/Application Support/com.glossa.reader`，Windows `%APPDATA%\com.glossa.reader`，Linux `~/.local/share/com.glossa.reader`；数据库文件为 `<data-dir>/glossa.sqlite3`。
- 只读连接：`SQLITE_OPEN_READ_ONLY` + `PRAGMA query_only=ON` + `busy_timeout=5000`；WAL 下可与运行中的应用并发读。
- MCP / CLI 模式不执行迁移：库不存在或版本低于当前应用时，提示"请先启动 Glossa 完成升级"，不创建、不修改数据库。
- 应用运行时也可由设置页启动内置 HTTP 服务；独立进程与内置服务二选一，端口冲突时明确报错。
- `--data-dir` 仅用于测试与高级用户；默认路径与 App 一致。

### 6.2 工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `glossa_list_books` | `limit?` | 书 + 进度：`bookId/title/author/format/fraction/chapter/stablePage/lastOpenedAt` |
| `glossa_search_annotations` | `query? bookId? chapter? limit?` | 标注：`id/quote/note/bookId/bookTitle/chapter/cfi/stablePage/updatedAt` |
| `glossa_get_wiki` | `bookId` | 页面：`path/title/content/version/sourceCfis/updatedAt` |
| `glossa_get_mastery` | `entityId? bookId? limit?` | `entityId/name/value/confidence/state/lastEvidenceAt/evidenceCount` |
| `glossa_due_reviews` | `bookId? limit?` | `itemId/entityId/name/dueAt/mastery/state` |

- 每条结果必须带来源：`bookId + bookTitle + chapter + cfi/stablePage`；没有来源的不返回。
- `query` 用 `LIKE` 且转义 `% _ \`，默认 20 条、上限 100；按 `updated_at DESC`。
- 只读：不注册任何写工具；SQL 只用 `SELECT`；不暴露任意 SQL 执行。
- 工具描述写清"只读、返回带来源"，供 agent 选择。

### 6.3 传输与鉴权

**stdio**

- JSON-RPC 2.0，行分隔；实现 `initialize`、`tools/list`、`tools/call`、`ping`。
- 进程边界即权限边界；不校验 token。
- 未初始化前拒绝 `tools/call`；错误用 JSON-RPC error，不打印到 stdout（stdout 只走协议，日志走 stderr / 文件）。

**本地 HTTP**

- 只绑 `127.0.0.1`，端口默认 `39117`；校验 `Host` 只能是 `127.0.0.1:<port>` 或 `localhost:<port>`，防 DNS rebinding。
- `Authorization: Bearer <token>`，token 32 字节随机 base64url；存钥匙串 `com.glossa.mcp` / `token`。
- 无 token / 错误 token / 已撤销 token → `401`；不返回数据。
- 不设 CORS 头；浏览器页面不能读取响应。
- 速率限制：每 token 60 请求 / 分钟；超限 `429`。
- 设置页可"生成 / 重置 token"；重置后旧 token 立即失效。

### 6.4 审计

- 文件：`<data-dir>/mcp-audit.jsonl`，追加写；5 MiB 轮转，保留 3 份。
- 字段：`ts/transport/tool/argsDigest/argsLength/resultCount/durationMs/error`。
- `argsDigest` = sha256(参数 JSON) 前 16 字符；不存 query 原文，避免笔记关键词落盘。
- 写失败不影响工具调用，只在 stderr 记一次 warn。

### 6.5 输出示例

```json
{
  "bookId": "sha256:…",
  "bookTitle": "注意力经济",
  "chapter": "第 3 章",
  "cfi": "epubcfi(/6/14!/4/2/2)",
  "stablePage": 42,
  "quote": "……",
  "note": "……"
}
```

CLI 子命令输出 JSON 数组或对象，不输出表格；便于 `jq` 与脚本消费。

## 7. 弱知识提醒

### 7.1 计算

复用 Rust 现有掌握度模型，不新建公式：

- 衰减：`learning.rs:86` 的 `decay_factor`；
- 净值映射：`learning.rs:207` 的 `50 + 50 * tanh(net / VALUE_SCALE)`；
- 参数：`learning.mastery` 的 `halfLifeDays / modelVersion`；
- 证据过滤：`deleted_at IS NULL AND created_at <= now`。

与 `recompute_mastery` 的区别：提醒只读，不写 `mastery`、不软删复习项。把纯计算抽成 `peek_mastery(conn, entity_id, now) -> MasteryRow`，`recompute_mastery` 复用同一函数后再落库。

### 7.2 入选与排序

候选：`review_items.deleted_at IS NULL`、`paused = 0`、有证据、所属实体存在。

- 当前有效值 < 阈值（默认 40，可选 30 / 40 / 50）。
- 上次证据时间 > 0。
- 同一概念 7 天内不重复；按"下降幅度"排序：`storedValue - currentValue`，存值缺失时用 `currentValue` 升序。
- 最多 `min(5, 当日上限)` 条；每日上限可选 3 / 5 / 10，与 `learning.review` 的复习上限分开计算。

### 7.3 频控与存储

- 偏好放进 `learning.review`（同步）：`weakEnabled: boolean`、`weakThreshold: 30|40|50`、`weakDailyCap: 3|5|10`。需扩展 TS `LearningReviewSettings` 与 Rust 校验分支。
- 本机历史放进新设置键 `learning.reminder`（不同步）：`{ lastRunAt, shown: { [entityId]: ts } }`；清理 30 天前的条目。
- 生成条件：距 `lastRunAt` ≥ 24h，且当前有入选；用户关闭开关后不计算、不展示。
- 点击卡片：调用 `learning_review_list` 新增可选参数 `entityIds`，聚焦这些概念；不新建复习模型，不重置 FSRS 进度。

### 7.4 UI 状态

| 状态 | 展示 |
|---|---|
| 无候选 / 关闭 | 不显示卡片 |
| 有候选 | "这 N 个概念正在变弱" + 概念名、当前值、上次证据、书名 |
| 加载失败 | 卡片内一行错误 + 重试；不影响今日回顾 |
| 已达当日上限 | 不显示；设置页说明下次生成时间 |

## 8. 插件受信分发

### 8.1 签名格式

包根新增 `signature.json`：

```json
{
  "formatVersion": 1,
  "algorithm": "ed25519",
  "publisher": "acme",
  "keyId": "sha256:…",
  "publicKey": "base64url",
  "signature": "base64url",
  "signedAt": "2026-11-06T08:00:00Z"
}
```

**内容摘要** `contentDigest`：

```
对插件包内除 signature.json 外的所有文件，按路径字节序排序：
  path + "\0" + sha256(file) + "\0" + size + "\n"
拼接后整体 sha256
```

**签名消息**：

```
"glossa-plugin-v1\n" + manifestSha256 + "\n" + contentDigest + "\n" + id + "@" + version
```

- `manifestSha256` 是 `manifest.json` 原始字节哈希，继续保留现有字段。
- `packageSha256`（zip 文件哈希）继续写锁文件，用于完整性与下载校验；不参与签名。
- 验签前校验：`signature.json` ≤ 8 KiB、`publicKey` 32 字节、`signature` 64 字节、`publisher` 只含 `[a-z0-9._-]`、`keyId` 与公钥指纹一致。
- 指纹统一为 `sha256(publicKey)` 的前 16 字节 hex；`keyId = "sha256:" + 指纹`。
- `signedAt` 只做合理性检查（不早于 2020、不晚于 now + 1 天），不做证书过期。
- 签名覆盖 `id@version`，防止把 A 的签名挪到 B 的包上。

### 8.2 信任分级与落库

| 分级 | 条件 | 正式构建行为 |
|---|---|---|
| `verified` | 验签通过 + 指纹在 `plugin-trust.json` | 允许启用 |
| `new-publisher` | 验签通过 + 指纹首次出现 | 显示发布者、指纹、权限，用户确认后写入信任库 |
| `dev` | 无签名 | 仅 debug 构建或 `GLOSSA_PLUGIN_DEV_INSTALL=1`；正式构建隐藏入口 |
| `rejected` | 签名错误 / 公钥缺失 / 摘要不符 | 拒绝，删除暂存 |

- 信任库 `<data-dir>/plugin-trust.json`：`{version:1, publishers:{"<fingerprint>":{name, publicKey, firstSeenAt, lastSeenAt}}}`；原子写。
- 公钥变更 = 新指纹 = 新发布者确认；界面额外提示"发布者公钥已变更，旧密钥指纹为 …"。
- 签名校验在 `inspect` 完成提取后、`commit` 之前；失败清理暂存目录。

### 8.3 锁文件 v2

```json
{
  "version": 2,
  "plugins": {
    "acme.notes": {
      "activeVersion": "1.2.0",
      "previousVersion": "1.1.0",
      "source": { "type": "registry", "url": "https://…/index.json", "commit": null },
      "integrity": "sha256-…",
      "manifestSha256": "…",
      "contentDigest": "…",
      "signature": { "publisher": "acme", "keyId": "sha256:…", "fingerprint": "…", "signedAt": "…" },
      "trustTier": "verified",
      "dependencies": {},
      "installedAt": "…"
    }
  }
}
```

- 读 v1：视为 `dev` / `tofu`，允许列表与启用；下次写入升级为 v2，不丢 `previousVersion`。
- 安装新版本：保留旧版本目录（现结构已按版本分目录），更新 `previousVersion`；同一版本重复安装仍拒绝。
- 回滚：沿用 `rollback`（`plugins.rs:778`），额外校验目标版本签名与信任状态，避免回滚到被撤销的发布者。

### 8.4 来源

| 来源 | 实现 | 约束 |
|---|---|---|
| 本地 zip | 现有 `inspect + commit` | 正式构建仅开发入口；必须验签；无签名只允许 dev |
| registry | `GET <indexUrl>` → 索引 JSON → 选版本 → 下载包 → 校验 sha256 / 签名 | HTTPS；索引 ≤ 2 MiB；包 ≤ 50 MiB；10s 连接 / 60s 总超时 |
| git | `git+https://host/owner/repo@<40 位 commit>` → 转 tarball（GitHub / GitLab）→ 解压 → 验签 | 必须固定 40 位 commit；不跟随分支；不执行仓库脚本；包内必须有 `signature.json` |

registry 索引最小格式：

```json
{
  "formatVersion": 1,
  "plugins": [
    {
      "id": "acme.notes",
      "name": "Acme Notes",
      "version": "1.2.0",
      "packageUrl": "https://…/acme-notes-1.2.0.zip",
      "packageSha256": "…",
      "publisher": "acme",
      "keyId": "sha256:…"
    }
  ]
}
```

- 索引不托管执行，只给元数据与下载地址；插件包仍要过签名。
- git 源没有 registry 索引时，`packageSha256` 由下载后计算，签名保证内容；commit 固定防漂移。
- 安装前展示：名称、版本、发布者、权限、来源、签名状态、指纹。

### 8.5 Worker 执行面

**运行方式**

- 无 UI 插件（`execution: "worker"`）由宿主创建一个隐藏 `WebviewWindow`，加载协议处理器提供的引导页 `glossa-plugin://<id>/__worker.html`。`__worker.html` 是协议处理器的保留路径，由宿主生成、不落插件目录，只做一件事：按 manifest 的 `entry` 创建 Web Worker。
- 隐藏窗口与主窗口分离，不注入宿主应用脚本；仅注入一个窄桥：
  - worker → 宿主：`postMessage({kind:"capability", requestId, capability, args})`；
  - 宿主 → worker：`{kind:"result", requestId, ok, data|error}`。
- 所有能力调用在 Rust 侧过现有 capability broker：权限、速率、审计；未授权直接拒绝，不回传宿主对象。
- Worker 不得声明 `contributes.ui`；`check_manifest` 增加"worker 无 UI 贡献"校验。
- CSP 沿用插件协议页：`connect-src 'none'`、无 `eval`、无远程脚本。

**生命周期**

- 启动：插件启用时创建；加载超时 10s；连续崩溃 2 次自动禁用并提示。
- 调用超时：默认 15s，插件 manifest 可声明 `limits.timeoutMs`（上限 60s）。
- 崩溃 / 死循环：宿主销毁隐藏窗口与 worker，写审计，宿主不受影响；提供"禁用 / 回滚 / 查看日志"。
- 禁用 / 卸载：先销毁窗口，再删目录；插件存储按现有选项保留或删除。

**为什么不用主页面 Worker**

主页面创建 Worker 仍共享页面 origin 与部分宿主能力，无法阻止插件通过消息诱导宿主代码；隐藏 WebView 把插件页与宿主页分离，且能力只走 Rust 代理，越权面最小。

**已知边界**

- WebKitGTK / WebView2 的进程隔离强度不同；这不是 OS 级沙箱。缓解：Worker 插件仅允许 `verified` 发布者；能力白名单；超时与自动禁用；不作为执行不可信代码的通用环境。

### 8.6 安装流程（统一）

1. 解析来源，下载 / 读取到临时文件（上限 50 MiB）。
2. `inspect`：zip 合法性、路径、大小、manifest、entry、解压比（沿用现有上限）。
3. 读 `signature.json`，计算 `contentDigest`，验签。
4. 查信任库 → `verified` 直接继续；`new-publisher` 弹确认；`dev` 仅开发构建。
5. 展示安装确认（名称 / 版本 / 发布者 / 权限 / 来源 / 指纹 / 将启用的资源）；版本变化（升级）必须二次确认，不静默替换。
6. `commit`：落盘 + 写锁 v2；失败清理。
7. 启用资源；Worker / iframe 按执行面加载。资源级禁用沿用现有 `plugins.enabled` 配置，不新增存储。
8. 启用失败（入口缺失 / 加载异常 / 签名状态变化）自动调用 `rollback` 恢复 `activeVersion` 到 `previousVersion`，保留日志并提示用户。

## 9. 兼容与迁移

| 对象 | 变更 | 兼容策略 |
|---|---|---|
| SQLite | v71 → v72 | 新应用自动迁移；旧应用打开 v72 明确提示升级（现有版本检查已存在） |
| 标注删除 | 硬删 + 墓碑 | 读路径不变；JSON 回导仍可重新插入 |
| 备份 / 恢复 | 整库快照会包含 migration 70 新增的同步表 | 备份 zip 格式不变；恢复按新设备处理：重生成 `device_id`、`hlc_last` 归零、清 `sync_outbox/base/conflict/parked/journal/peer`、同步置关闭，保留业务数据与墓碑；钥匙串密钥本就不入备份 |
| 书签 | 新增 `updated_at / deleted_at` | 旧数据回填 `updated_at = created_at` |
| 关系 | 新增 `updated_at` | 旧数据回填 `created_at` |
| 插件锁 | v1 → v2 | 读 v1 兼容；首次写升级；旧应用读 v2 应拒绝并提示 |
| 导出 JSON | 保持 v1 | 不新增必填字段；旧文件可导入 |
| 导出 target | 新增 `binary / renderBinary / stats` | 旧第三方 target 只实现 `render` 仍可用 |
| 设置 | 新增 `learning.reminder` 键 | 需同步扩展 TS 键联合与 Rust `SETTING_KEYS` / 校验 |
| 插件协议 | manifest 字段不变 | 只新增包内 `signature.json` 与锁字段 |
| MCP | 新接口 | 工具名带 `glossa_` 前缀，后续只做加法 |

## 10. 测试与验收

### 10.1 自动测试

| 层 | 用例 |
|---|---|
| HLC | 同毫秒递增、时钟回拨、观察远端、持久化恢复、字典序 |
| 合并 | 单边改、双边改不同字段、双边改同字段冲突、无基线冲突、删除 vs 修改、墓碑防复活 |
| 进度 | 最远进度与最后位置分别保留 |
| 设置 | 白名单内同步、白名单外不同步、删除墓碑 |
| parked | 书不存在入 parked、导入后重放、重复重放幂等 |
| 包 | 加密 / 解密、篡改失败、重放拒绝、分页、410 全量 |
| 导出 | CSV 转义（逗号 / 引号 / 换行 / 中文）、Anki 指令行、Obsidian zip 条目与 frontmatter、Readwise 列、JSON 往返幂等 |
| MCP | 五个工具字段与来源、只读、401 / 429、审计不落正文、stdio 协议 |
| 弱提醒 | 阈值、7 天去重、24h 频控、暂停 / 删除不入选、排序 |
| 插件 | 验签成功 / 失败 / 公钥变更 / 锁 v1→v2 / 回滚 / git commit 固定 |
| Worker | 越权拒绝、超时、崩溃后宿主可用、禁用后不再加载 |
| 集成 | 两个临时数据目录 + 本地 HTTP：冲突、断点续传、离线队列、删除、全量重同步 |

### 10.2 出口映射

| 出口 | 自动证据 | 仍需人工 / 真机 |
|---|---|---|
| 1 冲突不静默覆盖 | 合并用例 + 集成冲突用例 | 两台真机交替编辑同一条笔记，界面选择后互相同步 |
| 2 删除不复活 | 墓碑 / 删除冲突用例 | 真机离线改后删除 |
| 3 断点续传 | 分页中断 + 重试用例 | 真机拔网 / 恢复 |
| 4 导出字段不丢 | 三种格式字段快照测试 | 目标工具实际导入 |
| 5 JSON 回导幂等 | 往返测试 | 清空后导入真实书 |
| 6 MCP 只读与鉴权 | 401 / 工具清单 / 只读连接测试 | 真实 MCP 客户端 |
| 7 本地数据所有权 | 关闭同步后本地完整性测试 | 用户确认 |
| 8 插件签名 | 验签 / 回滚 / 锁迁移测试 | 正式构建安装真实包 |
| 9 Worker 隔离 | 越权 / 超时 / 崩溃测试 | 真机观察宿主稳定性 |

### 10.3 验收脚本

新增 `scripts/acceptance-phase4.sh`，沿用三期结构：

- 断言 `SCHEMA_VERSION = 85`；
- 断言 `Cargo.toml` 包含同步 / 加密 / 单实例依赖；
- 断言迁移 85 表名齐全；
- 跑全量 TS / Rust 单测，并断言新增用例名前缀（`sync_`、`export_`、`mcp_`、`plugin_trust_`、`worker_`）；
- 断言验收夹具目录存在（双实例冲突、断点、导出样本）；
- 输出人工清单路径，不把真机项算作自动通过。

## 11. 实施切片

| 切片 | 内容 | 主要文件 | 完成判定 |
|---|---|---|---|
| S1 数据层与合并内核 | migration 70、HLC、outbox、基础表、墓碑、parked、实体注册表、合并算法 | `db.rs`、`sync/*.rs` | 双内存 DB 的合并 / 删除 / 进度 / 设置用例全绿 |
| S2 导出 target（可并行） | 契约扩展、统计、Anki / Obsidian / Readwise、二进制落盘 | `export.ts`、`export.rs`、`export_formats.rs`、`lib.rs` | 三种格式 fixture 通过；JSON 往返仍幂等 |
| S3 局域网与配对 | mDNS、HTTP、SPAKE2、加密帧、拉取分页、单实例 | `sync/lan.rs`、`pairing.rs`、`crypto.rs`、`lib.rs` | 两临时实例可发现 / 配对 / 同步；篡改与重放被拒 |
| S4 WebDAV 与恢复 | PROPFIND / PUT / GET、空间密钥、重试、410 全量、状态面板 | `sync/webdav.rs`、`sync/status.rs`、`components/sync/*` | 本地 WebDAV 夹具可往返；断网恢复不丢队列 |
| S5 MCP / CLI（可并行） | 参数分流、只读连接、五个工具、stdio / HTTP、token、审计 | `mcp/*.rs`、`main.rs`、设置页 | 工具快照、401 / 429、只读断言通过 |
| S6 弱提醒（可并行） | 只读掌握度、候选与频控、学习页卡片、设置扩展 | `learning.rs`、`WeakConceptsCard.tsx`、`settings.ts` | 阈值 / 7 天 / 24h / 暂停用例通过 |
| S7 插件签名与来源 | 验签、信任库、锁 v2、registry / git、回滚校验 | `plugin_trust.rs`、`plugins.rs`、安装 UI | 签名夹具、公钥变更、锁迁移、回滚用例通过 |
| S8 Worker 执行面 | 隐藏窗口、消息桥、broker 代理、超时 / 崩溃 | `plugin_worker.rs`、capability broker | 越权 / 超时 / 崩溃用例通过；宿主仍可用 |

顺序约束：S1 是 S3 / S4 的前提；S2、S5、S6 可与 S1 并行；S7 不依赖同步；S8 依赖 S7 的信任分级（至少 `verified` 才能启用 Worker）。

## 12. 风险与未决

| 风险 | 影响 | 对策 | 状态 |
|---|---|---|---|
| 写点漏接 outbox | 某类修改不同步，且难察觉 | 每个可同步写点配 +1 测试；验收脚本列出写点 | 待实施 |
| 系统时钟大幅回拨 | HLC 单调但物理时间不真实 | 以 `max(now, last.physical)` 生成；界面显示时间以本机为准 | 已定 |
| 三路基线丢失（换机 / 清库） | 首次同步大量冲突 | 无基线时保守判冲突，不静默覆盖 | 已定 |
| 备份恢复沿用旧同步身份 | 换机后两台设备同 `device_id`，HLC / 游标 / peer 互相污染 | 恢复按新设备处理：重生成 `device_id`、清运行态表与同步密钥、同步置关闭 | 已定（T13） |
| WebDAV 服务差异 | PROPFIND / MOVE 不可用 | 最小方法集；不依赖 MOVE；分阶段诊断 | 已定 |
| 书不在本机 | 标注 / 证据无法落库 | parked + 导入重放；状态面板显示 | 已定 |
| 实体缺失导致外键失败 | 证据无法应用 | 学习数据依赖的 entity 存根自动同步 | 已定 |
| 钥匙串跨平台 | Windows 上密钥无处存 | `keyring` 统一三平台；失败保留原 macOS 实现 | 待实现验证 |
| SPAKE2 依赖不可用 | 配对方案需换 | 回退 X25519 + 双端 6 位校验码确认；发布说明标注 | 待实现验证 |
| Worker 隔离强度 | 非 OS 级沙箱 | 仅 `verified` 发布者；能力代理；超时与自动禁用 | 接受 |
| MCP 本地端口被恶意网页探测 | 数据泄漏 | token + Host 校验 + 无 CORS + 限速 | 已定 |
| 冲突 UI 复杂 | 用户不理解 | 只对标注 / 书签 / 设置值展示；逐字段两版对比 | 待设计走查 |
| 全量快照体积 | 大库首次同步慢 | 分页 500 条 / 4 MiB；只传活记录 + 90 天墓碑 | 已定 |
| 插件来源供应链 | 仿冒 / 恶意更新 | 固定 commit、强制签名、信任分级、回滚 | 已定 |

**未决项**（开工前拍板）：

1. `keyring` 三平台包在 macOS 上是否替换现有 Security.framework 实现；若保留双实现，需要两套测试。
2. registry 的默认索引地址与谁来签名索引；本期可只支持用户手填 URL。
3. Worker 隐藏窗口在 Windows WebView2 上的最小可用版本（需真机验证）。
4. 空间密钥轮换的离线分发：撤销时必轮换；离线设备上线后如何补发、补发前如何提示，需要产品确认。
5. 冲突"两边都留"的拼接格式是否需要用户可编辑预览。
