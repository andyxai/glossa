# Glossa 助手扩召回设计（含 trace 埋点）

- 状态：设计稿，未施工
- 日期：2026-11-09
- 范围：桌面端问答图（`packages/assistant` + `apps/desktop`），不含移动端与知识编译本身
- 关联：[assistant-trace-and-evolution.md](assistant-trace-and-evolution.md)、[assistant-optimization-plan.md](assistant-optimization-plan.md)、`docs/project/assistant/TECHNICAL_DESIGN.md` §11

## 0. 结论

当前“扩大范围”没有落地，不是提示词问题，是三条链路各断了一截：

1. **范围参数没被使用**：`ChatRecallInput.scope` 有定义，宿主实现 `recall: async ({ query, limit })` 根本没接（`phase2.ts:3210`）。
2. **召回只跑一次**：图是 `recall → agent → verify → commit`，`verify` 没有回边（`graphs/chat/graph.ts:148`–`157`）。
3. **wiki 命中会短路原文检索**：有知识页就直接返回，原文片段一条都不查（`phase2.ts:3217`–`3221`）。

本设计用两层机制补上，且都不让模型决定“要不要扩大”：

- **回答前：确定性召回阶梯**。按“段落 → 本章 → 全书（不超过已读位置）”逐级扩大，最多 3 次本地检索，不增加模型调用。
- **回答后：无依据补检重答**。仅当回答明确说“没检索到依据”时，扩大一次并替换这条回答；最多 1 次，额外模型调用 ≤3。

Trace 不是另起一套：扩召回沿用 [assistant-trace-and-evolution.md](assistant-trace-and-evolution.md) 的 `assistant_runs` / `assistant_run_events`，本文只补召回相关字段、事件与分析口径。正常 trace 不存问题原文与片段正文，只存哈希、数量、耗时、判定。

**明确不做**：让模型自己决定扩召回；自动从“问整本”跨到“问全库”；无依据之外的自动重答；用 LLM 改写查询。

---

## 1. 现状与缺口

| 事实 | 证据 | 影响 |
|---|---|---|
| 检索范围只有 `bound`，没有 `scope` 窗口 | `searchText` 只按 `beyondBound` 过滤（`phase2.ts:2526`–`2549`） | “问这段 / 问本章 / 问整本”实际都在检索“已读范围”，段落与章节范围是假的 |
| `scope` 入参在宿主被丢弃 | `recall: async ({ query, limit })`（`phase2.ts:3210`）；端口定义在 `ports.ts:13`–`18` | 图传了范围也没人用 |
| wiki 命中即返回 | `if (wiki.length > 0) return ...`（`phase2.ts:3217`–`3221`） | 知识页有标题命中时，原文证据完全缺席，最容易出现“知道概念但引不到原文” |
| 召回只跑一次 | `recall → agent` 单边（`graphs/chat/graph.ts:154`） | 0 条或弱相关片段也直接进回答，没有第二次机会 |
| 引用校验不回边 | `verify → commit`（`graph.ts:156`）；`verdict` 在 `citations.ts:240`–`247` 算出但不展示 | 校验只能标“未溯源”，不能触发补检 |
| 检索提示只允许 2–3 次工具调用 | `injection.ts:11` | 模型自己扩检的次数与预算都受限，不能替代确定性阶梯 |
| 段落上下文只作为 system 消息注入，不是可引用片段 | `phase2.ts:2836`–`2861` | “问这段”时模型看得见上下文，却无法用 `[S1]` 引它 |

结论：先修“范围窗口 + wiki/原文合并 + 回答前阶梯”，这三项不需要模型参与，收益最大；补检重答作为第二层，只在明确无依据时触发。

---

## 2. 目标与非目标

### 2.1 目标

1. `scope` 真正生效：段落 / 本章 / 整本 / 全库各自有明确窗口。
2. 召回不足时自动扩大到下一窗口，最多 3 次本地检索，不增加模型调用。
3. 无依据回答最多补检重答 1 次，且不产生第二条持久化回答。
4. 每次召回尝试都可被 trace 还原：窗口、变体、命中数、新增数、丢弃原因、耗时、判定。
5. 所有扩大都不突破 `bound`，不产生剧透；只有用户选了“问全库”才跨书。

### 2.2 非目标

