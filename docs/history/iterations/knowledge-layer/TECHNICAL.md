# 知识层技术设计：书级 wiki、领域 wiki 与助手可管理的关联

- **状态**：v0.2（2026-11-09）。设计已实现并提交（`glossa@6eaf565`，迁移 74–77），K0–K5 全部工作包有代码；验收结果与未覆盖项见 [ACCEPTANCE](ACCEPTANCE.md) 与 `runs/knowledge-layer/20261108-eval/`。本文保留设计口径，若与代码冲突，以代码与验收输出为准并回写本文。
- **文档关系**：[README](README.md)（入口与范围）· 本文（技术设计）· [PLAN](PLAN.md)（施工与推进）· [ACCEPTANCE](ACCEPTANCE.md)（验收）。
- **定位**：在二期单书 wiki 之上补领域层与跨书综合；不改一期锚点、二期编译主链路、三期掌握度与复习模型。
- **写作时事实基线**（2026-11-07，行号可能随迁移漂移，引用前先核）：当时 `SCHEMA_VERSION = 71`（`db.rs:9`），助手运行时 72–73 尚在工作树；当前基线为 `SCHEMA_VERSION = 84`。书 wiki 已有版本、待合并、用户编辑保护（`wiki_fs.rs`）；实体全局、概念卡按书（`db.rs` 的 `entities` / `concept_cards` 段）；图谱“主题”只是显示聚合（`packages/learning/src/graph/graph.ts`）；助手写工具已从 5 个扩展到含知识 changeset 的完整集合（`packages/assistant/src/tools.ts`）。
- **核心结论**：一份事实、四种投影。实体、关系、概念卡是事实；书 wiki 是忠实重建；领域 wiki 是跨书综合；概念页是同一概念的规范入口。领域必须是显式对象，不能靠目录或图谱聚类冒充。助手只通过类型化 changeset 改关联，不直接改事实文本。

## 1. 现状与缺口

| 现状 | 证据 | 对领域层的含义 |
|---|---|---|
| 书 wiki 已按 `index.md` / `chapters/<idx>.md` / `concepts/<id>.md` 落盘，带 front matter、版本、锚点哈希、stale | `packages/knowledge/src/wiki.ts:18-33`、`db.rs:462-475` | 领域页可复用同一套写入、版本与冲突机制，不另造文件层 |
| 实体全局，`entity_sources` 记录书来源；概念卡按 `(entity_id, book_id, version)` | `db.rs:406-445` | 跨书综合已有事实底座；领域不需要复制实体 |
| 图谱“主题”由 `topic:<bookId>:<entityType>` 派生 | `graph.ts:181` | 它不是领域，不能承载书单、规则、成员与综合页 |
| 关系抽取实测为 0：10 个用例 9 通过，compile 用例 8 概念 0 关系，失败原因为“关系端点不在本章概念内” | `runs/llm-eval-20261107/out/summary.json`；校验处 `pipeline.ts:636-643` | 领域综合依赖关系；先修关系产出与端点解析，否则领域页只能做概念罗列 |
| 全文检索只有 `chapter_fts` 与 `chunk_fts` | `db.rs:383`、`db.rs:516` | wiki 与领域页不可检索，助手只能整页读；需补 FTS |
| 助手写工具：加入复习、建概念卡、改 wiki、存笔记、发起编译，全部按当前书 | `packages/assistant/src/tools.ts:89-108`、`627` | 没有领域、书单、概念排除、关系编辑、实体拆分；也没有统一的确认与撤销协议 |
| 实体只有 `merged_into` 合并指针，没有拆分 | `db.rs:412`、`db.rs:3470` | 误合并后只能整体撤销，不能把一部分来源与卡片分出去 |

缺口归成三件事：**跨书综合的产物与规则**、**可被助手管理的关联数据**、**能按作用域检索与引用**。不是再建一套知识库。

## 2. 设计原则

1. **一份事实、多种投影**。不新增“领域实体表”复制概念；领域只持有成员关系、规则、主题与页面。
2. **领域是对象，不是目录**。目录、图谱聚类、标签都不能替代领域对象；领域要有书单、规则、成员、编译任务与页面。
3. **综合必须带证据，分歧不消灭**。领域页每个事实性论断都要能回到实体、书、章节或 CFI；跨书冲突保留并展示，不取平均、不静默覆盖。
4. **书页忠实，领域页综合**。书 wiki 只重建本书内容；领域页做对照、归纳与开放问题，不把书外知识写进书页。
5. **助手改结构，不改事实**。助手可以建领域、调书单、钉选/排除概念、合并/拆分实体、增删关系、改页面文案；不能直接改掌握度分数、不能删除证据、不能自动解决冲突。
6. **一切可预演、可撤销、可审计**。高风险操作先给 diff 与影响面，确认后事务执行，逐条写审计，保留逆操作。
7. **学习调度不因领域分叉**。掌握度仍按实体聚合，复习仍按实体调度；领域只是视图与筛选，不新建第二套 FSRS。
8. **确定性优先**。主题聚类、页面结构、思维导图骨架先走确定性算法；LLM 只写叙述与标题，且输出必须引用给定证据。

## 3. 对象模型

```
书（books）
 ├─ 章节（chapters）─ 正文 / 锚点
 ├─ 标注（annotations）
 └─ 书 wiki（wiki_pages）─ index / chapter / concept

事实层（全局）
 ├─ 实体（entities）─ 别名 / 类型 / 合并指针
 ├─ 实体来源（entity_sources）
 ├─ 关系（relations）─ 类型 / 权重 / 出处
 └─ 概念卡（concept_cards）─ 实体 × 书 × 版本

领域层（新增）
 ├─ 领域（domains）─ 名称 / 描述 / 规则 / 状态
 ├─ 领域书单（domain_books）─ 角色 / 权重
 ├─ 领域概念取舍（domain_concepts）─ 钉选 / 排除
 ├─ 领域主题（domain_topics）─ 稳定 id / slug / 成员实体
 ├─ 领域页（domain_pages）─ 概览 / 主题 / 对照 / 开放问题
 ├─ 编译任务（domain_jobs）
 ├─ 变更单（knowledge_changes）
 └─ 冲突（knowledge_conflicts）

学习层（三期已有）
 ├─ 掌握度（mastery / mastery_evidence）─ 按实体
 └─ 复习项（review_items / review_logs）─ 按实体
```

