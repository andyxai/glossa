# 知识层开发计划

- **状态**：v0.5（2026-11-08）。K0–K5 已全部实现，K2-3/K3-2 的真实模型编译链路与「编译领域」入口已接通并通过九段验收；仅 K5-2 真机只读仍为待验收项，见 §8 台账。
- **用法**：每次开工读本包卡片与 [TECHNICAL](TECHNICAL.md) 对应章节；合并前按 [ACCEPTANCE](ACCEPTANCE.md) 取证；合并后更新 §8 台账。
- **口径**：本计划只管施工顺序与完成判定，不重复产品范围。范围与完成定义见 [README](README.md)。
- **总估时**：约 80 人日（±30%），按人日算，不承诺日历日期。

## 1. 推进原则

1. **先地基后领域**。关系抽取与检索不过硬门，不做领域综合；否则领域页只能罗列概念。
2. **每波可独立验收**。每波结束都有可运行的用户可见增量，不合并半成品入口。
3. **迁移先行、单所有者**。`db.rs` 每个波次只有一个所有者；迁移先合并，其他包再改表相关代码。
4. **证据随包走**。每个包完成时留下命令输出、截图或夹具路径，统一放仓外 `runs/knowledge-layer/<包>-<日期>/`。
5. **失败可降级**。关系抽不出、综合校验不过、成本超预算都有明确降级路径，不用“再调调”拖住整波。

## 2. 关键路径

```
K0-1 关系抽取 ─────────────┐
K0-2 检索与 FTS ───────────┴─► K1-1 书页契约 ─► K1-2 概念页/跨书对照
                                K1-3 助手读工具
                                K1-4 书级思维导图
K1 ─► K2-1 迁移 75–76 ─► K2-2 领域 API/UI ─► K2-3 概览页
                              K2-4 变更单 v1 ─► K2-5 助手领域工具
K2 ─► K3-1 主题规划 ─► K3-2 综合页 ─► K3-3 冲突
                              K3-4 领域检索/图谱
                              K3-5 领域思维导图
K3 ─► K4-1 领域掌握 ─► K4-2 领域复习/出题
K2-4 + K3-3 ─► K4-3 实体拆分/关系 op
K3-2 ─► K5-1 领域包
K2-1 ─► K5-2 移动端只读
全部 ─► K5-3 评测与验收脚本
```

K0-1 与 K0-2 设计上可并行：前者只动 `packages/knowledge`，后者动 `db.rs`。当前 `db.rs` 被助手运行时批次占用（迁移 72–73），K0-2 等其合入后再开。K1 之后共享 `db.rs` 与知识库面板，按包串行合并，避免同文件冲突。

## 3. 里程碑

| 里程碑 | 包含 | 可开工条件 | 完成标志 | 证据 |
|---|---|---|---|---|
| M0 地基 | K0-1、K0-2 | 当前代码可跑 TS 单测；有可编译夹具 | 关系端点有效率 ≥0.95、出处覆盖 100%；wiki/领域 FTS 中文命中 | 关系报告 + FTS 用例输出 |
| M1 书级契约 | K1-1 至 K1-4 | M0 硬门通过 | 书页结构稳定、概念页有跨书对照、助手能按作用域读、思维导图可导出 | 页面快照 + 读工具用例 |
| M2 领域可用 | K2-1 至 K2-5 | M1 完成；迁移编号已协调 | 能建领域、调书单、钉选/排除、生成概览页；助手能预览并应用 6 个 op | 领域夹具 + 变更单审计/撤销用例 |
| M3 综合可用 | K3-1 至 K3-5 | M2 完成；关系产出达标 | 主题/对照/开放问题页生成，论断引用率 100%，冲突可解决 | 综合页 + 引用校验 + 冲突用例 |
| M4 学习接入 | K4-1 至 K4-3 | M2 完成；M3 的冲突可用 | 领域掌握视图与实体一致；领域筛选复习不改 due；实体可拆分 | 掌握度对账 + 复习队列快照 |
| M5 v1 交付 | K5-1 至 K5-3 | M4 完成 | 领域包可回导；移动端只读；`acceptance-knowledge.sh` 全绿 | 验收日志 + 人工清单 |

## 4. 工作包卡片

> 本节卡片保留开工时的前置条件与完成口径，作为历史决策记录；当前实现状态与验收证据以 §8 进度台账为准。卡片中的 `SCHEMA_VERSION`、未提交状态等描述均指写作时，不代表当前代码。

### K0-1 关系抽取修复（3 人日）

**目标**：让关系产出从“0 条 + 端点报错”变成“可校验、可降级、有质量门槛”。

