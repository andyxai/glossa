# Glossa 助手可观测性与自主进化设计

- 状态：设计稿，未施工
- 日期：2026-11-09
- 范围：桌面端助手（`packages/assistant` + `apps/desktop`），不含移动端
- 关联：[assistant-optimization-plan.md](assistant-optimization-plan.md)、`ai-runtime-design.md` §8–§9

## 0. 结论

现在的数据够“恢复运行”，不够“解释运行”：检查点能重放状态，账本记了 token，审计记了写操作，但**没有一条按轮次串起来的时间线**，也没有把用户反馈接回来。因此评测只能手动造用例，“自主进化”没有原料。

本设计补三层：

1. **Trace 底座**：`assistant_runs` + `assistant_run_events`，一轮一条 run、一段一步事件，记录“谁在什么时候、用什么上下文、调了什么、花了多少、结果如何”，不存正文。
2. **反馈与展示**：每条回答可评价；设置页有“诊断”整页；单轮可看时间线；可导出 JSONL 给评测脚本。
3. **进化闭环**：Collect → Diagnose → Propose → Verify → Approve → Canary → Learn。**只调整提示、工具描述、上下文策略、路由与阈值**，不改权限、不改写入路径、不改评测定义；任何行为变更都要人批准。

“自主”目标定在 **L2：自动诊断 + 自动提案 + 人工批准 + 自动回滚**。L3（无人工上线）不做。

---

## 1. 现状盘点

| 已有 | 证据 | 能回答什么 | 不能回答什么 |
|---|---|---|---|
| `ai_ledger` 逐请求用量 | `db.rs:505`；写入 `phase2.ts:668`；命令 `lib.rs:3546` | 某个 `run_id` 花了多少 token/钱 | 这轮做了什么、慢在哪、为什么失败；**前端没有调用点，数据看不到** |
| `tool_audit` 写操作审计 | `db.rs:824`；写入 `learning.rs:3135` | 写了什么、能否撤销 | 读工具、失败调用、耗时 |
| `lg_checkpoints` / `lg_writes` | `db.rs:904` | 完整图状态与中断恢复 | 时间、耗时、上下文构成；查询成本高，不适合统计 |
| `assistant_messages` | `db.rs:559` | 产品会话历史 | 工具轨迹（当前只存文字） |
| `AssistantEvent` 事件流 | `packages/assistant/src/events.ts` | 运行中给 UI 的增量 | 只存在内存，结束即丢 |
| `assistant_confirmations` | `db.rs:933` | 设计上记录审批 | **零读写**；待审批实际从检查点读（`phase2.ts:3243`） |
| `assistant_threads` / `assistant_profile` | `db.rs:893` / `:950` | 设计上记录线程与画像 | **零读写** |
| `redactSecrets` | `budget.ts:89` | 日志脱敏 | 只有这一个工具，没有统一出口 |

**缺口归因**：不是缺表，是缺“采集 → 查询 → 展示 → 回流”的完整链路。三张死表就是只建了数据模型、没接线的前车之鉴；本设计的验收以“能从界面查到一个真实 run 的全部环节”为准，不以“表建好了”为准。

---

## 2. 设计原则

1. **Trace 存事实，不存正文**：正文留在检查点与会话表；trace 只存 id、长度、哈希、耗时、结果码。避免体积、隐私与“第二份真相”。
2. **一轮一 trace**：`runId` 已贯穿网关、事件流与账本（`phase2.ts:2959`），直接作为 `trace_id`，不新造概念。
3. **采集复用框架回调，不改业务**：经 `RunnableConfig.callbacks` 挂框架 tracer，由 `BaseTracer` 统一发 LLM/工具/检索/链生命周期，不在每个工具里散落埋点；产品层只补框架不发的事件（召回判定、引用校验、上下文构成）。
4. **本地优先**：默认不上传、不联网；导出由用户显式触发。
5. **可回放**：一条 trace 必须能重建“第几步、调了哪个工具、参数指纹、结果码、耗时、token、审批结果”的顺序。
6. **进化有闸门**：自动只到“提案 + 评测 + 回滚”，上线必须人批。

---

## 3. 数据模型

### 3.1 表

