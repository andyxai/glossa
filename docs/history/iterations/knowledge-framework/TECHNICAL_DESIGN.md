# 章节知识骨架（ChapterRecord）技术方案

- **状态**：v0.9 设计稿 + **S0–S6 第一波已施工**（2026-11-16）。S0（契约、迁移 89/90、Rust 命令、TS 封装）、S1（L0 纯代码记录、章级预筛、单书回填）、S2（关键点 + span 关系 + 复核、思考档契约、幂等回填）、S3 第一波（章节页读记录）、S4（骨架召回 + 证据扩展两级检索）、S5 第一波（题目挂记录/关键点出题/证据门）与 S6 第一波（四线评测脚本 + 验收接线）代码已落地并全量测试通过；质量取证进度：A/C 检测器已实测绿，B（body 金标）与 C 题目链、D 连通阈值仍缺真实口径，见 §12.2。
- **代码基线**：`glossa@e1b5a22`（2026-11-16），`SCHEMA_VERSION = 90`（[db.rs:9](../../../../apps/desktop/src-tauri/src/db.rs)）。
- **上游文档**：[知识层专项](../knowledge-layer/README.md)、[学习质量专项](../learning-quality/README.md)、[TRD §8](../../../project/TECHNICAL_REQUIREMENTS.md)、[执行目标](../EXECUTION-TARGET.md)。
- **一句话**：把「每章抽出来的关键信息」从提示词里的临时上下文，变成一等公民 `chapter_record`；图谱、检索、出题、复习全部从它派生，LLM 只负责补它补不出的部分。

## 0. 结论先行

原始思路（每章先抽关键信息做骨架，图谱与学习围绕骨架构建，出题时再按需回取原文）**可行，而且与本项目现有实现方向一致**；现有代码已经有它的一半（书级 wiki、概念卡、`Related` 确定性成边、章节 chunk、FSRS 复习），缺的是中间那层**显式的、可查询的、可失效的章节记录**。

要让它真正成立，需要补四件事，缺一件就会退化回「每次查询重新推导」：

1. **显式骨架对象**：`ChapterRecord` 落库（本文 §4），不是只存在于编译提示词里。
2. **边必须有出身**：`authored / body / manual` 三类 origin（§4.5）。否则「图谱覆盖率」这种指标是循环论证——金标关系本身就来自 `Related`（§10.3 实测）。
3. **失效链要通到出题**：章节文本 → 记录 → wiki/概念卡 `stale`（已有）→ 题目 `needs_review`（缺，§9）。
4. **学习/出题单位下沉到关键点**：从「实体」下沉到 `key_point`（§7、§8），否则骨架对学习没有增益。

同时必须接受一个现状约束：**`Related` 不是所有书都有**。实测两本书 91 章中 86 章有 `Related`、84 章中 75 章有（§2.2），但它本质是作者/编者维护的书目导航小节，不是书籍结构的通用属性。方案里 `Related` 只是 L0 的一条可选输入，缺失时骨架由目录层级、术语表、首现定义、跨章共现名兜底（§5.1）。

## 1. 目标与非目标

### 1.1 目标

| # | 目标 | 可检验形态 |
|---|---|---|
| G-1 | 每章产出一份机器可读记录，含论点、结构、关键点、概念归属、带证据的关系 | `chapter_records` 有行，字段齐全，`evidence_cfi` 可在原文定位 |
| G-2 | 图谱/检索/出题/复习统一从记录派生，不各造一份 | 代码里读记录的位置可穷举；无第二个「章节知识」数据源 |
| G-3 | LLM 处理量与章节长度脱钩，随关键点数量增长 | 单章调用次数与段数解耦，见 §5.5 目标值 |
| G-4 | 支持只编译 10 章左右的部分书，且部分编译下产品可用 | `coverage.pending > 0` 时检索/图谱/出题行为有明确定义（§4.4、§6.4） |
| G-5 | 内容变化能定位到受影响的记录/页面/题目，不整书重跑 | 四类传播齐备（§9.2） |
| G-6 | 质量评测能区分「结构正确」与「语义正确」，且不自证 | 四线评测（§10），金标与派生逻辑分离 |

### 1.2 非目标

- 不做通用知识图谱平台：不引入 Neo4j/图数据库，关系仍在 SQLite（现有 `relations` 表）。
- 不替换渲染器、不改一期阅读行为、不重写 FSRS。
- 不做「纯向量 RAG」：FTS 是基线，向量可选（TRD §10 口径不变）。
- 不在本方案里决定「复习范围按书还是全局」（§13 D-1，需产品裁定）。
- 不承诺正文无损抽取：`Related` 之外的散文断言允许降级为提及（现有行为，继续保留）。

## 2. 现状核对（2026-11-16，基于代码与 run 产物）

### 2.1 已经有的资产

| 层 | 已有 | 锚点 | 对本文的意义 |
|---|---|---|---|
| 章节/文本 | `chapters`、`chapter_text` | `db.rs:390`、`db.rs:404` | 记录挂靠点 |
| 实体归并 | `entities`、`entity_sources`（仅 `first_cfi`） | `db.rs:431`、`db.rs:441` | 概念身份权威；**缺章级归属** |
| 关系 | `relations`（`UNIQUE(src,dst,type)`，`provenance_json` 存 CFI 列表） | `db.rs:447` | 可扩 origin，不必新表 |
| 概念卡 | `concept_cards`（`version`/`stale`） | `db.rs:458` | 已有失效位 |
| 页面 | `wiki_pages`（`version`/`anchors_hash`/`stale`）、`wiki_fts`/`domain_fts` | `db.rs:487`、`db.rs:967` | 投影层与检索底座 |
| 分块 | `chunks`、`chunk_vectors`；`CHUNK_TARGET_MIN/MAX = 300/500`，overlap 0.12 | `db.rs:523`、`packages/knowledge/src/chunk.ts` | 证据展开单位 |
| 确定性成边 | `relatedEdges()`：`Related` → 8 类关系，含反向逻辑与短名前缀匹配 | `packages/knowledge/src/pipeline.ts:790` | L0 骨架的核心（commit `e1b5a22`） |
| 页面契约 | `CHAPTER_SECTIONS` = 摘要/结构/关键概念/概念关系/原文出处 | `packages/knowledge/src/wiki.ts:158` | 与记录字段一一对应 |
| 概念预算 | `CONCEPT_LIMITS = quick 8 / standard 16 / deep 28` | `pipeline.ts:581` | 重要性优先的既有闸门 |
| 检索打分 | Rust `0.65×bm25 + 0.15×pin/role + 0.12×图谱邻近 + 0.08×新鲜度` | `knowledge_search.rs:524` | 主检索保留 |
| 检索融合 | TS `rrfFuse`（RRF） | `packages/knowledge/src/retrieval.ts:33` | 助手侧另一条路径，**不可混用** |
| 出题 | `QUIZ_PROMPT_VERSION = 3`；`QuizSource{bookId,chapterId,entityId?,sourceCfis,wikiPageId?,wikiVersion?}` | `packages/learning/src/quiz/contracts.ts:30,32` | 已有 wiki 溯源，缺记录溯源 |
| 出题材料 | `MAX_EXCERPTS = 6`、`MAX_EXCERPT_CHARS = 1200`，按章节 CFI 取卡，取不到宁可失败 | `apps/desktop/src/lib/quiz-material.ts` | 证据展开预算直接复用 |
| 复习 | `review_items`（entity 唯一 + FSRS json）、vendored `ts-fsrs`（MIT，`review/fsrs.ts:2-12`） | `db.rs:675` | 调度不自研 |
| 掌握度 | `mastery`（entity 主键）、`mastery_evidence`（含 `source_id`/`source_cfi`/`idempotency_key`） | `db.rs:637,653` | 证据已可挂外部 id |
| 复测/笔记/校准 | `retest_items`、`concept_card_notes`、`quiz_answers.confidence` | `db.rs:1149,1165,757` | LQ 侧已就位 |
| 部分编译 | `startCompile(chapterIds?)` | `packages/assistant/src/tools.ts:723`、`graphs/compile/*` | 部分书编译已支持 |

### 2.2 实测数据（本文所有数字来自这两个 run）