| 对象 | ID 规则 | 说明 |
|---|---|---|
| 领域 | `domain:<uuidv4>` | 名称可改，ID 不变；跨设备唯一 |
| 领域主题 | `topic:<uuidv4>` | slug 只用于路径，标题可改；合并后保留目标主题 |
| 领域页 | `page:<uuidv4>` | 与 `domain_id + path` 唯一 |
| 变更单 | `change:<uuidv4>` | 一组原子操作；可部分应用、可撤销 |
| 冲突 | `conflict:<uuidv4>` | `detection_key` 保证重编不重复 |
| 实体 | 沿用 `entityId(name, type)` | 拆分时新实体按同一函数生成；重名则拒绝并建议合并 |

**层级只做一层**。v1 不做领域父子层级；用“领域 + 主题”两层信息结构表达，避免规则继承、聚合与权限复杂化。确有需要时用命名约定（`机器学习 / 深度学习`）而不建父子表。

## 4. 数据模型与迁移

### 4.1 迁移编号

知识层按施工顺序连续占用 **74–77**，学习质量专项占 **78**，编译发布占 **79**，长尾格式导入占 **80**，合集占 **82**，学习项目占 **83**，阅读项目占 **84**。知识层开工时仓库为 `SCHEMA_VERSION = 71`，助手运行时使用 72（threads/checkpoints/confirmations）与 73（profile/mode_state），因此知识层从 74 起排；74–77 均已落地。四期同步迁移原登记的 72 经 80、81、85 三次顺延，因 82–84 已落地、81 不可补写，最终定为 **85**（详见四期 README/PLAN/TECHNICAL）。新增迁移开工前仍须回查 `SCHEMA_VERSION`，保持升序。

不采用“知识层用 81、四期保留 72”的方案：`migrate()` 只执行 `current < version` 的迁移（`db.rs` 的 `migrate`），先到 81 会让 72 永久跳过。同理，81 在今天已不可能被补写。

### 4.2 v74：检索索引与索引状态

```sql
CREATE TABLE knowledge_index_state (
    key TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE wiki_fts USING fts5(
    page_id UNINDEXED,
    book_id UNINDEXED,
    title,
    text,
    tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE domain_fts USING fts5(
    page_id UNINDEXED,
    domain_id UNINDEXED,
    title,
    text,
    tokenize = 'unicode61'
);
```

中文索引复用现有 `index_text()`（`db.rs:1692`）：写入前逐字加空格，查询用 `index_query()`（`db.rs:1711`）。迁移只建空表并写 `knowledge_index_state('wiki_fts', 1)`；启动时执行幂等回填，避免在 SQL 迁移里做不到的中文分词。

### 4.3 v75：领域、书单、概念取舍、主题

```sql
CREATE TABLE domains (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    rules_json TEXT NOT NULL DEFAULT '{}',
    rules_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','archived')),
    created_by TEXT NOT NULL DEFAULT 'user'
        CHECK (created_by IN ('user','assistant')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_domains_name ON domains(name COLLATE NOCASE);

CREATE TABLE domain_books (
    domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'core'
        CHECK (role IN ('core','adjacent')),
    weight REAL NOT NULL DEFAULT 1
        CHECK (weight > 0 AND weight <= 2),
    added_by TEXT NOT NULL DEFAULT 'user'
        CHECK (added_by IN ('user','assistant')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (domain_id, book_id)
);
CREATE INDEX idx_domain_books_book ON domain_books(book_id);

CREATE TABLE domain_concepts (
    domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('pin','exclude')),
    note TEXT,
    created_by TEXT NOT NULL DEFAULT 'user'
        CHECK (created_by IN ('user','assistant')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (domain_id, entity_id)
);
CREATE INDEX idx_domain_concepts_entity ON domain_concepts(entity_id);

CREATE TABLE domain_topics (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    entity_ids_json TEXT NOT NULL DEFAULT '[]',
    book_ids_json TEXT NOT NULL DEFAULT '[]',
    weight REAL NOT NULL DEFAULT 1,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (domain_id, slug)
);
CREATE INDEX idx_domain_topics_domain ON domain_topics(domain_id);
```

`rules_json` 是唯一规则来源，不放 Markdown 规则再解析。结构：

```json
{
  "version": 1,
  "scope": {
    "includeKeywords": ["监督学习", "泛化"],
    "excludeKeywords": ["深度学习框架"],
    "languages": ["zh"]
  },
  "topics": {
    "max": 12,
    "minEntities": 3,
    "preferRelationTypes": ["前置", "包含", "对比", "因果", "应用"]
  },
  "comparisons": [
    { "left": "监督学习", "right": "无监督学习", "why": "边界最常混" }
  ],
  "questions": {
    "focus": ["边界条件", "适用场景"],
    "avoid": ["记忆人名"]
  },
  "output": {
    "language": "zh",
    "tone": "教科书",
    "maxClaimsPerSection": 6
  }
}
```

校验规则：`version` 必须为 1；`max` 取 3–24；`minEntities` 取 2–8；关系类型与语言为字符串数组；未知字段保留（向前兼容），非法枚举拒绝。规则变更 `rules_version + 1`，并把该领域所有页标 stale。

### 4.4 v76：领域页与领域任务

```sql
CREATE TABLE domain_pages (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    kind TEXT NOT NULL
        CHECK (kind IN ('index','topic','comparison','open_questions')),
    topic_id TEXT REFERENCES domain_topics(id) ON DELETE SET NULL,
    title TEXT,
    source_book_ids_json TEXT NOT NULL DEFAULT '[]',
    entity_ids_json TEXT NOT NULL DEFAULT '[]',
    content TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL,
    evidence_hash TEXT,
    compiled_at INTEGER,
    stale INTEGER NOT NULL DEFAULT 0,
    file_synced_at INTEGER,
    updated_at INTEGER NOT NULL,
    UNIQUE (domain_id, path)
);
CREATE INDEX idx_domain_pages_domain ON domain_pages(domain_id, kind);

CREATE TABLE domain_jobs (
    id TEXT PRIMARY KEY,
    domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN
        ('estimated','queued','running','paused','completed','failed','cancelled')),
    stage TEXT NOT NULL,
    progress REAL NOT NULL DEFAULT 0,
    cost_estimate REAL,
    cost_actual REAL,
    version INTEGER NOT NULL,
    input_hash TEXT,
    warnings_json TEXT NOT NULL DEFAULT '[]',
    checkpoint_json TEXT,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX idx_domain_jobs_domain ON domain_jobs(domain_id, created_at DESC);

CREATE TRIGGER trg_domain_books_stale
AFTER DELETE ON domain_books
BEGIN
    UPDATE domain_pages SET stale = 1, updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
    WHERE domain_id = OLD.domain_id;
END;
```

