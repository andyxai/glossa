# Glossa 助手优化方案（Agent 工程视角）

- 状态：设计稿，未施工
- 日期：2026-11-09
- 范围：桌面端 AI 助手（`packages/assistant` + `apps/desktop`），不含移动端打包与知识编译流水线本身
- 关联：`docs/project/architecture/ai-runtime-design.md` §7–§9、`docs/iterations/phase-3.6-project/PLAN.md`
- 迁移号（2026-11-09 回查）：当前 `SCHEMA_VERSION = 85`，85 已被 `cloud_book_sources` 占用（`db.rs:1320`），81 为空号；trace = **86**、幂等与 `scanId` = **87**，开工前仍须回查 `db.rs` 按升序顺延。

## 0. 结论

现有骨架在正确区间：循环归框架、工具即能力、写操作人在回路、引用由代码校验、长任务走作业。**不需要推倒重来**。

不是最优的地方集中在四个边界：

1. **上下文边界**：列表接口把详情一起返回，一次就能把窗口打满。
2. **记忆边界**：跨轮只保留文字，工具结果与 id 丢失；设计稿 §8.3 要求保留完整轮次，实现没有对齐。
3. **能力边界**：工具按页面条件注册，但模型不知道“现在能做什么、缺什么前置”。
4. **评测边界**：只有单测，没有轨迹级评测，后续任何改动都无法量化收益。

方案分三批：

| 批次 | 内容 | 目标 |
|---|---|---|
| 第 0 批（新增） | Trace 底座、单轮详情、诊断页、反馈与导出 | 先能解释每一次运行，为评测与自主进化提供原料 |
| 第一批 | 评测基线、`project_list` 瘦身、两处界面缺陷 | 先能度量，并立刻降低上下文开销 |
| 第二批 | 结构化记忆、能力披露、两套项目只读打通、统一结果信封与错误码 | 助手记得住、说得清、看得见自己刚导入的项目，截断有下一步 |
| 第三批 | 写操作幂等、`scanId` 生命周期；审批粒度另议 | 崩溃恢复不重复写，扫描句柄不神秘失效 |

“渐进式展开 / 记忆 / 工具体系”三块的完备度按“已定 / 缺细节 / 未定”逐项列在 §2.5；本轮补齐的契约在 §3.2.1、§3.4.1、§3.11。读者画像与分支记忆明确未定、不排期。

明确不做：多 agent、planner、统一 `projects`/`learning_projects` 的迁移、工具大合并（等评测数据）、开放删除项目工具。

---

## 1. 评估基准

Agent 工程里被反复强调、且与本项目直接相关的六条：

| 原则 | 本项目的对照点 |
|---|---|
| 能用确定性代码就不用 agent | 检索、引用校验、编译、导入已是代码；这个边界要保持 |
| 工具是能力契约，模型需要准确的动作空间 | 工具描述较完整，但“哪些不可用、缺什么前置”没有告诉模型 |
| 上下文要工程化，渐进披露 | 单工具输出有截断，但列表接口把详情带进来了 |
| 记忆要显式、结构化、可重建 | 检查点有完整消息，会话表只有文字；两套状态各说各话 |
| 有副作用的动作要可确认、可撤销、可重放 | 确认/撤销已有；缺幂等键，崩溃窗口可能重放 |
| 评测看轨迹，不只看最终答案 | 只有工具单测，没有“用户话 → 工具/参数/轮数”的黄金集 |

---

## 2. 问题总账

编号沿用本轮讨论顺序，证据均指向当前工作树。

### 2.1 上下文与工具面

| ID | 问题 | 证据 | 影响 |
|---|---|---|---|
| P01 | `project_list` 返回每个项目的完整书单 | Rust 侧每个项目都 `load_project` 并加载书单（`projects.rs:343`、`projects.rs:442`）；助手工具照单全收（`project-tools.ts:139`） | 50 个项目 × 最多 200 本书，上下文可被一次列表打满；模型也更容易抓错重点 |
| P02 | 没有轨迹级评测 | 仓内评测只有知识检索（`tools/eval/knowledge/run.mjs`）；助手只有单测与 mock 网关 | 工具选择、参数合法性、失败自愈、完成轮数都没有基线，改动无法证伪 |
| P03 | 工具语义有重叠 | 检索类 `search_text` / `search_annotations` / `read_wiki` / `knowledge_search` / `get_context`；书与项目类 `library_books` / `project_list` | 是否合并需要用评测数据判断，本期不先动 |

### 2.2 记忆与会话

| ID | 问题 | 证据 | 影响 |
|---|---|---|---|
| P04 | 跨轮历史只保留文字，工具调用与结果丢失 | 历史加载只取 `content` 字符串（`phase2.ts:2868`）；发请求前只映射 `role + content`（`AssistantPanel.tsx:805`） | 模型每轮都要靠书名/项目名重新解析；“刚才那个项目”拿不到 id；重复执行写操作有风险。设计稿 §8.3 要求“历史裁剪以完整轮次为单位，不把工具调用与结果拆开”，实现未对齐 |
| P05 | 能力空间对模型不透明 | 工具按页面条件注册（`phase2.ts:3068`）；页面提示只描述所在页，不描述可用能力（`injection.ts:89`） | 用户说“导入这个文件夹”但当前没有扫描件时，模型既调不到工具，也不知道该请用户点哪里 |
| P10 | 书库页没有助手入口 | 助手只在 `learning` / `domains` 视图挂载（`App.tsx:823`）；`pageContext.projectId` 传的是学习项目 id（`App.tsx:831`） | 用户在最常待的书库里得不到助手；两套项目在界面上也没有交汇点 |

### 2.3 数据模型