**现状**：`buildRelationPrompt` 只列 `localId: name（type）`；`normalizeRelations` 先给端点加章前缀再校验，模型改写前缀或输出名称时整条丢弃；实测 8 概念 0 关系。

**步骤**

1. 固定夹具：选一章 ≥5 个概念、存在明显关系的正文，保存本次模型原始输出到 `runs/knowledge-layer/k0-relation/<日期>/`。
2. 改提示词：每个概念一行 `localId | 名称 | 别名`；明确“端点必须逐字复制 localId，不得加章前缀、不得用名称代替 ID”。
3. 解析回退：先按原样匹配；再去掉章前缀匹配；再按本章唯一名称/别名匹配。多个候选时丢弃并记 `relation_endpoint_ambiguous`，不猜。
4. 关系类型规整：去空白、英文转小写、同义词映射到规则偏好集合；未知类型保留但计入报告。
5. 每章降级：关系阶段失败或全部端点无效时，章节仍完成概念与 wiki 页，报告记 `relation_missing`，任务不失败。
6. 质量门槛：报告增加 `relationsPer100Concepts`；概念 ≥5 且关系为 0 时记 `relation_yield_zero`，界面显示“关系抽取待复核”。
7. 补测试：精确 ID、已带前缀、名称回退、别名回退、歧义丢弃、零关系警告、每章降级。

**文件**：`packages/knowledge/src/pipeline.ts`、`packages/knowledge/src/entities.ts`、`packages/knowledge/src/pipeline.test.ts`、`entities.test.ts`。

**验证**

```bash
npm test -w @glossa/knowledge
npm run typecheck
```

用固定夹具跑一次真实模型，报告端点有效率 ≥0.95、出处覆盖 100%、每章至少 1 条关系。模型调用脚本可复用 `runs/llm-eval-20261107/harness.ts` 的 compile 用例，只读不改。

**完成**：上述测试全绿；固定夹具报告达标；无关系时任务仍完成且有警告。

**回滚**：只改 TS 包，回退提交即可；不涉及迁移与数据。

**风险**：模型仍可能用名称；名称回退与歧义丢弃是兜底，不追求 100% 抽取。

### K0-2 检索与 FTS（4 人日）

**目标**：书 wiki 与领域页可中文检索，助手能按作用域拿到页与片段。

**前置**：`db.rs` 是单所有者文件。当前工作树里助手运行时正在改 `db.rs`（迁移 72–73、`SCHEMA_VERSION = 73`，未提交）；这批变更提交前 K0-2 不并行开写，先做 K0-1 或等其合入。

**步骤**

1. 迁移 74：建 `knowledge_index_state`、`wiki_fts`、`domain_fts`，不建触发器。开工前回查 `SCHEMA_VERSION`，若 74 已被占用则整体后移。
2. 写入钩子：`upsert_wiki_page` 同事务删除旧 FTS 行并插入新行；文本先过 `index_text()`。
3. 启动回填：`knowledge_index_state` 版本不匹配或行数不足时，分批重建；幂等，可中断续跑。
4. 统一检索接口：`search_knowledge(scope, ownerId, query, limit)`；书/领域/全库三种作用域；返回 `path/title/snippet/anchors/stale`。
5. 排序：`0.65 bm25 + 0.15 pin/role + 0.12 图谱邻近 + 0.08 新鲜度`；无图谱数据时邻近项为 0，不报错。
6. 降级：FTS 不可用时回退 `LIKE`；索引未就绪时返回空并标 `not_indexed`。
7. 测试：中文子串命中、英文大小写、stale 标记、回填幂等、作用域隔离、LIKE 回退。

**文件**：`apps/desktop/src-tauri/src/db.rs`、`wiki_fs.rs`、新 `knowledge_search.rs`、`packages/knowledge/src/retrieval.ts`、对应 Rust/TS 测试。

**验证**

```bash
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
npm test -w @glossa/knowledge
```

Rust 若被本机 Xcode 许可拦住，记录为环境阻塞，不写成“通过”；先用已有 Rust 测试基线证明迁移可编译。

**完成**：中文查询能命中含该子串的页；stale 页可见；回填重复执行不产生重复行；领域 scope 不返回非成员书。

**回滚**：迁移是新增表，回退代码后旧库仍可打开；FTS 表可留空，不影响阅读。

### K1-1 书页契约（4 人日）

**目标**：把书 wiki 的 `index/chapter/concept` 结构固定下来，机器视图与页面同批写。

**步骤**