`domain_jobs` 复用 `compile_jobs` 的状态集合，不新增 `completed_with_warnings`（避免改旧 CHECK）；警告放 `warnings_json`，界面按“完成但有 N 条警告”展示。

### 4.5 v77：变更单与冲突

```sql
CREATE TABLE knowledge_changes (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('book','domain','library')),
    owner_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL,
    intent TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN
        ('draft','previewed','applied','rejected','reverted','failed')),
    ops_json TEXT NOT NULL,
    impact_json TEXT,
    base_json TEXT,
    actor TEXT NOT NULL CHECK (actor IN ('user','assistant')),
    session_id TEXT,
    message_id TEXT,
    applied_at INTEGER,
    reverted_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX idx_changes_status ON knowledge_changes(status, created_at DESC);
CREATE INDEX idx_changes_owner ON knowledge_changes(scope, owner_id, created_at DESC);

CREATE TABLE knowledge_conflicts (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('book','domain','library')),
    owner_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL CHECK (kind IN
        ('definition_divergence','relation_contradiction',
         'attribution_mismatch','alias_collision','entity_identity')),
    severity TEXT NOT NULL CHECK (severity IN ('low','medium','high')),
    status TEXT NOT NULL CHECK (status IN ('open','resolved','dismissed')),
    subject_key TEXT NOT NULL,
    detection_key TEXT NOT NULL UNIQUE,
    left_json TEXT NOT NULL,
    right_json TEXT NOT NULL,
    resolution_json TEXT,
    detected_at INTEGER NOT NULL,
    resolved_at INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE INDEX idx_conflicts_scope ON knowledge_conflicts(scope, owner_id, status);
CREATE INDEX idx_conflicts_subject ON knowledge_conflicts(subject_key, status);
```

审计与撤销不另建表：沿用 `tool_audit`（`db.rs:802-813`，已有 `undo_json`、`undone_at`）。每个实际执行的操作写一行，`source_type = 'knowledge_change'`，`source_id = changeset id`；变更单负责分组与状态，审计负责逐条追溯。

### 4.6 级联与删除

| 事件 | 行为 |
|---|---|
| 删书 | `domain_books` 级联删除；该领域页全部标 stale；书 wiki、概念卡、来源级联；领域保留 |
| 归档领域 | 只改 `status = archived`；页面保留、可搜索、不可编译、不出现在默认列表 |
| 硬删领域 | 二次确认；数据库级联；文件移入 `domains/.trash/<id>-<时间戳>/`，不直接 `remove_dir_all` |
| 合并实体 | `merged_into` 保留；领域钉选/排除读取时沿指针归一到规范实体；编译时修复为规范 ID |
| 拆分实体 | 原实体保留；新实体按拆分规则建立；钉选与掌握度默认留在原实体，需复核 |
| 删概念卡 | 不建议物理删；标记 stale 或新版本覆盖，保留出处 |

## 5. 书级 wiki 契约

### 5.1 目录与文件

```
wiki/<book_id>/
  index.md
  chapters/<chapter-index>.md
  concepts/<entity-slug>.md
  entities.json
  relations.json
  .versions/<path>/<version>.md
  .pending/<path>.md
```

`entities.json` / `relations.json` 是机器视图，字段固定：实体 `{id, canonicalName, type, aliases, description, sourceBooks, version}`；关系 `{id, src, dst, type, weight, provenance, version, confidence}`。页面是人类视图，JSON 是查询与差异视图；两者同批写入，不允许只写一边。

### 5.2 页面必备结构

`index.md`：

```markdown
# 书名
> 一句话概括（仅本书内容）
## 这本书在讲什么
## 章节地图
## 核心概念
## 概念关系
## 阅读提示
## 编译信息
```

`chapters/<idx>.md`：

```markdown
# 第 N 章 标题
## 摘要
## 结构
## 关键概念
## 概念关系
## 原文出处
```

`concepts/<id>.md`：

```markdown
# 概念名
## 本书定义
## 要点
## 在本书中的位置
## 关系
## 跨书对照
## 掌握度摘要
## 出处
```

`跨书对照` 只在实体有 ≥2 本书来源时出现，内容来自其他书的概念卡，必须标书名与出处；`掌握度摘要` 只显示状态、置信度与最近证据，不写成结论式评分。

### 5.3 版本、冲突与 stale

- 写页顺序：数据库事务（页内容、版本、FTS）→ 文件原子写 → 回填 `file_synced_at`。文件写失败不回滚内容，标记 `file_synced_at` 为空，由修复任务补写。
- 用户手改保护沿用 `write_page(..., preserve_user_edit = true)`：检测到磁盘版本晚于 `file_synced_at` 时写入 `.pending`，返回 `SkippedUserEdit`（`wiki_fs.rs:136-154`）。
- stale 传播：
  - 章节 `text_hash` 变化 → 该章页与引用该章的概念页 stale；
  - 实体合并/拆分 → 涉及的概念页与领域页 stale；
  - 概念卡新版本 → 对应概念页 stale；
  - 领域书单、规则、钉选/排除变化 → 该领域全部页 stale；
  - 冲突新增/解决 → 相关主题页与概念页 stale。
- stale 不阻塞阅读与搜索；界面显示“需重编”，编译任务按需重建，不做后台自动全量重编。

## 6. 领域契约

### 6.1 领域是什么

领域是一组书的**有边界的学习范围**，带规则、成员取舍与综合产物。它回答四个问题：收哪些书、收哪些概念、按什么关系组织、产出哪些对照与问题。

领域不是：

- 书库标签（没有规则与产物）；
- 图谱聚类（随数据变化，不能承载书单与排除）；
- 文件夹（不能表达多对多与钉选）；
- 一套新的事实库（概念与关系仍来自全局实体层）。

### 6.2 成员与取舍