- 不让模型决定扩召回策略；模型仍可用 `search_text` 自行换词。
- 不在本设计里解决“引用编号写错”“引用重叠不足”的重答问题。
- 不引入 LLM 查询改写、多 agent、planner。
- 不改移动端召回实现；移动端只消费同一端口契约。
- 不做云端 trace / 远程遥测。

---

## 3. 总体设计

### 3.1 两层机制

```
回答前（确定性，无模型调用）
  recall(R0) → assess ──不足且还有下一级──→ recall(R1) → assess → …
                         └──足够/用尽──→ agent

回答后（最多一次）
  agent → verify ──无依据且可补检──→ recall(补检) → assess → agent → verify
                  └──其它──→ commit
```

- **回答前阶梯**：只扩大检索，不重答。对用户只显示一行“已扩大检索范围”。
- **回答后补检**：回答已经流式上屏，必须显式通知 UI 清空并替换，不能并排出现两条。

### 3.2 关键取舍：为什么补检只认“无依据”

| 候选触发 | 是否采用 | 理由 |
|---|---|---|
| 片段数为 0 | 采用 | 确定性最高，扩召回收益最大 |
| 关键词模式且词面覆盖 < 0.34 | 采用 | 没有向量时，命中但完全不沾边的片段确实需要换范围 |
| `verdict === 'unsupported'`（编号不存在/重叠不足） | 不采用 | 这是引用写法问题，不是资料不足；自动重答会掩盖模型缺陷 |
| 回答里出现“没有检索到依据” | 采用 | 提示词已强制这个措辞，是可观测的“模型自认没材料”信号 |
| 回答无引用但有实质内容 | 不采用 | 定义类回答可能合理不引用；自动重答会误伤 |

补检额外约束：仅 `mode === 'direct'`；苏格拉底/费曼模式不自动替换回答。

---

## 4. 召回窗口与阶梯

### 4.1 窗口定义

| 窗口 | 含义 | 实现 |
|---|---|---|
| `paragraph` | 当前选中位置前后一小段 | `chunkContext(bookId, cfi, 600, 900)` 的结果直接作为 1 条片段 |
| `chapter` | 当前章、且不超过 `bound.charStart` | 检索命中后按 `chapterIndex === bound.chapterIndex` 过滤 |
| `book` | 从书首到 `bound` | 现有 `beyondBound` 过滤；**不是整本书** |
| `library` | 全库已编译内容 | 现有 `recallLibraryPassages`，仅用户选“问全库”时 |

**防剧透不变量**：任何窗口都必须在 `beyondBound` 之后再过一遍；`book` 不等于“全书”，只到用户已读位置；`library` 只能由用户显式选择，不能从书内自动越级。

### 4.2 阶梯

每个 scope 有一张固定阶梯；`attempt` 从 0 开始，最多 3 次。

| scope | R0 | R1 | R2 |
|---|---|---|---|
| `paragraph` | 段落上下文，1 条 | 本章，limit 6 | 全书（≤bound），limit 10，关键词变体 |
| `chapter` | 本章，limit 6 | 全书（≤bound），limit 10 | 全书（≤bound），limit 12，关键词变体 |
| `book` | 全书（≤bound），limit 6 | 全书（≤bound），limit 12 | 全书（≤bound），limit 12，关键词变体 |
| `library` | 全库，limit 6 | 全库，limit 10 | 全库，limit 12，关键词变体 |

补充规则：

- `paragraph` 没有 `cfi` 时退化为 `chapter` R0。
- `book` 与 `library` 的窗口无法再扩大，R1/R2 只加量与换词；这不增加范围风险。
- 每次合并后的片段总数上限仍为 `MAX_PASSAGES = 24`（`graph.ts:30`）；单条 ≤1200 字沿用 wiki 现状。
- 窗口检索需要**过取再过滤**：`hybridSearchBook` 先取 `limit × 4`（上限 60），按窗口过滤后再截到 `limit`。否则本章命中会被其他章节挤掉。后续可把窗口条件下推到 SQL，当前不改 Rust。

### 4.3 关键词变体（确定性，不调模型）

- 用 `queryTokens`（`packages/assistant/src/match.ts:2`）切词，过滤问句骨架词（复用 `libraryQueryTerms` 的词表，`apps/desktop/src/lib/library-recall.ts:17`–`26`）；
- 取最多 6 个词，空格拼接作为检索词与向量查询文本；
- 没有有效词时跳过该级，不重复同一查询。