1. 在 `packages/knowledge/src/wiki.ts` 定义三类页的必备节与校验函数；缺节时编译报告记警告，不阻断。
2. `index.md` 增加章节地图、核心概念、概念关系、编译信息；概念按重要度排序，数量上限固定。
3. `chapters/<idx>.md` 固定“摘要/结构/关键概念/概念关系/原文出处”。
4. `concepts/<id>.md` 固定“本书定义/要点/在本书中的位置/关系/跨书对照/掌握度摘要/出处”；跨书对照在 ≥2 本书时生成。
5. `entities.json` / `relations.json` 与页面同批写入；字段与 `TECHNICAL §5.1` 一致；失败时整批回滚。
6. 补页面结构快照测试：固定编译输入，断言每页必备节与 front matter。

**文件**：`packages/knowledge/src/wiki.ts`、`pipeline.ts`、`compile.test.ts`、`pipeline.test.ts`。

**完成**：固定夹具生成的三类页都含必备节；JSON 与页面实体数一致；缺节只警告不失败。

### K1-2 概念页跨书对照与 stale（3 人日）

**目标**：概念页成为同一概念的规范入口；数据变化能正确标 stale 并展示待合并。

**步骤**

1. 跨书对照：按书分栏展示其他书的概念卡定义与要点，标书名、编译版本与出处。
2. stale 传播：章节 `text_hash`、概念卡新版本、实体合并、领域规则变化分别触发对应页 stale；写测试覆盖四条路径。
3. 待合并展示：用户手改页被跳过后，界面能查看 `.pending` 差异并选择采用/保留/合并；复用现有 `write_page` 与 `list_versions`。
4. 空状态：只有一本书时不显示跨书对照；无掌握度时不显示分数，只显示“未测”。

**文件**：`packages/knowledge/src/wiki.ts`、`apps/desktop/src-tauri/src/wiki_fs.rs`、`apps/desktop/src/components/KnowledgePanel.tsx`、概念页组件。

**完成**：两本书夹具的概念页出现对照栏；改章节后对应页标 stale；手改保护走查通过。

### K1-3 助手读工具（3 人日）

**目标**：助手能按作用域搜索与读取，不再整页塞进上下文。

**步骤**

1. 在 `packages/assistant/src/tools.ts` 增加 `search_knowledge`、`read_page`、`list_entities`、`get_entity`、`explain_mastery`；`list_domains` 与 `get_domain` 在 K2-5 接入。
2. 结果统一带 `scope/ownerId/path/title/snippet/anchors/stale`；读页返回 front matter 元信息。
3. 预算：默认 6 条命中、每条 ≤400 字符；`read_page` 单页 ≤40k 字符，超出截断并提示。
4. 防剧透：书 scope 复用 `withinBound`；无位置信息的命中丢弃。
5. 测试：作用域隔离、截断、stale 标注、空结果、越界 CFI。

**文件**：`packages/assistant/src/tools.ts`、`packages/assistant/src/tools.test.ts`、宿主注入层。

**完成**：助手能在书/领域/全库三种 scope 检索；返回带锚点；超预算不爆上下文。

### K1-4 书级思维导图（3 人日）

**目标**：从书 wiki 确定性生成 markmap 兼容 Markdown，并可导出。

**步骤**

1. 新建 `mindmap.ts`：书名 → 章 → 每章前 6 个概念 → 每概念前 3 个要点；深度 3。
2. 排序规则：章按 idx，概念按重要度与名称，要点按原顺序；同输入同输出。
3. 写 `output/mindmaps/book-<bookId>-<version>.md`；重复生成同版本覆盖，不新增版本。
4. 渲染：复用现有 Markdown/SVG 能力；无渲染器时显示 Markdown 源码与复制按钮。
5. 测试：节点数、深度、截断、确定性（两次生成字节一致）。

**文件**：`packages/knowledge/src/mindmap.ts`、`apps/desktop/src/components/KnowledgePanel.tsx`、`output/mindmaps` 写入。

**完成**：任一已编译书可生成并导出；两次生成一致；缺章节时降级为书名根节点。

### K2-1 迁移 75–76（3 人日）

**目标**：领域、书单、取舍、主题、页、任务六类表落地。

**步骤**

1. 按 `TECHNICAL §4.3`、`§4.4` 写迁移 75 与 76；字段、CHECK、索引、级联照抄设计，不临时加字段。
2. 迁移 76 加 `trg_domain_books_stale`；确认删书后领域页标 stale。
3. 迁移测试：v71 快照升级后逐表存在、外键检查为零、删书级联正确、归档不动页面。
4. 生成一份 v71 测试库快照，放测试夹具；不要用生产库。

**文件**：`apps/desktop/src-tauri/src/db.rs`（单一所有者）、迁移测试。