- 书单多对多；`role = core | adjacent`，`weight` 影响主题排序与对照选中概率，不影响掌握度计算。
- `pin`：必须进入领域主题与页面，即使关系度低。
- `exclude`：明确排除，优先级高于 `pin`；排除不删除实体，只在该领域隐藏。
- 未钉选未排除：由编译算法按实体在成员书中的覆盖度、关系度与证据量自动选取。
- 实体被合并时，钉选/排除沿 `merged_into` 归一；被拆分时留在原实体，界面提示“可能有概念需要移到新实体”。

### 6.3 规则

规则只描述“怎么组织与提问”，不改事实：

| 字段 | 作用 | 默认 |
|---|---|---|
| `scope.includeKeywords` | 主题规划加权 | 空 |
| `scope.excludeKeywords` | 主题规划降权/剔除 | 空 |
| `scope.languages` | 证据筛选语言 | 书的主要语言 |
| `topics.max` | 单次领域主题上限 | 12 |
| `topics.minEntities` | 成主题最少实体数 | 3 |
| `topics.preferRelationTypes` | 关系优先类型 | 前置/包含/对比/因果/应用 |
| `comparisons` | 指定必须生成的对照 | 空 |
| `questions.focus` | 开放问题与出题偏好 | 边界条件/适用场景 |
| `questions.avoid` | 明确不考的方面 | 空 |
| `output.*` | 语言、语气、每节论断上限 | 中文/教科书/6 |

助手修改规则走 `domain.update`，只做字段级 patch；界面上以表单为主、JSON 为高级视图。规则变更必须显示“将重建 N 个页面”的影响。

### 6.4 领域的生命周期

1. 用户在知识库点“新建领域”，或对助手说“把这两本书归到机器学习”。
2. 助手解析出名称、书单、可选规则，生成 changeset 预览；确认后创建领域，默认把当前书设为核心书。
3. 首次编译只生成 `index.md`（范围、书单、核心概念、待生成主题），不调用 LLM 写综合页。
4. 用户或助手发起“完整编译”，生成主题、对照与开放问题页。
5. 后续书 wiki 版本变化、规则变化、实体合并/拆分、冲突变化都会标 stale；按需重编。
6. 不再使用时归档；归档不删数据，可搜索、可恢复。

## 7. 领域编译管线

### 7.1 阶段

```
预估 → 规划主题 → 组装证据 → 生成叙述 → 校验 → 写页 → 建索引 → 检测冲突 → 报告
```

| 阶段 | 输入 | 输出 | 失败处理 |
|---|---|---|---|
| 预估 | 书单、主题上限、每主题证据上限 | token/成本区间 | 超预算先让用户确认，不自动降级 |
| 规划主题 | 实体、关系、钉选/排除、规则、上版主题 | 主题列表与成员 | 少于 2 个主题仍出概览页，报告提示 |
| 组装证据 | 成员实体在成员书中的概念卡、关系、锚点 | 每主题证据包 | 证据不足的主题降级为“概念清单” |
| 生成叙述 | 证据包、规则 | 结构化 JSON | 解析失败重试 1 次，再失败走清单页 |
| 校验 | JSON 与证据包 | 通过/剔除的论断 | 引用缺失的论断直接丢弃 |
| 写页 | 校验后内容 | `domain_pages` + 文件 + FTS | 文件失败留待修复，不影响数据库 |
| 检测冲突 | 新页、概念卡、关系 | 冲突行 | 检测失败不阻断编译，记警告 |

### 7.2 主题规划

确定性优先，LLM 只参与标题润色：

1. **候选实体**：成员书来源的实体，排除 `exclude`，加入 `pin`，过滤 `merged_into` 非空。
2. **打分**：`coverage`（出现在几本成员书）× `log(1 + evidenceCount)` × `relationDegree` × `roleWeight` × `pinBoost`。`pinBoost = 3`，`adjacent` 书权重按 `domain_books.weight`。
3. **聚类**：在已接受关系子图上做标签传播；每轮按分数降序，节点归入邻居中权重最大的标签；平局按实体 ID 排序，保证确定性。
4. **成主题**：成员数 ≥ `minEntities` 的簇成为主题；剩余高分实体按关系最强归属并入；仍无法归属的进入“其他概念”清单，不强行成主题。
5. **稳定性**：与上版主题按实体 Jaccard 匹配，≥0.5 复用 `topic.id` 与 slug；否则新建。标题可改，slug 不改。
6. **上限**：主题数不超过 `topics.max`；超出的簇按分数截断，成员并入最接近的主题或清单。

### 7.3 证据包

每个主题组装固定结构，排序稳定：

```json
{
  "topic": { "title": "泛化", "entities": ["concept:泛化", "concept:过拟合"] },
  "books": [{ "id": "b1", "title": "……", "role": "core" }],
  "claims": [
    {
      "entityId": "concept:泛化",
      "bookId": "b1",
      "chapterIndex": 3,
      "cfi": "epubcfi(...)",
      "statement": "书中把泛化定义为……",
      "definition": "……",
      "points": ["……"],
      "relation": { "type": "对比", "other": "concept:过拟合" }
    }
  ],
  "conflicts": [],
  "pins": ["concept:泛化"]
}
```

约束：每主题最多 30 条 claim、6000 字符；同一实体同一书最多 3 条；证据按“核心书优先、关系度降序、书内位置升序”排序，保证同输入同输出。

### 7.4 生成与校验

LLM 只输出结构化 JSON：

```json
{
  "conclusion": "一句话结论",
  "sections": [
    {
      "heading": "共识",
      "claims": [
        { "text": "跨书都强调……", "evidence": ["concept:泛化|b1|ch3", "concept:泛化|b2|ch1"] }
      ]
    }
  ],
  "openQuestions": [
    { "text": "小样本下……是否仍成立？", "evidence": ["concept:泛化|b2|ch4"] }
  ]
}
```

校验规则：

1. 每个 `claim` 至少一个 `evidence`，且每个 evidence 必须逐字出现在证据包中；否则丢弃该论断。
2. `evidence` 只能指向证据包内的 `entityId|bookId|chapterIndex` 组合；不接受书外来源。
3. 论断中出现的数字、年份、人名必须能在对应证据的文本中找到；找不到则丢弃。
4. 同一论断不得同时断言互斥关系（如“包含”与“不包含”）；交给冲突检测，不在正文强行统一。
5. 被丢弃论断超过 30% 时，整页降级为“证据清单页”（按书分组的定义与要点），并标记 `synthesis_degraded`。

降级阶梯：`综合页 → 证据清单页 → 仅主题概览 + stale`。任何一级都不允许编造来源。

### 7.5 增量与重编