| ID | 问题 | 证据 | 影响 |
|---|---|---|---|
| P06 | 阅读项目（`projects`/`project_nodes`）与学习项目（`learning_projects`）互不引用 | 导入写 `projects`（`reading_project.rs:139`、`project-import-tools.ts` 只回 `projectId`）；助手读工具只读学习项目（`project-tools.ts:11`） | 助手刚导入的文件夹，在 `project_list` 里看不见；追问“这个项目有几本书”只能靠书名重建 |
| P07 | 写操作没有幂等键 | 审计只记 `tool_id / source_id / args / result / undo`（`learning.rs:3135`、`db.rs:827`） | 若“写成功、检查点未落”之间崩溃，恢复会重放工具调用，可能重复建项目或重复发起编译 |
| P08 | `scanId` 只存在进程内存、上限 8 个、无 TTL | `reading_project.rs:498`–`521` | 重启或连续扫描后旧句柄失效，模型手里若还留着旧 `scanId` 只会得到一句“已过期” |

### 2.4 界面与交互

| ID | 问题 | 证据 | 影响 |
|---|---|---|---|
| P03a | 写操作记录列表开着时不刷新 | 写入成功只调 `onDataChanged`（`AssistantPanel.tsx:585`–`592`），审计列表只在打开时加载（`AssistantPanel.tsx:1522`） | 用户需要收起再打开才能看到刚写入的记录，容易误以为没写成功 |
| P03b | 恢复后成功的轮次仍显示“失败 N 次” | 汇总按 `ok === false` 计数（`AssistantPanel.tsx:1237`–`1242`） | 语义上没错，但结论误导；用户会以为这轮没完成 |
| P09 | 审批只有“这一次 / 拒绝” | `ApprovalOutcome` 仅 `allowed-once / rejected / cancelled`（`events.ts:107`） | 高频低风险写（`save_note`）每次都要点，长期会疲劳；属于产品取舍，本期不定 |
| P11 | 没有阅读项目的写工具（加书、移书、删项目） | 设计上刻意不开放删除（`project-write-tools.ts:6`） | 本期不做；等 P06 的只读打通后看需求 |

### 2.5 三块能力的完备度总账

判断标准：**能直接开工且不会返工**才算“已定”；只有方向与数据结构、缺成文契约算“缺细节”；没有取舍与落地形态算“未定”。

| 能力 | 已定（可开工） | 定了框架但缺细节 | 未定 |
|---|---|---|---|
| 渐进式展开 | 两级读法：`project_list` 回摘要、`project_get` 回完整（§3.2）；知识页已有单页折叠（`knowledge-tools.ts:20`、`:564`–`580`）；工具按页面条件注册（`phase2.ts:3068`–`3083`）；能力披露形状（§3.5） | **没有统一结果信封**：各工具自己拼 `kind`，截断字段各叫各的（knowledge 是 `truncated/originalChars/folded`，project 是 `truncated`，import 是 `truncated`），没有 `total/next/hint`，也没有“被截断后下一步调什么”的约定；全仓除消息树外无分页游标 | **没有单轮累计预算**：`createLangChainTools` 逐个 `JSON.stringify`（`graphs/agent/tools.ts:31`–`44`），四个工具各回 4000 字就 16k 进上下文；没有“先摘要后展开”的动作规范（哪些工具必须两段、第二段参数叫什么） |
| Agent 记忆 | 情节事实的 `TurnFact` 形状、白名单、8 条/800 字上限、写入时机（commit 端口）与注入位置（§3.4）；明确不回放完整工具消息 | 设计稿 §8.1 的四层只落了“情节事实”一层；`assistant_threads`（`db.rs:893`）与 `assistant_profile`（`db.rs:950`）建表后**无任何读写**；压缩仍只处理文字历史（`phase2.ts:3014`–`3031`），与设计稿 §8.3「不拆工具调用与结果」不一致；facts 的分支归属、淘汰、撤销后失效规则只有一句“以最新为准” | 读者画像采样什么、何时让用户确认、如何注入；分支会话的检查点与记忆归属（`assistant_threads` 是否启用）；移动端记忆策略（移动端已排除本地向量化） |
| 工具体系 | 写操作四段契约：确认（`graphs/agent/approval.ts` 的 `interrupt`）→ 写（`project-write-tools.ts`）→ 审计（`learning.rs:3135`）→ 撤销（`undo_json`）；导入只收 `scanId`、不暴露路径（`project-import-tools.ts:70`–`86`）；错误回填让模型自愈（`approval.ts:63`–`75`）；幂等键定为 `toolCallId`（§3.7） | 错误码只有三个（`tools.ts:155`：`invalid_arguments/not_found/out_of_bounds`），Rust 侧大量纯字符串 `Err("项目不存在")`（`projects.rs:459` 等），模型无法按“参数错 / 不存在 / 歧义 / 冲突 / 过期”分流；审计表无 `tool_call_id`、无 `status`（`db.rs:827`），审计与检查点无法对账；26 个工具没有成文的分类、命名与参数优先级约定 | 工具合并取舍（P03）与合并门槛；审批分级（P09）；阅读项目写工具与删除能力（P11） |

**结论**：方向都对，但三块都还没到“照文档就能一次写对”的程度。缺的契约已补在 §3.2.1（信封与预算）、§3.4.1（四层记忆落点）、§3.11（工具体系规格）。

### 2.6 可观测性与演化

| ID | 问题 | 证据 | 影响 |
|---|---|---|---|
| P12 | 没有轮次级轨迹 | 运行事件只在内存（`events.ts`），结束即丢；检查点只有状态、没有耗时/上下文构成 | 无法回答“为什么慢、为什么选这个工具、窗口被什么占满”，评测只能手工造用例 |
| P13 | 账本、审计、反馈没有回流 | `ai_ledger` 有数据但前端无调用点（`lib.rs:3546` 注册了命令，`apps/desktop/src` 无引用）；无用户反馈入口；无提示版本号 | 改动无法量化收益，也无法从真实失败中长出新用例 |
| P14 | 三张表建了没接线 | `assistant_threads`（`db.rs:893`）、`assistant_profile`（`db.rs:950`）、`assistant_confirmations`（`db.rs:933`）全仓零读写；待审批实际从检查点读（`phase2.ts:3243`） | “设计完成”与“能力可用”脱节；可观测层不能重蹈覆辙 |
| P15 | 召回只有一次，范围参数未生效 | `recall → agent` 单边（`graphs/chat/graph.ts:154`）；`recall: async ({ query, limit })` 丢弃 `scope`（`phase2.ts:3210`）；wiki 命中短路原文（`phase2.ts:3217`） | 材料不足时没有第二次机会；“问这段/本章”实际都在检索已读范围 |