### 4.4 充分性判定

`assessRecall` 是纯函数，输入 `query / passages / stats / scope / attempt`，输出 `verdict` 与下一步。

| 条件 | verdict | 下一步 |
|---|---|---|
| `passages.length === 0` | `empty` | 下一阶梯 |
| `retrievalMode === 'keyword'` 且词面覆盖 < 0.34 | `thin` | 下一阶梯 |
| `stats.indexState === 'not_indexed'` | `blocked` | 直接进 agent，不扩召回 |
| 其它 | `sufficient` | 进 agent |
| 已是最后一级且仍 empty/thin | `exhausted` | 进 agent，按无依据提示回答 |

词面覆盖 = `matchScore(片段拼接文本, tokens) / tokens.length`（`match.ts:19`）；只在关键词模式使用，避免向量命中被误判成低相关。0.34 是首版阈值，上线后按 trace 的 `expand_rate` 与 `repair_win_rate` 调整，不靠感觉。

**不把“片段少于 2 条”当不足**：FTS 只命中 1 条通常说明书里只有这一处最相关，继续扩大只会白跑 IPC。现有单测 `问答图：检索 → 回答 → 引用校验 → 落库` 就是 1 条片段，必须保持 1 次召回（`chat.test.ts:127`）。

---

## 5. 图与状态改动

### 5.1 图

```
START → ingest
ingest  ──needsRecall=false──→ agent
ingest  ──needsRecall=true───→ recall
recall  → assess
assess  ──有下一级──→ recall
assess  ──足够/用尽/blocked──→ agent
agent   → verify
verify  ──可补检──→ recall（repair=true）
verify  ──其它──→ commit
commit  → END
```

- `recall → assess → recall` 是新增环；用 `attempt` 递增保证终止。
- 补检时 `repair=true`，`assess` 不再爬阶梯，直接进 agent；补检只允许一次。
- `recursionLimit` 从 `max(40, stepBudget*8+8)`（`run.ts:171`）改为 `max(48, stepBudget*8+8+16)`，覆盖两个召回环与一次补检。

### 5.2 `ChatState` 新增字段

| 字段 | 类型 | 用途 |
|---|---|---|
| `recallAttempt` | `number` | 当前阶梯，0 起 |
| `recallAttempts` | `RecallAttempt[]` | 每次尝试的元数据，供 trace 与 UI |
| `recallVerdict` | `'sufficient' \| 'thin' \| 'empty' \| 'blocked' \| 'exhausted'` | 最近一次判定 |
| `passages` | 现有字段 | 改为**累积合并**，不再每次覆盖 |
| `repairUsed` | `boolean` | 补检是否已用 |
| `repairPending` | `boolean` | 本轮 recall 是否为补检 |
| `recallNotice` | `string \| undefined` | 给 agent 的补检说明 |

`RecallAttempt`（只存元数据，不存正文）：

```ts
interface RecallAttempt {
  attempt: number
  scope: 'paragraph' | 'chapter' | 'book' | 'library'
  window: 'paragraph' | 'chapter' | 'book' | 'library'
  variant: 'original' | 'terms'
  limit: number
  wikiHits: number
  textHits: number
  added: number
  kept: number
  droppedBound: number
  droppedCap: number
  retrievalMode: 'hybrid' | 'keyword' | 'wiki'
  indexState?: string
  termCoverage?: number
  durationMs: number
  verdict: RecallAttemptVerdict
  startedAt: number
}
```

### 5.3 端口

`ChatRecallInput` 增加：

```ts
window: 'paragraph' | 'chapter' | 'book' | 'library'
variant: 'original' | 'terms'
attempt: number
repair: boolean
signal?: AbortSignal
```

`ChatRecallResult` 增加可选 `stats`：

```ts
interface ChatRecallStats {
  window: RecallWindow
  variant: 'original' | 'terms'
  wikiHits: number
  textHits: number
  kept: number
  droppedBound: number
  droppedCap: number
  retrievalMode: 'hybrid' | 'keyword' | 'wiki'
  indexState?: string
  durationMs: number
}
```

`stats` 缺省时按 `sufficient` 处理，保证旧端口与现有测试不被迫改造；桌面端实现必须返回。