迁移号在实施时按当时 `SCHEMA_VERSION` 顺延（2026-11-16 回查：当前 `SCHEMA_VERSION = 91`；87 = `runtime_traces`/`eval_runs`，88 = `assistant_runs` 等，89 = `chapter_records`，90 = 骨架检索表，91 = trace 章/阶段归因 + `compile_events`，`db.rs:9`）。本设计原按 **88 = trace**、**89 = 幂等与 `scanId`** 登记；数字以当时可用迁移为准，内容以本节表结构为准。建表时必须一次性包含 [assistant-recall-expansion.md](assistant-recall-expansion.md) §9.1 的召回汇总列，避免扩召回落地时再迁移。

```sql
CREATE TABLE assistant_runs (
    id TEXT PRIMARY KEY,                 -- run:uuid，与 events.runId 一致
    trace_id TEXT NOT NULL,              -- 预留跨子图；本期 = id
    session_id TEXT,
    branch_id TEXT,
    thread_id TEXT,
    parent_run_id TEXT,                  -- 恢复产生的 run 指向被恢复的 run
    scope TEXT,                          -- paragraph/chapter/book/library
    mode TEXT,                           -- direct/feynman/socratic...
    provider TEXT,
    model TEXT,
    prompt_version TEXT NOT NULL,        -- 提示与工具描述的内容哈希
    app_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN
        ('running','completed','aborted','failed','interrupted')),
    finish_reason TEXT,                  -- completed/max_steps/budget/...
    step_count INTEGER NOT NULL DEFAULT 0,
    model_calls INTEGER NOT NULL DEFAULT 0,
    tool_calls INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_cny REAL NOT NULL DEFAULT 0,
    context_chars INTEGER NOT NULL DEFAULT 0,
    -- 召回与扩召回汇总；字段口径见 assistant-recall-expansion.md §9.1
    needs_recall INTEGER NOT NULL DEFAULT 0,
    recall_attempts INTEGER NOT NULL DEFAULT 0,
    recall_expanded INTEGER NOT NULL DEFAULT 0,
    recall_final_window TEXT,
    recall_final_passages INTEGER NOT NULL DEFAULT 0,
    recall_verdict TEXT,
    repair_count INTEGER NOT NULL DEFAULT 0,
    no_evidence INTEGER NOT NULL DEFAULT 0,
    citation_count INTEGER NOT NULL DEFAULT 0,
    recall_ms INTEGER NOT NULL DEFAULT 0,
    recall_chars INTEGER NOT NULL DEFAULT 0,
    ttft_ms INTEGER,
    duration_ms INTEGER,
    error_code TEXT,
    error_message TEXT,                  -- 已脱敏、≤500 字
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_event_at INTEGER NOT NULL
);
CREATE INDEX idx_runs_started ON assistant_runs(started_at DESC);
CREATE INDEX idx_runs_status ON assistant_runs(status, started_at DESC);
CREATE INDEX idx_runs_session ON assistant_runs(session_id, started_at DESC);

CREATE TABLE assistant_run_events (
    run_id TEXT NOT NULL REFERENCES assistant_runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,                -- 客户端单调递增
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    span_id TEXT,
    parent_span_id TEXT,
    payload_json TEXT NOT NULL,
    payload_bytes INTEGER NOT NULL,
    PRIMARY KEY (run_id, seq)
);

CREATE TABLE assistant_feedback (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES assistant_runs(id) ON DELETE CASCADE,
    message_id TEXT,
    rating TEXT NOT NULL CHECK (rating IN ('up','down')),
    reason TEXT,                         -- wrong_answer/wrong_tool/too_slow/missing_context/other
    note TEXT,                           -- 脱敏、≤500 字，用户主动填写
    created_at INTEGER NOT NULL,
    UNIQUE (run_id, message_id)
);
CREATE INDEX idx_feedback_run ON assistant_feedback(run_id);
```

**不新建**：会话、消息、审计、账本保持原表。trace 通过 `run_id` 与它们关联，不复制。

### 3.2 事件类型与载荷白名单

`payload_json` 按类型白名单生成，**没有白名单就没有字段**。