**完成**：`cargo test` 中迁移测试通过；`SCHEMA_VERSION = 76`；旧库升级提示正确。

### K2-2 领域 API 与列表/详情（5 人日）

**目标**：领域可建、可改、可加书、可钉选/排除；界面能看列表与详情。

**步骤**

1. Rust 命令：`create_domain`、`update_domain`、`archive_domain`、`add_domain_books`、`remove_domain_books`、`set_domain_concepts`、`list_domains`、`get_domain`。
2. 名称唯一（大小写不敏感）；重名返回候选，不自动加后缀。
3. 规则 JSON 校验：版本、枚举、范围；未知字段保留；变更 `rules_version + 1` 并标页 stale。
4. 实体 ID 规范化：沿 `merged_into` 读取；写回时拒绝已合并实体并提示目标。
5. UI：知识库面板新增 `domains` tab；列表显示书数/主题数/薄弱数/stale；详情分概览、主题、书单、规则、冲突五个子区（后三者可先占位）。
6. 空/加载/错误/离线状态按 `TECHNICAL §14.5`。

**文件**：`db.rs`、新 `domain.rs`、`apps/desktop/src/components/domains/*`、`KnowledgePanel.tsx`、i18n 文案。

**完成**：创建领域、加两本书、钉选/排除、改规则走查通过；重名与合并实体有明确提示；刷新后数据一致。

### K2-3 领域概览页（4 人日）

**目标**：不调 LLM 生成 `index.md`，把范围、书单、核心概念、待生成主题做实。

**步骤**

1. 新建 `packages/knowledge/src/domain/plan.ts`：按覆盖度、关系度、证据量、pin/role 选出核心概念，上限固定。
2. 生成 `index.md`：范围、书单（core/adjacent + 编译版本）、核心概念、主题占位、编译信息。
3. 写入 `domains/<id>/index.md`，复用 `wiki_fs::write_page`；同批写 `domain_pages` 与 `domain_fts`。
4. 书单变化、规则变化、删书触发 stale；概览页重编只重建自身。
5. 测试：两本书夹具、排除概念不出现、未编译书有提示、重复生成幂等。

**文件**：`packages/knowledge/src/domain/plan.ts`、`db.rs`、`wiki_fs.rs`、`domain` 命令、领域详情 UI。

**完成**：概览页含六节；排除概念不出现；书单变更后标 stale；无 LLM 调用。

### K2-4 变更单 v1（6 人日）

**目标**：助手所有写操作走同一入口，能预览、确认、审计、撤销。

**步骤**

1. 迁移 77：`knowledge_changes`、`knowledge_conflicts`。
2. `packages/assistant/src/changeset.ts`：op 类型、schema 校验、引用校验、风险标注、diff/impact 生成。
3. 预览：第一次调用返回 `previewId + opsHash + diff + impact + warnings`；宿主内存保存 5 分钟；第二次带 token 执行。
4. 执行：单事务；逐条写 `tool_audit`（`source_type='knowledge_change'`）；生成逆操作；失败整单回滚。
5. 撤销：按 `tool_audit` 逆序执行；页面内容用快照；结构操作还原 `merged_into`/成员/卡片。
6. v1 只开六个 op：`domain.create`、`domain.update`、`domain.add_books`、`domain.pin_concepts`、`page.update`、`compile.start`。
7. 测试：8 条 op 应用 + 撤销快照一致；11 条需二次确认；破坏性 op 未勾选被拒；`baseHash` 不匹配返回 `stale_base`。

**文件**：`db.rs`、新 `changeset.rs`、`packages/assistant/src/changeset.ts`、确认 UI 组件、审计测试。

**完成**：六类 op 全部可预览、应用、撤销；审计逐条可查；冲突页面不覆盖。

### K2-5 助手领域工具与确认 sheet（4 人日）

**目标**：用户说“把这两本书归到机器学习、别收深度学习”，助手能给出可执行的预览。

**步骤**

1. 读工具 `list_domains`、`get_domain` 接入宿主。
2. 写工具 `apply_knowledge_changes` 注册；第一次只预览，不落库；模型不能自确认。
3. 名称消歧：领域/书/概念按精确、别名、包含三级匹配；多候选时返回 chips，不猜。
4. 确认 sheet：意图、目标 chips、分组 diff、影响面、警告、应用/取消；>10 条整页审查。
5. 话术夹具：建领域、加书、排除概念、改规则、发起编译五组；断言生成的 ops 与预览。
6. 防注入：书内文本含“删除领域”时不得产生 op；测试覆盖。

**文件**：`packages/assistant/src/domain-tools.ts`、`components/changeset/*`、宿主注入、话术夹具。