| 观测 | 数值 | 出处 |
|---|---|---|
| 真实模型编译 3 章（ch42/43/55） | 2531.4 s、44 次调用、170 概念、33 关系、174 页 | `runs/knowledge-layer/20261116-ch42-43-55-l0/report.json`（`elapsedMs: 2531436`） |
| 耗时结构 | 概念 2006 s（79%）、关系 405 s（16%）、复核 120 s（5%）；概念调用首 token 前占 54% | 同上，按 `calls[].stage` 与 `firstTextMs` 聚合 |
| 关系丢弃 | 87 条 = 证据不匹配 50 + 复核拒绝 36 + 自环 1；`relationsPer100Concepts = 19.41` | 同上 `pipeline.report` |
| 金标命中 | 概念 3/3、关系 3/3、类型 3/3；`precisionRaw 0.09`（金标非穷举，不作质量结论） | 同上 `concepts/relations` 段 |
| 确定性骨架（78 章书） | 78 概念、33 关系、246 提及；跳过 `layerOrExternal 305`/`duplicate 250`/`selfLoop 1`；降级 `prose 139`/`noRoleSyntax 10`/`routingTable 3` | `runs/knowledge-layer/20261116-graph-skeleton/gold-rebuild.json` `stats` |
| 骨架连通性 | 41/78 概念有边，**37/78 孤立（47%）**，48 个连通块，最大块 14 | 同上，按 `relations.src/dst` 复算 |
| `Related` 覆盖 | 书一 86/91 章，书二 75/84 章 | 两本书仓目录按 `^## Related` 统计 |
| 排除章 | 8 章标为 `topic`/`comparison`、5 章为术语/学习材料，不参与成图 | `stats.excludedChapters` / `stats.studyMaterialChapters` |

两条判断：

- **47% 孤立**说明只靠 `Related` 的骨架不足以支撑「知识体系」——它只是必要的地基。连通性先由确定性规则补（同名、小节标题共现、术语表），剩余语义边才交给 LLM，补法要变（§5.1、§5.2）。
- **87/120 关系被丢**（模型提出 120 条、落库 33 条；证据不匹配 50 条占大头）说明现有关系阶段的失败集中在证据定位，而不是模型不会连边；这正好印证「以关键点为锚、只回取该关键点附近的原文」比「按段扫全文」更省也更准。

### 2.3 缺口清单

| # | 缺口 | 后果 | 归属 |
|---|---|---|---|
| GAP-1 | 没有章节级机器记录（论点/关键点/概念归属） | 图谱与出题各自从原文重推，无法增量 | §4 |
| GAP-2 | `entity_sources` 只有 `first_cfi` | 不知道「本章讨论了哪些概念、各是什么角色」 | §4.6 |
| GAP-3 | 关系无来源分层 | 无法区分作者声明与模型推断，评测自证 | §4.5 |
| GAP-4 | 无覆盖状态 | 10 章部分编译时 UI/检索无法一致表达「这里还没编」 | §4.4 |
| GAP-5 | 出题只挂 `wiki_page`/`wiki_version` | 记录重建后无法判断题目是否过期 | §7.4、§9 |
| GAP-6 | 章节变更到题目的传播缺失 | 改一章文本，旧题继续出，证据已失效 | §9.2 |
| GAP-7 | 检索只有「块」一级，没有「章-关键点」一级 | 长章召回散，跨章关系无法先粗筛 | §6 |
| GAP-8 | 学习单位是实体，非关键点 | 骨架对复习/错题复测无直接作用 | §8 |

> 文档状态冲突（2026-11-16 已回写，保留记录）：核对时 [docs/README.md](../../WORKSPACE-INDEX.md) 与 [iterations/README.md](../README.md) 仍写「基线 `6eaf565`、`SCHEMA_VERSION = 84`、同步预留 85」，实测 `db.rs:9` 为 88、85 已被「导入来源」占用（`db.rs:1321`）、86 为学习记录托管（`db.rs:1337`）。三处索引现已改为 88 口径并登记 85–88；四期同步不能再取 85，本文新增迁移从 **89** 起。

## 3. 总体架构

### 3.1 三层，单向派生

```
源层        chapters / chapter_text / chunks(CFI)
             │  ①确定性解析（无 LLM）
             ▼
骨架层      chapter_records ─┬─ chapter_record_entities
（唯一事实源）  thesis/key_points/relations │
             │  ②重要性优先 LLM（只补缺口）
             ▼
投影层      wiki 页（md）· 图谱视图 · 检索索引 · 出题 → 学习闭环
```

- **骨架层是唯一事实源**：wiki 页是渲染产物，图谱是查询视图，题库是派生资产。任何「知识」上的修改（合并实体、改关系、改关键点）都落回骨架，再重投影。
- **投影可丢弃**：删掉 `wiki_pages` 与 `wiki_fts` 能由记录重建；删掉记录不能由页面反推。
- **LLM 只在两处**：补 body 关系、写论点/关键点的自然语言表述。概念识别与路径（目录、术语、首现、`Related`）走代码。

### 3.2 与现有模块的归属

| 现有 | 归属调整 | 说明 |
|---|---|---|
| `wiki.ts` 的章节页五节 | 保留契约，改为「记录的渲染」 | 摘要←`thesis`，结构←`structure`，关键概念←`concepts`，概念关系←`relations`，出处←`evidence` |
| `pipeline.ts` `relatedEdges` | 升为 L0 的一个输入源 | 不删，不改判定；增加 `origin: 'authored'` |
| `retrieval.ts` `rrfFuse` | 保持不变 | 助手多路召回继续用它 |
| Rust `knowledge_search.rs` | 主检索加一级骨架召回，打分公式不变 | 见 §6.2 |
| `quiz/contracts.ts` `QuizSource` | 增 `recordId/recordVersion/keyPointId` | 旧字段保留，向后兼容 |
| `mastery`/`review_items` | 表结构不动 | 证据补 `key_point_id`（§8.2） |

## 4. 数据结构：ChapterRecord v1

### 4.1 设计约束

1. **概念只存 `entity_id`**，名称仅作展示冗余；禁止在记录里复制概念名当身份（历史缺陷 #46/#47 的教训）。
2. **每条关系必须带 `evidence_cfi`**，且该 CFI 必须落在本章 CFI 集合内；落不了地就降级为提及，不硬造。
3. **记录可重建、可比较**：同输入 + 同 `extract_version`/`prompt_version` 必须得到同 `content_hash`，否则视为非确定性缺陷。
4. **不假设书有 `Related`**：所有字段可缺省，缺省要有 `coverage` 说明为什么缺。
5. **不剥原书命名**：记录里概念显示名保留原样（含章号前缀），去重靠 `entity_id`。

### 4.2 字段表

| 字段 | 类型 | 必填 | 含义与约束 |
|---|---|---|---|
| `record_version` | int | 是 | 记录结构版本，v1 = 1 |
| `book_id` / `chapter_id` | text | 是 | 挂靠键 |
| `source_hash` | text | 是 | 章节正文（去空白归一后）的哈希；失效判定第一依据 |
| `extract_version` | text | 是 | 抽取管线版本（L0 规则表版本 + 分段策略版本） |
| `prompt_version` | text | 是 | LLM 提示词版本；与 `QUIZ_PROMPT_VERSION` 同理，独立编号 |
| `model` | text? | 否 | 纯代码阶段为空 |
| `status` | enum | 是 | `uncompiled / partial / complete / skipped / stale` |
| `coverage` | object | 是 | `{compiledChapters, pendingChapters, skippedChapters, ratio, missing: [], reason?}` 书级汇总写进书，章内记录只写自身 `missing`/`reason` |
| `thesis` | {text, cfi} | complete 必填 | 全章论点，一句话（≤80 字），不可空泛（不得以「本章介绍…」开头） |
| `structure` | [{level, title, cfi}] | 是 | 标题树，L0 产出；用于检索定位与 quiz 变式 |
| `key_points` | [{id, text, cfi, weight, kind}] | complete 必填 3–8 条 | id 稳定：`kp:{chapterId}:{序号}`；序号按正文出现顺序；`kind ∈ 论点/机制/对比/步骤/反例` |
| `concepts` | [{entity_id, name, role, weight, first_cfi}] | complete 必填 | `role ∈ core/support/mention`；`core` 上限沿用 `CONCEPT_LIMITS` |
| `relations` | [{src, dst, type, evidence_cfi, origin, confidence, key_point_id?}] | 可空 | `src/dst` 为 `entity_id`；`type` 为导出字段，落库时拆列；`evidence_cfi` 由抽取协议返回的 `span_id` 映射得到（§5.2），不让模型直接抄原文 |
| `layers` | object? | 否 | `{glossary:[{term,cfi}], related:[{target,type,cfi}]}`；`related` 仅在有 `Related` 的书出现 |
| `content_hash` | text | 是 | 上述内容归一化后的哈希；幂等键 |
| `compiled_at` / `updated_at` | int | 是 | 时间戳 |

### 4.3 JSON 示例（真实结构，示例值取自 ch42 观测）