| type | 时机 | 允许的字段 |
|---|---|---|
| `run.started` | 开始 | `scope, mode, provider, model, promptVersion, appVersion, resumed, needsRecall, queryHash, queryChars` |
| `context.assembled` | 提示组装完 | `sections:[{name,chars}], toolCount, historyTurns, factsCount, passageCount, recallChars` |
| `recall.planned` | 进入一级召回 | `attempt, fromWindow, window, variant, limit, reason` |
| `recall.result` | 一级召回结束 | `attempt, window, variant, limit, wikiHits, textHits, added, kept, total, droppedBound, droppedCap, retrievalMode, indexState, termCoverage, durationMs, verdict, addedPassageHashes?` |
| `recall.exhausted` | 阶梯用尽 | `attempts, finalPassages, finalWindow, reason` |
| `recall.blocked` | 索引未就绪等 | `indexState, reason` |
| `repair.started` | 无依据补检开始 | `attempt, fromWindow, toWindow, addedPassages, reason` |
| `repair.finished` | 补检结束 | `attempt, verdict, citationCount, modelCalls, durationMs` |
| `answer.superseded` | 旧回答被替换 | `attempt, reason, textChars, citationCount` |
| `model.request` | 每次模型调用前 | `step, model, thinking, timeoutMs, messageCount, toolSchemaChars` |
| `model.response` | 每次调用后 | `step, inputTokens, outputTokens, costCny, ttftMs, durationMs, finishReason, textChars, toolCallCount` |
| `model.error` | 调用失败 | `step, code, message(脱敏), durationMs, retryable` |
| `tool.started` | 工具执行前 | `toolCallId, name, permission, argsHash, argsBytes` |
| `tool.finished` | 工具结束 | `toolCallId, name, ok, code, durationMs, resultBytes, truncated, auditId?` |
| `tool.skipped` | 预算/取消 | `toolCallId, name, reason` |
| `approval.requested` | 中断 | `toolCallId, name` |
| `approval.decided` | 恢复 | `toolCallId, name, outcome, waitMs` |
| `citation.emitted` | 引用 | `label, passageIdHash, bookId` |
| `verify.result` | 引用校验 | `verdict, total, kept, citationCount, invalidLabels, unsupportedClaims, uncitedClaims` |
| `commit.written` | 落库 | `messageId, factsCount, sourcesCount` |
| `run.finished` / `run.aborted` / `run.failed` | 结束 | `reason, stepCount, totals` |
| `trace.truncated` | 超限 | `droppedEvents` |

**永不写入**：提示全文、模型输出全文、工具结果正文、文件路径、密钥、用户原文、召回片段正文。写操作的完整参数已在 `tool_audit`，trace 只留 `argsHash` 与 `auditId`；召回只留窗口、数量、耗时、`queryHash` 与 `passageIdHash`（均为 sha256 前 16 位），`addedPassageHashes` 单次最多 12 个。

### 3.3 Span 约定

- 轮次 = trace（`runId`）。
- 模型步 = `runId:step:<n>`。
- 工具 = `toolCallId`，父 span 为发起它的模型步。
- 召回 = `runId:recall:<attempt>`，父 span 为 `recall` 节点。
- 补检 = `runId:repair:<n>`，父 span 为触发它的 `verify`；`answer.superseded` 挂在被替换回答的模型步下。
- 审批 = `toolCallId:approval`，父 span 为该工具。
- 不引入 OpenTelemetry SDK：字段够用，避免为一个本地应用引入 collector 与额外依赖；导出格式保留 `trace_id/span_id/parent_span_id`，将来可映射。

---

## 4. 采集链路

### 4.1 位置

采集底座复用 LangChain 框架 trace 引擎，不自研 span 树与生命周期采集（决策见 [ai-capability-and-langchain-design.md](ai-capability-and-langchain-design.md) §7，D7/D8）。框架 `BaseTracer` 自动建 span 树（`trace_id`/`parent_run_id`/`dotted_order`）并发 LLM/工具/检索/链生命周期；`RunCollectorCallbackHandler` 在本地收集 run 树（`tracedRuns`，不连 LangSmith 云）。