### 5.4 引用编号合并

新增 `mergePassages(existing, incoming, cap)`（`context/citations.ts`）：

- 按 `id` 去重；
- 保留已有编号，新片段从 `S{n+1}` 继续编号；
- 超过 `MAX_PASSAGES` 时停止追加，记录 `droppedCap`；
- 返回 `{ passages, added, droppedCap }`。

不能每次重编号：补检后旧回答里的 `[S1]` 必须仍然指向原片段，否则 `verifyCitations` 会把正确引用判成 unsupported。

---

## 6. 宿主实现改动

### 6.1 范围窗口

`createAssistantToolDeps` 接收 `input.scope` 与 `input.cfi`，新增 `recallWindow(window, query, limit)`：

| 窗口 | 做法 |
|---|---|
| `paragraph` | 调 `chunkContext(bookId, cfi, 600, 900)`，返回 1 条带 cfi 的片段；越界返回空。`retrievalMode` 记为 `keyword`，这样问题与当前段落无关时能按低覆盖继续扩到本章 |
| `chapter` | `searchText` 过取 `limit*4` 后按 `chapterIndex` 与 `bound.charStart` 过滤 |
| `book` | 现有 `searchText`（`beyondBound` + 目录页过滤） |
| `library` | 现有 `recallLibraryPassages` |

同时调整 `buildAssistantBaseMessages`：`scope === 'paragraph'` 时不再把当前段落上下文塞进 system 消息，改由 recall R0 作为可引用片段提供，避免同一段文本重复进上下文。其它 scope 保持现状。

### 6.2 wiki 与原文合并

把现在的短路改为合并：

- wiki 最多取 `min(2, limit)` 条；
- 原文按窗口取 `limit` 条；
- 合并去重后按“wiki 在前、原文按相关度”排序，上限 `limit + 2`；
- wiki 已占满 `limit + 2` 时跳过原文检索，保留现有省 IPC 行为；
- `retrievalMode`：只有 wiki → `wiki`；有原文 → `hybrid`；向量不可用 → `keyword`。

### 6.3 补检重答

`verify` 判定需要补检后：

1. 状态置 `repairUsed=true`、`repairPending=true`、`recallAttempt=max`；
2. 清空本轮 `citations`（旧引用对应旧回答）；
3. `runChat` 从 `updates` 中看到 `verify` 的 `repairPending`，记下 `repairBoundary = messages.length`，但**先不发** `answer.reset`；
4. `recall` 用最大窗口 + 关键词变体补一次；
5. 补检后的 agent 第一次产出 `text.delta` 时才发 `answer.reset`，同时写 `answer.superseded`。这样补检若没有产出正文，界面仍保留原来那条“没有依据”的回答，不会出现空白；
6. `agent` 的系统提示追加：

```
上一轮回答没有找到可用依据。现在已扩大检索范围，并补充了片段。
请只依据当前片段重新回答；不要重复上一轮的推测，也不要沿用旧编号。
仍然没有依据时，明确说“当前范围没有检索到依据”。
```

补检的 agent 调用步数上限取 `min(3, stepBudget)`；`ChatAgentFactory` 增加可选 `{ stepBudget?: number }` 参数（`ports.ts:50`）。

### 6.4 工具检索不受 scope 限制

`search_text` 等工具仍检索“书首到 bound”，不跟随 UI 的段落/章节窗口。否则模型在“问本章”模式下连自己换词扩检都做不到。scope 只约束**预置召回**，不约束工具。

---

## 7. UI 改动

`AssistantPanel` 的 `applyEvent`（`AssistantPanel.tsx:519`）新增：

| 事件 | UI |
|---|---|
| `recall.started` | 在当前回答下显示一行“检索中：本章 / 整本” |
| `recall.finished` | 更新为“检索：本章 → 整本，新增 4 条”；`empty/thin` 时显示“仍在扩大范围” |
| `answer.reset` | 补检首次正文增量时到达；清空当前消息的 `content` 与 `citations`，保留工具步骤；显示“已扩大范围，重新作答” |
| `run.finished` | 最终状态；补检过则在 meta 标“已补检 1 次” |