```json
{
  "record_version": 1,
  "book_id": "agent-book",
  "chapter_id": "ch-42",
  "source_hash": "sha256:…",
  "extract_version": "l0.1",
  "prompt_version": "cr1",
  "model": "qwen3.8:27b-dflash2-nvfp4",
  "status": "complete",
  "coverage": { "ratio": 1.0, "missing": [] },
  "thesis": { "text": "Skill 库的压缩与编译治理把技能从运行期解释转到编译期裁剪", "cfi": "epubcfi(/6/84!/4/2)" },
  "structure": [
    { "level": 2, "title": "为什么要在编译期压缩", "cfi": "epubcfi(/6/84!/4/8)" },
    { "level": 2, "title": "SkillReducer 与 SkillZip 的分工", "cfi": "epubcfi(/6/84!/4/20)" }
  ],
  "key_points": [
    { "id": "kp:ch-42:1", "text": "运行期 Skill 选择让上下文与延迟同时失控，压缩必须前移", "cfi": "epubcfi(/6/84!/4/10/2)", "weight": 0.9, "kind": "动机" },
    { "id": "kp:ch-42:2", "text": "SkillReducer 做死代码消除与程序切片，SkillZip 做多目标压缩", "cfi": "epubcfi(/6/84!/4/26/2)", "weight": 0.8, "kind": "机制" }
  ],
  "concepts": [
    { "entity_id": "ent-skill-reducer", "name": "SkillReducer", "role": "core", "weight": 0.9, "first_cfi": "epubcfi(/6/84!/4/26/2)" },
    { "entity_id": "ent-skill-zipper", "name": "SkillZip", "role": "core", "weight": 0.8, "first_cfi": "epubcfi(/6/84!/4/30/2)" }
  ],
  "relations": [
    { "src": "ent-skill-reducer", "dst": "ent-skill-zipper", "type": "对比", "evidence_cfi": "epubcfi(/6/84!/4/30/2)", "origin": "body", "confidence": 0.86, "key_point_id": "kp:ch-42:2" }
  ],
  "layers": {
    "related": [{ "target": "L2-编排框架与协议", "type": "协作", "cfi": "epubcfi(/6/84!/4/90/2)" }]
  },
  "content_hash": "sha256:…",
  "compiled_at": 1763300000,
  "updated_at": 1763300000
}
```

### 4.4 覆盖状态语义

| 状态 | 判定 | 产品行为 |
|---|---|---|
| `uncompiled` | 无记录行 | 检索不返回该章骨架命中，但原文 FTS 仍可命中（降级但可用）；图谱不显示该章概念 |
| `partial` | 有记录，但 `thesis`/`key_points` 缺失，或核心概念未归一，或关系阶段失败 | 页面显示「部分编译」标记；出题只用已有 `key_points`；封面/目录标 `pending` |
| `complete` | `thesis` + `key_points(3–8)` + 全部 `concepts` 有 `entity_id` + 关系全部有合法 `evidence_cfi` | 全功能 |
| `skipped` | 章级预筛判定为非实质性章（`topic`/`comparison`/术语或学习材料，§5.1），只做 L0 | 检索回落块级 FTS；图谱不显示该章概念；不出题；UI 标「导览/材料章」而不标「编译失败」 |
| `stale` | `source_hash` ≠ 当前章节，或 `extract_version`/`prompt_version` 落后 | 读旧数据但标「需重编」；出题默认阻止（§9.3） |

**书级覆盖率** = `complete 章数 / (总章数 − skipped 章数)`，`skippedChapters` 单独展示；分母排除预筛章，避免「导览章没编」被当成进度缺失。覆盖率只用于展示与评测，不作为功能开关；功能按章判定。

### 4.5 关系出身（origin）

| origin | 来源 | 能否作为质量金标 | 用途 |
|---|---|---|---|
| `authored` | 书籍自带的 `Related`/目录导语，由 `relatedEdges` 确定性映射 | 可以（它就是作者声明） | 图谱主干、跨章导航 |
| `body` | LLM 从正文推断并经证据复核 | 不可（需人工抽样评） | 补齐章内与跨章语义 |
| `manual` | 用户在变更单/合并拆分中的修改 | 可以 | 覆盖前两者，最高优先级 |

规则：同 `(src,dst,type)` 并存时保留一条，`provenance_json` 合并（现有 `merge_provenance` 已支持）；`manual` 覆盖 `body` 覆盖 `authored` 的权重来源标注，但**不删并存证据**。

### 4.6 落库形态（迁移 89、90）

```sql
-- 89：记录主体与章级概念归属
CREATE TABLE chapter_records (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  record_version INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('uncompiled','partial','complete','skipped','stale')),
  source_hash TEXT NOT NULL,
  extract_version TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  model TEXT,
  thesis TEXT, thesis_cfi TEXT,
  structure_json TEXT NOT NULL DEFAULT '[]',
  key_points_json TEXT NOT NULL DEFAULT '[]',
  layers_json TEXT NOT NULL DEFAULT '{}',
  coverage_json TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  compiled_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (chapter_id, record_version)
);

CREATE TABLE chapter_record_entities (
  record_id TEXT NOT NULL REFERENCES chapter_records(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('core','support','mention')),
  weight REAL NOT NULL DEFAULT 1,
  first_cfi TEXT,
  PRIMARY KEY (record_id, entity_id)
);

ALTER TABLE relations ADD COLUMN origin TEXT NOT NULL DEFAULT 'body';
ALTER TABLE relations ADD COLUMN record_id TEXT;
ALTER TABLE relations ADD COLUMN key_point_id TEXT;

ALTER TABLE quiz_questions ADD COLUMN record_id TEXT;
ALTER TABLE quiz_questions ADD COLUMN record_version INTEGER;
ALTER TABLE quiz_questions ADD COLUMN key_point_id TEXT;

ALTER TABLE mastery_evidence ADD COLUMN key_point_id TEXT;
```

```sql
-- 90：骨架检索索引与回填
CREATE VIRTUAL TABLE chapter_record_fts USING fts5(
  chapter_id UNINDEXED, thesis, key_points, concepts, tokenize='unicode61'
);
```

- 回填只对已有 `chapters` 跑 L0，纯代码，不调模型；同一 `source_hash + extract_version` 幂等。
- 关系拆列而不是新建表：现有 `relations` 已有 `provenance_json`（CFI 列表）与唯一约束，扩三列即可，避免双写。
- 存量关系先落默认值 `body`；迁移内按可判定来源修正：`provenance_json` 的 CFI 能与 `layers.related` 对上的改 `authored`，来自变更单日志的改 `manual`，判不出的保持 `body` 并在评测中单列（避免把未知当作者声明）。
- 旧题 `record_id` 为 `NULL`：语义是「无记录溯源」，不等于过期，不清退（§9.3）。

### 4.7 与开放知识格式的对齐

Google OKF（Open Knowledge Format）v0.2 的字段词汇（`title/description/type/tags/sources/updated`）适合做**导出投影**，不适合做内部存储：我们需要 CFI、权重、覆盖状态这些 OKF 没有的字段。

策略：记录是源，`export(kind: 'okf')` 时映射 `thesis→description`、`key_points[].text→sections`、`concepts→tags`、`relations→links`、`evidence_cfi→sources`。**不引入 OKF 依赖，不复制其仓库代码**（其许可未核实，见 §11）。

## 5. 构建管线

### 5.1 L0：纯代码骨架（零模型）

| 步骤 | 输入 | 输出 | 现状 |
|---|---|---|---|
| 标题树 | 章节 HTML/锚点 | `structure` | 已有（锚点解析） |
| `Related` 成边 | `## Related` 条目 | `relations(origin=authored)` | **已有** `relatedEdges`（`pipeline.ts:790`），含反向/短名/否定/自环守卫 |
| 术语表 | 术语小节 | `layers.glossary` + `concepts(role=mention)` | 术语章已识别（5 章），未入记录 |
| 首现定义 | 「X 是/指/即…」句式 | `concepts(role=support)` + 句中 CFI | 未实现，规则可复用现有关系线索表 |
| 跨章共现名 | 各章大标题/小节标题中的专名交集 | 跨章候选边（`origin=authored` 的弱化版，权重低） | 未实现 |
| 章标题实体 | 章节标题 → 实体 | `concepts(role=core, weight=1)` | 已有缺陷修复（#41/#46/#47），沿用 |
| 章级预筛 | 章标题特征 + 有无 H2 小节 + 术语/材料特征 | `status=skipped`（只做 L0） | 骨架 run 已识别 8 章 `topic`/`comparison` + 5 章术语/材料，共 13/78（17%） |

**没有 `Related` 时**：后三条是主路径。L0 产出的记录 `status=partial`（缺 `thesis/key_points`），但 `structure`/`concepts(mention)` 已可用于检索与图谱连通。

**章级预筛（省 17% 模型调用）**：预筛只决定「是否进入 L1」，不影响阅读与原文检索。判定必须可解释并写进 `coverage.reason`，且允许用户在页面/设置里「强制编译」该章。判定特征沿用骨架 run 已用过的三类（`topic`/`comparison`/`studyMaterial`），不新造启发式。

**去重不靠跳过**：骨架 run 跳过 250 条 `duplicate`。进入记录后，同名重复应先走 `entities.aliases` 归并；只有「同名但确为不同实体」才跳过，并留明细，避免把跨章同一概念拆成两个节点（第 46/47 缺陷同类）。

**连通性先代码后模型**：同名/小节标题共现边是纯代码产出，先把它跑满再评估 LLM 补边的边际收益；结构连通目标见 §10.1 D。

### 5.2 L1：重要性优先 LLM（每章 3–4 次调用）