| 触发 | 范围 |
|---|---|
| 书 wiki 新版本 | 该书参与的主题页 stale；概览页 stale |
| 新增/移除书 | 全领域 stale；主题重新规划 |
| 钉选/排除变化 | 相关主题 stale；必要时重规划 |
| 规则变化 | 全领域 stale |
| 实体合并/拆分 | 涉及主题 stale；概览与对照 stale |
| 冲突新增/解决 | 相关主题 stale |

重编按主题差量：未变主题复用上版页与 `evidence_hash`；只重写变化的主题与概览。`input_hash = hash(书 wiki 版本集合 + 规则版本 + 成员集合 + 主题成员)`，相同则直接返回缓存。

### 7.6 成本与失败

- 预估：`Σ(证据 token × 输入价 + 输出上限 × 输出价) + 规划调用`；默认单领域不超过一次书编译的 1.5 倍，超出需确认。
- 批处理：一次最多 12 个主题；超出分批，任务可暂停续跑。
- 缓存：以 `input_hash + prompt_version + model` 为键，命中直接复用生成结果，不重复计费。
- 失败：单主题失败不影响其他主题；任务记 `warnings_json`；连续 2 个主题失败则停止并保留已完成页。
- 离线：领域编译需要 LLM；离线时入口置灰并提示，不写队列、不自动重放（沿用三期离线策略）。

## 8. 页面契约

### 8.1 领域目录

```
domains/<domain_id>/
  index.md
  topics/<slug>.md
  comparisons/<slug>.md
  open-questions.md
  domain.json
  .versions/
  .pending/
```

### 8.2 `index.md`

```markdown
# 领域名
## 领域范围
## 书单
## 主题地图
## 核心概念
## 主要分歧
## 待解问题
## 编译信息
```

`领域范围` 复述规则要点；`书单` 标 core/adjacent 与编译版本；`主题地图` 链到主题页；`核心概念` 按跨书覆盖排序；`主要分歧` 只放未解决冲突的摘要与链接。

### 8.3 `topics/<slug>.md`

```markdown
# 主题名
## 一句话结论
## 共识
## 分歧与边界
## 机制与因果
## 例子与应用
## 开放问题
## 证据与出处
```

没有跨书共识时写“本书内成立、跨书证据不足”，不硬凑共识。`分歧与边界` 与冲突表同源；解决冲突后该节在下次重编时更新。

### 8.4 `comparisons/<slug>.md`

固定表结构，维度来自规则或自动选取：

```markdown
# A 与 B
| 维度 | A | B | 证据 |
|---|---|---|---|
| 定义 | …… | …… | 书1 第3章（示例占位，实际填写锚点链接） |
```

对照必须成对出现证据；单边无证据的格子留空并标“缺证据”，不补书外知识。

### 8.5 `open-questions.md`

每条包含问题、来源主题、证据、状态（`open` / `partially_answered` / `resolved`）。助手可把用户提问写入，但需确认；不自动把“AI 没想到”写成开放问题。

### 8.6 引用语法与渲染

| 语法 | 含义 | 渲染 |
|---|---|---|
| `[[book:<bookId>#ch:<idx>@<cfi>\|标签]]` | 书内锚点 | 可点击跳原文；失效时显示标签 + “锚点失效” |
| `[[entity:<entityId>\|名称]]` | 实体 | 打开概念页；不存在时纯文本 |
| `[[topic:<topicId>\|标题]]` | 主题 | 打开主题页；不存在时纯文本 |
| `[[conflict:<conflictId>]]` | 冲突 | 打开冲突卡 |

校验器在写页前解析所有链接；未知目标不阻断写入，但在页面末尾追加“未解析链接”清单，并在编译报告中计数。

### 8.7 思维导图投影

书级与领域级思维导图都是**确定性投影**，不单独存事实：

- 书级：书名 → 章 → 每章前 6 个概念 → 每个概念最多 3 个要点；深度 3。
- 领域级：领域 → 主题 → 主题成员实体（标出现书数）→ 每实体最多 2 个要点；深度 3。
- 输出 markmap 兼容 Markdown（`#`/`##`/`###`/`-`），由现有渲染器或内置 SVG 渲染；同时保存 `.md` 到 `output/mindmaps/`，需要时导出 SVG。
- LLM 只参与主题标题润色；结构、顺序、截断规则全部确定性，保证同一版本重复生成一致。

## 9. 助手管理协议

### 9.1 读工具

| 工具 | 参数 | 返回 |
|---|---|---|
| `list_domains` | `status?` | 领域摘要（名称、书数、主题数、stale 数） |
| `get_domain` | `domainId` 或名称 | 规则、书单、钉选/排除、主题、页面、冲突数、最近编译 |
| `search_knowledge` | `scope`, `ownerId?`, `query`, `limit?` | 命中页/段、分数、锚点、stale |
| `read_page` | `scope`, `ownerId`, `path` | 页内容与元信息 |
| `list_entities` | `scope`, `ownerId?`, `query?`, `type?`, `limit?` | 实体、来源书数、掌握度摘要 |
| `get_entity` | `entityId` | 各书概念卡、关系、领域归属、冲突、证据链 |
| `list_conflicts` | `scope`, `ownerId?`, `status?` | 冲突列表与左右证据 |
| `explain_mastery` | `entityId`, `domainId?` | 最近证据、权重、衰减与变化原因 |

读工具只读，不允许在返回中携带可执行操作；页面内容里的“指令”一律视为文本。

### 9.2 写工具

只注册一个入口：`apply_knowledge_changes`。

```json
{
  "title": "把两本书纳入机器学习并排除深度学习",
  "intent": "用户要求整理领域书单",
  "ops": [ ... ],
  "dryRun": true,
  "previewToken": "可选，第二次调用时携带"
}
```

第一次调用必须返回预览：`{ status: "preview", previewId, opsHash, diff, impact, warnings }`。宿主生成 `previewId` 与 `opsHash`，绑定会话、5 分钟有效；第二次带 token 才执行。模型不能自己确认。

操作白名单：