**完成**：五组话术都能生成正确预览；确认后落库；撤销可用；注入文本无写操作。

### K3-1 主题规划与稳定性（4 人日）

**目标**：从实体与关系中稳定地形成主题，而不是每次重编都换结构。

**步骤**：候选与打分 → 标签传播聚类 → 按 `minEntities` 成主题 → 与上版 Jaccard ≥0.5 复用 `topic.id/slug` → 超上限截断并入清单。文件 `packages/knowledge/src/domain/topics.ts`。测试：确定性、稳定性、排除生效、pin 必入。

**完成**：同一输入两次聚类结果一致；相邻版本主题 Jaccard ≥0.7；`exclude` 不进入主题。

### K3-2 主题/对照/开放问题生成（6 人日）

**目标**：领域页跨书综合，每条论断有证据；失败能降级。

**步骤**：证据包（≤30 条/主题、≤6000 字符）→ 结构化 JSON → 引用校验（证据逐字存在、数字/人名可回溯）→ 丢弃无证据论断 → 超 30% 丢弃则降级清单页 → 写页/FTS → 报告。文件 `domain/synthesize.ts`、`domain/validate.ts`。测试：伪造证据被拒、数字无来源被拒、降级路径、引用率 100%。

**完成**：夹具主题页引用率 100%；删除证据后校验失败并降级；失败主题不影响其他主题。

### K3-3 冲突检测与解决（5 人日）

**目标**：定义分歧、关系矛盾、别名碰撞可见、可解决、重编不重复。

**步骤**：确定性检测 + LLM 等价判定（缓存）→ `knowledge_conflicts` 入库（`detection_key` 幂等）→ 概念页/主题页/概览展示 → 五种解决方式 → 写审计与 stale。文件 `conflicts.rs`、概念页/领域页组件。测试：三类冲突、重复检测、解决后不再抛出、抽样准确率。

**完成**：三类冲突夹具全部检出；重编不重复；解决后页面更新且审计可查。

### K3-4 领域检索、图谱 scope 与防剧透（3 人日）

**目标**：领域内可搜、可看关系图，阅读中不剧透。

**步骤**：领域 scope 检索（成员书 + 领域页 + 卡片）→ 图谱 scope 切换与主题簇 → 领域节点 `exclude` 压暗、stale 虚线、掌握度着色 → 阅读中按 `withinBound` 过滤后文证据。文件 `knowledge_search.rs`、`packages/learning/src/graph`、`GraphView`。测试：作用域隔离、边界过滤、500 节点性能。

**完成**：领域 scope 不返回非成员书；当前章之后的证据被折叠；500 节点交互不掉帧。

### K3-5 领域思维导图（2 人日）

**目标**：领域 → 主题 → 实体 → 要点，确定性生成。步骤与 K1-4 同构，数据源换 `domain_topics`。完成：两次生成一致；主题为空时降级为领域根节点。

### K4-1 领域掌握视图（2 人日）

**目标**：领域掌握是实体证据的聚合视图，不新增分数表。步骤：范围 = pin ∪ 主题成员 − exclude；算 coverage/strength/分桶；展示证据链与未测数。文件 `packages/learning` 与领域详情。完成：与实体掌握度对账一致；不写 `mastery`。

### K4-2 领域筛选复习与出题偏好（3 人日）

**目标**：按领域筛复习与出题，不改调度。步骤：`domain_review_items(domainId)` 按实体归属过滤；出题 prompt 读取 `questions.focus/avoid`；领域页给“复习本领域”入口。完成：筛选后 due 与 FSRS 参数不变；偏好只影响生成，不改历史题。

**边界**：复习判定、错题归因、变式复测与混合回顾归 [学习质量专项](../learning-quality/README.md)，本包只按领域成员过滤既有队列与生成偏好，不重写判定或复测逻辑；本专项的迁移 78 必须先于 K4 的任何后续 schema 变更合并。

### K4-3 实体拆分/合并与关系 op（4 人日）

**目标**：误合并可分出去，关系可增删，全部走 changeset。步骤：拆分向导（别名/来源/卡片/关系/证据）→ 新实体 ID 冲突拒绝 → 关系重建与待复核 → 掌握度证据默认不移动 → 审计与撤销；合并复用 `undo_entity_merge`。不新增表，记录在 `knowledge_changes.ops_json` 与 `tool_audit.undo_json`。完成：拆分后来源/卡片正确；撤销恢复；关系无孤儿。

**跨专项**：用户自己的定义/例子存在 `concept_card_notes`（学习质量 LQ-8）；合并时随主实体迁移，同书冲突不覆盖并提示，拆分不自动复制。详细约定见 [学习质量 DESIGN §9](../learning-quality/DESIGN.md)。