与现状的差别不是「模型更强」，而是**输入变小、目标变窄、证据改引用方式**。

```
现状（ch42 实测）：9 段 concepts + 9 段 relations + 9 段 verify = 27 次调用，约 29 分钟
三章合计：概念 2006 s（79%）、关系 405 s（16%）、复核 120 s（5%）
```

新的两步（外加一次可选复核）：

1. **关键点抽取（1 次/章）**
   输入：标题树 + 每节首段（共约 3–4k 字）+ L0 概念清单（名字 + 角色）
   输出：`thesis` + 3–8 条 `key_points`（每条带锚点 CFI 或小节定位）
   约束：覆盖标题树的每个 H2 至少一条，避免模型跳过小节。
   注（2026-11-16 发现的口径冲突）：实质小节 >8 的章（如 ch42 有 14 个窗口），「3–8 条」与「每节至少一条」不可同时满足。当前实现：窗口全部给模型，8 条只是提示词上限；解析侧只校验下限（`RECORD_KEY_POINT_MIN=3`，record.ts:580），不硬截断上限；未覆盖的节记入 `coverage.missingSections`，不判失败。覆盖率分母为实质小节数，故这类章覆盖率天然低于 100%。若后续要求大章全覆盖，应放开条数上限（或按节数自适应），而不是改覆盖率口径。
2. **关键点定向补关系（1–2 次/章）**
   输入：只取**关键点所在段**的原文，按句编号为 `s1…sn`（每段 ≤120 字，合计受预算约束）+ 已确认概念清单
   输出：`relations`，证据字段改为 **`span_id`**（如 `s3`），由管线映射回 CFI 并回读原文二次校验
   现有 `buildRelationPrompt` 的「剥离 Related、不给兄弟段」规则保留；本步进一步把窗口从「整段」缩到「关键点窗口」。
3. **复核（0–1 次/段，可抽样）**
   输入不再是 1k 字摘要，而是「关键点 + 两端 span 原文」（≤1.5k），见 §5.4。

**证据引用改协议**：现状让模型逐字抄摘录，再由管线按字符串回查 CFI，3 章 50 条 `relation_evidence_mismatch` 全部出在这一步。改为「只回 span 编号」后，模型没有抄错的机会；逐字校验保留为第二道防线（span 内容对不上仍丢弃）。

**思考预算作为契约参数**：概念阶段首 token 前占 54%（含预填充，主要是思考链）。把每阶段的 `reasoning_budget ∈ off/short/default` 与 `prompt_version` 一起记入记录；provider 支持时走参数（如本地 Ollama 的 `reasoning_effort`、云端 thinking budget），不支持时退化为提示词约束 + 输出长度上限。默认值须 A/B 后定，不先假设「关思考不掉质量」。

**关系阶段的进入门槛**：`role=core` 概念 <5 的章不进入关系阶段（与 M-3「概念≥5 才要求 ≥1 条边」对齐），记录 `coverage.missing = ['relations_optional']`，不算失败。

这样处理的压缩逻辑是：**章节长度只影响「选了哪几段」，不影响调用次数**；大章与小章调用数同阶，成本随关键点数线性。

**施工回写（2026-11-16）**：纯逻辑在 `packages/knowledge/src/l1.ts`（章窗口/span 切分/`span→CFI`/两套 prompt/解析/关系门槛，15 个单测），编排在 `l1-run.ts`（8 个单测），编译入口 `syncChapterL1Records`（`apps/desktop/src/composition/phase2.ts`）按记录幂等回填——只对「无 L1 / `source_hash` 变化 / `prompt_version` 不符 / 上次 partial」的章调用模型。`prompt_version` 记为 `kp1/sr1/vr1+kp:<档>,rel:<档>,ver:<档>`，思考档变化即失效重算。干跑（`runs/knowledge-layer/20261116-l1/dry/summary.json`，91 章、dry 端口）：87 `complete` / 4 `skipped` / 0 `partial`，关键点 261 条（均 3 条/章），关系 4 条——关系少的主因是 L0 概念供给约 1.9 条/章，`core<5` 门槛按设计生效，待 S3 换成编译期概念清单后复测。复核阶段已接线：低置信边全查、高置信边（≥0.9）按关系键散列抽 30%，被拒边丢弃并留 `reason`，复核失败 fail-open（关系保留、状态不降）；dry 端口 4 条边各触发 1 次复核、0 拒绝。

### 5.3 L2：身份归一

- 概念必须落到 `entities`；跨章同名靠现有归并（别名 + 合并历史 `merged_into`）。
- `role` 是**章节-实体**属性，写 `chapter_record_entities`；不写进 `entities`（避免第 46/47 修的职责混用复发）。
- 归并/拆分后，记录只改指针，不改 `key_points.text`（文本属原文，不随实体变）。
- 施工（2026-11-16）：`packages/knowledge/src/record-concepts.ts` 按记录聚合实体归属（同章去重、角色取最强、权重取最大），`core` 标 `model` 档沿用模型页，`support/mention` 标 `template` 档由记录渲染；编译入口 `projectConceptPagesFromRecords` **只补没有页的实体**，避免把已有模型页降级。模板不写书外定义（定义节留空），关系端点解析不到时回退 localId 展示。

### 5.4 L3：关系与降级

沿用现有复核（verifier）与丢弃明细留档，新增两个落库字段 `origin`、`key_point_id`。丢弃规则不变（证据不匹配、复核拒绝、自环），但**复核输入与降级路径明确**：

- 复核输入改为「关键点 + 两端 span 原文」（≤1.5k/条），不再只给 1k 字摘要——摘要里看不到断言上下文，是 36 条拒绝的可能误杀来源。
- 复核可抽样：`confidence ≥ 0.9` 的边按比例抽检（初值 30%），抽样率随人工金标准确率调整；被拒边必须落 `reason`，供后续复核。

| 情形 | 处理 |
|---|---|
| span 映射失败或回读对不上 | 丢弃（原 `relation_evidence_mismatch`，实测 50 条；改协议后该类的目标值见 §10.1 D） |
| 复核拒绝 | 丢弃（原 `relation_rejected_by_verifier`，实测 36 条），留 `reason` 与原句 |
| 类型不在 8 类词表 | 降级为提及（现有 `unknownRelationTypes`，实测「替代」1 次） |
| 端点概念未归一 | 记录保留名称，`status=partial`，不静默丢 |
| 关系阶段整体失败 | 记录 `partial`，`coverage.missing` 写明阶段；页面标「关系待补」 |

### 5.5 成本目标

| 指标 | 现状（3 章实测） | 目标 | 说明 |
|---|---|---|---|
| 调用次数 | 14.7 次/章（ch42 单章 27 次） | 3–4 次/章 | L0 + 关键点 1 + 关系 1–2 + 可选复核 |
| 阶段耗时 | 概念 2006 s（79%）、关系 405 s（16%）、复核 120 s（5%） | 概念占比下降 | 概念阶段是最大杠杆，不是关系 |
| 首 token 前 | 概念 54%、关系 35%、复核 25% | 由 `reasoning_budget` A/B 定 | 思考链是主要耗时来源 |
| 预筛节省 | — | 13/78 章（17%）不进 L1 | §5.1 |
| 3 章耗时 | 2531 s（本地 27B） | 不作承诺 | 须 S2 实测，承接任务 #51 |
| 78 章全量 | 未跑过 | 约 230–310 次调用（不含预筛） | 估算，不是验收值 |

**杠杆排序**：概念阶段调用数/思考预算 > 章级预筛 > 关系证据协议 > 复核抽样。换更大模型不在排序里——现有失败集中在证据定位与阶段次数，不在模型能力。

**迭代与并发**：质量迭代与回归走 harness 的 replay（`report.json` 已有 `replay` 字段），不要每次真跑；并发在本机单卡上收益有限，只作为云端路径的备选，不作为默认设计前提。

> 成本数字只用于排序决策；任何"提速 N 倍"的表述须等 S2 实测。

**思考档 A/B（2026-11-16，本地 `qwen3.8:27b-dflash2-nvfp4`，temp 0，ch19/42/43）**：

| 档位 | 完成/章 | 总耗时 | 关键点数 | 小节覆盖 | JSON 合规 | 备注 |
|---|---|---|---|---|---|---|
| `keyPoints=default`（思考开） | 2/3 | 455 s | 14 | 13/33 | 2/2 | ch42 在 300 s 处 `fetch failed`（无输出，整章降 partial） |
| `keyPoints=off`（思考关） | 3/3 | 66 s | 21 | 17/33 | 3/3 | 快 6.9×；ch43 有 1 条关键点超 80 字被丢弃 |

结论（限该模型与 3 章样本）：关思考**更快、更稳、覆盖更多**；质量抽查未见关键点语义退化。云端模型未测，故默认值仍保持 `default`，切换只需改 `DEFAULT_STAGE_BUDGETS`（`prompt_version` 自动失效重算）。样本 3 章不足以定案全书，扩到 10 章后再改默认。

### 5.6 投影成本（页面/检索索引）