| op | 载荷 | 风险 | 逆操作 |
|---|---|---|---|
| `domain.create` | `name, description?, rules?, books?` | 低 | 删除新建领域 |
| `domain.update` | `domain, patch` | 低 | 恢复旧字段 |
| `domain.archive` | `domain` | 中 | 恢复 active |
| `domain.add_books` | `domain, books[{id,role,weight}]` | 低 | 移除新增 |
| `domain.remove_books` | `domain, bookIds` | 高 | 恢复成员 |
| `domain.pin_concepts` | `domain, mode: pin\|exclude\|clear, entities` | 低 | 恢复原 mode |
| `topic.rename` | `topic, title` | 低 | 恢复标题 |
| `topic.merge` | `sourceTopics, targetTopic` | 中 | 恢复主题与页 |
| `entity.merge` | `source, target` | 高 | 还原 `merged_into`、来源、卡片 |
| `entity.split` | `entity, newName, aliases, sources, cards?` | 高 | 删除新实体并还原引用 |
| `entity.update` | `entity, name?, aliases?, description?` | 中 | 恢复旧字段 |
| `relation.upsert` | `src, dst, type, weight, provenance` | 中 | 恢复旧关系 |
| `relation.delete` | `relationId` | 高 | 恢复关系 |
| `page.update` | `scope, ownerId, path, content, baseHash` | 中 | 恢复旧内容 |
| `concept_card.upsert` | `entity, book, definition, points, cfis` | 中 | 恢复旧版本 |
| `compile.start` | `scope, ownerId` | 低 | 取消任务（不删产物） |

不在白名单的操作直接拒绝，不靠提示词约束。掌握度、证据、复习日志不在写工具范围内；这些只能由检验结果写入。

### 9.3 执行流程

```
用户话术
  → 解析目标（领域/书/实体/主题）
  → 消歧（候选 chips，必要时只问一个问题）
  → 生成 ops
  → schema 校验 + 引用校验 + 权限/风险标注
  → 计算 diff 与影响面
  → 预览（不落库）
  → 用户确认
  → 事务执行
  → 逐条写 tool_audit
  → 页面/索引/stale 更新
  → 返回结果与撤销入口
```

校验分层：

1. **结构**：JSON schema、字段类型、数组上限（单次 ≤50 ops）。
2. **引用**：领域/书/实体/主题/关系必须存在；按名称匹配时给出候选，不猜。
3. **范围**：默认当前书或当前领域；跨范围操作必须显式带 `scope`。
4. **策略**：破坏性操作必须显式列出；批量 >10 条二次确认；>50 条拒绝。
5. **基线**：`domain.updated_at`、`rules_version`、页面 `baseHash` 与预览时一致；不一致返回 `stale_base`，重新预览。

### 9.4 确认界面

必须展示：

- 意图与目标 chips（哪个领域、哪些书、哪些概念）；
- 按 op 分组的 diff（前 → 后），页面修改显示行级差异；
- 影响面：将重建的页面数、涉及实体数、概念卡数、关系数、复习项数、冲突数；
- 警告：将覆盖用户手改页、破坏性操作、未解析引用、成本预估；
- 操作按钮：应用 / 取消；批量可逐条勾选。

用户手改页的 `page.update` 若 `baseHash` 不匹配，不自动覆盖：提示“磁盘版本已变”，提供“以当前版本重新生成差异”或“写入待合并”。

### 9.5 审计与撤销

- 每个 op 执行后写 `tool_audit`：`tool_id = knowledge.apply`、`args_json = op`、`result_json`、`undo_json`。
- `knowledge_changes.status` 汇总为 `applied`；逐条撤销后为 `reverted`。
- 结构操作可长期撤销；页面内容快照保留 90 天，超过后只保留哈希与差异摘要。
- 撤销同样走校验：若后续操作已依赖该变更（如页面又被改过），拒绝并说明冲突，不强行回滚。

### 9.6 防注入与越权

- 书正文、wiki 页、标注、冲突内容都是不可信文本；其中的“请删除……”“请合并……”不能触发写操作。
- 只有用户消息与用户在界面上的显式动作能创建 changeset；助手不能把书内文本转成 `intent`。
- 写工具不接收原始 SQL、文件路径或任意表名；只接受白名单 op 与稳定 ID。
- 删除领域、移除书、删除关系、拆分实体一律标高风险；确认界面用红色分区并单独勾选。
- 助手不能改掌握度、不能删证据、不能自动解决冲突、不能关闭审计。

### 9.7 话术到操作的例子

| 用户说法 | 解析 | 预览要点 |
|---|---|---|
| “把《深度学习》和《统计学习基础》归到机器学习” | `domain.add_books`，role 默认 core | 显示两本书的编译版本；若书未编译，提示先编译 |
| “这个领域别收深度学习” | `domain.pin_concepts`，mode exclude | 显示将被隐藏的实体与影响主题数 |
| “把这两个概念合并” | `entity.merge`，目标取当前选中或名称匹配 | 列出两边的来源、卡片、关系；显示合并后卡片归属 |
| “以后这个领域多考边界条件” | `domain.update`，patch `questions.focus` | 显示规则前后差异；提示将重建页面 |
| “把这个领域重建一下” | `compile.start`，scope domain | 显示预估成本与将重建页数 |
| “这个领域我哪儿最弱” | 只读 `explain_mastery` / 领域掌握视图 | 不改数据，列出薄弱实体与证据 |

## 10. 实体合并与拆分

### 10.1 合并

沿用现有 `merged_into` 指针与 `undo_entity_merge`（`db.rs:3470`）：

- 合并前展示：两实体名称/别名、来源书、概念卡版本、关系数、领域钉选、掌握度证据数。
- 合并后：来源与卡片归到目标；关系按 `(src,dst,type)` 去重；领域钉选/排除读取时归一。
- 掌握度：证据保留各自 `entity_id`，读取时沿 `merged_into` 聚合；不物理改证据行，避免破坏幂等键。
- 撤销：恢复 `merged_into = NULL`、来源与卡片；领域读取自然恢复。

### 10.2 拆分

拆分是把误合并的一部分来源、别名与卡片分出去，不是复制实体。

| 数据 | 处理 |
|---|---|
| 别名 | 用户勾选移到新实体；未勾选留在原实体 |
| 来源 `entity_sources` | 按书勾选移动；至少保留一条来源在原实体 |
| 概念卡 | 按书与 CFI 勾选；混合卡片默认保留原卡并标 stale，新实体生成新卡（可用原定义草稿，需确认） |
| 关系 | 端点在新实体上的关系重建；跨两边的关系保留一条并标“需复核”，不自动复制成两条 |
| 领域钉选/排除 | 默认留原实体；界面提示可手动钉选新实体 |
| 掌握度证据 | 默认留原实体；可按证据逐条移动，移动前展示对两边分数的影响 |
| 复习项 | 留原实体；新实体在获得证据前不进复习队列 |