- 不新增页面、不新增弹窗；沿用回答下方的弱化步骤区。
- `assistant_messages.ui_json` 增加 `runId`（不迁移，JSON 字段），历史回答可跳到该轮 trace 详情；`sources` 结构不变。
- 新增 i18n 词条控制在 4–6 条（中/繁/日/英目录同步，否则现有 i18n 覆盖测试会失败）。

---

## 8. 预算、终止与防剧透

| 项 | 上限 | 说明 |
|---|---|---|
| 回答前召回次数 | 3（R0–R2） | 本地 IPC，无模型费用 |
| 回答后补检 | 1 次 | 仅 direct 模式、仅无依据 |
| 单次窗口过取 | `limit*4`，≤60 | 过滤后截到 `limit` |
| 合并片段 | 24 条 / 每条 ≤1200 字 | 沿用 `MAX_PASSAGES` |
| 补检模型步数 | `min(3, stepBudget)` | 防止一次补检吃掉整轮预算 |
| 图递归上限 | `max(48, stepBudget*8+8+16)` | 覆盖召回环与补检 |
| 取消 | 每次 recall 前检查 `signal.aborted` | 端口新增可选 `signal` |

终止条件必须同时满足：

- `attempt` 只增不减；
- `assess` 在最后一级返回 `exhausted`；
- `repairUsed` 一旦为 true，`verify` 不再走补检边；
- `needsRecall=false` 时整条召回链不进入。

防剧透：窗口扩大只是“更早的已读内容”，不是“更后面的内容”；`bound` 在每次 `searchText` 与 `chunkContext` 后都要复检。

---

## 9. Trace 埋点

Trace 底座仍是设计稿（`assistant_runs` / `assistant_run_events` 尚未建表，`db.rs` 当前 `SCHEMA_VERSION = 85`，`db.rs:9`）。本文的字段**并入 trace 的首次迁移**，不另起一次迁移；按当前进度，trace = 86、幂等与 `scanId` = 87（85 已被 `cloud_book_sources` 占用，见 `db.rs:1320`–`1335`）。

### 9.1 `assistant_runs` 新增列

```sql
needs_recall INTEGER NOT NULL DEFAULT 0,
recall_attempts INTEGER NOT NULL DEFAULT 0,      -- 尝试次数
recall_expanded INTEGER NOT NULL DEFAULT 0,      -- 是否发生扩召回（attempts > 1 或补检）
recall_final_window TEXT,                        -- paragraph/chapter/book/library
recall_final_passages INTEGER NOT NULL DEFAULT 0,
recall_verdict TEXT,                             -- sufficient/thin/empty/blocked/exhausted
repair_count INTEGER NOT NULL DEFAULT 0,
no_evidence INTEGER NOT NULL DEFAULT 0,          -- 最终回答仍无依据
citation_count INTEGER NOT NULL DEFAULT 0,
recall_ms INTEGER NOT NULL DEFAULT 0,
recall_chars INTEGER NOT NULL DEFAULT 0,
```

`citation_count` 与 `verify.result` 一致，供列表页与 SQL 直接算“补检收益率”，不必展开事件。

### 9.2 新增事件（并入既有白名单）

| type | 时机 | 允许字段 |
|---|---|---|
| `recall.planned` | 进入一级 | `attempt, fromWindow, window, variant, limit, reason` |
| `recall.result` | 一级结束 | `attempt, window, variant, limit, wikiHits, textHits, added, kept, total, droppedBound, droppedCap, retrievalMode, indexState, termCoverage, durationMs, verdict, addedPassageHashes?` |
| `recall.exhausted` | 阶梯用尽 | `attempts, finalPassages, finalWindow, reason` |
| `recall.blocked` | 索引未就绪等 | `indexState, reason` |
| `repair.started` | 补检开始 | `attempt, fromWindow, toWindow, addedPassages, reason` |
| `repair.finished` | 补检结束 | `attempt, verdict, citationCount, modelCalls, durationMs` |
| `answer.superseded` | 替换旧回答 | `attempt, reason, textChars, citationCount` |
| `citation.emitted` | 现有 | 增加 `passageIdHash`（不再存原始 passageId） |
| `verify.result` | 现有 | 增加 `verdict, citationCount, invalidLabels, unsupportedClaims, uncitedClaims` |

**永不写入**：问题原文、片段正文、提示全文、模型输出。`recall.result.addedPassageHashes` 只存 `sha256(passageId)[:16]`，用于把“新增片段”与“最终被引用”关联，最多 12 个。