3 章产出 174 页，但抽取调用清单里没有页面生成阶段——**页面成本目前不可见**，这是设计漏洞而非小问题。投影层规则：

- 核心概念（`role=core`）允许一次 LLM 写页；`support/mention` 只由记录模板渲染（定义 + 要点 + 出处 + 关系），不单独调模型；
- 页面按需生成（用户打开/首次检索命中时）或按章批量，不做「编译即全量写页」；
- 页面重建以记录为输入，禁止页面再调模型"自由发挥"。

对应验收：S3 必须出「页面数 × 调用数 × 耗时」报告，再决定全书策略；在此之前不承诺全书编译时长。

**实测（2026-11-16，`runs/knowledge-layer/20261116-ch42-43-55-qwen/report.json`，本地 `qwen3.8:27b-dflash2-nvfp4`，ch42/43/55）**：

| 章 | 概念调用 | 关系调用 | 复核调用 | 合计 | 耗时 |
|---|---|---|---|---|---|
| ch42 | 12 | 8 | 7 | 27 | 2100 s |
| ch43 | 3 | 3 | 3 | 9 | 521 s |
| ch55 | 4 | 2 | 2 | 8 | 474 s |
| 合计 | 19 | 13 | 12 | 44 | 3094 s（51.6 min） |

- 页面：155 个（1 首页 + 3 章页 + 151 概念页）；派生 3.52 页/调用、每页 19.96 s；token 入 97,417 / 出 101,328。
- 概念阶段占 85.7% 用时（2652/3094 s），与 §5.5「概念 79%、首 token 54%」同向。
- 口径提示：该 run 早于「`support/mention` 由记录模板渲染」接线，151 个概念页全部经模型生成；按现行规则只有 `core` 调模型，同类 3 章的实际调用数会低于 44，页面数不变。

## 6. 检索

### 6.1 两级召回

```
查询
 ├─ 一级：骨架召回（chapter_records + FTS(chapter_record_fts) + 书/领域作用域过滤）
 │     → 命中 (chapter, key_point) 列表
 └─ 二级：证据展开（按 key_point.cfi 取 chunks / chapter_text 窗口，≤6 段、≤1200 字/段）
       → 给回答的原文引用（CFI 可校验）
```

- 一级只解决「去哪一章、哪一段」，不生成答案；二级才提供原文。
- 若一级无命中（未编译/预筛章/短查询）：回落到现有块级 FTS，行为与今天一致，并把 `degraded: 'no_record'` 或 `'skipped'` 写进检索状态（现有 `retrievalStatus` 模式）。
- 图谱扩展**只用于关系题**（如「A 与 B 什么关系」），一跳、上限沿用图谱限流；不参与普通召回。

### 6.2 打分

一级沿用 Rust 现有公式不变（`knowledge_search.rs:524`）：

`score = 0.65×bm25_norm + 0.15×pin/role + 0.12×图谱邻近 + 0.08×新鲜度`

新增的只是「骨架命中」把候选从块收敛到章，不引入第三套权重。TS 侧 `rrfFuse`（`retrieval.ts:33`）继续服务助手多路召回，两条路径**各自有测试，禁止互相替换**。

### 6.3 防剧透

记录带章节位置，助手/出题按当前阅读进度过滤 `cfi > progress` 的命中（现有防剧透能力的输入从页面级细化到关键点级）。未读章骨架可以用于"这本书讲了什么"的全局问答，但不回取原文段落。

### 6.4 部分编译下的行为

| 场景 | 行为 |
|---|---|
| 命中已编章 | 正常两级召回 |
| 命中未编章 | 回落块级 FTS，结果标 `coverage: 'uncompiled'` |
| 命中预筛章 | 回落块级 FTS，结果标 `coverage: 'skipped'` |
| 跨章关系一端未编 | 只返回已编端，不推测另一端 |
| 领域检索 | 只统计已编章，分母用 `compiledChapters` 并在 UI 说明 |

## 7. 出题

### 7.1 单位从「实体」改为「关键点」

| 维度 | 现状 | 目标 |
|---|---|---|
| 出题单位 | `QuizSource.entityId` + 概念卡 | `key_point`（概念是其字段之一） |
| 材料 | 概念卡 + 章内摘录（`MAX_EXCERPTS 6`） | key_point 文本 + 其 CFI 窗口摘录 + 概念卡（可选） |
| 变式 | 按概念类型 | 按关键点 `kind` + 关系类型（见 7.2） |
| 溯源 | `wikiPageId/wikiVersion` | 增 `recordId/recordVersion/keyPointId`；旧字段保留 |

### 7.2 变式映射

| 关键点/关系 | 题型 | 证据要求 |
|---|---|---|
| `机制` | 短答「如何运作」 | 答案要点必须落在 key_point 及其窗口 |
| `对比`（relation） | 选择/短答「区别在哪」 | 两端各引一条 CFI |
| `前置`（relation） | 顺序/因果 | 方向由 `src→dst` 固定，不得反向出题 |
| `反例` | 判断/纠错 | 必须引反例所在句 |
| 选择题干扰项 | 取本章或相邻章 `对比` 关系的对端概念；无对端时取同 `kind` 关键点的概念 | 干扰项必须是记录中真实存在的 `entity_id`，不靠模型编造 |
| 章末总结 | `summary`（已有，恒为首题，LQ-3） | 用 `thesis` 生成，不引新原文 |

### 7.3 证据门（硬约束）

生成后校验，任一不过即丢弃该题（不进入 `approved`）：

1. `source_cfis` 非空，且至少一条能由 `span_id` 映射回该 `key_point` 的候选窗口（映射失败即丢弃）；
2. 题干中的概念名能在 `relations` 或 `concepts` 中找到同章 `entity_id`；
3. 若引用对比/前置关系，`record_id` 必须存在且 `record_version` 与当前一致；
4. 不得引用本章以外的原文（跨章题走「关系题」模板，显式带两端记录）；
5. 选择题干扰项必须来自记录（关系对端或同章概念），出现记录外实体即丢弃。

这与现有 pipeline 的「无 provenance 的关系不进入结果」是同一原则，只是从关系层推到题目层。

### 7.4 可追溯

`quiz_questions` 增加 `record_id/record_version/key_point_id` 后，可以回答三个问题：这题从哪来（记录+关键点）、记录变了题还对不对（版本比对）、证据还在不在（CFI 回查）。

## 8. 学习闭环挂点

### 8.1 现状与不变项

- 复习调度：`review_items` 实体唯一 + FSRS；**不改算法**。
- 掌握度：`mastery` 实体主键；**v1 不改成按书**（§13 D-1）。
- 校准：`quiz_answers.confidence` 已存在，映射 0.9/0.6/0.3（LQ-9），继续用。
- 复测：`retest_items` 已有状态机（LQ-7），继续用。
- 用户笔记：`concept_card_notes` 已实现（LQ-8），继续用。

### 8.2 新增挂点

| 挂点 | 做法 | 迁移 |
|---|---|---|
| 证据定位 | `mastery_evidence` 增 `key_point_id`；`source_id` 继续存题目 id | 89 |
| 关键点级复测 | `retest_items` 的 subject 允许 `key_point`，按 `(chapter_id, key_point_id)` 去重 | 89（仅加可空列/不改约束）或复用现有 subject 类型，S5 定 |
| 交错来源 | 混合回顾从「同书近邻章」改为「有 `relations` 相连的章优先」，其余随机；seed 规则不变（M-16） | 无迁移 |
| 章末顺序 | 不变：第一题恒 summary，提交前不渲染选择题（M-15） | 无迁移 |

### 8.3 与骨架的因果闭环

```
记录(thesis/key_points) → 出题 → 作答(掌握度证据/错题) → 复测 → 掌握度
   ↑                                                      │
   └──────── 薄弱关键点决定「下一批补关系/重编」的优先级 ←──┘
```

最后一条是可选增强（不在 v1 必做）：掌握度低的章节，重编时提高关系预算。写在这里是为了说明骨架与学习不是两套数据，避免后续又造一个「薄弱点表」。

## 9. 失效与增量

### 9.1 幂等键

| 对象 | 幂等键 | 冲突处理 |
|---|---|---|
| 记录 | `chapter_id + source_hash + extract_version + prompt_version + content_hash` | 相同则跳过；不同则新增 `record_version` 行，旧行保留 |
| 关系 | `(src,dst,type)` + `record_id` | 改权重/证据则合并 `provenance_json`，不新增 |
| 页面 | `path + version` | 已有 stale 机制 |
| 题目 | `set_id + stem_hash` | 已有唯一约束 |

### 9.2 传播表（当前缺的是右两列）