```
startPhase2Assistant
  └─ GlossaRunCollector（RunCollectorCallbackHandler 子类，packages/assistant/src/trace.ts）
       ├─ 经 RunnableConfig.callbacks 挂到 agent / graph / GlossaChatModel
       ├─ 框架回调自动产 run 树：模型步 / 工具 / 检索 / 链 生命周期 + 计时 + usage
       ├─ persistRun → 白名单收敛 + 脱敏 → 本地 assistant_runs / assistant_run_events
       └─ 审批 / 召回判定 / 引用校验等产品事件按同一 runId 关联补入
```

- **不**在每个工具内部埋点；框架 `handleToolStart/End/Error` 已覆盖，工具结果里的 `kind/auditId/truncated` 经回调收敛。
- 上下文构成在 `buildSystemPrompt` / `buildPageContextPrompt` / facts 注入处统计字符数，作为一个 `context.assembled` 事件（产品层补入，框架不发此事件）。
- `prompt_version` = 系统提示 + 工具描述 + 上下文模板的内容哈希（`sha256` 前 12 位），运行时算一次并缓存。
- `runId`（`phase2.ts:2959`）直接当框架 `trace_id`；§3.2 白名单是框架 run 字段到本地列的映射契约，框架原始 run 不整条入库。

### 4.2 写入方式

- 客户端缓冲：满 32 条或 500ms 触发一次批量写。
- IPC：`trace_begin(run) / trace_append(runId, events[]) / trace_finish(runId, summary)`。
- `INSERT OR IGNORE`：同一 `(run_id, seq)` 重放不报错。
- 每次 append 更新 `last_event_at`；结束写汇总字段。
- 崩溃最多丢 500ms 事件；`interrupted` 状态的 run 仍保留已落盘部分。

### 4.3 启动清理

- 进程重启后，所有 `status='running'` 的 run 一律标为 `interrupted`（进程内运行不可能跨进程存活），`ended_at=last_event_at`。
- 恢复执行会新建 run 并写 `parent_run_id`，不复活旧 run；统计里 `interrupted` 单列，不混入失败率。

### 4.4 限额

| 项 | 上限 | 超限行为 |
|---|---|---|
| 单事件载荷 | 4 KB | 截断并置 `payload.truncated=true` |
| 单 run 事件数 | 500 | 停止记录细项，追加一条 `trace.truncated` |
| 原始事件保留 | 30 天 | 启动时按天清理 |
| run 汇总保留 | 180 天 | 清理时保留按日聚合？不做，直接删；聚合表另设视图按需算 |
| 单库 trace 体积 | 200 MB | 从最旧事件开始删，直到低于阈值 |

限额写进设置页“诊断”一节，允许用户调小或一键清空。

---

## 5. 隐私与脱敏

- 默认本地存储，不上传；导出走原生保存对话框，由用户选路径。
- 统一出口 `redactSecrets`（`budget.ts:89`），错误信息与反馈备注在写库前必须过一遍；新增测试固定 `sk-*`、`Bearer *`、`api_key=*` 三类样例。
- 工具参数只存哈希：`argsHash = sha256(JSON.stringify(args)).slice(0,16)`；白名单内的定位 id（`projectId/bookId/chapterId`）可存，路径不存。
- 反馈备注是唯一可能出现用户原文的字段：用户主动填写、≤500 字、脱敏、可删除。
- 导出包带 `manifest.json`：schema 版本、应用版本、提示版本、导出时间；**不默认带**源文件路径与问题原文。评测需要问题文本时走显式 `includeQueryText`，界面先列出将包含的字段并由用户确认。

---

## 6. 查询、展示与导出

### 6.1 界面

**单轮“详情”**（`AssistantPanel` 每条回答下方，弱化入口）：

- 横向时间线：召回（窗口、尝试次数、新增/丢弃、判定）→ 模型步 → 工具（名称、耗时、结果码）→ 审批（结果、等待时长）→ 校验 → 落库；补检时额外显示“替换旧回答”；
- 头部四个数：总耗时、模型调用数、工具调用数、token/费用；
- 上下文构成条：系统 / 页面 / facts / 历史 / 工具声明 各占字符数；
- 失败时显示错误码与“已自动重试”标记；
- 操作：复制诊断摘要、导出这次 run、去评测里存为用例（P2）。

**设置 → 诊断**（独立整页，按现有设置分栏注册）：