### 9.3 Span

- 一次召回尝试 = `runId:recall:<attempt>`；
- 补检 = `runId:repair:<n>`，父 span 为触发它的 `verify`；
- `answer.superseded` 挂在原回答的模型步下；
- 不引入 OpenTelemetry，字段保留 `span_id/parent_span_id` 以便将来映射。

### 9.4 采集位置

- 图节点把 `RecallAttempt` 写入 state；`runChat` 读 `updates` 转成 `recall.*` 事件，同时交给 `TraceRecorder`；
- 不在 `searchText` 内部散落埋点，避免工具与召回两套口径；
- 补检的 `answer.reset` 与 `answer.superseded` 同一处产生，保证 UI 与 trace 一致；
- `runChat` 结束时的最终 state 作为 `run.finished` 汇总来源，字段见 §9.1。

### 9.5 隐私

- 问题只存 `queryHash`、`queryChars`、`termCount`，不存原文；
- 片段只存数量、哈希、窗口、章节序号，不存正文与路径；
- 导出默认不含问题文本；评测需要文本时走显式 `trace_export({ includeQueryText: true })`，界面先列出将包含的内容，由用户确认；
- 统一走 `redactSecrets`（`packages/assistant/src/budget.ts:89`），错误信息与备注入库前必须脱敏。

### 9.6 分析口径

| 指标 | 分子 / 分母 | 用途 |
|---|---|---|
| 空召回率 | `recall_final_passages = 0` / `needs_recall = 1` | 索引与切分质量 |
| 扩召回触发率 | `recall_expanded = 1` / `needs_recall = 1` | 阶梯是否过松/过紧 |
| 预扩召回增益 | 第二次及以后 `added > 0` 的 run / 扩召回 run | R1/R2 是否有效 |
| 补检触发率 | `repair_count > 0` / `needs_recall = 1` | 无依据回答占比 |
| 补检收益率 | 补检后 `citation_count > 0` / `repair_count > 0` | 补检是否值得保留 |
| 无依据率 | `no_evidence = 1` / `needs_recall = 1` | 回答可信度 |
| 召回耗时 | `recall_ms` 的 p50/p95 | 阶梯的延迟成本 |
| 召回字符 | `recall_chars` 的 p50/p95 | 上下文膨胀 |
| 窗口分布 | 按 `recall_final_window` 分组 | 哪种 scope 最常扩 |
| 引用保留率 | `citation_count` / `recall_final_passages` | 片段质量 |

样本 <30 只出计数，不展示比率；`interrupted` 单列，不混入失败率（沿用 trace 设计）。

### 9.7 可直接跑的查询

```sql
-- 扩召回触发率与补检收益率
SELECT
  COUNT(*) FILTER (WHERE needs_recall = 1) AS recall_runs,
  AVG(recall_expanded) FILTER (WHERE needs_recall = 1) AS expand_rate,
  AVG((citation_count > 0)::int) FILTER (WHERE repair_count > 0) AS repair_win_rate
FROM assistant_runs
WHERE started_at >= :since;

-- 哪个窗口最常扩、扩完有没有引用
SELECT recall_final_window,
       COUNT(*) AS runs,
       AVG(recall_attempts) AS avg_attempts,
       AVG((citation_count > 0)::int) AS cited_rate,
       AVG(recall_ms) AS avg_recall_ms
FROM assistant_runs
WHERE needs_recall = 1
GROUP BY recall_final_window;
```

### 9.8 评测与优化闭环

- **离线回放**：`trace_export` 的 JSONL 只带哈希与数量，无法直接复现问题；评测用例另走用户显式授权的“包含问题文本导出”。两者都进 `tools/eval/assistant`。
- **首批用例（5 条）**：
  1. 段落 scope 问一个上一章的事实 → R0 无依据，R1/R2 命中并引用；
  2. 本章 scope 问全书某个概念 → 扩到 book 后命中；
  3. wiki 有标题命中但原文更具体 → 合并后同时出现知识页与原文；
  4. 书里确实没有的问题 → 3 次后 `exhausted`，回答明确无依据，无补检死循环；
  5. 索引未建立 → `blocked`，不跑阶梯，提示建索引。