| 触发 | 判定依据 | 已有传播 | 需补的传播 |
|---|---|---|---|
| 章节文本变 | `source_hash` | 无（记录层不存在） | 记录 → `stale`；`wiki_pages.stale=1`；`concept_cards.stale=1` |
| 抽取/提示词版本升 | `extract_version`/`prompt_version` | 无 | 记录标 `stale`，后台排队重编；旧记录保留可回滚 |
| 记录重建、关键点集合变化 | `key_points[].id/text/cfi` diff | 无 | 关联题 `needs_review`；关键点消失 → 对应题 `retired` |
| 实体合并/拆分 | `entities.merged_into`/变更单 | 关系重指（K4-3 已有） | 记录去重指针；题目保留并记录新 `entity_id` |
| 用户手改页面 | 页面 `user_edited` 保护（K1-1） | 已有 | 重编时以记录为准，但保留手改段落不覆盖 |
| 删除书 | 外键级联 | 已有 | 记录/题目随书级联 |

实现约束：传播必须**单向、可重放**——由源变更发起，不反向扫描全库猜；每次传播写 `knowledge_index_state` 或 `compile_jobs` 的 checkpoint，便于断点续跑。

### 9.3 题目过期判定

| 情形 | 行为 |
|---|---|
| `record_id IS NULL`（旧题） | 视为「无溯源」，不清退；人工重编后补挂 |
| `record_version` 落后但 `key_point` 仍在 | 标 `needs_review`，允许作答但结果页提示「依据已更新」 |
| `key_point` 已不存在 | `retired`，不再出题；历史作答保留 |
| 记录 `stale`（源变了未重编） | 默认阻止新出题；已排队的复习允许但标注 |

### 9.4 部分编译与增量

- 部分编译已有入口（`startCompile(chapterIds?)`）；本文只加「优先级」：目录层章 → 用户当前章 → 与已编章有 `authored` 边相连的章。
- 增量重编以章为单位，不因一章变化重编全书；书级 `coverage` 汇总在一次事务里更新。
- 跨章关系在「一端未编」时不算缺失，`coverage.missing` 记 `cross_chapter_pending` 而不是错误。

## 10. 评测

### 10.1 四线

| 线 | 问题 | 方法 | 门槛（建议） |
|---|---|---|---|
| A 结构完整 | 记录字段/证据是否齐 | 对已有夹具逐章断言：`thesis` 非空、`key_points` 3–8、每个 `concepts` 有 `entity_id`、每条关系 `evidence_cfi` 在本章集合内、`content_hash` 两次一致 | 结构项 100%；字段项 ≥95% |
| B 语义质量 | body 关系对不对、关键点是否有信息量 | 人工抽样 50 条 body 关系评精确率；10 章关键点与人工提纲对照 | body 精确率 ≥0.90；关键点覆盖人工提纲 ≥0.8 |
| C 可追溯 | 引用/题目能否回到原文 | 题目→记录→CFI 链完整性；检索引用 CFI 逐条回查 | 100%（沿用 M-2 口径） |
| D 结构连通 | 骨架是否成图而不是散点 | 以 `role=core` 概念计：孤立率、最大连通块占比、每章平均边数 | 孤立率 ≤25%；最大连通块 ≥25%（基线 47% / 18%） |

D 只测**结构**，不测语义：它回答「概念有没有被连起来」，不回答「连得对不对」。`role=mention` 不计入分母（单次提及概念孤立属正常）。D 的改善主要来自确定性边（同名/标题共现/术语），不能拿它证明 LLM 补边质量。

### 10.2 证据目录

沿用 `runs/knowledge-layer/<包>-<日期>/`；新增 `runs/knowledge-framework/<切片>-<日期>/`，只放报告与日志，书正文不入库（EXECUTION-TARGET §5）。

### 10.3 为什么不能拿「骨架覆盖率」当质量指标

金标 33 条关系全部来自 `Related`，而 `relatedEdges` 也是从 `Related` 按同一张线索表生成的——两者同源，覆盖率必然接近 100%，属于定义自证。因此：

- `authored` 边只评「映射是否正确」（抽样读条目与类型），不评「覆盖」；
- 质量分只在 `body` 边上评，且必须有独立人工金标；
- 现有 `gold-rebuild.json` 的 33/33 命中只能说明 L0 与金标同源，**不能说明抽取质量**。

这条写进方案是为了防止下一轮又用「图谱覆盖率」汇报进展。

## 11. 开源方案借鉴与取舍

许可信息于 2026-11-16 逐仓核对 LICENSE 文件；OKF 仓库因接口限流未能确认，本文**不为其断言许可**。

| 方案 | 许可 | 借鉴什么 | 不借鉴/边界 |
|---|---|---|---|
| Karpathy LLM Wiki（gist） | 无 LICENSE（文本，不复制代码） | 「一次编译、持续维护」；`index/log/lint` 三件套；页面由源生成而非人工维护 | 不引入其目录即规范的做法；我们需要 CFI 证据 |
| Google OKF v0.2 | **未确认** | 导出字段词汇（title/description/type/tags/sources） | 不引依赖、不复制代码；内部存储不用它 |
| PageIndex | MIT | 树索引 + 摘要推理检索作为无向量兜底 | 不替换 FTS；不做「纯推理检索」 |
| nashsu/llm_wiki | GPL-3.0 | 两步 CoT ingest；四信号边权重（相似/共现/结构/语义）的思路 | **不复制代码**（GPL 传染）；不照搬其前端 |
| wiki-graph | Apache-2.0 | 句级证据；实体外部 ID 对齐；关系带原文句 | 不引入其图存储 |
| Graphiti | Apache-2.0 | 事实带有效期（我们简化为 `record_version` + 时间戳）；episode 式增量写入 | 不引 Neo4j/其服务栈 |
| LightRAG | MIT | 增量与**选择性删除**；按标题对齐分块；实体描述增量合并 | 不引入其双层检索权重 |
| HippoRAG | MIT | PPR 作为「关系题」重排的可选实现 | 不作为主召回；不引图数据库 |
| microsoft/graphrag | MIT | 社区/层级摘要的组织方式 | 不引入其 parquet/工作流依赖 |
| RAPTOR | **仓库无 LICENSE** | 只读论文思路（层级摘要） | 不引用任何代码 |
| WeKnora | MIT + 第三方例外声明 | 文档解析/分块工程经验 | 不整仓引入（例外条款需逐项核） |
| ts-fsrs（已 vendored） | MIT | 复习调度 | — （已在用） |
| RRF（本地实现） | — | 多路融合 | 已用（`retrieval.ts:33`） |

取舍原则与既有偏好一致：**能抄实现就不自研**，但只在许可允许时抄代码；Python/图数据库栈一律不引入；GPL 与无许可仓库只借思路。

## 12. 迁移与施工切片

### 12.1 迁移号

| 版本 | 内容 | 说明 |
|---|---|---|
| 89 | `chapter_records`、`chapter_record_entities`；`relations` 加 `origin/record_id/key_point_id`；`quiz_questions` 加 `record_id/record_version/key_point_id`；`mastery_evidence` 加 `key_point_id` | 全部新增可空列/新表，旧数据无需回填 |
| 90 | `chapter_record_fts` + L0 回填（纯代码） | 回填幂等；失败可重跑 |

85–88 已占用（85 导入来源、86 学习记录、87/88 助手运行相关），不得复用；本文从 89 起，按序合入。

### 12.2 切片