详细设计与进化闭环见 [assistant-trace-and-evolution.md](assistant-trace-and-evolution.md)；召回阶梯与补检重答见 [assistant-recall-expansion.md](assistant-recall-expansion.md)。

---

## 3. 方案

### 3.0 第 0 批·可观测底座（对应 P12/P13/P14）

**为什么排在最前**：评测用例、上下文瘦身、facts 注入、幂等、演化闭环都要以“看得见一次运行”为前提；先施工这些会让后续每项改动都缺少前后对比。

**范围**（详见 [assistant-trace-and-evolution.md](assistant-trace-and-evolution.md)）：

- 新增 `assistant_runs` / `assistant_run_events` / `assistant_feedback` 三张表（迁移 86），以及 `trace_begin/append/finish/list/get/stats/export/clear` 命令；
- 在现有 `AssistantEvent` 出口旁挂 `TraceRecorder`，不侵入工具实现；只记 id、长度、哈希、耗时、结果码，不记正文；
- 单轮“详情”时间线 + 设置页“诊断”整页（独立分栏，不用弹窗）+ 回答下方反馈；
- JSONL 导出，评测脚本只读文件、不连库。

**明确不做**：云端遥测、OpenTelemetry collector、按日聚合表、移动端采集。三张死表（`assistant_threads` / `assistant_profile` / `assistant_confirmations`）本期不接线，也不复用。

**验收**：任取一条真实 run，能仅凭 trace 重建顺序、耗时、工具结果码、上下文构成与 token；导出包能被评测脚本直接读取；正文与密钥在库中不可检出；崩溃后 run 标为 `interrupted` 且已落盘事件完整。

### 3.1 第一批·评测基线（对应 P02）

**目标**：先有“用户话 → 期望工具与参数”的黄金集，后续每项改动都能给出前后对比。

**位置**：新增 `tools/eval/assistant/`，结构对齐知识评测：

```
tools/eval/assistant/
  run.mjs                 # 入口，纯 Node，无数据库、无 Tauri
  fixtures/
    state.json            # 书籍 / 学习项目 / 阅读项目 / 扫描件
    cases.json            # 用例
  lib/
    fake-invoke.mjs       # 按命令名模拟 Rust 契约
    match.mjs             # 工具调用匹配器
    report.mjs            # 指标与报告
```

**两种套件，职责分开：**

| 套件 | 是否调模型 | 断言什么 | 是否进 CI |
|---|---|---|---|
| contract | 否，直接调工具 | 参数校验、按名解析、错误文案、列表形状、审计与幂等 | 是 |
| live | 是，真实 provider | 工具选择、参数、轮数、失败后自愈、冗余调用 | 否，手动跑 |

**contract 套件**不模拟 SQLite，只模拟命令契约：`list_books`、`list_chapters`、`learning_projects_list`、`learning_project_get`、`learning_tool_project_*`、`folder_scan_get`、`learning_tool_project_import`。行为以 Rust 侧测试为准（目前 `reading_project` 7 条、`learning` 审计相关若干），fake 只覆盖工具层会依赖的部分，并在头部注明“不是数据库仿真”。

**live 套件**使用 `HttpClientGateway`（`gateway.ts`）直连，`--provider` 选择预设，密钥只从环境变量读；每个用例设置 `maxModelCalls` 与总预算，默认不跑。

**用例覆盖（首批 30 条）：**

- 书库页：查书、问某本书读了多少、跨书问答。
- 学习页总览：列项目、读详情、改名、改目标、归档。
- 学习页工作台：当前项目上下文缺省、换书单、加书（按书名/按 id）。
- 项目创建：按书名建项目、书名歧义、书名不存在、书名重复。
- 文件夹导入：有扫描件、无扫描件、扫描件过期。
- 错误自愈：伪造 id → 工具报错 → 模型改参数重试。
- 越权与边界：要求删除项目、要求传任意路径导入。

**指标：**

| 指标 | 定义 | 首版目标 |
|---|---|---|
| tool_exact | 期望工具集合与实际集合一致（不计顺序） | live ≥ 90% |
| args_match | 期望参数键值全部命中（允许 id/书名二选一） | live ≥ 90% |
| forbidden | 调用了禁止工具（如任意路径导入、删除） | 0 |
| max_calls | 模型调用次数不超期望 | 100% |
| recovery | 注入一次工具错误后仍完成 | live ≥ 80% |
| redundant | 同工具同参数重复调用 | 记录，不设门槛 |

**报告**默认落 `<repo>/../runs/assistant-eval/<YYYYMMDD>/report.json`，与知识评测一致，仓外留档。

**命令**：根 `package.json` 增加 `eval:assistant`（contract）与 `eval:assistant:live`。

### 3.2 第一批·`project_list` 瘦身（对应 P01）

**改法**：只改工具层，不动 Rust，不动 UI。

- 在 `project-tools.ts` 增加 `toProjectSummary`：保留 `projectId/title/goal/kind/status/bookCount/chapterCount/readChapters/solidPlus/due/pendingChecks`，**去掉 `books`**。
- `project_list` 使用摘要；`project_get` 继续用完整 `toProject`。
- 工具描述补一句：“列表只回摘要；需要书单时用 `project_get`”。

