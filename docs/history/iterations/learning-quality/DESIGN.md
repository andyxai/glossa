# 学习质量专项：机制设计

- **状态**：v0.2（2026-11-09）。设计已实现并提交（`glossa@6eaf565`，迁移 78）；验收结果见 [ACCEPTANCE](ACCEPTANCE.md) 与 `runs/learning-quality/20261108/`。
- **范围**：只改复习、做题、章末、概念卡与统计五个既有动作；不加新页面。
- **事实基线**以本文 §1 的文件行号为准；行号是 2026-11-07 写作时的值，已随迁移与并行改动漂移，引用前回查。

## 1. 现状基线（已核代码）

| 能力 | 现状 | 证据 |
|---|---|---|
| 复习回忆门 | 已有「先回忆 → 显示答案 → 自评」，但判定完全靠自评 | `components/learning/LearningView.tsx:538-591` |
| 自评映射 | `remembered→Good`、`hazy→Hard`、`forgot→Again`，无 Easy | `packages/learning/src/review/fsrs.ts:29-35` |
| 自评证据 | `self_rating` 权重 0.5，参与掌握度聚合 | `packages/learning/src/mastery/model.ts:24-32` |
| 章末题序 | `chapterCheckQuestions` 返回 `[choice, choice, summary]` | `packages/learning/src/quiz/session.ts:193-200` |
| 章末生成 | 提示词强制恰好 1 道 summary；缺题会定向重试一次 | `packages/learning/src/quiz/contracts.ts:326-327`、`providers.ts:82-86` |
| 出题材料 | 一次只取当前章/选段的 excerpts | `apps/desktop/src/composition/phase3.ts:296-346` |
| 答错处理 | 写 `choice_incorrect`、跳回原文；无错因、无变式复测 | `apps/desktop/src-tauri/src/learning.rs:1628-1633`、`quiz/session.ts:147-178` |
| 作答表 | `quiz_answers` 只有 response/correct/score/confidence/rubric | `apps/desktop/src-tauri/src/db.rs:732-743` |
| 概念卡 | `definition`/`points_json` 由编译写入，无用户字段，无更新接口 | `db.rs:433-445`、`learning-api.ts:351-358` |
| 校准 | 无预测把握度；`confidence` 是评分置信度 | `db.rs:732-743`、`learning.rs:1591-1595` |
| 复习队列 | 支持 `bookId = null` 查全库，但没有混合编排 | `learning.rs:752-780` |
| 思维导图 | 无任何 mindmap/markmap 代码 | 全仓 grep 为空，见知识层 K1-4/K3-5 |

## 2. 原则

1. **提高提取质量，不加视图**。每一项都必须改变「用户做了什么动作」或「系统采到了什么证据」，而不是多一个页面。
2. **可选、可跳过、可退出**。回忆输入与校准都不能阻塞原有流程；跳过时行为与今天一致。
3. **判定只降不升，且最多降一档**。系统判定不能把用户自评抬高，也不能因为一次误判把「想起来了」直接打成「忘了」。
4. **证据必须可追溯**。任何影响掌握度的写入都带 `source_type`、`source_id` 与 CFI；无来源不写。
5. **不新建第二套调度**。复测是题目级的补充队列，最终仍由 FSRS 管概念级间隔。
6. **用户文本是用户数据**。用户定义/例子独立存储，不参与编译写事务，不默认送云端。

## 3. L1 回忆输入与判定

### 3.1 流程

```
概念名
  ↓
[可选] 用一句话写出定义/机制（8–200 字；不足 8 个有效字符视为跳过）
  ↓
系统判定：命中 / 部分 / 未命中（显示缺失要点）
  ↓
显示参考答案
  ↓
三档自评（判定结果同时可见）
  ↓
合成最终档位 → 写证据 → FSRS
```

- 不输入直接点「显示答案」：走现有流程，`source_type = 'review'`，不判定。
- 输入少于 8 个有效字符：视为跳过，不判定，不提示对错。
- 判定在本地完成；只有落在「部分」区间且用户开启 AI 时才调用一次模型复核。

### 3.2 确定性判定

参考文本 = 概念卡 `definition` + `points` 连接。用户文本与参考文本分别：

1. NFKC 归一化、转小写；
2. 去掉空白与标点；
3. 取字符二元组集合（中文与英文同法，不依赖分词）；
4. 计算 Jaccard 相似度 `s`。