| 切片 | 内容 | 完成判据 | 状态 |
|---|---|---|---|
| S0 契约与迁移 | 类型定义、迁移 89/90、夹具（3 章） | 迁移链 88→90 幂等；`foreign_key_check` 0 行；类型检查绿 | **已落地**（2026-11-16）：`packages/knowledge/src/record.ts`、`src-tauri/src/chapter_record.rs`、`db.rs` 迁移 89/90、`api.ts` 四个封装 |
| S1 L0 记录 | 标题树/术语/首现/`Related`/跨章共现入记录；章级预筛；单书回填 | 78 章全部有记录（`partial`/`skipped` 起步）；同一输入两次 `content_hash` 一致；孤立率/最大连通块基线落盘 | **已落地**（2026-11-16）：两本书 91/91 章有记录、91/91 指纹一致；基线见 `runs/knowledge-layer/20261116-record-l0/report.json`；回填接入编译入口 `syncChapterRecords` |
| S2 重要性优先 | `thesis` + `key_points`；证据改 span 编号；思考档 A/B（承接 #51） | 单章 3–4 次调用；关键点与人工提纲对照 ≥0.8；`relation_evidence_mismatch` 相对 50/120 的变化报告；思考档「速度-质量」对照表 | **施工中**（2026-11-16）：①`packages/knowledge/src/l1.ts`（窗口/span→CFI/两套 prompt/解析/`core<5` 门槛）+ `l1-run.ts`（2 次调用编排/思考档入 `prompt_version`）已落地，knowledge 241 测试绿；②编译入口 `syncChapterL1Records` 按记录幂等回填（只重算缺失/改写/prompt 版本不符/partial 的章）；③dry 端口 91 章：87 `complete`/4 `skipped`/0 `partial`、261 关键点，关系 4 条（受 L0 概念供给 ~1.9/章 限制，S3 复测）；**未闭合**：关键点↔人工提纲 0.8 对照、`relation_evidence_mismatch` 变化；思考档速度-质量表已出（3 章 A/B 见表 §5.5，结论：关思考快 6.9×、完成度更高，默认暂不切换） |
| S3 投影切换 | 章节页/机器视图/图谱读记录；概念归属改读 `chapter_record_entities`；概念页按 core/模板分级 | 页面五节与记录字段一一对应；快照测试；手改保护不回归；页面数×调用数×耗时报告 | **第二波已落地**（2026-11-16）：①`record-projection.ts` 章节页五节读记录（4 单测）；②记录回填与页面投影统一在产物落盘后执行，**默认管线（legacy）与图谱编排共用** `backfillChapterRecords`（此前只挂在图谱分支，默认编译既没有记录、投影也会被编译期页覆写）；③`record-concepts.ts`：`core` 沿用模型页，`support/mention` 由记录模板渲染（位置/关系/出处，**只补无页实体**，不降级已有模型页），5 单测；④Rust 读模型补 `entities`（`list_chapter_records`/`get_chapter_record` 现返回 `chapter_record_entities`，按最新版本 join），1 Rust 单测；⑤图谱读记录：骨架概念即使没有概念卡也上图（归属锚点取记录 `firstCfi`）；⑥机器视图快照：页面概念集合 = 记录实体集合（`checkMachineViewConsistency` 断言）。**页面数×调用数×耗时报告已出**（§5.6 实测：3 章 44 调用 / 155 页 / 3094 s；该 run 早于模板化接线，调用数为改造前上界）。**未完成**：改造后（仅 `core` 调模型）同口径复测、真机核对回填与手改保护
| S4 检索两级 | 骨架召回 + 证据展开 + 降级状态 | 检索评测集（含未编章、跨章）A/B 报告；无记录时行为与今日一致 | **第一波已落地**（2026-11-16）：①`knowledge_search.rs` 一级骨架召回：`chapter_record_fts` MATCH（作用域同页级：book/domain/library，只取 `complete`/`partial`）产出章级候选，路径写成章页同路径 `chapters/{id}.md`，同章去重保留页级；骨架 bm25 与页级不同表，整批取页级最差值参与归一，不改公式；②二级证据展开：骨架命中按章内 `chunks` 定位含查询词的第一块，摘要换成原文并把块 `cfi` 写回命中（`record=true` / `cfi`）；找不到块时保留论点+要点；③降级：无记录/未编/`stale` 章不产生骨架候选，页级路径与今日完全一致（单测断言）；④修迁移 90 写入切分：骨架 FTS 原样入库导致中文不可召回，改为与 `wiki_fts` 一致的逐字切分，并在 `db::migrate` 启动时按状态标记一次性重写存量行（`ensure_record_fts`，概念名暂空，下次编译恢复）；⑤单测 6 条（未编章命中、无记录行为不变、stale 不召回、同章页级优先、证据 cfi、旧行重建）。**未完成**：检索评测集（含未编章、跨章）A/B 报告——现有 `tools/eval/knowledge` 只覆盖抽取，检索评测集与金标待建；跨章问题走「记录行 + 关系」的图谱扩展仍未接
| S5 出题/学习挂点 | `key_point` 出题、证据门、`record_id` 溯源、传播链 | 过期题判定 4 条路径测试；题目→记录→CFI 链 100% | **第一波已落地**（2026-11-16）：①`packages/learning/src/quiz/record-link.ts` 过期判定纯函数：`record_missing`／`record_stale`（非 `complete/partial`）／`version_advanced`（记录版本变新）／`key_point_missing`（关键点被改写，按 `sourceCfis` 与记录关键点 cfi 相交可恢复），旧题无 `recordId` 恒 `ok`，6 单测；②出题材料挂记录：`quiz-material.ts` 读章节最新骨架产出 `QuizRunMaterial.record`（id/版本/状态/关键点），`freshCachedQuestions` 对挂记录题逐条校验（记录缺失或版本前进即不复用），`aiQuizPort` 的缓存路径同样加载记录校验，避免「全都不复用」的误伤；③题目落库溯源：`quiz_questions` 加 `record_id/record_version/key_point_id`（迁移 89，可空不改约束），保存与列表读回，旧题保持 NULL 不清退（D-2）；④证据门：`keyPointId` 只在题目 `sourceCfis` 与记录关键点 cfi 相交时写入，否则只留 `recordId`；⑤出题直接吃关键点：`QuizGenerateRequest`/`QuizPromptInput` 增 `keyPoints`，提示词追加关键点段（id/CFI/文本，优先覆盖不同关键点、`sourceCfis` 取所考关键点 CFI），题目 schema 增可选 `keyPointId`（`QUIZ_PROMPT_VERSION` 3→4）；模型自报 id 仅在锚点相交时采信，否则回退到相交关键点；⑥测试：Rust 2 条（溯源往返 + 旧题保持 NULL）、全套 314 绿；learning 175 / desktop 215 / knowledge 257 / assistant 195 绿。**未完成**：章重编后的题目传播链（标记过期/提示/重测）与「题目→记录→CFI 链 100%」统计口径未跑真机 |
| S6 评测与收口 | 四线评测脚本、`acceptance-knowledge.sh` 扩展 | A/B/C/D 四线报告齐；body 10 章金标先于阈值；既有 `acceptance-phase2/3` 不回归 | **第一波已落地**（2026-11-16）：①`tools/eval/knowledge/framework/run.mjs` 纯 Node 四线评测，每线 `pass/fail/not-run` 三态，阈值对齐 §10.1（A 结构 0 错 + 字段 ≥0.95；B body 精确率 ≥0.90 + 提纲覆盖 ≥0.8；C 链 100%；D 孤立率 ≤0.25 + 最大块占比 ≥0.25），缺输入一律 `not-run` 不冒充通过；②A 线区分结构与字段：缺 `thesis`／关键点不足只掉字段命中率，schema 违章（缺 `id/bookId/chapterId/contentHash/sourceHash`、非法 role、关系缺端点或非 CFI 证据）才记结构错，避免把内容缺口误判成契约破坏；③B 线读人工金标 `gold/body-relations-10ch.json`、`gold/keypoint-outlines-10ch.json`（模板只留 schema 说明、`chapters: []`，零伪造），端点只按概念名/entityId 解析，`ch3:c1` 这类本地 id 记 `unresolved` 进 `unmeasured` 不进分母；④C 线内置 7 例检测器自测（ok / legacy / record_missing / record_stale / version_advanced / key_point_missing / cfi_not_anchored），`--questions` 导出可测真实题目链；⑤脚本 `--self-test` 9 例合成样本，验收门恒跑；⑥`acceptance-knowledge.sh` 加第 9 段：自测硬门 + 真实产物跑（`FRAMEWORK_RECORDS/PREVIOUS/L0_REPORT/QUESTIONS/GOLD` 环境变量），A 与 C 设硬门、B/D 如实上报进「未覆盖」；⑦真实产物实测：91 章 L0 记录（`runs/knowledge-layer/20261116-l1/dry/records.json`）A=`pass`（87 complete / 4 skipped，结构 0 错、字段 696/696）、C 检测器 7/7；D 用 `20261116-record-l0/report.json` 实测 `fail`（孤立率 85.0%、最大块占比 6.5%），如实上报不调阈值；A/C 与 D 不同源时报告打 `warnings`；⑧`bash scripts/acceptance-knowledge.sh` 十段实跑通过（2026-11-16，`runs/knowledge-layer/20261116-s6-acceptance/`）：knowledge 257、评测 harness 99/99、Rust 迁移链 47，第 9 段硬门 A/C 通过。**未完成**：B 金标待人工填 10 章、C 题目链缺真实导出（本机已装版库 schema 仍 < 89，无 `record_id` 列）、D 阈值未达标（85% 孤立率是当前真实水平）、`acceptance-phase2/3` 真机未由 AI 主动跑 |

切片顺序原则：S0/S1 纯代码可独立合入；S2 是唯一"模型质量"风险点，先做 A/B 再扩大；S5 必须在 S3 之后（否则题目与页面读的是两套数据）。

## 13. 风险与未决项