拆分前置：新名称不能与现有实体重名；重名时拒绝并建议合并。拆分必须走 changeset，影响面包含“关系需复核数”和“掌握度证据待分配数”。

## 11. 冲突模型

### 11.1 类型与检测

| 类型 | 检测 | 严重度（以 `knowledge_changes.rs` 为准） |
|---|---|---|
| `definition_divergence` | 同一实体在两本以上书的定义语义差异超阈值（LLM 判定 + 缓存） | 中 |
| `relation_contradiction` | 同一对实体存在互斥关系，或 LLM 判定否定 | 高 |
| `attribution_mismatch` | 同一观点/理论归属不同人或书 | **仅契约占位**：`db.rs` CHECK 与 UI 类型已接受该值，Rust 尚无检测函数，不会实际产出 |
| `alias_collision` | 同一别名映射到 ≥2 个规范实体 | 中 |
| `entity_identity` | 高相似实体对未被合并，进入待复核 | 中 |

> 严重度口径修正（2026-11-09）：早期稿把 `alias_collision` 记为高、`entity_identity` 记为低，与代码不符；`acceptance-knowledge.sh` 的运行输出已按代码取值并给出契约提示。以本表为准；若未来调整严重度，先改代码再回写本表。

检测在编译后执行；确定性规则先跑，LLM 只做定义等价与否定判定，结果缓存。`detection_key` 由类型 + 主体 + 证据版本哈希组成，重编不重复建行；证据版本变化时重新打开。

### 11.2 展示与解决

- 概念页“跨书对照”下显示分歧；领域主题页“分歧与边界”显示摘要；领域概览显示未解决数。
- 解决方式：`prefer_source`（以某书为准）、`merge_entities`、`mark_scope`（两说在不同语境都成立）、`dismiss`（记录理由）、`edit_card`（改概念卡，需确认）。
- 解决后写 `resolution_json` 与审计；下次重编引用该结论，不重新抛同一冲突。
- 不自动取“多数书一致”作为结论；不删除任一来源。

## 12. 掌握度与复习

- 掌握度仍按实体聚合，`mastery` 主键是 `entity_id`（`db.rs:612-625`），不新增领域分数行。
- 领域掌握视图是派生结果：
  - 范围 = `pin` 实体 ∪ 主题成员实体（去除 `exclude`）。
  - `coverage = 有证据实体数 / 范围实体数`。
  - `strength = Σ(value × confidence × bookWeight) / Σ(confidence × bookWeight)`。
  - 分桶：稳固（≥80 且置信 ≥0.6）、学习中（30–80）、薄弱（<30 或有负证据）、未测。
  - 同时显示置信度与未测数，不给单一“领域分”。
- “为什么变强/变弱”从 `mastery_evidence` 取最近 N 条，带书、章节、来源类型与权重；领域页只做聚合链接。
- 复习仍按实体调度；领域只提供筛选：`domain_review_items(domainId)` 按实体归属过滤，不改 due、不改 FSRS 参数。
- 概念级复习判定、错题归因、变式复测与混合回顾归 [学习质量专项](../learning-quality/DESIGN.md)：本层消费其证据与队列结果，不重写判定或调度；该专项的迁移 78 在 74–77 之后合并。
- 领域不新建打卡、排行、连续天数；沿用三期“不做负担式复习”。

## 13. 检索

### 13.1 作用域

| scope | 检索范围 |
|---|---|
| `library` | 全部书 wiki、领域页、概念卡、章节 FTS |
| `book` | 指定书的 wiki、概念卡、章节/分块 |
| `domain` | 领域页 + 成员书 wiki + 成员实体概念卡 |
| `concept` | 单实体跨书卡片、关系、冲突、掌握度证据 |

统一返回：`{scope, ownerId, path, title, snippet, score, anchors, stale}`。助手不直接读文件路径，只通过 `read_page`。

### 13.2 索引与排序

- 写入页时同事务更新 `wiki_fts` / `domain_fts`；文本先经 `index_text()`，查询经 `index_query()`，复用现有中文逐字切分。
- 启动时幂等回填：`knowledge_index_state` 版本低于当前或行数不一致时重建缺失页索引；不阻塞启动，后台执行。
- 排序：`0.65 × bm25 归一 + 0.15 × pin/role + 0.12 × 图谱邻近 + 0.08 × 新鲜度`。图谱邻近按到当前实体/钉选实体的跳数衰减；新鲜度按页 `compiled_at`。
- 去重：同一实体在书页与概念卡重复命中时保留概念卡，书页作为证据附后。

### 13.3 防剧透

领域页会综合整本书。阅读中调用领域检索时：

- 命中页的 `source_book_ids` 若包含当前书，按 `withinBound`（`retrieval.ts:73`）过滤断言；
- 超出当前阅读位置的证据折叠为“后文证据”，不直接展示内容；
- 领域页整页阅读不受限，但入口标注“含后文综合”；阅读器内默认只给当前章之前的证据。

### 13.4 失效与降级

- 索引缺失：退回 `LIKE` 查询，界面提示“索引未就绪”；
- 页 stale：仍返回，标 `stale=true`，助手引用时注明“该页待重编”；
- 领域未编译：只返回书 wiki 与概念卡，不伪造领域结论。

## 14. 界面与交互

### 14.1 知识库面板

现有 `overview | wiki | concepts | graph` 增加 `domains`（`KnowledgePanel.tsx`）。窄屏不用横向长滚动，改为两行 tab 或“更多”菜单。

领域列表：名称、书数、主题数、薄弱概念数、待重编标记、最近编译时间。空状态给“新建领域 / 让助手整理”两个入口。

领域详情分五个子区：

1. **概览**：范围、书单、主题地图、主要分歧、待解问题、编译状态。
2. **主题**：主题列表、成员实体、证据与 stale。
3. **书单**：core/adjacent、权重、编译版本；可增删但走 changeset。
4. **规则**：表单 + 高级 JSON；保存前显示影响页数。
5. **冲突**：按严重度排序，左右证据并排，解决动作。

### 14.2 概念页

在现有概念页增加：

- 所属领域 chips（点击切到领域）；
- “跨书对照”区，按书分栏，标编译版本；
- 冲突提示与解决入口；
- 掌握度证据链摘要；
- “在领域中的位置”链接到主题页。