- **优化顺序**：先看“空召回率”和“补检收益率”；空召回高先修索引/切分，补检收益低先收紧触发条件，再谈窗口阈值。

---

## 10. 施工顺序与工作量

| 顺序 | 工作 | 依赖 | 估时 |
|---|---|---|---|
| 1 | `scope` 窗口落地 + 过取过滤 + 段落片段化 | 无 | 1 天 |
| 2 | wiki/原文合并 + 召回 stats | 1 | 0.5 天 |
| 3 | 阶梯状态、`assess`、条件边、`mergePassages` + 单测 | 1、2 | 1 天 |
| 4 | UI 召回事件 + i18n | 3 | 0.5 天 |
| 5 | 补检重答（`verify` 回边、`answer.reset`、补检提示、步数上限） | 3 | 1 天 |
| 6 | trace 字段/事件并入第 0 批（迁移 86 首次施工时一并做） | trace 底座 | 0（字段已含） |

扩召回本体约 4 人日；trace 底座仍是既有第 0 批的 2 人日，不因本文增加迁移次数。

**每步结束必须**：`npm test -w @glossa/assistant`、`npm run build -w @glossa/desktop` 通过；涉及 UI 的部分真机走查，不以构建通过代替。

---

## 11. 验收

### 11.1 单测

- 四种 scope 的阶梯序列正确；`paragraph` 无 cfi 退化到 chapter。
- `book` 窗口不扩大到 library；所有窗口都不越过 `bound`。
- 0 条触发下一级；1 条高覆盖片段不触发（保持现有 1 次召回断言）。
- 关键词模式低覆盖触发；hybrid 模式不按覆盖触发。
- `mergePassages`：编号稳定、按 id 去重、24 条截断；补检后 `[S1]` 仍指向原片段。
- 补检最多一次；meta 问题不进入召回链；苏格拉底/费曼不补检。
- 图递归上限足够，构造 3 级阶梯 + 1 次补检不抛 recursion 错。

### 11.2 集成 / 实机

1. “问这段”问上一章的事实：界面出现“已扩大检索范围”，最终引用来自上一章。
2. “问本章”问全书概念：扩到整本后命中，引用 cfi 可跳转。
3. wiki 与原文同时命中：回答能同时引用知识页与原文。
4. 书里没有的问题：最多 3 次检索，明确回答“当前范围没有检索到依据”，不无限循环。
5. 无依据补检：第一次回答被替换，不出现两条回答；刷新历史只看到最终一条。
6. 取消/断网：召回中止，不产生半条回答；trace 标记中断。
7. trace：单轮详情能按顺序看到每次召回的窗口、命中、新增、丢弃、判定、耗时。

### 11.3 性能 / 成本

- R0 足够时：召回次数保持 1，p95 增量 ≤150ms（来自过取与过滤）。
- 扩召回时：最多 3 次本地检索；模型调用次数不增加（回答前）。
- 补检时：额外模型调用 ≤3，且只在无依据时发生。
- 召回块总字符不超过 24×1200；trace 记录 `recall_chars` 便于回归。

---

## 12. 风险与回滚

| 风险 | 处理 |
|---|---|
| 过度扩召回拖慢普通问题 | 只在空/低覆盖时触发；R0 足够时零额外检索；看 `expand_rate` 调阈值 |
| 片段膨胀推高 token | 24 条上限、每条 1200 字、`limit+2` 合并上限；trace 监控 `recall_chars` |
| 补检造成回答闪烁 | 只在无依据时触发；`answer.reset` 明确提示；持久化只留最终回答 |
| 编号漂移 | `mergePassages` 稳定编号；补检提示明确“不要沿用旧编号” |
| 剧透 | 所有窗口复检 `bound`；library 仅用户显式选择 |
| 索引未就绪空转 | `indexState=not_indexed` 直接 `blocked`，不跑阶梯 |
| trace 泄露正文 | 查询与片段只存哈希/数量；导出含文本需用户显式确认 |
| 迁移号冲突 | 施工前回查 `db.rs` 的 `SCHEMA_VERSION`；本文按 trace=86、幂等=87 编写 |

回滚：召回阶梯与补检各自有独立开关（`recallLadder: boolean`、`recallRepair: boolean`），默认开；出问题先关补检，再关阶梯，保留 scope 窗口与 wiki 合并这两项确定性修复。