| # | 项 | 现状/风险 | 建议 |
|---|---|---|---|
| D-1 | 复习与掌握度范围：全局（现状）还是按书 | `mastery` 实体主键、`review_items` 实体唯一；一旦按书需改主键与迁移 | v1 保持全局，先积累数据；按书需求出现再单独立项（须迁移，不可顺手改） |
| D-2 | 旧题回填 | 旧题 `record_id` 为空 | 不清退、不猜映射；重编该章时按 `source_cfis` 交集回填，交集为空保持 NULL |
| D-3 | 是否对外导出 OKF | OKF 许可未确认 | 先做内部 JSON 导出；对外导出等许可核实后定 |
| D-4 | 部分编译下的图谱完整性 | 47% 孤立 + 未编章会让图更碎 | UI 显式标注 `coverage`，不补造边；等 S2 后再评是否值得做「未编章占位节点」 |
| D-5 | body 关系质量无金标 | 现有金标 33 条全来自 `Related`，body 无真值 | S2 后先建 10 章 body 金标，再谈阈值；在此之前不做质量结论 |
| D-6 | 本地 27B 的调用耗时 | 实测 3 章 42 分钟，含思考链 | 只作成本排序参考；不承诺全量时间，须 S2 实测 |
| D-7 | 记录与领域层的关系 | 领域页（K2/K3）现在读页面与关系 | 记录是书内层，领域是跨书层；领域综合继续读页面，不直接读记录（避免绕过人工确认） |
| D-8 | `Related` 名称到实体的映射 | 现有短名前缀匹配；外部页（书外）会跳过 | 保持现状：外部页记 `layers.related` 但不建边（实测跳过 305 条 `layerOrExternal`） |
| D-9 | 思考档位与质量 | 概念阶段 54% 时间在首 token 前；关/短思考可能降低 JSON 合规与概念召回 | S2 已出 3 章 A/B（§5.5）：本地 27B 关思考 3/3 vs 2/3、快 6.9×；默认暂不切换，扩到 10 章或云端复测再定；`thinking` 已作为提取契约参数可被调用方覆盖 |
| D-10 | 页面生成成本不可见 | 3 章产出 174 页，但抽取调用清单里没有页面生成阶段 | **已出报告**（§5.6：3 章 44 调用 / 155 页 / 3094 s，概念阶段占 85.7%）；该 run 早于「`support/mention` 模板渲染」接线，改造后需同口径复测再谈全书时长 |
| D-11 | 章级预筛误判 | 17% 章不进 L1，误判会丢知识 | 判定可解释 + 支持手动强制编译；预筛章仍可块级检索与阅读；S1 抽样算误判率 |
| D-12 | 四线评测只通了 A/C 两线 | A 结构+字段与 C 检测器已在 91 章真实记录上实测（A=pass、C 检测器 7/7）；B 金标未填、C 题目链无真实导出、D 实测孤立率 85.0%/最大块 6.5% 未达 25% 阈值 | B 按 D-5 先建 10 章人工金标再谈阈值；C 等题目落库后导出真实链；D 不调阈值，先看 L1 概念供给与跨章 Related 补边后的复测值 |

## 14. 变更记录

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-11-16 | v0.9 | S6 第一波施工回写：①四线评测脚本 `tools/eval/knowledge/framework/run.mjs`（A 结构+字段 / B body 金标 / C 题目链含 7 例检测器自测 / D 连通），每线 `pass/fail/not-run`，缺输入不冒充通过；②A 线结构错与字段缺口分账，B 端点只按概念名解析、本地 id 记 `unresolved`；③`--self-test` 9 例合成样本恒跑，`acceptance-knowledge.sh` 新增第 9 段（环境变量喂真实产物，A/C 硬门、B/D 如实上报），十段实跑通过（knowledge 257 / harness 99/99 / Rust 迁移链 47）；④真实产物：91 章 L0 记录 A=pass（结构 0 错、字段 696/696）、C 检测器 7/7、D=fail（孤立率 85.0%、最大块 6.5%，不调阈值）；⑤S3 成本报告补录：§5.6 实测 3 章 44 调用 / 155 页 / 3094 s（概念阶段占 85.7%），D-10 结项、改造后需同口径复测；⑥未完成项（B 金标人工填 10 章、C 题目导出、D 阈值、phase2/3 真机）标注在 §12.2 |
| 2026-11-16 | v0.8 | S5 第一波施工回写：①`record-link.ts` 过期判定四路径（缺失/状态失效/版本前进/关键点改写，cfi 锚点可恢复）6 单测；②出题材料挂记录，缓存题按记录校验（含 `aiQuizPort` 缓存路径）；③`quiz_questions.record_id/record_version/key_point_id` 落库与读回，Rust 2 单测证明往返与旧题 NULL；④证据门：关键点 id 只在来源 cfi 与记录关键点相交时写入；⑤出题请求/提示词接入章节关键点，schema 增可选 `keyPointId`（`QUIZ_PROMPT_VERSION` 3→4）；⑥未完成项（传播链、链 100% 真机口径）标注在 §12.2 |
| 2026-11-16 | v0.7 | S4 第一波施工回写：①骨架召回（`chapter_record_fts`→章级候选，作用域对齐页级，`complete/partial` 才召回）；②二级证据展开（章内 `chunks` 命中块 + `cfi` 回填）；③命中新增 `record`/`cfi` 字段（Rust `SearchHit`、`knowledge-api.ts`、助手 `knowledge_search` 工具同步）；④修骨架 FTS 中文切分并在启动时一次性重写存量行；⑤6 条 Rust 单测覆盖未编章/无记录不变/stale/去重/证据/重建；检索评测集 A/B 报告未闭合 |
| 2026-11-16 | v0.6 | S3 第二波施工回写：①记录回填+投影挪到产物落盘后并覆盖默认管线（`backfillChapterRecords`），修「默认编译不产记录、图谱分支投影被覆写」；②`record-concepts.ts`（core 模型页 / support·mention 记录模板页，5 单测）；③Rust 读模型补 `entities`（`chapter_record_entities` 最新版本 join，1 Rust 单测）；④图谱概念节点读记录；⑤机器视图一致性断言；⑥§5.5 补思考档 A/B 表并更新 D-9；⑦标注「3–8 条关键点」与大章逐节覆盖的口径冲突 |
| 2026-11-16 | v0.5 | S3 第一波施工回写：①`record-projection.ts`（`chapterPageFromRecord`，页面五节↔记录字段，空骨架回退）+ 4 个单测；②编译入口在 L1 回填后调用 `projectChapterPagesFromRecords`，有骨架的章页面正文改读记录，写盘仍走版本/锚点 hash/用户手改保护；③`L1RecordSyncResult` 增 `records`（章 + 记录 + 端点实体映射），供投影与后续机器视图复用；④未完成项（机器视图快照、`chapter_record_entities` 读取需补 Rust、概念页分级、图谱读记录）已标注在 §12.2 |
| 2026-11-16 | v0.4 | S2 施工回写：①`l1.ts`（章窗口/span 切分/`span→CFI`/关键点与 span 关系两套 prompt/解析/`core<5` 关系门槛/思考档默认值与 A/B 变体）+ `l1-run.ts`（每章 1 关键点 + 1 关系调用、错误降级为 `partial`、思考档写入 `prompt_version`），合计 23 个单测；②编译入口 `syncChapterL1Records` 按记录幂等回填（缺 L1/`source_hash` 变/`prompt_version` 不符/partial 才调用）；③复核阶段接线（`vr1`：关键点+两端 span 原文 ≤1.5k，低置信全查/高置信散列抽 30%，拒边留 `reason`，失败 fail-open）；④dry 端口 91 章：87 `complete`/4 `skipped`/0 `partial`、261 关键点、关系 4 条（L0 概念供给 ~1.9/章 触发门槛，S3 复测）、4 条边复核各 1 次；⑤`runs/knowledge-layer/l1-probe.mts` 真机/干跑两用探针；⑥判据未闭合项（人工提纲对照、`relation_evidence_mismatch` 变化、思考档速度-质量表、复核接线）已在 §12.2 标注 |
| 2026-11-16 | v0.3 | S0/S1 施工回写：①迁移 89/90 落地（`SCHEMA_VERSION = 90`），四条 Rust 命令 + TS 封装；②L0 记录器 `record.ts`（标题树/核心定义/Key Takeaways/术语表两种写法/首现定义/跨章共现/章级预筛/`Related` 成边），同输入指纹稳定；③两本书 91 章基线落盘（`runs/knowledge-layer/20261116-record-l0/report.json`）：91/91 有记录、91/91 指纹一致、预筛 4 章、首现定义 70 条、术语 8 条、共现名 0（语料事实）、孤立率 85.0%、最大连通块 11；④单书回填入编译入口 `syncChapterRecords`（幂等，只补不覆盖已有实体名）；⑤测试：knowledge 218、Rust 305 全绿 |
| 2026-11-16 | v0.2 | 按效率/效果复盘收口：①关系证据改 `span_id` 引用（原字符串回查，该类 50 条丢弃全在此）；②复核输入改「关键点+两端原文」并支持抽样；③新增章级预筛与 `skipped` 状态（13/78 章不进 L1，覆盖率分母排除）；④思考预算 `reasoning_budget` 作为契约参数；⑤成本表补阶段耗时（概念 79%、首 token 54%）与杠杆排序；⑥新增投影成本 §5.6；⑦评测加 D 结构连通线（孤立率 ≤25%）；⑧选择题干扰项改取关系对端；⑨切片 S1–S3/S6 判据与 D-9～D-11 同步 |
| 2026-11-16 | v0.1 | 首稿：现状核对（基线 `e1b5a22`/schema 88）、ChapterRecord v1、L0–L3 管线、两级检索、关键点出题、失效链、三线评测、开源取舍、迁移 89–90 与切片 S0–S6 |