| 区间 | 判定 | 置信度 | 说明 |
|---|---|---|---|
| `s ≥ 0.35` | 命中 | 0.8 | 覆盖了主要术语与关系 |
| `0.18 ≤ s < 0.35` | 部分 | 0.55 | 可能只是复述了名词；可选 AI 复核 |
| `s < 0.18` | 未命中 | 0.6 | 与参考文本几乎无重叠 |

- 阈值先按夹具校准，不追求语义级准确；宁可判「部分」，不要轻易判「未命中」。
- AI 复核只处理「部分」区间：给定义、要点、用户原文，要求输出 `hit|partial|miss` 与 0–1 置信度。模型失败或超预算时保留确定性结果，不报错。
- 缺失要点：对每个 `point` 单独算与用户文本的 Jaccard，`< 0.2` 视为缺失；按相似度升序取最多 3 条展示，只显示要点原文，不显示用户输入。
- 判定结果与相似度写进证据 `note`，便于以后换算法重放。

### 3.3 合成最终档位

自评档位 `self ∈ {forgot, hazy, remembered}`，判定 `verdict`：

- `hit`：最终 = 自评，不升级、不降级；
- `partial`：若自评为 `remembered` → `hazy`，否则等于自评；
- `miss`：若自评为 `remembered` → `hazy`；若为 `hazy` → `forgot`；`forgot` 保持。

即**判定只降不升，最多降一档**。用户仍可在看到判定后改自评；最终以点击提交时的自评为准，再套用上述规则。FSRS 调度必须用**最终档位**计算，不能用原始自评，否则会出现「日志写模糊、间隔按想起来算」的分裂。

### 3.4 证据写入

- 复用现有 `self_rating` 类型，不新增 `mastery_evidence.kind`（该列有 CHECK，改枚举要重建表）。
- 跳过时保持现状：`source_type = 'review'`（`learning.rs:1037-1040`），`confidence = 0.7`。
- 判定时 `source_type = 'recall_check'`，`source_id = review_logs.id`（与现有复习证据一致），`source_cfi` 取概念卡来源首个 CFI。
- `confidence`：命中 0.8、部分 0.55、未命中 0.6；若判定为命中但自评不是 `remembered`（判定与最终档位方向冲突），降为 0.5，避免用高置信判定放大相反的自评。
- `note` 存 JSON：`{"verdict":"partial","similarity":0.24,"self":"remembered","final":"hazy","chars":42}`。用户回忆原文不落库，只存长度与判定；需要留存原文时应由用户显式保存为笔记，本专项不默认保存。
- 权重不变（0.5）；本次改动只提高证据质量，不改模型参数。

### 3.5 失败与边界

- 概念卡没有定义/要点：不判定，直接走自评。
- 用户输入包含参考答案原文（复制粘贴）：判定会命中；不做防作弊，学习工具不假设对抗。
- 多语言：二元组对中英混排同样可用；不做翻译。
- AI 复核每天上限默认 20 次，计入现有 AI 预算守卫；离线时禁用。

## 4. L2 交错与变式

### 4.1 问法枚举

同一实体允许五种问法，存 `quiz_questions.form`：

| form | 问什么 | 例子 |
|---|---|---|
| `definition` | 它是什么 | 「X 的定义是什么？」 |
| `mechanism` | 它如何运作/为什么 | 「X 为什么会导致 Y？」 |
| `application` | 给新情境判断 | 「下列场景中，哪一个最符合 X？」 |
| `counterexample` | 哪个不符合/边界 | 「以下哪项不是 X 的例子？」 |
| `comparison` | 与相邻概念区分 | 「X 与 Y 的关键差别是？」 |

- `variant_of` 记录被变式的原题 id；原题可为空。
- 生成时要求：同一实体的题不得同 form；`stem_hash` 已存在则丢弃（复用现有质量门槛）。
- 每道题仍必须过现有校验：4 个互异选项、1 个正确、至少 1 个有效 CFI。

### 4.2 混合回顾编排

一次 5 题，约束：

1. 至少覆盖同一本书的 3 个章节；跨书混合留给知识层 K4 的领域复习（`quiz_sets.book_id` 为 NOT NULL，本专项不为此重建表）；
2. 同一实体不超过 2 题；
3. 相邻两题不来自同一章节；
4. 至少 1 题是 `application` 或 `counterexample`（若生成成功）；
5. 候选题优先取「薄弱/到期/最近错题」，剩余名额随机补未检验概念；
6. 给定 seed 时结果确定，便于测试。

编排纯函数放 `packages/learning/src/quiz/mixed.ts`，不碰 IO。UI 入口放学习页「开始混合回顾」，复用现有 `review` 模式与 `quiz_sets.kind = 'review'`，不改 CHECK 枚举。