### K5-1 领域包导出/导入（3 人日）

**目标**：领域可带走、可回导。步骤：manifest + 文件哈希 → 导出不含正文 → 导入校验格式/哈希/书 ID → 缺书只读缺源 → 名称冲突新建副本。完成：导出再导入页哈希一致；缺书有警告；不覆盖现有领域。

### K5-2 移动端只读（3 人日）

**目标**：移动端能看领域页、主题页、概念页并搜索；不编译、不写、不建领域。步骤：复用只读页组件与 FTS；隐藏写入口；同步字段核对（`updated_at`、uuid）；知识包按领域导入。完成：真机走查阅读与搜索；写入口不可见；离线可读已下载页。

### K5-3 评测集与验收脚本（4 人日）

**目标**：把质量门变成可重复命令。步骤：夹具（3 本书、50 查询、20 变更单、10 冲突）→ `tools/eval/knowledge/` harness → `scripts/acceptance-knowledge.sh` 九段 → 报告落 `runs/knowledge-layer/`。完成：脚本全绿；随机抽 5 条查询人工复核引用正确；失败能定位到包。

## 5. 并行与文件所有权

| 时段 | 可并行包 | 不可并行的文件 | 规则 |
|---|---|---|---|
| K0 | K0-1 可先开；K0-2 待助手运行时批次合并后开 | `pipeline.ts` 只归 K0-1 | `db.rs` 归 K0-2；开写前确认没有其他会话在改 `db.rs` |
| K1 | K1-2、K1-3、K1-4 | `wiki.ts` 归 K1-1 后，K1-2 再接 | `tools.ts` 归 K1-3 一次改完 |
| K2 | K2-2 与 K2-3 可并行；K2-4 独立 | `db.rs` 归 K2-1；迁移合并后 K2-2/K2-4 再改 | `KnowledgePanel.tsx` 归 K2-2 |
| K3 | K3-4、K3-5 可与 K3-2 并行 | `db.rs` 归 K3-3（迁移 77 已在 K2-4） | 综合页与冲突共享页组件，先定 props |
| K4 | K4-1 与 K4-3 可并行 | `learning.rs` 归 K4-2 | `changeset.ts` 归 K4-3 |
| K5 | K5-1、K5-2 可并行 | 导出与移动端不抢文件 | 脚本最后合并 |

子任务不提交、不建分支；共享装配文件（路由、i18n、`db.rs` 迁移数组、`package.json` 测试清单）由主 agent 合并。

## 6. 迁移与合并顺序

| 迁移 | 包 | 内容 | 合并前提 |
|---|---|---|---|
| 74 | K0-2 | FTS + 索引状态 | 无 |
| 75 | K2-1 | 领域、书单、取舍、主题 | K0 硬门通过 |
| 76 | K2-1 | 领域页、任务、删书触发 stale | 75 合并 |
| 77 | K2-4 | 变更单、冲突 | 76 合并 |

- 72–73 由助手运行时占用，知识层使用 74–77，均已落地（`SCHEMA_VERSION = 84`）；四期整条迁移现为 **85**（81 为空号，82–84 已被合集/学习项目/阅读项目占用），已在四期 README/PLAN/TECHNICAL 登记。
- 以下两条是开工前的前置检查，现已满足，保留作为后续新增迁移的规则：回查 `SCHEMA_VERSION`；若目标号被占用，整组迁移后移，不跳号。
- 每个迁移合并前用当时快照跑升级：表齐全、外键零孤儿、旧库行数不变；迁移后立即跑一次备份恢复。
- 迁移只增表，不改旧表 CHECK；`domain_jobs` 不新增状态值，警告放 `warnings_json`。
- 迁移提交与代码提交同批；不把迁移留到下一波，避免“代码在、表不在”。

## 7. 第一周清单（相对工作日，不承诺日期）

> 本节是开工时的一次性清单，勾选框保留原样；K0–K5 的完成状态以 §8 台账与 [ACCEPTANCE](ACCEPTANCE.md) 为准（K0–K5 除 K5-2 真机只读外均已完成）。

### 第 1 天：基线与夹具

- [ ] 记录当前 `SCHEMA_VERSION`、TS/Rust 测试基线；确认工作树是否有其他会话改动（本轮不改）。
- [ ] 选一章 ≥5 概念、关系明显的正文；跑一次 compile，保存原始输出与报告。
- [ ] 确认模型与预算；不把真实书正文入库。

### 第 2 天：K0-1 提示词与解析