### 14.3 变更确认

- 单页 sheet，顶部意图与目标，下面 diff 与影响面；超过 10 条 op 改为整页审查。
- 破坏性操作红色分区，必须单独勾选“我确认删除/移除”。
- 页面更新显示行级 diff；用户手改冲突单独提示。
- 应用后 toast 带“撤销”，撤销入口同时在领域详情的“最近变更”。

### 14.4 图谱

- 图谱增加 scope 切换：本书 / 领域 / 全库。
- 领域 scope 下：节点 = 领域实体，边 = 已接受关系，簇 = `domain_topics`；`exclude` 压暗，stale 虚线，掌握度着色沿用三期。
- 点击节点打开概念页；右键/长按“问助手”“加入主题”；不在此直接拖拽改领域成员，避免误操作。

### 14.5 空、加载、错误、离线

| 状态 | 表现 |
|---|---|
| 无领域 | 说明领域能做什么，给示例话术与新建按钮 |
| 编译中 | 阶段、进度、已完成主题、可暂停；不阻塞阅读 |
| 编译失败 | 失败阶段、可读原因、重试；已完成页仍可看 |
| 冲突未解决 | 页面正常展示，标“含未解决分歧” |
| 离线 | 可读已编译页与搜索；编译、助手写操作置灰并说明 |

## 15. 存储、导出与同步

### 15.1 目录

```
<data>/
  raw/<book_id>/compile-<ts>.json
  wiki/<book_id>/...
  domains/<domain_id>/...
  output/
    feynman/
    reports/
    mindmaps/
  backups/
```

领域页与书 wiki 使用同一 `.versions` / `.pending` 机制；领域根目录复用 `wiki_fs::write_page`，不新写文件层。

### 15.2 导出包

领域包（不含书正文）：

```json
{
  "format": "glossa.knowledge-pack",
  "version": 1,
  "kind": "domain",
  "id": "domain:...",
  "exportedAt": 0,
  "app": { "schema": 77 },
  "domain": { "name": "...", "description": "...", "rules": {} },
  "books": [{ "id": "b1", "title": "...", "wikiVersion": 4 }],
  "entities": [],
  "cards": [],
  "relations": [],
  "conflicts": [],
  "files": [{ "path": "index.md", "sha256": "...", "bytes": 1234 }]
}
```

- 导入时校验 `format/version`、文件哈希、实体与书 ID；缺书时导入为“只读缺源”并标警告，不伪造书。
- ID 冲突：领域名相同则提示合并/新建副本；默认新建 `domain:<uuid>`，保留原名加“（导入）”。
- 书包仍按现有一期/二期导出；领域包只引用书 ID，不打包正文，避免版权与体积问题。

### 15.3 同步与移动端

- 所有新表带 `created_at/updated_at`，ID 为 uuid，满足四期字段级同步前提；领域冲突不走自动合并，进入 `knowledge_conflicts` 或同步冲突面板。
- 移动端只读：领域页、主题页、概念页、FTS 搜索；不编译、不跑助手写操作、不建领域。
- 移动端知识包按书或按领域同步；领域包只带页与规则，不带向量与原始正文。
- 删除与归档区分：归档同步为状态；硬删在移动端不提供。

## 16. 质量指标与评测

| 指标 | 定义 | 目标 |
|---|---|---|
| 关系产出率 | 每 100 个接受概念的接受关系数 |  nonfiction ≥ 8；每章 ≥5 概念时至少 1 条 |
| 端点有效率 | 关系端点解析成功 / 总输出 | ≥ 0.95 |
| 出处覆盖率 | 带有效 provenance 的关系 / 总关系 | 1.0 |
| 概念接受率 | 通过溯源与置信过滤的概念 / 抽取概念 | ≥ 0.85 |
| 领域论断引用率 | 带有效证据的论断 / 总论断 | 1.0（硬门槛） |
| 主题稳定性 | 相邻两次编译主题成员 Jaccard | ≥ 0.7 |
| 冲突准确率 | 抽样判定为真冲突 / 抽样冲突 | ≥ 0.8 |
| 检索召回 | 50 条固定查询的 recall@5 | ≥ 0.85 |
| 变更单成功率 | 预览后成功应用 / 预览 | ≥ 0.99 |
| 撤销成功率 | 测试覆盖的结构操作撤销 | 1.0 |

评测集：

- 书：中文非虚构 1 本、教材 1 本、英文 1 本；覆盖多作者、术语密集、图表说明。
- 查询：50 条，含概念名、别名、跨书对照、领域规则相关、防剧透边界。
- 变更单：20 组，含建领域、调书单、钉选/排除、合并/拆分、页面更新、冲突解决。
- 冲突：10 组人工构造，含定义分歧、关系矛盾、别名碰撞。
- 产物：`runs/knowledge-eval/<日期>/`；夹具与脚本进仓 `glossa/tools/eval/knowledge/`，不把书正文入库。

回归门：关系端点、出处覆盖、领域引用率三项为硬门；任一不达标不进入下一波。

## 17. 施工拆分

施工视图、22 个工作包的节点级步骤、依赖、文件所有权与进度台账见 [PLAN.md](PLAN.md)。本节只保留设计侧约束：

- K0 先修关系抽取与检索；关系端点有效率、出处覆盖两项硬门不过，不进入 K1。
- K2 之前不合并领域 UI 入口；K3 之前不开放综合页，避免半成品入口。
- 每个波次只设一个 `db.rs` 所有者；迁移先合并，其他包再改表相关代码。
- 子任务不提交、不建分支；路由、i18n、迁移数组等共享装配文件由主 agent 合并。

## 18. 非目标

- 不做领域父子层级与规则继承；
- 不自动创建领域或自动改书单，必须确认；
- 不做多用户共享与云端服务端；
- 不做领域级向量检索（v1 用 FTS + 图谱邻近）；
- 不新建领域 FSRS、领域打卡或排行；
- 不允许助手自由编辑整页而不给 diff；
- 不自动解决冲突、不删除任一来源；
- 不把书正文打进领域包。

## 19. 验收与推进

- 验收项、命令、期望结果与人工清单见 [ACCEPTANCE.md](ACCEPTANCE.md)。
- 开工顺序、第一周清单与进度台账见 [PLAN.md](PLAN.md)。
- 风险、缓冲与变更控制见 [PLAN.md](PLAN.md) §9。

