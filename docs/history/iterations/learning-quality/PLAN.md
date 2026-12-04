# 学习质量专项开发计划

- **状态**：v0.4（2026-11-09）。LQ-0～LQ-10 已实现并随 `glossa@6eaf565` 提交，迁移 78 已在主链；自动验收 2026-11-08 通过（learning 包 TS 163 + Rust 定向 18），真机 UI 走查与真实模型出题质量仍属人工/在线证据，见 §8 台账与 [ACCEPTANCE §1.3](ACCEPTANCE.md#13-已取证与未取证2026-11-08)。
- **总估时**：约 23 人日（±30%），按人日算，不承诺日历日期。
- **用法**：每次开工读本包卡片与 [DESIGN](DESIGN.md) 对应章节；合并前按 [ACCEPTANCE](ACCEPTANCE.md) 取证；合并后更新 §8 台账。
- **口径**：只管施工顺序与完成判定，不重复产品范围；范围见 [README](README.md)。

## 1. 推进原则

1. 先补证据质量，再加机制。LQ-1/2 没跑通前不做交错与复测。
2. 不碰数据库的包先做，避免等迁移链。LQ-0～LQ-3 可在知识层 74–77 合并前完成。
3. `db.rs` 与 `learning.rs` 同一时段只设一个所有者；迁移 78 先合并，再改依赖它的命令。
4. 所有生成题仍走现有质量门槛；不为新机制降低来源与选项要求。
5. 每个包先写失败用例，再写实现；判定阈值、复测状态机必须有纯函数测试。
6. 子任务不提交、不建分支；i18n、路由、`package.json` 测试清单由主 agent 合并。

## 2. 关键路径

```
LQ-0 基线/夹具
  ├─► LQ-1 回忆输入与判定 ─► LQ-2 保守评分 ─► LQ-4 变式生成 ─► LQ-5 混合编排
  ├─► LQ-3 章末顺序                                └─► LQ-6 错因 ─► LQ-7 复测调度
  └─► 迁移 78（LQ-4 所有者） ─► LQ-8 用户笔记
                               └─► LQ-9 校准
全部 ─► LQ-10 验收脚本与报告
```

- LQ-3 与 LQ-1 可并行：前者只动 `quiz/session.ts` 与 `QuizPanel`，后者动 `review/` 与 `LearningView`。
- LQ-8 只动 `concept_card_notes` 与 `KnowledgePanel`，可与 LQ-6/7 并行，但共用 `db.rs` 时串行合并。
- 知识层 K4 依赖本专项的证据与复测结论，不反向依赖。

## 3. 里程碑

| 里程碑 | 包含 | 进入条件 | 完成证据 |
|---|---|---|---|
| M1 证据质量 | LQ-0、LQ-1、LQ-2 | 无 | 判定夹具通过；跳过路径回归通过；证据 note 可回放 |
| M2 章末顺序 | LQ-3 | 无 | 总结题为第一题；提交前无选择题干 |
| M3 变式与复测 | LQ-4～LQ-7 | 迁移 78 合并 | 5 题混合满足约束；错题 2 天后复测；连续两次关闭 |
| M4 笔记与校准 | LQ-8、LQ-9 | 迁移 78 | 两次重编译后笔记仍在；高估/低估可显示 |
| M5 验收收口 | LQ-10 | M1–M4 | 脚本与人工清单全绿，报告落 `runs/learning-quality/` |

## 4. 工作包卡片

> 以下卡片是开工时的施工口径（2026-11-07），现已全部落地；「完成」段写的是当时的验收条件，不是当前状态。当前状态以 §8 台账为准。

### LQ-0 基线与夹具（1 人日）

**目标**：把今天的复习与章末行为固化成可回归的夹具。

**步骤**

1. 记录 `SCHEMA_VERSION`、TS/Rust 测试基线；确认工作树是否有其他会话改动。
2. 选 1 本书、3 个概念、2 个章节，导出：概念卡定义与要点、复习自评结果、章末 3 题。
3. 给 30 条「用户回忆文本 → 人工判定」标注，作为 LQ-1 的夹具；覆盖命中、部分、未命中、跑题、复制原文。
4. 给 10 道错题标注预期错因与变式形式，作为 LQ-4/LQ-6 夹具。

**文件**：`runs/learning-quality/20261107/`（不入库）、测试夹具放 `packages/learning/src/review/__fixtures__/`（若仓库惯例允许）或测试文件内联。

**完成**：夹具可被单测直接引用；不依赖真实 LLM；不把书正文入库。

### LQ-1 回忆输入与判定（3 人日）

**目标**：复习时可选写一句话，系统给命中/部分/未命中，并显示缺失要点。

**前置**：LQ-0 的 30 条标注。

**步骤**

1. `packages/learning/src/review/recall.ts`：归一化、字符二元组、Jaccard、阈值判定、返回 `{verdict, similarity, confidence}`。
2. 相似度与阈值测试：30 条夹具，命中/部分/未命中三类的误判逐条断言；空文本、过短、纯符号、中英混排。
3. `LearningView.tsx`：答案区加 8–200 字输入框与「判定」按钮（不足 8 个有效字符视为跳过）；判定后显示命中/部分/未命中与最多 3 个缺失要点（按 points 逐条相似度排序）。
4. 跳过路径：不输入直接「显示答案」，行为与今天一致；不改 `rate()` 的调用参数。
5. 判定结果暂不写库（LQ-2 才接证据），先在前端状态里验证交互。

**文件**：`packages/learning/src/review/recall.ts`、`recall.test.ts`、`index.ts`、`apps/desktop/src/components/learning/LearningView.tsx`、`learning.css`、i18n 文案。

**验证**

```bash
npm test -w @glossa/learning
npm run typecheck
```

夹具通过率 ≥ 80%（按 30 条人工标注），且「未命中」不出现把明显正确答案判成未命中的样例。

**完成**：不输入时流程不变；输入时 300ms 内出判定；无 AI 调用。

**回滚**：删除输入框与判定调用，保留纯函数；不影响评分。

### LQ-2 保守评分与证据（1 人日）

**目标**：判定与自评合成最终档位，证据里保留两者。

**前置**：LQ-1。

**步骤**

1. `packages/learning/src/review/recall.ts` 增加 `finalRating(self, verdict)`：命中不降；部分最多降到 `hazy`；未命中最多降一档。
2. `LearningView.tsx` 在判定后展示最终档位提示；用户改自评后重新计算；`scheduleReview` 与 `rate()` 都用最终档位，不用原始自评。
3. `rate()` 传入 `sourceType: 'recall_check'`、`note` JSON（verdict/similarity/self/final/chars）与判定置信度；命中但自评非 `remembered` 时置信度降为 0.5；跳过时保持 `review` 与现有 0.7。
4. 单测：9 种组合（3 自评 × 3 判定）全覆盖；`forgot + hit` 保持 `forgot`，`remembered + miss` 降到 `hazy`。

**文件**：`recall.ts`、`recall.test.ts`、`LearningView.tsx`、`apps/desktop/src-tauri/src/learning.rs`（若需透传 source_type，只做参数校验，不改表）。

**验证**

```bash
npm test -w @glossa/learning
npm run typecheck
```

**完成**：最终档位只降不升且最多一档；`review_logs.rating` 存最终档；证据 `note` 可解析。

**回滚**：`finalRating` 恒等返回自评，行为回到今天。

### LQ-3 章末先总结（1 人日）

**目标**：章末第一题是合书总结，提交前看不到选择题。

**前置**：无。

**步骤**

1. `chapterCheckQuestions` 改为 `[summary, ...choices]`；无 summary 时退回选择题并返回 `missingSummary` 标记。
2. `QuizPanel.tsx`：总结题渲染为文本框 + 提交；未提交前不渲染后续题干与选项；允许「跳过总结」。
3. 生成提示词不改；沿用现有 summary rubric 评分。
4. 更新 `session.test.ts`：断言第一题类型、无 summary 的回退、顺序不因输入顺序改变。

**文件**：`packages/learning/src/quiz/session.ts`、`session.test.ts`、`apps/desktop/src/components/quiz/QuizPanel.tsx`、i18n。

**验证**

```bash
npm test -w @glossa/learning
npm run typecheck
```

**完成**：20 次夹具运行第一题均为 summary；跳过总结仍能完成选择题；无 summary 时有明示。

**回滚**：恢复 `[choices, summary]` 顺序，UI 无需回滚。

### LQ-4 变式生成与迁移 78（3 人日）

**目标**：同概念可生成不同问法，题目带 `form` 与 `variant_of`；迁移 78 落地。

**前置**：知识层 74–77 已合并；`db.rs` 无其他所有者。

**步骤**

1. 写迁移 78（DESIGN §10）：加列、建 `retest_items`、`concept_card_notes`。当时会把 `SCHEMA_VERSION` 从 77 升到 78；当前链已到 84，迁移 78 未再改动。
2. `QuizGenerateRequest` 增加 `variants` 可选数组（DESIGN §4.3）；保持旧调用方兼容。
3. `buildQuizPrompt` 增加问法与避重段；`validateGeneratedQuestions` 校验 `form` 枚举、`variant_of` 引用存在、`stem_hash` 不与 `avoidStemHashes` 重复。
4. `phase3.ts` 按实体分批请求，把 `form/variant_of` 落库；生成失败降级到既有 approved 题。
5. 测试：5 个实体 × 3 种问法，至少 3 种 form；同实体无重复 form；无 CFI 题被拒。

**文件**：`apps/desktop/src-tauri/src/db.rs`、`packages/learning/src/quiz/contracts.ts`、`providers.ts`、`quiz/schema.ts`、`apps/desktop/src/composition/phase3.ts`。

**验证**

```bash
npm test -w @glossa/learning
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
```

**完成**：v77 快照升级到 78 表齐全（v73→78 只作临时 SQL 验证，不合入）；旧出题调用不传 `variants` 时行为不变；变式题全部过质量门槛。

**回滚**：迁移只增不改，不回滚；关闭变式入口即可停用。

### LQ-5 混合回顾编排（2 人日）

**目标**：一次 5 题跨章节混合，约束可测。

**前置**：LQ-4。

**步骤**

1. `packages/learning/src/quiz/mixed.ts`：输入候选（entity/chapter/due/weak/form），输出 5 题；实现 §4.2 的 6 条约束；支持 seed。
2. 单测：覆盖 3 章、同实体 ≤2、相邻不同章、至少 1 道应用/反例题、候选不足时的降级。
3. 学习页加「混合回顾」入口；复用 `startQuizRun` 的 review 模式与 `quiz_sets.kind='review'`。
4. 空态：没有足够到期/薄弱概念时提示「先读一章或做一次检验」，不虚假凑题。

**文件**：`packages/learning/src/quiz/mixed.ts`、`mixed.test.ts`、`apps/desktop/src/components/learning/LearningView.tsx`、`composition/phase3.ts`。

**验证**

```bash
npm test -w @glossa/learning
npm run typecheck
```

**完成**：夹具 20 次编排全部满足约束；只做单本书跨章（跨书归知识层 K4）；没有新枚举值。

**回滚**：隐藏入口，保留纯函数。

### LQ-6 错因采集（2 人日）

**目标**：答错后一行 chips 记录错因，进入作答复盘。

**前置**：LQ-4（迁移 78）。

**步骤**

1. `quiz_answers` 写入 `attribution`、`attribution_note`；Rust 校验枚举；`guess` 且答对时证据 `confidence = 0.5`。
2. `QuizPanel.tsx` 答错时显示 5 个 chips；默认不选，点「下一题」不阻塞；选择后立即持久化。
3. 复盘区展示错因；统计页按错因计数。
4. 测试：非法枚举被拒；重复提交同题不重复写（幂等）。

**文件**：`apps/desktop/src-tauri/src/learning.rs`、`quiz_answers` 相关查询、`QuizPanel.tsx`、`i18n`。

**验证**

```bash
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
npm run typecheck
```

**完成**：错因可选、可空、不可伪造；答错不因未选错因被卡住。

**回滚**：隐藏 chips；列保留。

### LQ-7 复测调度（3 人日）

**目标**：错题 2 天后出同考点变式，连续两次答对关闭。

**前置**：LQ-4、LQ-6。

**步骤**

1. `learning.rs`：`retest_enqueue`、`retest_due_list`、`retest_apply`；实现 §5.2 状态机；每次复测作答更新 `last_answered_at`；全部事务写入。
2. 队列合并：到期复测排最前；按 `last_answered_at` 统计当天已答数，最多 2 张；暂停书籍一并暂停；7 天未完成置 `stale = 1` 并退出复测队列，再次答错时清除。
3. 变式题生成：按错因选 form，`variant_of` 指向原题；离线或失败退回普通复习且保持 open。
4. 测试：答错建行；已有 open 不重复建；答对一次 +3 天；两次关闭；再错重置；stale 退出与复活；每日上限；幂等。

**文件**：`apps/desktop/src-tauri/src/learning.rs`、`db.rs`（仅查询）、`packages/learning/src/review/retest.ts`、`LearningView.tsx`。

**验证**

```bash
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
npm test -w @glossa/learning
```

**完成**：状态机 6 条路径全部有用例；复测不影响 FSRS 卡片存在；跨天行为用注入时间测试。

**回滚**：停止发复测；队列回到纯 FSRS。

### LQ-8 我的定义 / 我的例子（3 人日）

**目标**：用户可写自己的定义与例子，重编译不覆盖。

**前置**：迁移 78。

**步骤**

1. Rust：`concept_note_get/set/delete`，空串删除；`(entity_id, book_id)` 唯一。
2. `KnowledgePanel.tsx` 概念详情加两个文本框，800ms 防抖保存与「已保存」状态。
3. 复习答案区并排显示 AI 定义与我的定义；无笔记时显示一行引导。
4. 导出：用户数据导出包含该表；知识包导出不含。
5. 测试：保存→重编译两次→读回一致；空串删除；不存在实体报错。

**文件**：`db.rs`（查询）、`learning.rs` 或新 `concept_notes.rs`、`KnowledgePanel.tsx`、`LearningView.tsx`、导出模块。

**验证**

```bash
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
npm run typecheck
```

**完成**：重编译不覆盖；导出/恢复一致；无笔记不显示空块。

**回滚**：隐藏入口；表保留。

### LQ-9 把握度校准（2 人日）

**目标**：答前预测、答后显示高估/低估。

**前置**：LQ-4（迁移 78）。

**步骤**

1. 选择题提交前加三档 chips；复习翻答案前加同样三档；值写 `predicted_confidence`。
2. 结果页计算高估/低估/基本准；学习页统计次数。
3. 不参与 FSRS 与掌握度；不改任何权重。
4. 测试：三档映射；边界（0.8/0.35）；未选时不写、不显示。

**文件**：`QuizPanel.tsx`、`LearningView.tsx`、`learning.rs`、`learning-api.ts`、`i18n`。

**验证**

```bash
npm run typecheck
(cd apps/desktop/src-tauri && cargo test --quiet --features ai,local-infer)
```

**完成**：预测可空；统计按书与全库；不改变调度结果。

**回滚**：隐藏 chips；列保留。

### LQ-10 验收脚本与报告（2 人日）

**目标**：把质量门变成可重复命令。

**步骤**

1. 夹具：30 条回忆标注、20 道变式、10 个错题状态机路径、3 次重编译笔记保留。
2. 新增 `scripts/acceptance-learning.sh`，分五段：回忆判定、章末顺序、混合/变式、归因复测、笔记/校准。
3. 报告落 `runs/learning-quality/<日期>/`；失败能定位到包。
4. 回归：`npm test`、`npm run typecheck`、`node scripts/check-boundaries.mjs`、`acceptance-phase3.sh`。

**文件**：`scripts/acceptance-learning.sh`、`tools/eval/learning/`、测试夹具。

**完成**：脚本全绿；随机抽 5 条判定人工复核；不通过时退出码非零。

**回滚**：脚本独立，不影响产品。

## 5. 迁移与合并顺序

> 下表为 2026-11-07 的计划口径，已按 2026-11-09 的代码回写落地状态；当前 `SCHEMA_VERSION = 84`。

| 迁移 | 归属 | 内容 | 状态 |
|---|---|---|---|
| 72–73 | 助手运行时 | threads/checkpoints/profile | 已落地 |
| 74 | 知识层 K0-2 | FTS + 索引状态 | 已落地 |
| 75–76 | 知识层 K2-1 | 领域、书单、领域页 | 已落地 |
| 77 | 知识层 K2-4 | 变更单、冲突 | 已落地 |
| 78 | 本专项 LQ-4 | 学习质量列与两张表 | 已落地（`6eaf565`） |
| 79 | 编译发布 | 编译单元产物与活动版本 | 已落地 |
| 80 | 长尾格式 | MOBI/AZW3/FB2/FBZ/CBZ | 已落地 |
| 81 | — | 空号，不可补写 | — |
| 82 | 合集 | `collections` | 已落地 |
| 83 | 学习项目 | `learning_projects` | 已落地 |
| 84 | 阅读项目 | `projects` | 已落地 |
| 85 | 四期 | 同步 | 未落地 |

- `migrate()` 只执行 `current < version`；先到高号会让低号迁移永久跳过。必须按升序合并。
- 新增迁移从 **86** 起按升序分配；开工前回查 `SCHEMA_VERSION`，不跳号。

## 6. 文件所有权

| 时段 | 可并行 | 不可并行的文件 | 规则 |
|---|---|---|---|
| Q0 | 无 | — | 只读基线，不改代码 |
| Q1 | LQ-1、LQ-3 | `LearningView.tsx` 归 LQ-1；`QuizPanel.tsx` 归 LQ-3 | 两个面板文件不同，可并行 |
| Q2 | LQ-4 先，LQ-5/6/7/9 后 | `db.rs`、`learning.rs` 归 LQ-4 首轮；迁移合并后再分配 | 每个包只改自己命令与 UI |
| Q2 | LQ-8 可与 LQ-6/7 并行 | `KnowledgePanel.tsx` 归 LQ-8 | 共用 `db.rs` 时串行合并 |
| Q4 | 无 | `scripts/*` 归 LQ-10 | 最后合并 |

子任务不提交、不建分支；共享装配文件（i18n、`package.json` 测试清单、导出路由）由主 agent 合并。新增前端测试必须登记到 `apps/desktop/package.json` 的 test 脚本列表。

## 7. 前两周清单（相对工作日，不承诺日期）

> 这是开工时的两周清单（历史），条目已全部完成；保留用于回溯，未勾选不代表当前待办。当前状态见 §8。

### 第 1 天：基线

- [ ] 记录 `SCHEMA_VERSION`、TS/Rust 基线；确认其他会话改动。
- [ ] 导出 1 本书 3 概念 2 章节的复习与章末夹具。
- [ ] 完成 30 条回忆文本标注与 10 道错题标注。

### 第 2–4 天：LQ-1 判定

- [ ] 写 `recall.ts` 与 30 条单测；调阈值到 ≥80% 一致。
- [ ] 接 `LearningView` 输入框、判定展示、跳过路径。
- [ ] 跑 `npm test -w @glossa/learning`、`npm run typecheck`。

### 第 5 天：LQ-2 保守评分

- [ ] 9 种组合单测；接证据 `source_type/note`。
- [ ] 手测：输入正确内容但点「忘了」仍按忘了；输入跑题但点「想起来了」降到模糊。

### 第 6 天：LQ-3 章末顺序

- [ ] 改 `chapterCheckQuestions` 与 `QuizPanel`；补 summary 缺失回退。
- [ ] 手测：第一题是总结，提交前看不到选项。

### 第 7 天：里程碑 M1/M2 复盘

- [ ] 按 ACCEPTANCE 取证据；更新台账；决定是否进入 Q2。
- [ ] 若迁移链仍未就绪，继续补 LQ-5 的纯函数与夹具，不动数据库。

### 第 8–10 天：LQ-4 迁移与变式

- [ ] 确认 74–77 已合并；写迁移 78（当时把 `SCHEMA_VERSION` 升到 78，当前为 84）。
- [ ] 扩展生成请求与校验；v73 快照升级测试。
- [ ] 跑 Rust/TS 测试；记录 Xcode 许可等环境阻塞，不写「通过」。

## 8. 进度台账

| 波次 | 包 | 状态 | 证据路径 | 遗留 |
|---|---|---|---|---|
| Q0 | LQ-0 基线与夹具 | 已完成 | `review/recall.test.ts`（30 条标注）；`quiz/wrong-fixtures.test.ts`（10 道错题）；`runs/learning-quality/20261107/baseline.md` | 真实模型判定质量未抽检 |
| Q1 | LQ-1 回忆判定 | 已完成 | `review/recall.ts` + 用例；`LearningView` 判定区 | 无 |
| Q1 | LQ-2 保守评分 | 已完成 | `finalRating` 只降一档 + 用例；`recall_check` 证据 | 无 |
| Q2 | LQ-3 章末顺序 | 已完成 | `quiz/session.ts` `chapterCheckQuestions`；`QuizPanel` | 无 |
| Q2 | LQ-4 变式与迁移 78 | 已完成 | `quiz/mixed.ts` 变式 form；迁移 78 `form/variant_of`（已合入，当前 schema 84） | 无 |
| Q2 | LQ-5 混合编排 | 已完成 | `quiz/mixed.ts` `planMixedReview` + 用例 | 无 |
| Q2 | LQ-6 错因采集 | 已完成 | `attribution.ts`；`learning.rs` attribution 3 用例；错因 UI | 无 |
| Q2 | LQ-7 复测调度 | 已完成 | `retest.ts`；`learning.rs` retest 5 用例；变式复测区 | 无 |
| Q3 | LQ-8 用户笔记 | 已完成 | `concept_notes.rs`（9 用例，独立表） | 无 |
| Q3 | LQ-9 校准 | 已完成 | `calibration.ts`；`learning.rs` calibration 1 用例；复习翻答案前 chips + 学习页校准卡；`QuizPanel` 提交前 chips + 结果页高估/低估/基本准 | 单次会话题量常少于 5，统计会明示「样本不足」 |
| Q4 | LQ-10 验收脚本 | 已完成 | `acceptance-learning.sh` 实跑全绿（TS 163 + Rust 定向 18）；报告 `runs/learning-quality/20261108/report.md` | 真机/真实模型出题质量未覆盖；§4 快照库迁移验收未执行 |

状态只用「未开工 / 实施中 / 待验收 / 已完成 / 阻塞」；不写未发生的完成状态。

## 9. 风险、缓冲与变更控制

| 风险 | 影响 | 对策 |
|---|---|---|
| 判定误杀 | 用户不信任 | 只降一档；展示缺失要点；可改自评；阈值保守 |
| 回忆输入增加摩擦 | 复习完成率下降 | 可选、1 句话、可跳过；先小范围观察 |
| 变式题质量差 | 复测无意义 | 沿用来源/选项门槛；同实体不同 form；人工抽检 |
| 复测积压 | 复习负担 | 每天最多 2 张；7 天降级；可暂停 |
| 迁移 78 抢号 | 低号迁移被跳过 | 74–77 先合并；开工前回查；不跳号 |
| 用户笔记被覆盖 | 数据丢失 | 独立表；编译无写路径；导出回归 |
| 范围蔓延 | 工期失控 | 不加新页面；不做领域/思维导图；不换 FSRS |
| AI 成本 | 闭环不可持续 | 判定本地优先；AI 只复核「部分」；每日上限 |

缓冲：23 人日含约 20% 缓冲；若 Q2 迁移受阻，先交 Q1+M2，不把半成品入口放出去。

变更控制：

- 改迁移号或表结构：先改本文与 DESIGN §10，再写迁移。
- 改判定阈值：必须同时更新 30 条夹具与 ACCEPTANCE 指标。
- 改评分规则：必须有 9 种组合用例，且不改变「只降不升、最多一档」。

## 10. 文档维护

- 每个包合并后更新 §8；证据路径写 `runs/learning-quality/<日期>/<包>/`。
- 里程碑完成时回写 [README](README.md) 的变更记录。
- 与知识层的交叉点（K4、思维导图）只留指针，不复制设计。