### 4.3 生成请求扩展

`QuizGenerateRequest` 增加可选字段：

```ts
interface VariantRequest {
  entityId: string
  name: string
  definition: string
  points: string[]
  forms: QuestionForm[]        // 本次要覆盖的问法
  avoidStemHashes: string[]    // 已出过的题干
  sourceCfis: string[]
}
```

- 混合生成按实体分批请求，每批 1–2 题，避免一次塞太多材料。
- 提示词在现有规则后追加：为每个实体选不同问法、不得与 `avoidStemHashes` 同义重复、必须引用材料 CFI。
- 生成失败时降级：用该实体既有 approved 题补位；仍不足则减少题量并明示，不编题。

## 5. L3 错题归因与变式复测

### 5.1 错因

`attribution` 五类，作答后一行 chips，点一下即可，不阻塞「下一题」：

| 值 | 文案 | 用途 |
|---|---|---|
| `concept_confusion` | 概念混淆 | 优先生成 comparison 变式 |
| `detail_forget` | 细节遗忘 | 优先生成 definition/mechanism |
| `misread` | 审题偏差 | 变式保留原形式，换题干措辞 |
| `guess` | 猜的 | 答对时证据 `confidence` 写 0.5（现有作答为 1.0），不额外加负证据；答错不受影响 |
| `unclear` | 说不清 | 默认变式，不特化 |

`attribution_note` 可空，最多 200 字。错因只存 `quiz_answers`，不回写题目；只允许选择题答错时写入，答对时传值应被拒绝或忽略（以 Rust 校验为准）。

### 5.2 复测状态机

```
答错（选择题）
  → 若该实体已有 open 复测：重置 streak=0，due=now+2d
  → 否则新建 open：streak=0，due=now+2d
变式答对
  → streak+1
  → streak ≥ 2：closed
  → 否则 due=now+3d
变式答错
  → streak=0，due=now+2d
```

- 复测题是**新题**：同实体、按错因选 form、`variant_of` 指向原题；不复用原题干。
- 复测作答照常写 `choice_correct/incorrect`（`source_type='variant_retest'`），掌握度正常更新；FSRS 卡片仍只在常规复习提交时改期，复测不单独改 `due_at`，避免第二套调度。
- 关闭复测不删除 FSRS 卡片，也不删除历史证据。

### 5.3 队列合并

- 学习页复习队列 = 到期复测（最多 2 张/天）+ FSRS 到期卡。
- 每日上限按「当天已作答的复测数」计：加载队列时统计 `retest_items.last_answered_at >= 当日 0 点` 的行数，达到 2 后不再追加复测；只展示未作答的不算。
- 复测排在最前，但受每日总数上限约束；用户暂停书籍时一并暂停。
- 变式生成失败或离线：退回该概念卡的普通复习，复测保持 open，不记失败。
- 连续两周未完成的复测不累积成山：超过 7 天仍 open 的，置 `stale = 1`，退出复测队列、按普通复习处理，记录仍保留；用户重新答错可清除 stale 并重置 `due_at`。扫描在加载学习页队列时顺带执行一次，不新增后台任务。

## 6. L4 章末顺序

- `chapterCheckQuestions` 返回顺序改为 `[summary, choice, choice]`；不足时仍保证总结在前。
- 前端章节关卡先显示「合书用一句话总结本章」，提交后再出两道选择题；总结可跳过，跳过不阻塞。
- 生成提示词不变（仍要求恰好 1 道 summary），只改会话顺序与 UI。
- 总结提交前不渲染选择题干与选项，避免提示；返回上一题时保持已提交状态。
- 若模型漏掉 summary：退回「2 选择」，并在关卡上标「本次无总结题」，不假装完成。

## 7. L5 我的定义 / 我的例子

### 7.1 存储

独立表，编译永不写：

```sql
CREATE TABLE concept_card_notes (
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    definition TEXT,
    example TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (entity_id, book_id)
);
```

- 不放 `concept_cards`：那张表按版本插入，重编译会产生新版本，用户字段会被版本语义带偏。
- 空字符串视为清空并删除行；不保留空行。
- 备份与同步按用户数据走；知识包导出默认不带（包是 AI 产物），导出用户数据时带上。

### 7.2 交互

- 概念详情与复习答案区都可编辑；失焦或 800ms 防抖保存，显示「已保存」。
- 复习时并排显示：左「AI 定义」、右「我的定义」；没有用户内容时显示一行引导，不占大块空白。
- 可选「对比」动作：把两者一起交给 AI 指出差异；默认关闭，需显式点击，计入预算。
- 用户笔记不参与掌握度，不作为证据。