- 概览：近 7/30 天成功率、p50/p95 时延、token/费用、工具错误率；
- 列表：可按 `failed / interrupted / slow / tool_error` 过滤，点开即单轮详情；
- 数据管理：保留天数、当前体积、导出全部、清空；
- 不放在弹窗里，避免多分区堆叠。

**反馈**：回答下方点赞/点踩；点踩弹固定原因（答非所问 / 工具用错 / 太慢 / 没找到资料 / 其他）+ 可选备注。

### 6.2 导出格式

`trace-export-YYYYMMDD-HHmm.jsonl`，一行一个对象：

```
{"type":"run","...assistant_runs 行}
{"type":"event","runId":"...","seq":1,...}
{"type":"feedback","...}
{"type":"manifest","schema":1,"appVersion":"...","promptVersion":"..."}
```

评测脚本只读该文件，不连数据库；既能跑 CI，也能让用户把包发给开发者复现（由用户决定）。

### 6.3 查询接口

只读命令：`trace_list(filter)`、`trace_get(runId)`、`trace_export(filter)`、`trace_stats(range)`、`trace_clear(before)`。全部走分页（`limit + cursor`），返回 §3.2 的信封形状，避免列表再次把窗口打满。

---

## 7. 指标口径

所有指标从 trace 派生，定义固定，避免“看起来在变好”。

| 指标 | 分子 / 分母 | 窗口 | 用途 |
|---|---|---|---|
| 成功率 | `completed` / 全部非 `interrupted` | 7/30 天 | 主健康度 |
| 中断率 | `interrupted` / 全部 | 同上 | 崩溃与退出，单列 |
| 工具错误率 | `tool.finished.ok=false` / 全部工具调用 | 同上 | 工具质量 |
| 自愈率 | 有失败工具但仍 `completed` 的 run / 有失败工具的 run | 同上 | 错误回填是否有效 |
| 冗余率 | 同 run 内同工具同参数指纹的重复调用 / 全部工具调用 | 同上 | 合并门槛依据 |
| 审批拒绝率 | `rejected` / `approval.decided` | 同上 | 审批文案与粒度 |
| 上下文规模 | `context_chars` 的 p50/p95 | 同上 | 预算与瘦身效果 |
| 空召回率 | `recall_final_passages = 0` / `needs_recall = 1` | 同上 | 索引与切分质量 |
| 扩召回触发率 | `recall_expanded = 1` / `needs_recall = 1` | 同上 | 召回阶梯是否过松/过紧 |
| 预扩召回增益 | 第二级及以后 `recall.result.added > 0` 的 run / 扩召回 run | 同上 | R1/R2 是否值得跑 |
| 补检触发率 | `repair_count > 0` / `needs_recall = 1` | 同上 | 无依据回答占比 |
| 补检收益率 | 补检后 `citation_count > 0` / `repair_count > 0` | 同上 | 补检是否保留 |
| 无依据率 | `no_evidence = 1` / `needs_recall = 1` | 同上 | 回答可信度 |
| 召回耗时 | `recall_ms` 的 p50/p95 | 同上 | 阶梯的延迟成本 |
| 召回字符 | `recall_chars` 的 p50/p95 | 同上 | 上下文膨胀 |
| 窗口分布 | 按 `recall_final_window` 分组计数 | 同上 | 哪种范围最常扩 |
| 预算触顶率 | 出现 `tool.skipped(budget)` 的 run / 全部 | 同上 | 单轮预算是否过紧 |
| 单轮成本 | `cost_cny` 的 p50/p95 | 同上 | 额度体验 |
| 引用校验保留率 | `citation_count / recall_final_passages` | 同上 | 片段质量与回答可信度 |

样本量 < 30 的窗口不展示比率，只显示计数，避免小样本误判。

---

## 8. 自主进化闭环

### 8.1 总览

```
Collect ──> Diagnose ──> Propose ──> Verify ──> Approve ──> Canary ──> Learn
 trace+反馈    确定性脚本     提案文件      离线评测      人批       小流量      决策日志
```

“自主”体现在前两步与回滚自动化；**不**体现在无人批准上线。

### 8.2 Collect