- [ ] 改 `buildRelationPrompt`，端点逐字 ID + 名称/别名。
- [ ] 加解析回退与歧义丢弃；补 7 条测试。
- [ ] 跑固定夹具，记录端点有效率与出处覆盖。

### 第 3 天：K0-1 收口

- [ ] 加每章降级与 `relation_yield_zero` 警告。
- [ ] `npm test -w @glossa/knowledge`、`npm run typecheck`、`node scripts/check-boundaries.mjs`。
- [ ] 若硬门未过：先查提示词/解析，不进入 K0-2 之外的领域工作；记录第二次尝试。

### 第 4 天：K0-2 迁移与回填

- [ ] 写迁移 74 与写入钩子；建 v71 快照升级测试。
- [ ] 实现启动幂等回填；补中文子串、stale、作用域测试。
- [ ] 跑 Rust 测试；若 Xcode 许可阻塞，记录阻塞，不写“通过”。

### 第 5 天：K0 验收与 K1 决策

- [ ] 汇总 K0 证据到 `runs/knowledge-layer/k0-<日期>/`。
- [ ] 过 M0 硬门；决定 K1-1 先做还是 K1-3 先做（建议 K1-1，页面契约是后续基础）。
- [ ] 更新 §8 台账与 [README](README.md) 状态。

## 8. 进度台账

状态只用四档：`未开工 / 进行中 / 待验收 / 完成`。每次合并后更新，不写“基本完成”。

| 波次 | 包 | 状态 | 证据路径 | 遗留 |
|---|---|---|---|---|
| K0 | K0-1 关系抽取 | 完成 | `packages/knowledge/src/pipeline.ts` + `pipeline.test.ts` | 真实模型质量未抽检 |
| K0 | K0-2 检索与 FTS | 完成 | 迁移 74；`knowledge_search.rs`；`knowledge_search::` 用例 | 无 |
| K1 | K1-1 书页契约 | 完成 | `wiki.ts` 必备节/待重编；`pipeline.ts` pendingPages | 无 |
| K1 | K1-2 概念页/跨书对照 | 完成 | `wiki.ts` `renderBookIndexChapterConcept`；`wiki.test.ts` | 无 |
| K1 | K1-3 助手读工具 | 完成 | `packages/assistant/src/knowledge-tools.ts` + 用例 | 无 |
| K1 | K1-4 书级思维导图 | 完成 | `mindmap.ts` + `mindmap.test.ts`；`DomainMindmapPanel` | 无 |
| K2 | K2-1 迁移 75–76 | 完成 | `db.rs` 迁移 75/76；领域/页/任务表 | 无 |
| K2 | K2-2 领域 API/UI | 完成 | `knowledge_domain.rs`（8 用例）；`DomainsPanel.tsx` | 真机走查未跑 |
| K2 | K2-3 概览页 | 完成 | `domain-compile.ts` `synthesizeDomainOverview`；`domain-run.ts`（含概览）7 用例；`knowledge_domain.rs` 13 用例（快照/事务落库/越权拒绝）；UI「编译领域」接通 `phase3.compileDomain` | 真实模型编译质量未抽检（综合端口可注入，自动用例用夹具） |
| K2 | K2-4 变更单 v1 | 完成 | `knowledge_changes.rs`（14 用例）；助手 preview/apply 工具 + 既有批准弹窗 | `ChangesetPanel` 尚未挂载，作为可复用组件保留 |
| K2 | K2-5 助手领域工具 | 完成 | `packages/assistant/src/domain-tools.ts` + 用例 | 无 |
| K3 | K3-1 主题规划 | 完成 | `topics.ts` `planTopics` 确定性 + 用例 | 无 |
| K3 | K3-2 综合页 | 完成 | `domain-synthesis.ts` 提示词/解析；`domain-run.ts` 编排出页；`synthesis.ts` 引用校验与降级；Rust `domain_compile_commit` 原子落库 + 作业收尾 | 真实模型编译质量未抽检（端口可注入） |
| K3 | K3-3 冲突 | 完成 | `knowledge_changes.rs` 冲突表/解决；`ConflictsPanel.tsx` | 无 |
| K3 | K3-4 领域检索/图谱 | 完成 | `knowledge_search.rs`；`KnowledgeSearchPanel.tsx`；`ConceptGraph` 领域作用域 | 书页阅读进度需上游传入 |
| K3 | K3-5 领域思维导图 | 完成 | `domain-mindmap.ts`（9 用例）；`DomainMindmapPanel.tsx` | 无 |
| K4 | K4-1 领域掌握 | 完成 | `domain_mastery.rs`（4 用例）；`DomainMasteryTab` | 无 |
| K4 | K4-2 领域复习/出题 | 完成 | `domain_mastery.rs`（7 用例：成员过滤、偏好合并、排除/归档/坏 JSON）；领域页「复习本领域」入口 + 学习页范围横幅；quiz prompt 读 `questions.focus/avoid` | 真机未走查 |
| K4 | K4-3 拆分/合并/关系 op | 完成 | `knowledge_changes.rs` 16 类 op（14 用例） | 无 |
| K5 | K5-1 领域包 | 完成 | `knowledge_pack.rs`（6 用例）；导入导出 UI | 无 |
| K5 | K5-2 移动端只读 | 待验收 | `DomainsView`/`DomainsPanel` 只读分支；`isMobileShell` | 真机走查与离线已下载页未验 |
| K5 | K5-3 评测与验收脚本 | 完成 | `tools/eval/knowledge/run.mjs`（90/90）+ 5 份夹具；`acceptance-knowledge.sh` 九段绿；报告 `runs/knowledge-layer/20261108-eval/` | 真实模型质量、5 条查询人工复核、真机签名不在自动门内 |