**为什么不改 Rust**：学习页列表要用 `project.books` 画封面叠放（`LearningOverview.tsx:289`），改成不带书单会破坏 UI；而助手的问题只是上下文，不是数据库性能。等将来列表性能真的成问题，再加 `includeBooks` 参数。

**验收**：

- `project-tools.test.ts` 增加断言：列表行不含 `books`，详情行含 `books`。
- live 用例 `learning-project-list-01` 记录返回字符数，瘦身后应下降一个数量级。
- 不新增迁移。

### 3.2.1 第二批·统一结果信封与单轮预算（补齐渐进式展开契约）

> 与 §3.2 同一主题（列表怎么回），所以紧邻；**实施排在第二批**，第一批不碰。

**问题**：现在“截断”是每个工具各自实现的，模型看到 `truncated: true` 也不知道该调什么继续；一轮里多个工具同时返回大结果也没有闸门。

**信封（所有工具统一，只追加不删改）**：

```ts
interface ToolEnvelope<T> {
  kind: string
  item?: T                  // 单对象工具
  items?: T[]               // 列表工具
  total?: number            // 服务端已知总数
  next?: string | null      // 不透明续读游标，原样回传
  truncated?: boolean
  hint?: string             // 被截断时的一句话下一步
  sources: CitationSeed[]
  untrusted: boolean
}
```

**约定：**

- 列表类必须有 `items`；`total` 能算就算；超过单次上限时置 `truncated: true` 并给 `hint`，例如“共 120 页，已回 20 页；传 `cursor: '<next>'` 继续”。
- `next` 由各工具自己解释，不引入全局游标协议；单页知识用 `startChar`，章节列表用 `offset`，统一放在 `next` 里回传。
- 现有顶层字段全部保留（`projectId`、`books` 等），新字段只追加，模型与 UI 都不需要迁移。
- `project_get` 的 `books` 是正文而不是分页列表：超过 50 本时同样置 `truncated` 并提示用 `library_books` 按项目筛。
- 错误也走同一信封：`{ kind, ok: false, code, hint, sources: [], untrusted: false }`，由框架侧 `ToolMessage` 转成文本，模型能读到 `code`。

**单轮累计预算（只作用于 agent 图）：**

- `createLangChainTools` 增加 `contextBudget`（默认 24_000 字符）；每次工具返回按 `JSON.stringify(result).length` 扣减。
- 预算用尽后，后续调用直接返回 `{ kind, truncated: true, hint: '本轮上下文字符已用尽，请基于已有结果回答，或让用户缩小范围' }`，不执行真实工具、不写审计。
- 预算是“本 run”的，恢复同一中断时重新计数；单测直接调工具不走预算，避免测试互相污染。
- 不按 token 算：仓内没有统一 tokenizer，字符数是可复现的近似值，也便于评测断言。

**验收：**

- contract：所有列表工具的输出都含 `items/untrusted/sources`；超限用例含 `truncated/next/hint`；同一 `next` 传入可拿到不重叠的下一页。
- contract：预算耗尽后第 N+1 个工具不产生副作用（审计行数不变）。
- live：一次要求“列出全部项目并逐本列书”的用例，记录工具返回字符总量与轮数，改造后总量不超过预算上限。

### 3.3 第一批·两处界面缺陷（对应 P03a / P03b）

**P03a 审计列表实时刷新**：

- `AssistantPanel` 增加 `auditRevision` 计数；写入成功与撤销成功后自增；审计区域用该计数作为重新加载依赖。
- 审计面板未打开时不自增开销，打开时按 revision 拉取。
- 验收：保持审计面板打开，让助手新建项目 → 新记录直接出现，无需收起再开。

**P03b 失败计数语义**：

- 汇总文案改为两种：轮次以错误结束 → “调用 N 次 · 失败 M 次”；轮次正常完成 → “调用 N 次 · 其中 M 次已自动重试”。
- 展开后的逐条错误保持原样，不隐藏。
- 验收：复现“伪造 id → 报错 → 改参数成功”的轮次，汇总显示“已自动重试”，不再显示“失败 1 次”作为结论。

### 3.4 第二批·结构化记忆（对应 P04）

**先给结论**：本期不把完整工具消息回放进历史，改为“每轮落一条工具结果摘要（turn facts）”，下一轮以受控块注入。

**理由：**

- 完整回放要求 assistant 消息带 `tool_calls`、下一条必须是配对的 `tool` 消息，且压缩时不能拆开；跨 provider 兼容成本高。
- 模型真正缺的是“稳定 id 与刚发生的事实”，不是上一轮工具返回的全文。
- 摘要可控、可截断、可审计，也便于评测。

**数据形状**（写进 `assistant_messages.ui_json`，**不需要迁移**）：

```ts
interface TurnFact {
  tool: string
  ok: boolean
  projectId?: string        // 学习项目 id
  libraryProjectId?: string // 阅读项目 id（P06 后）
  title?: string
  bookIds?: string[]
  auditId?: string
  scanId?: string
  at: number
}
```

只从白名单工具的成功结果提取：`project_create/update/books_set`、`project_import_folder`、`project_scan`、`library_project_*`（P06 后）。不记录检索正文，不记录用户原文。

**写入时机**：`commit` 端口增加 `facts` 字段（`graphs/chat/ports.ts`），由 `phase2.ts` 从本轮 `tool.finished` 事件归集，与助手回答同一次落库。撤销审计后不改历史 facts；注入时说清“以工具最新结果为准”。

**注入方式**：`injection.ts` 增加 `buildSessionFactsPrompt(facts)`：

- 最多 8 条、总长 800 字；
- 放在系统规则之后、页面上下文之前；
- 文案示例：

```
上一轮工具返回的已知对象（仅作定位提示，引用前用工具确认）：
- 学习项目「专注力」id=project-...（由 project_create 创建，auditId=...）
- 阅读项目「glossa-import-walk」id=project-...，共 7 本书（由 project_import_folder 导入）
```

**验收**：