- 输入：trace 导出包、`assistant_feedback`、live/contract 评测报告。
- 触发：手动或每周一次；不做后台常驻分析。
- 产物：`runs/evolution/<YYYYMMDD>/dataset.jsonl`（脱敏后的派生特征，不含正文）。

### 8.3 Diagnose（确定性，不用模型）

脚本 `tools/evolve/diagnose.mjs`（纯 Node，复用评测的读取层）：

- 按 `(error_code, tool name)` 聚类失败；
- 计算 §7 指标与上一基线差值；
- 计算工具调用对（同一 run 内前后相邻）与冗余；
- 输出 `diagnosis.json` + 一段 Markdown 摘要，列出超过阈值的候选问题。

**触发阈值（初版）**：工具错误率 ≥ 5%、自愈率 < 60%、冗余率 ≥ 20%、预算触顶率 ≥ 5%、p95 时延环比 +30%、差评率 ≥ 10%（≥30 样本）。

### 8.4 Propose（模型可参与，产物是文件）

允许调整的面（**只限配置类**）：

| 面 | 例子 |
|---|---|
| 系统提示规则 | 增加/删减一条行为规则 |
| 工具描述 | 改一句说明、补一个“何时不要用” |
| 上下文策略 | 列表上限、facts 条数、检索 top-k |
| 路由与超时 | 快慢模型分配、超时值 |
| 工具合并/别名 | 按 §3.11 门槛合并 |

**禁止**：权限与审批策略、写工具实现、数据库结构、评测用例定义、任何代码逻辑。

每个提案落 `docs/evolution/proposals/YYYYMMDD-<slug>.md`，必须包含：

- 证据：run id 列表 + 指标现状；
- 假设：为什么这条改动会改善；
- 精确 diff（提示/描述/常量）；
- 影响面与风险；
- 预期指标与回滚方式。

提案编号进入决策日志，重复提案按 `(面 + 假设)` 哈希去重。

### 8.5 Verify

| 关卡 | 要求 |
|---|---|
| contract | 100% 通过，不允许豁免 |
| regression | 既有 live 用例全部不回退；新增用例只能来自脱敏 trace 且经人批准 |
| holdout | 固定集合，提案工具不得读取；只允许最终门禁跑 |
| 预算 | 单次验证的模型调用与费用上限写死在脚本里 |

holdout 与 regression 分离，防止“对着评测集调提示”的过拟合。

### 8.6 Approve

- 任何行为变更都要人批准；批准记录写决策日志（谁、何时、依据哪份评测报告）。
- 只改文案/常量的小改动也不能跳过，只是审批可以更快。

### 8.7 Canary

- 每次提示/工具描述改动产生新的 `prompt_version`；run 表记录版本，天然可分组。
- 桌面单用户无法做百分比灰度，采用**时间窗灰度**：新版本启用后观察 24–72 小时或 ≥30 个 run。
- 自动回滚触发（任一满足且样本 ≥30）：成功率下降 >5pp、工具错误率 +3pp、p95 时延 +30%、单轮成本 +30%。
- 回滚 = 切回上一 `prompt_version`，配置随应用内版本化保存；trace 不需要迁移。

### 8.8 Learn

- 决策日志 `docs/evolution/DECISIONS.md`：提案、证据、结论、回滚记录。
- 被拒提案保留理由，诊断脚本读取后不再重复提议相同假设。
- 每次迭代后更新基线数字；基线只增不改历史，避免“改口径”。

### 8.9 自主分级

| 级别 | 行为 | 本项目 |
|---|---|---|
| L0 | 人工看日志、手工改用例 | 现状 |
| L1 | 自动诊断报告 + 指标告警 | 本设计落地 |
| L2 | 自动提案 + 自动评测 + 人批 + 自动回滚 | 本设计目标 |
| L3 | 无人工上线低风险面 | 不做：单用户样本不足，护栏成本高于收益 |

### 8.10 护栏

- 同时最多 1 个实验版本。
- 评测集与 holdout 是“宪法”，只能人改。
- 任何提案不得扩大权限、不得新增写路径、不得减少审批。
- trace、反馈、导出全部本地；无默认联网。
- 每个实验必须可一键回滚，回滚不依赖 trace 数据。

---

## 9. 与现有方案的关系