## 8. L6 把握度校准

- 作答前（选择题提交前 / 复习翻答案前）选三档：`有把握`、`一般`、`在猜`，映射 0.9 / 0.6 / 0.3。
- 存储：`quiz_answers.predicted_confidence`、`review_logs.predicted_confidence`（迁移 78 加列）。
- 结果页显示：预测 ≥0.8 且答错 → 「高估」；预测 ≤0.35 且答对 → 「低估」；其余「基本准」。
- 统计：学习页给「高估 N 次 / 低估 M 次」，按书与全库；不计算复杂分数，先让用户看见偏差。
- 校准值**不参与** FSRS 与掌握度权重；后续是否使用由数据决定。

## 9. 与知识层的边界

| 事项 | 归属 | 说明 |
|---|---|---|
| 领域掌握视图、领域筛选复习 | 知识层 K4 | 本专项只改概念级证据与复测，不碰领域聚合 |
| 书级/领域级思维导图 | 知识层 K1-4、K3-5 | 本专项不做第三种图 |
| 概念页跨书对照 | 知识层 K1-2 | 用户笔记按 `(entity_id, book_id)` 存，可与对照共存 |
| 领域页引用学习证据 | 知识层 K4-1 | 消费本专项产生的证据，不重复实现 |
| 实体合并/拆分 | 知识层 K4-3 | 合并时笔记随主实体迁移；同书两边都有笔记则不覆盖，提示用户选择；拆分不自动复制笔记 |

## 10. 迁移 78

```sql
ALTER TABLE quiz_answers ADD COLUMN predicted_confidence REAL;
ALTER TABLE quiz_answers ADD COLUMN attribution TEXT;
ALTER TABLE quiz_answers ADD COLUMN attribution_note TEXT;
ALTER TABLE quiz_questions ADD COLUMN form TEXT;
ALTER TABLE quiz_questions ADD COLUMN variant_of TEXT;
ALTER TABLE review_logs ADD COLUMN predicted_confidence REAL;
ALTER TABLE review_logs ADD COLUMN verdict TEXT;

CREATE TABLE retest_items (
    id TEXT PRIMARY KEY,
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
    source_question_id TEXT REFERENCES quiz_questions(id) ON DELETE SET NULL,
    source_attempt_id TEXT REFERENCES quiz_attempts(id) ON DELETE SET NULL,
    due_at INTEGER NOT NULL,
    streak INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('open','closed')) DEFAULT 'open',
    stale INTEGER NOT NULL DEFAULT 0,
    last_answered_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX idx_retest_due ON retest_items(status, stale, due_at);
CREATE INDEX idx_retest_entity ON retest_items(entity_id, status);

CREATE TABLE concept_card_notes (
    entity_id TEXT NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    definition TEXT,
    example TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (entity_id, book_id)
);
```

- 只加列、加表，不改既有 CHECK；`attribution`、`verdict`、`form` 在 Rust 侧校验枚举。
- `SCHEMA_VERSION` 曾升到 78；此后 79 编译发布、80 长尾格式、82 合集、83 学习项目、84 阅读项目依次落地，当前为 **84**。本专项的迁移 78 已合入主链。
- 旧库升级后 `retest_items`、`concept_card_notes` 为空，不影响既有行为。

## 11. 不变量与失败模式

**不变量**

1. 跳过回忆/校准/错因时，流程与今天一致。
2. 判定只降不升，最多一档；最终档位写入 `review_logs.rating`，自评与判定另存。
3. 所有影响掌握度的写入带来源；复测关闭不删 FSRS 卡。
4. 编译事务不触碰 `concept_card_notes`。
5. 混合与变式题必须过现有质量门槛；无 CFI 的题不得进入会话。

**失败模式**

| 失败 | 处理 |
|---|---|
| 判定误杀（用户写对但相似度低） | 最多降一档；显示判定依据；用户可改自评 |
| 用户复制答案 | 判定命中；不防作弊，产品不假设对抗 |
| AI 复核超时/超预算 | 保留确定性结果，不阻塞 |
| 变式生成失败 | 用既有题补位；不足则减题量并说明 |
| 复测积压 | 每天最多 2 张；7 天未完成降级为普通复习 |
| 用户笔记与重编译冲突 | 物理隔离，编译无写路径 |
| 迁移号被占 | 78 起顺延；不跳号，按升序合并 |