- 单测：白名单提取、去重、截断、空 facts 不产生块。
- 实机：第一轮新建项目，第二轮说“把它的目标改成…”不重复项目名即可命中；关闭应用重开后同样成立。
- 预算：注入块 ≤ 800 字；live 用例记录 token 前后变化，增幅不超过 10%。

### 3.4.1 第二批·四层记忆的落点（补齐记忆契约）

设计稿 §8.1 写了四层，但没写“本期各层用什么、不用什么”。补一张落点表，避免实现时又冒出一套并行状态。

| 层 | 载体 | 当前状态 | 本期动作 |
|---|---|---|---|
| 工作记忆 | `lg_checkpoints` / `lg_writes`，`threadId = thread:${sessionId}`（`phase2.ts:3241`） | 已用；中断恢复靠它 | 不动。恢复时不清 facts，facts 是消息的一部分 |
| 情节记忆 | `assistant_messages`（`db.rs:550`）+ `ui_json.facts` | 表在用；facts 未落 | §3.4 实现 |
| 语义记忆 | `knowledge_*` / 书籍 wiki | 已用（只读工具） | 不动 |
| 读者画像 | `assistant_profile`（`db.rs:950`） | 建表后无读写 | **本期不启用**：没有采集入口、没有用户确认流程、也没有评测能证明收益；先不接，避免多一份“看起来有记忆”的假象 |
| 程序记忆 | 系统提示 + 工具描述（`injection.ts:5`） | 拼接式，规则集中在两处 | 不动。新增 rules 只进 `buildSystemPrompt`，不散到各工具 |

**facts 生命周期（补全）：**

- **产生**：只在 `commit` 时按白名单从本轮 `tool.finished` 提取；一次回答一条 `facts` 数组，不跨轮合并。
- **注入**：取当前会话**最近 3 轮**的 facts，按新到旧去重，最多 8 条/800 字；不跨分支、不跨会话。
- **失效**：审计被撤销不删历史 facts；注入文案固定写明“引用前用工具确认”，写工具仍按 id 校验并回填错误。
- **淘汰**：超出 8 条/800 字时按“写类优先于导入类、导入类优先于查询类”保留，其余丢弃。
- **删除**：会话删除时随消息一起删，不做单独回收；`assistant_threads` 本期继续不启用。

**为什么不用 `assistant_profile` 现在就做画像**：画像的价值在于“长期偏好”，需要采样、确认、纠错三个入口；没有入口的画像只会把过期判断固化进提示，反而增加错误。等有真实使用数据与确认界面再单独立项。

### 3.5 第二批·能力披露（对应 P05）

**改法**：注册策略不变（写工具必须伴随审批入口），把“为什么不可用、下一步怎么做”告诉模型。

- `PageContext` 增加可选字段：

```ts
capabilities?: {
  available: string[]                 // 工具名
  unavailable?: Array<{ name: string; action: string }>
}
```

- `phase2.ts` 在装配工具时同步生成：例如没有 `scan` 时登记 `{ name: 'project_import_folder', action: '请用户先点助手菜单里的「导入文件夹」选择文件夹并扫描' }`。
- `buildPageContextPrompt` 渲染成两三行，不泄露内部 id。
- 工具描述不动，避免两处维护。

**为什么不“常驻注册 + 返回结构化错误”**：写工具的注册本身就是安全边界（`phase2.ts:3060` 的注释已经说明），常驻注册会把没有审批入口的写能力暴露给模型；披露 + 保持门控更稳。

**验收**：

- live 用例 `learning-import-no-scan-01`：没有扫描件时说“把这个文件夹导入”，模型应请用户先选文件夹，不得编造路径或声称已导入。
- 有扫描件时同一句话应直接调用 `project_import_folder`。

### 3.6 第二批·两套项目只读打通（对应 P06）

**方案**：不合并表，先把关系说清楚。

- 术语固定：**学习项目** = 目标 + 书单；**阅读项目** = 书库目录结构。
- 新增只读工具（名字待实现时最终确认）：
  - `library_project_list`：阅读项目列表（id、标题、kind、书数、来源路径是否可读）。
  - `library_project_tree`：某阅读项目的目录树（复用 `list_project_nodes`）。
- `project_import_folder` 返回值增加 `libraryProjectId` 与 `projectKind: 'library'`；现有 `projectId` 保持不变，避免破坏已有调用。
- 工具描述明确写“阅读项目与学习项目是两个概念；想拿导入结果建学习项目，用 `project_create` 并从 `library_books` 选书”。
- 审批卡片文案改为“导入为阅读项目（书库目录）”，避免用户以为是学习项目。

**不做**：合并两张表。成本是一次大迁移与全量回填、UI 改造，收益与风险不成比例；等“阅读项目也要有目标/复习”成为明确需求再单独立项。

**验收**：

- contract 用例：导入回执含 `libraryProjectId`；`library_project_list` 能看到它；`project_list` 仍看不到（这正是两个概念）。
- live 用例：导入后追问“这个阅读项目里有几本书”，模型用 `library_project_tree` 或 `library_project_list` 回答，而不是编造。

### 3.7 第三批·写操作幂等（对应 P07）

**链路**：`toolCallId` 是模型给的工具调用 id，跨恢复保持不变，适合作为幂等键。

- `ToolExecutor.execute` 的上下文增加可选 `toolCallId`；`graphs/agent/tools.ts` 从 LangChain 的 `config.toolCallId` 取出并传入（框架在 `ToolNode` 调用工具时已带该字段）。
- 写工具把 `toolCallId` 传给 Rust 命令（`learning_tool_project_create/update/books_set`、`learning_tool_project_import`，以及既有写工具按需）。
- 迁移 87：`tool_audit` 增加 `tool_call_id TEXT` 与 `status TEXT`（`running/done`），唯一索引 `(source_id, tool_call_id) WHERE tool_call_id IS NOT NULL`。
- 执行顺序：
  1. 事务内按 `(source_id, tool_call_id)` 查询；
  2. 命中 `done` → 直接返回 `result_json`，不再写；
  3. 命中 `running` → 返回可行动错误“上次执行可能已完成，请在书库/项目里确认”，**不重放**；
  4. 未命中 → 插入 `running` 行，执行写入，更新为 `done` 并写 `result_json/undo_json`，同一事务提交。