| 批次 | 内容 | 依赖 |
|---|---|---|
| 第 0 批（新增） | trace 表与采集、单轮详情、诊断页、反馈、导出 | 无 |
| 第一批 | 评测基线、`project_list` 瘦身、界面缺陷 | 第 0 批的导出格式（也可先跑 fixture） |
| 第二批 | 结构化记忆、能力披露、项目只读打通、统一信封与错误码 | 第 0 批的上下文/错误事件 |
| 第三批 | 写幂等、`scanId` 生命周期 | 第 0 批的 `toolCallId` 事件 |

**迁移号**：trace = 88；幂等与 `scanId` = 89（2026-11-13 回查 `SCHEMA_VERSION = 87`，86/87 已被通用 `runtime_traces`/`eval_runs` 占用，`db.rs:1368`）。实施时以当时 `SCHEMA_VERSION` 为准，不硬编码；trace 建表须一次性包含召回汇总列与事件类型，见 [assistant-recall-expansion.md](assistant-recall-expansion.md) §9。

**与死表的关系**：`assistant_threads`、`assistant_profile`、`assistant_confirmations` 本期不接线；trace 不复用它们，避免把“未验证的设计”带进可观测层。等读者画像或分支记忆立项时再决定启用或删除。

---

## 10. 验收

**设计的可施工性：**

- 任取一条真实 run，仅凭 `trace_get` 能按顺序重建：每次召回（窗口、变体、新增/丢弃、判定、耗时）→ 上下文规模 → 每步模型调用 → 每次工具调用（参数指纹、结果码、耗时、结果大小）→ 审批 → 引用校验 → 落库；字段与 §3.2 白名单一致。
- 任取一条发生扩召回或补检的 run，能算出“扩了几级、补检有没有带回引用、替换了几条回答”，且问题原文与片段正文在库中不可检出。
- 用 SQL 能算出 §7 全部指标；样本 <30 时只出计数。
- 导出包能被 `tools/eval/assistant` 直接读取，不需要数据库。
- 脱敏测试：构造含 `sk-xxx`、`Bearer xxx`、`api_key=xxx` 的错误与备注，落库后全部为 `[REDACTED]`；正文/提示/工具结果在库中不可检出（按特征串扫描）。
- 崩溃测试：运行中杀进程，重启后该 run 为 `interrupted`，已落盘事件完整可读，不出现半条外键悬挂。
- 限额测试：单 run 超 500 事件后出现 `trace.truncated`，后续细项停止写入。

**进化的可运行性：**

- 用一条构造的失败 trace 跑 `diagnose.mjs`，能产出聚类结果与提案草稿；
- 提案在 contract 不全绿时被门禁拒绝；
- 批准的提案有决策日志与回滚版本号；
- 连续两次提交相同假设的提案会被去重拒绝。

---

## 11. 风险与取舍

| 风险 | 处理 |
|---|---|
| trace 拖慢主流程 | 客户端批量 + 异步 IPC；单次 append ≤32 条；失败只丢 trace，不影响对话 |
| trace 体积增长 | 单事件 4KB、单 run 500 条、库 200MB、30 天；超限从旧删 |
| 隐私泄露 | 白名单字段、正文不入库、统一脱敏、本地存储、导出由用户触发 |
| 指标误导 | 固定分子分母与窗口；小样本只给计数；`interrupted` 单列 |
| 过度拟合评测 | regression / holdout 分离；提案工具不读 holdout；用例新增需人批 |
| 演化抖动 | 同时 1 个实验；自动回滚阈值；决策日志防重复 |
| 埋点侵入业务 | 只在事件流出口转换，不散落各工具；新增事件类型必须先进白名单表 |

---

## 12. 未定项

- 是否为 trace 增加按日聚合表（当前按需用 SQL 算，量级到百万事件再议）。
- 移动端 trace 是否同一 schema、是否只落本地文件（移动端已排除本地向量化，trace 体积需另评）。
- 反馈是否支持“修正后答案”作为高质量样本（涉及用户内容，需单独隐私评估）。
- 提案生成是否引入模型：当前允许，但模型只产出文件草稿，不接触权限与代码。
- `assistant_confirmations` 等三张死表：启用还是删除，随读者画像/分支记忆立项一并决定。