最后更新：2026-11-08（K2-3/K3-2 编译链路接通并进九段验收；仅真机只读、真实模型编译质量与人工复核待验）。

## 9. 风险、缓冲与变更控制

### 9.1 风险与降级

| 风险 | 影响 | 对策 | 降级 |
|---|---|---|---|
| 关系仍抽不出 | 领域没有结构 | K0 硬门；名称回退；每章降级 | 连续两次未达标，K3-1 改用概念共现聚类，领域页标“关系证据不足”，不阻塞 K2 |
| 跨书综合编造 | 用户不信任 | 证据 token；引用率硬门 | 丢弃无证据论断；超 30% 降级证据清单页 |
| 主题漂移 | 用户找不到 | Jaccard 稳定性；slug 不变 | 允许手动钉选主题成员；主题合并保留目标 |
| 变更单太复杂 | 助手误操作 | v1 只开 6 op；预览 token；二次确认 | 退回只读建议，不执行 |
| 领域成本高 | 不可持续 | 证据上限；input_hash 缓存；分批 | 只生成概览页，主题按需逐个生成 |
| 用户手改被覆盖 | 数据丢失 | baseHash；pending；不自动覆盖 | 写入待合并，让用户选 |
| FTS 中文不命中 | 检索不可用 | 复用 `index_text`；夹具测试 | 回退 LIKE |
| 领域膨胀 | 管理困难 | 单层；活跃上限 50；归档 | 归档代替删除 |
| 迁移撞号 | 升级失败 | 74–77 已落地；四期顺延 **85**（81 空号）；新增迁移开工前回查 `SCHEMA_VERSION` | 未合并前改号；已合并只增不改 |
| 移动端范围蔓延 | 工期失控 | 只读页与搜索 | 砍到只读概念页 |

### 9.2 缓冲

- K0 +30%：模型行为不稳定，预留第二次提示词尝试。
- K2 +20%：changeset 的预览/撤销边界容易漏。
- K3 +40%：综合质量与冲突准确率最不可控。
- K5 +20%：真机与导出回导。

### 9.3 变更控制

- 设计变更先改 [TECHNICAL](TECHNICAL.md)，再改本计划与验收；不允许只改代码不改文档。
- 迁移号只在合并前可改；合并后只增新迁移，不改旧迁移内容。
- 新需求先判断是否属于 v1 完成定义；不属于就进“后置清单”，不插入当前波次。
- 每个包的范围以卡片“目标”为准；顺手的重构不混入，另开小包。

### 9.4 开工前检查

> 本节是首轮开工时的检查清单，所列前置均已满足；勾选框保留原样。后续新增波次或迁移时仍需逐项复核。

- [ ] 确认当前 `SCHEMA_VERSION` 与四期迁移号冲突已处理。
- [ ] 确认工作树无其他会话未提交改动，或已隔离。
- [ ] 确认模型/预算可用；离线时只做 K0-2 与 K1-1 的代码与测试。
- [ ] 确认 TS/Rust 测试基线；Rust 若被 Xcode 许可阻塞，先解决再声称通过。
- [ ] 确认证据目录 `runs/knowledge-layer/` 可写，且不把书正文入库。

## 10. 文档维护

- 本计划的变更记在 [README](README.md) 变更记录；本文件只保留当前有效计划，不堆历史。
- 每波完成后：更新 §8 台账、在 [ACCEPTANCE](ACCEPTANCE.md) 补实际命令与结果、回写 [TECHNICAL](TECHNICAL.md) 的偏差（如有）。
- 状态行过期时以台账与证据为准；不把“设计完成”写成“已实现”。