- 导入的 undo 快照较大，仍按现有方式保存；`running` 残留由启动清理按 10 分钟过期。

**验收**：

- Rust 测试：同一 `toolCallId` 连续调用两次 → 一条审计、两次返回同一结果；不同 `toolCallId` → 两条。
- 手工：模拟写入后立刻杀进程，重启恢复同一中断 → 不产生第二个项目，界面提示检查。

**实施记录（2026-11-17）**：

- 迁移号按 `db.rs` 实际顺延落到 **95**（不是本节的 87）：`tool_audit` 加 `tool_call_id`、`status`（`running/done/failed`）与唯一索引 `(source_id, tool_call_id)`。
- 覆盖助手 9 个写工具：`add_to_review`、`create_concept_card`、`update_wiki`、`save_note`、`start_compile` 与 `project_create`、`project_update`、`project_books_set`、`project_import_folder`。链路由 `ToolExecutor.execute` 上下文 → LangChain `config.toolCallId` → 写工具 → Tauri 命令。
- 比设计多一个 `failed` 状态：文件/导入类命令先落 `running` 审计，执行失败或崩溃残留标 `failed`，重放返回“上次执行可能已完成，请确认”，不静默重写；启动时把超过 10 分钟仍 `running` 的行标为 `failed`。
- **边界**：`knowledge_change_apply` 不纳入本批。它已有 `id + baseHash` 基线与变更单语义，重复应用返回 `stale_base`/冲突，不会静默重复写。

### 3.8 第三批·`scanId` 生命周期（对应 P08）

- 把扫描句柄从进程内 `Vec` 迁到 `scan_tickets(id, path, title, book_count, created_at)`，保留 30 分钟，启动时清理过期行；迁移 87 一并做。
- `scan_ticket` 错误改为结构化：`{ code: 'scan_expired', action: 'rescan' }`；工具层转成“扫描已过期，请让用户重新选择文件夹”的工具消息，模型能据此引导用户。
- 路径只落本机数据库，不上传；与 `projects.source_path` 的现有做法一致。

**验收**：

- Rust 测试：过期后调用返回 `scan_expired`；重启后未过期句柄仍可用。
- live 用例：扫描 → 重启应用 → 让助手导入，仍成功或明确提示重扫，不出现未知错误。

### 3.9 审批粒度（对应 P09，暂不定）

只做记录，不在本方案排期：可以给 `save_note` 这类低风险写加“本会话内允许”，但需要产品确认默认值与撤销范围。`add_to_review`、`start_compile`、项目写不放开。

### 3.10 书库助手入口（对应 P10）

依赖 P06 的只读工具。`App.tsx` 增加书库视图挂载，`pageContext.view = 'library'`；阅读项目页传入 `libraryProjectId`（新增字段，与 `projectId` 区分）。不在第一批做，避免和 P06 命名调整交叉。

### 3.11 第二批·工具体系规格（补齐工具契约）

26 个工具（桌面端注册 20 个，领域/知识 6 个未接线）不缺实现，缺一份“新工具照这个写”的规格。**完整声明契约、模型侧字段与插件申报见 [工具与插件接入方案](../assistant/TOOL_SYSTEM.md)**；本节只留 review 检查项，字段定义以该册为准。

**① 分类（按语义，不靠前缀猜权限）：**

| 类 | 工具 | 审批 |
|---|---|---|
| 检索 | `search_text`、`search_annotations`、`read_wiki`、`get_context`、`lookup_concept`、`knowledge_search`、`knowledge_read_page`、`compile_status` | 无 |
| 项目读 | `project_list`、`project_get`、`library_books`、`book_chapters`、`library_project_list`、`library_project_tree` | 无 |
| 领域读 | `domain_list`、`domain_page_list` | 无 |
| 写 | `add_to_review`、`create_concept_card`、`update_wiki`、`save_note`、`start_compile`、`project_create`、`project_update`、`project_books_set`、`knowledge_change_apply` | 必须 |
| 导入 | `project_scan`（读）、`project_import_folder`（写） | 后者必须 |
| 变更预演 | `knowledge_change_preview` | 无 |

**② 命名与参数：**

- 目标名 `命名空间.动作`（`project.create`、`search.annotations`），命名空间与保留段规则见 [TOOL_SYSTEM §3.2](../assistant/TOOL_SYSTEM.md#32-命名空间与版本)；现有扁平名保留一个版本别名，映射见 [TOOL_SYSTEM §9](../assistant/TOOL_SYSTEM.md#9-工具目录与迁移映射)。
- 定位优先级固定为：**显式 id > 名称解析 > 当前页面上下文缺省**。写工具允许缺省当前项目，但名称解析必须回候选而不是猜第一个（`project-write-tools.ts:151`–`184` 已是这个行为）。
- 路径永远不作为参数；导入只收 `scanId`。
- 分页统一 `limit`（默认由工具定上限）+ 信封里的 `next`；不新造 `page/pageSize`。

**③ 错误码契约：**

```
INVALID_INPUT | NOT_FOUND | AMBIGUOUS | CONFLICT | OUT_OF_BOUNDS |
EXPIRED | UNAVAILABLE | TIMEOUT | RATE_LIMITED
```

- 与插件契约、工具接入册同一套 13 码词表，其中 9 个模型可见；完整表见 [TOOL_SYSTEM 附录 A](../assistant/TOOL_SYSTEM.md#附录-a-错误码词表)。
- Rust 命令逐步改为返回 `{ code, message, hint? }`；未改完的纯字符串 `Err` 由适配层按文案前缀映射，映射表集中在一处，不散落。
- `AMBIGUOUS` 必须带候选（名称 + id），模型据此追问；`EXPIRED` 必须带 `action`（如 `rescan`）；`CONFLICT` 用于“已存在同名项目”“已在编译中”。
- 错误同样走 §3.2.1 的信封，`ok: false`。

**④ 写工具契约：**

- 必须返回 `auditId`；确实不可撤销时要显式 `undoable: false` 并给理由，不能默默不返回。
- 审计行必须能对上检查点：迁移 87 后写 `tool_call_id` 与 `status`（§3.7）。
- 审批卡片文案用用户语言，不出现内部 id（现有 `WRITE_TOOL_LABELS` + 预览已按这个方向）。

**⑤ 风险分级：**

| 级 | 含义 | 处理 |
|---|---|---|
| L0 | 只读 | 无审批 |
| L1 | 可撤销写 | 单次审批（现状） |
| L2 | 不可撤销/破坏性 | 本期不开放（删除项目、删书） |
| L3 | 外部副作用/花钱 | 单次审批 + 预算守卫（`start_compile` 现状） |

**⑥ 合并门槛（替代“凭感觉合并”）：**

- live 基线满足任一条件才进入合并评估：`redundant ≥ 20%`，或 `tool_exact < 85%` 且失败样本集中在同一对工具。
- 合并原则“同一意图只留一个入口”；被合并方保留一个版本的别名，并在描述里指向新入口。
- 合并前必须先有该对的 contract 用例，否则不允许动。

**⑦ 规模上限**：单轮注册工具数 ≤ 20。当前定义 26 个，桌面端实际注册 **7–20** 个（阅读页带扫描正好 20；领域/知识 6 个已实现但未接线，见 [技术方案 §1.3](../assistant/TECHNICAL_DESIGN.md#13-工具注册矩阵当前)）。新增工具前必须先裁剪注册条件或合并工具，不能直接加。

**⑧ 声明完整性（模型侧与插件侧）：**

- 每个工具必须有 `whenToUse`、`whenNotToUse`、`returns`、`cost`、`group`、`outputSchema`、`errorCodes`，缺一项视为规格未完成；`tool-lint` 在构建期检查。
- 模型侧描述有预算（单工具 ≤400 字符、单轮 ≤6,000 字符），超限先拆组或降为 brief，不允许硬塞。
- 插件通过 manifest `contributes.tools` 申报工具，执行代码与声明分离；第三方默认关闭、只读、命名空间登记冲突即拒绝。字段、加载顺序与验收见 [TOOL_SYSTEM §7](../assistant/TOOL_SYSTEM.md#7-插件工具申报)。
- 执行统一走 core 管线（权限 → 参数 → 审批 → 执行 → 输出校验 → 审计），助手不再单独维护一套审批；字段与阶段见 [TOOL_SYSTEM §6](../assistant/TOOL_SYSTEM.md#6-执行管线统一)。

---

## 4. 数据与接口变更清单

| 项 | 类型 | 是否破坏兼容 | 批次 |
|---|---|---|---|
| `assistant_runs` / `assistant_run_events` / `assistant_feedback` 三表 | 迁移 86 | 是（需迁移） | 0 |
| `trace_begin/append/finish/list/get/stats/export/clear` 命令 | Tauri 命令 | 否，新增 | 0 |
| 设置页新增“诊断”分栏 | UI | 否 | 0 |
| `project_list` 输出去掉 `books` | 工具输出 | 仅助手内部，UI 不用 | 1 |
| `assistant_messages.ui_json` 增加 `facts` | JSON 字段扩展 | 否，读取方做可选解析 | 2 |
| `PageContext.capabilities` | 类型扩展 | 否，可选字段 | 2 |
| `ToolExecutor.execute` 上下文增加 `toolCallId` | 类型扩展 | 否，可选字段 | 3 |
| `tool_audit` 增加 `tool_call_id`、`status` + 唯一索引 | 迁移 87 | 是（需迁移） | 3 |
| `scan_tickets` 新表 + 启动清理 | 迁移 87 | 是（需迁移） | 3 |
| `learning_tool_*` 命令增加 `toolCallId` 参数 | Tauri 命令参数 | 否，可选参数 | 3 |
| `library_project_list/tree` 工具 | 新工具 | 否 | 2 |
| `project_import_folder` 返回值增加 `libraryProjectId/projectKind` | 工具输出 | 否，追加字段 | 2 |
| 工具结果统一信封（`item/items/total/next/truncated/hint`、错误 `ok/code`） | 工具输出 | 否，只追加字段 | 2 |
| `ToolErrorCode` 扩到 8 个码 + Rust 结构化错误 | 类型 + 命令契约 | 是（命令返回形状），适配层兼容旧字符串 | 2 |
| `createLangChainTools` 增加 `contextBudget` | 运行时参数 | 否，默认开启 | 2 |

---

## 5. 实施顺序与工作量

| 顺序 | 工作 | 依赖 | 估时 |
|---|---|---|---|
| 0 | Trace 三表 + 采集 + 单轮详情 + 诊断页 + 反馈 + 导出 | 无 | 2 天 |
| 1 | 评测脚手架 + contract 套件 + 首批 30 条用例 | 0（复用导出格式） | 1.5 天 |
| 2 | `project_list` 瘦身 + 测试 | 无 | 0.5 天 |
| 3 | 审计实时刷新 + 失败计数语义 | 无 | 0.5 天 |
| 4 | `library_project_list/tree` + 导入回执 + 文案 | 1 | 1 天 |
| 5 | 结构化记忆（facts 提取/落库/注入） | 1 | 1.5 天 |
| 6 | 能力披露 | 1 | 0.5 天 |
| 7 | 统一结果信封 + 错误码契约 + 单轮预算 | 1 | 1.5 天 |
| 7.5 | 工具声明与插件接入（批 0–4，详见 [TOOL_SYSTEM §10](../assistant/TOOL_SYSTEM.md#10-分批施工)） | 1 | 9 天（与第 6、7 项重叠约 1 天） |
| 8 | 写幂等 + 迁移 87 | 1 | 1.5 天 |
| 9 | `scanId` 持久化与过期 | 8（同批迁移） | 0.5 天 |
| 10 | live 评测跑基线并记录 | 1、4、5、6、7 | 0.5 天 |

第 0 批先做；第 1–3 项可并行；第 4–7、7.5 项可并行；第 8–9 项必须同批迁移。合计约 19.5 人日（原有 11.5 + 工具接入 9 − 重叠约 1）。

**每批结束都必须：**

- `npm test -w @glossa/assistant`、`npm run build -w @glossa/desktop`、`cargo test --lib` 通过；
- contract 评测 100%；
- 至少一次真实 provider 的 live 评测，报告落 `runs/`；
- 涉及 UI 的项在真机走查，不以“构建通过”代替。

---

## 6. 风险与回滚

| 风险 | 处理 |
|---|---|
| facts 过期（项目被删/改名） | 注入文案明确“以工具最新结果为准”；写工具仍按 id 校验并回填可行动错误 |
| 记忆块增加 token | 上限 8 条 / 800 字；live 评测记录前后 token，增幅超 10% 回退 |
| live 评测消耗额度 | 默认不跑；单次用例设 `maxModelCalls`；总量按预算守卫截断 |
| 迁移 87 失败 | 现有迁移前已自动快照（`db.rs:215`）；迁移本身包事务；Rust 测试覆盖新旧库 |
| `project_list` 输出变化影响别处 | 只有助手工具使用；测试固定形状；UI 走自己的命令 |
| 幂等误判（用户确实想连续执行两次相同写） | 幂等键是 `toolCallId`，不同轮次 id 不同，正常重复操作不受影响 |

---

## 7. 验收口径

**自动：**

- contract 评测 30 条全部通过；
- 新增单测覆盖：列表形状、信封分页、预算耗尽不产生副作用、facts 提取与截断、能力披露文案、幂等重放；
- Rust 测试覆盖：同一 `toolCallId` 去重、`scanId` 过期与重启、结构化错误码、trace 崩溃收尾与限额；
- trace 脱敏测试：`sk-*`、`Bearer *`、`api_key=*` 写入后均为 `[REDACTED]`，提示/输出/工具正文不可检出；
- 工具声明 lint：26 个工具字段齐全、描述在预算内、错误码属于统一词表；
- 导出包可被评测脚本直接读取，指标 SQL 与 §7 口径一致；
- 现有门禁不回退。

**实机（必须真跑，不以 mock 代替）：**

1. 学习页两轮对话：建项目 → 下一轮直接改目标（不重复项目名）；
2. 关闭应用重开后继续同一会话，第二轮事实仍生效；
3. 原生选择器选文件夹 → 扫描 → 助手导入 → 书库 5 本变 7 本 → 撤销恢复；
4. 审计面板保持打开时写入，新记录立即可见；
5. 无扫描件时要求导入，模型引导用户先选文件夹；
6. 写操作注入一次工具错误，模型自愈且汇总显示“已自动重试”；
7. 模拟崩溃恢复：同一中断续跑不产生重复项目；
8. 一轮真实问答后打开“详情”，时间线顺序、工具耗时、上下文构成、token 与实际一致；
9. 运行中杀进程，重启后诊断页显示该轮为“已中断”，不混入失败率；
10. 点踩一次并导出，反馈出现在导出包中，备注已脱敏。

---

## 8. 不做与理由

| 不做 | 理由 |
|---|---|
| 多 agent / planner | 当前任务面（问答 + 项目维护 + 编译排队）单 agent 足够；加入规划层只会增加轮数与不确定性 |
| 让模型决定撤销策略 | 撤销是确定性回滚，必须由审计数据驱动，不能交给模型 |
| 合并 `projects` 与 `learning_projects` | 迁移与 UI 改造成本高；先通过只读工具让两个概念可被正确使用 |
| 本期合并检索类工具 | 语义重叠确实存在，但没有评测数据前合并是凭感觉；等 live 基线出来再判定 |
| 开放删除项目/删除书工具 | 破坏性且不可恢复；保留在界面里由用户显式操作 |
| 把工具调用全文回放进历史 | provider 兼容与压缩成本高；先用结构化 facts 解决 id 与事实连续性 |
| 云端遥测 / OpenTelemetry collector | 桌面单机、隐私优先；本地 trace + 显式导出已经够评测与诊断，引入 collector 只会增加部署面 |
| 自动改代码或无人批准上线（L3） | 单用户样本不足以支撑自动上线；进化只到“自动提案 + 人批 + 自动回滚” |

---

## 9. 下一步

1. **设计已完成，先不施工**：trace 与进化闭环见 [assistant-trace-and-evolution.md](assistant-trace-and-evolution.md)，召回阶梯与补检重答见 [assistant-recall-expansion.md](assistant-recall-expansion.md)，工具声明与插件接入见 [TOOL_SYSTEM.md](../assistant/TOOL_SYSTEM.md)；本文件只保留问题账、批次与契约；
2. 施工从第 0 批开始：trace 三表 + 采集 + 单轮详情 + 诊断页 + 反馈 + 导出，验收以“能从界面解释一条真实 run”为准；
3. 第 0 批完成后落评测脚手架与 30 条用例，导出包直接作为评测输入；
4. 第三批统一走迁移 87，幂等与 `scanId` 一起改，避免两次迁移。

§2.5 里的“缺细节”项已有成文契约（§3.2.1 / §3.4.1 / §3.11），但**均未实现**；`assistant_profile` / `assistant_threads` / `assistant_confirmations` 三张死表继续不启用，读者画像与分支记忆未定，不在本轮排期。
