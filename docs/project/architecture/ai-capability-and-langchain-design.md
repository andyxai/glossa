# Glossa AI 能力层与 LangChain 生态统一设计

- 状态：草案 v2（2026-11-13），待评审。决策记录见 [ADR 0003](../adr/0003-ai-capability-layer-and-langchain-providers.md)。
- 基线：本文是 [AI 运行时与多端能力设计](ai-runtime-design.md)（下称「基线设计」）的演进，不重写基线；只改「照做会错」的当前态，冻结基线加取代指针。
- 取代关系：反转 [ADR 0002](../adr/0002-ai-runtime-langgraph.md) 第 43 行「不使用 LangChain 供应商模型类」；ADR 0002 其余结论（LangGraph 拥有编排、WebView 同构硬约束、不自写 loop）保留。
- 过程数据详设：[助手可观测性与自主进化设计](assistant-trace-and-evolution.md)（事件白名单 / 指标口径 / 进化闭环细节的维护方）；本文负责把它与三层结构整合，并定「复用框架 trace 引擎」的采集方式。
- 范围：四件事合并设计、一同开发——(A) AI 能力复用层 + 助手能力感知；(B) 模型传输收进 LangChain/LangGraph 生态；(C) 过程数据底座；(D) 效果分析与优化闭环。
- 指导原则（用户拍）：**LangGraph 生态能用的都用 LangGraph 生态**；一套 AI 框架、长期低维护、复用同一框架能力；**整体过程数据用来做效果分析和优化**。

---

## 0. 摘要与结构地图

把 AI 架构收成三层 + 一条横切：

```
助手编排层（LangGraph）─┐
能力层（纯内核+descriptor）─┼─ 经框架回调汇入一棵 run 树 ─→ 过程数据底座 ─→ 效果分析与优化闭环
模型层（GlossaChatModel）─┘
```

- **结构目标**：一套框架（删 AI SDK）、能力复用（一份内核两种投影）、自研最少。
- **效果目标**：整体过程数据可采集 → 效果可分析 → 优化闭环可运转（质量天花板 + 学习闭环）。
- **枢纽**：框架的 trace 引擎（`BaseTracer` / `RunCollectorCallbackHandler`）与 checkpoint 引擎（`BaseCheckpointSaver`）同时服务两个目标——复用它们既省自研，又免费拿到 run 树 / 计时 / token / 工具生命周期，正是效果分析的数据底座。**过程数据不是第四层，是横切三层的一等公民。**

结构地图：

| 部分 | 节 | 答什么 |
|---|---|---|
| I 目标与现状 | §1–§3 | 目标函数、现状核验、决策汇总 |
| II 结构 | §4–§6 | 能力层、助手编排、模型层迁移 |
| III 过程数据与效果 | §7–§8 | 过程数据底座（复用框架引擎）、效果优化闭环 |
| IV 验证与治理 | §9–§16 | 效率、WebView 硬门、验证、迁移、测试、风险、回写、未决 |

架构图：[glossa-ai-capability-architecture.svg](glossa-ai-capability-architecture.svg)。

## 1. 目标函数与收益分账

目标函数：

> 在「WebView 可运行 + 本地优先 + 用户可感知效果不退化」约束下，最大化「框架能力复用 × 过程可观测 × 效果可优化」，最小化「自研代码量 × 框架套数」。

按用户可感知效果排序，工程整洁另列：

| 维度 | 这次买到什么 | 性质 |
|---|---|---|
| 用户可感知效果 | 正常情况下零变化（输出质量 / 流式手感 / 超时行为保持一致） | 保持不变，非升级 |
| 用户可感知效果（风险侧） | parity 没对齐会看到：思考关不掉、usage 漏记、本地流式断、Anthropic 在 WebView 报错 | 退化风险，用 parity 门挡 |
| 用户可感知效果（效率红利） | 分档选模型落地后：翻译 / 评分更快更省，问答首字更快 | 迁移后才好系统性做 |
| **效果可优化（新增）** | 过程数据底座 + 评测基线 + 提案闭环：能定位「为什么答得差」并系统性改进 | 质量天花板红利，需人批闸门，不自动 |
| 工程整洁 | 删一套依赖、删双重包装、模型层只剩一个自研类、trace 复用框架引擎 | 维护成本下降 |
| 能力复用 | 助手与学习共享能力内核；加能力 = 注册 descriptor | 长期红利 |

**诚实边界**：
- 效率红利（分档选模型 / 跳过空循环 / 缓存）是「调优」，不是换框架的自动产物。
- 效果红利（质量提升）是「闭环运转 + 人批」的产物，不是采了数据就自动变好。架构给的是「让这些问题能被系统性发现和解决的结构与原料」。

## 2. 现状核验（证据锚点）

### 2.1 唯一接缝

整套 AI 是「一个传输 + 两条编排」，AI SDK 被关在一个文件里：

- AI SDK import 只在 `packages/assistant/src/gateway.ts:12-15`，全仓无第二处。
- 唯一稳定接缝 = `Gateway.stream(GatewayRequest): AsyncIterable<GatewayChunk>`（`events.ts:88`）。所有消费方只依赖它。
- agent 桥 `GatewayChatModel`（`graphs/agent/model.ts:51`）包的是 **Gateway 接口**而非 AI SDK——换传输它本可不动。
- 编译图与 legacy **共用同一套 `PipelinePorts`**（`graphs/compile/ports.ts:67`），背后是 `createGatewayExtractPort` / `createGatewayMergeAdjudicator`（`apps/desktop/src/composition/phase2.ts:777 / 803`）。换一次传输，两条编译路径同时覆盖。

### 2.2 能力复用现状（三类）

| 能力 | 现状 | 证据 |
|---|---|---|
| 问答 / 释义 | **已共享**同一个问答图 | `createChatGraph`（`graphs/chat/graph.ts:56`）；划线问含义（`Reader.tsx:3555`、`KnowledgePanel.tsx:468`，`scope:'paragraph'`）与助手问答（`phase2.ts:3388`）都调 `runChat`。区别仅 `sessionId`→`commit` 落记忆 |
| 苏格拉底 / 费曼 | **两套并行状态机** | `learning/socratic/machine.ts`（3 轮、hint 0/1/2、typed input）vs `assistant/graphs/chat/modes.ts`（同 3 轮、同档位、吃自然语言）。费曼两边都五维。**assistant 零 import `@glossa/learning`** |
| quiz / grade / 掌握度 / 复习 | **孤岛**，助手够不到 | 助手工具只有 knowledge / domain / project（`knowledge-tools.ts` / `domain-tools.ts`）；learning 能力未暴露给助手 |

关键分账：苏格拉底 / 费曼重复的是「状态机 + 提示词」，**不同的是输出投影**——助手版产对话引导（不打分），learning 版产打分证据（喂掌握度）。所以复用边界是**纯内核**，不是整个功能。

### 2.3 已设计 vs 已实现（避免把设计当现状）

| 项 | 基线设计 | 代码现状 |
|---|---|---|
| 角色路由 | §6.2 列 9 角色 | **只实现 2 个**：`models/router.ts` 的 `ModelRole='chat.main'\|'chat.fast'`，`phase2.ts:3067/3078` 仅问答用 |
| 结构化输出 | §6.6 用 AI SDK `generateObject/streamObject` | **未用 generateObject**；实际是 prompt 求 JSON + 文本解析（`parseQuizJson` / `parseShortAnswerGrade` / `parseFeynmanScore`）。`jsonSchema`（`gateway.ts:222`）只用于工具参数声明 |
| 任务注册表 | §6.8 `TaskDefinition<I,O>` | 设计存在，代码未见统一注册表实现 |

**对迁移有利的两点**：结构化输出走 prompt+parse，**传输无关**，换栈不动；角色路由已有骨架，分档选模型是「补齐 9 角色」而非从零建。

### 2.4 依赖现状

- 已装：`@langchain/core 1.3.5`、`@langchain/langgraph 1.7.2`、`langchain 1.6.3`、`@langchain/langgraph-checkpoint 1.2.2`。
- **未装（要新增）**：`@langchain/openai`、`@langchain/anthropic`、`@langchain/google-genai`。
- 待删：`ai@^7.0.163`、`@ai-sdk/anthropic|google|openai-compatible`。

### 2.5 真约束 vs 过渡态

- **真架构约束**：WebView 必须可运行（ADR 0002 否 Mastra 的唯一硬理由）；本地优先、不上传（隐私）。不动。
- **过渡态、可改**：`Gateway/GatewayChunk` 自定义流式契约、`GatewayChatModel` 双重包装、chat 模式里重写的 socratic/feynman、legacy 手写编译流水线、trace 旁挂事件流的采集方式。这些是历史产物，不是框架能力限制。

### 2.6 过程数据现状（三档，已回查）

| 档 | 内容 | 证据 |
|---|---|---|
| 已接线 | plugin trace 成功+失败+耗时；retrieval trace 耗时；观测面板读 `runtime_traces` | `plugin-provider-bridge.ts:29/41`、`phase2.ts:320`、`ObservabilitySection.tsx` |
| 接了一半 | **ai trace 只记 token、只成功路径、无耗时无失败**（`status` 写死 `'ok'`，从账本回调触发） | `phase2.ts:753` |
| 装置在、没喂 trace | LangChain 回调管理器已接到模型桥（只用于吐字）；LangGraph `streamMode` 三张图都在消费（喂 UI 不喂 trace） | `model.ts:89`、`agent/run.ts:124` |
| 完全没建 | 按轮次串起来的效果时间线 `assistant_runs`/`assistant_run_events`/`assistant_feedback`（设计稿未施工） | `assistant-trace-and-evolution.md` |

**关键区分**：`runtime_traces`（迁移 87，`db.rs:1366`）是**运维元数据**（kind/status/耗时/token），答「跑没跑、慢不慢、花多少」；用户要的**效果过程数据**（上下文构成 / 召回判定 / 引用校验 / 评分 / 反馈 / prompt 版本，按轮次串成时间线）答「为什么答得好或差、该拧哪颗螺丝」，后者未建。

**框架引擎已可用（本机核验）**：`BaseTracer` 自动建 span 树（`Run` 带 `trace_id/parent_run_id/dotted_order`，`core/tracers/base.d.ts:23-32`），LLM/工具/检索/链生命周期全有（`:106-258`）；`RunCollectorCallbackHandler` 本地收 `tracedRuns`、`persistRun` 可重写（`run_collector.d.ts:7`）；`BaseCheckpointSaver` 含 channel 版本/pending writes/serde（`langgraph-checkpoint/base.d.ts:84`）；`RunnableConfig.callbacks` 可挂 tracer（`core/runnables/config.d.ts:12`）。**这些是成熟方案，直接用，不自研引擎。**

## 3. 决策汇总（开放项已拍）

| # | 决策 | 选择 | 理由 |
|---|---|---|---|
| D1 | 迁移架构 | **方案二**：原生 `GlossaChatModel` + 薄 Gateway 接缝 | 真正一套框架、agent 原生、自研最少 |
| D2 | 收掉薄接缝 | **暂不做**（Phase 5） | 保留消费方接口与 mock 测试缝，收益边际 |
| D3 | 编译 runtime legacy→graph | **与本次正交，不混入** | 传输迁移 ≠ 编排默认化 |
| D4 | 能力内核物理位置 | **放 learning/knowledge（纯），不新建包** | 基线 §3.3 已允许 assistant→learning |
| D5 | 助手能力感知 | **混合**：考察类确定性状态机 + 知识查询类 tool 路由 | 考察保教学节奏，查询要灵活 |
| D6 | 文档形态 | 四件事**合并本文**，一同设计开发 | 能力层在模型层之上，过程数据横切 |
| **D7** | **trace/checkpoint 引擎** | **复用框架**：`RunCollectorCallbackHandler` 子类 + `BaseCheckpointSaver`；**不用 LangSmith 云后端** | 框架白给 run 树/计时/token/生命周期；本地优先+隐私+WebView 排除云后端 |
| **D8** | **过程数据底座** | 框架 run 树 → 本地 `assistant_runs`/`assistant_run_events`；自研只做落库适配 + 隐私白名单 + 效果信号关联 | span 树框架建，不自研；质量信号是 Glossa 专属 |
| **D9** | **效果优化闭环** | **L2**：自动诊断 + 自动提案 + 人批 + 自动回滚；只调配置面 | 单用户样本不足，L3 护栏成本高于收益 |

> D4 修正：讨论初稿曾提议新建 `packages/capabilities`。核验基线 §3.3 依赖方向已含 `assistant → learning`，且 learning 已是纯逻辑包，故共享内核留在 learning/knowledge 即可。
> D7 修正：讨论初稿曾把「span 父子树」列为自研。核验本机 `@langchain/core` 后确认框架 `BaseTracer` 自动建 span 树，自研面收窄到产品层（落库适配 / 隐私 / 效果信号 / 闭环）。

## 4. 能力层架构

### 4.1 能力内核边界

一个能力 = **纯内核 + 模型契约 + descriptor**，框架无关：

```
能力（capability）
├─ 纯内核：状态机 / 提示词 / schema / 打分（在 learning / knowledge，不碰网络/UI/平台）
├─ 模型契约：经统一模型层调用，带 role（§6.2）+ schemaVersion（§6.8）
└─ descriptor：name / 输入输出 schema / permission / scope / 何时用
```

- 复用边界 = 纯内核，**不是编排**。助手把能力包进「对话 + 记忆 + 工具路由」，学习工作台包进「结构化 UI + 掌握度」。一份内核，两种投影。
- 确定性逻辑（复习调度、掌握度衰减、苏格拉底轮次、费曼维度推进）不进图，留在 learning（基线 §7.1）。

### 4.2 能力清单全表

| 能力 | 纯内核位置 | 投影 | 模型角色（§6.2） | 助手接入方式 |
|---|---|---|---|---|
| ask / explain | `assistant/graphs/chat` + recall | 助手对话 / 划线快问 | chat.main | 问答图本身（非 tool） |
| socratic | `learning/socratic/machine`（共享） | 助手对话引导 / learning 打分 | chat.main | 确定性模式 |
| feynman | `learning/feynman/state` + `rubric`（共享） | 助手对话 / learning 打分 | chat.main + practice.grade | 确定性模式 |
| quiz | `learning/quiz/{contracts,session}` | learning 工作台 / 助手对话考察 | practice.generate | **暴露为 tool** |
| grade | `learning/quiz/grade` | quiz 评分 / 费曼维度评分 | practice.grade | tool / 模式内调用 |
| translate | `assistant` translation | 划词 / 章 / 全文 | translate | 直接调用（批量可缓存） |
| compile | `knowledge/pipeline`（纯） | 编译图 / legacy | compile.extract + compile.merge | 变更单 `compile.start` |
| embedding | ONNX / Ollama | 桌面向量化 | embedding | 内部 |
| knowledge query / change | `knowledge-tools` / `domain-tools` | 助手 tool | chat.main | **tool 路由** |

### 4.3 三类处理

1. **已共享（ask/explain）**：保持。不「统一」已统一的东西。
2. **去重（socratic/feynman）**：纯状态机收敛到 learning（已存在），`chat/modes.ts` 改为「自然语言→typed input 适配 + 调用 learning 内核 + 对话投影」。**共享机器与提示，保留两种输出投影。**
3. **暴露孤岛（quiz/grade）**：把 learning 能力注册成助手 descriptor（见 §5）。

### 4.4 依赖方向（对齐基线 §3.3，不新建包）

```
apps/*
  → assistant（编排：图 / agent / 能力注册 / 记忆 / trace 采集）
  → knowledge（纯内核）
  → learning（纯内核）
  → core
assistant
  → @langchain/langgraph + @langchain/core + langchain
  → @langchain/openai|anthropic|google-genai（新增，模型层）
  → knowledge / learning / core
  ✗ ai / @ai-sdk（删除）
  ✗ Rust / Tauri API / DOM
```

- assistant 内不允许 `isDesktop()/isMobileShell()`；平台差异经注入的 `PlatformPorts` / `CapabilitySet`（基线 §3.3）。
- trace 采集模块 `assistant/src/trace.ts` = `RunCollectorCallbackHandler` 子类，落库经注入的 `TraceStore` 端口（Rust 命令在 apps 侧实现），assistant 不直接碰 Tauri。

### 4.5 能力内核产质量信号（效果分析的原料）

能力纯内核**已经在算**质量信号，只是现在算完就丢。本次把它们落成过程数据（§7）：

| 信号 | 产出点 | 喂什么指标 |
|---|---|---|
| 召回判定 | `judgeRecall`（`learning/review/recall.ts`） | 空召回率 / 无依据率 / 补检收益率 |
| 引用校验 | `verifyCitations`（`chat/graph.ts:119`） | 引用保留率 / 无依据率 |
| 测验 / 评分 | `parseQuizJson` / `gradeScore` / `parseFeynmanScore` | 题目质量 / 评分分布 |
| 提示版本 | `*_PROMPT_VERSION`（learning 各模块） | 灰度分组 / 回滚 |

这些是 Glossa 专属质量信号，框架不知道——作为自定义事件挂到框架 run 树上（§7.3）。

## 5. 助手能力感知与编排

### 5.1 能力注册（descriptor → tools）

- 每个能力注册 descriptor，经 LangChain `bindTools` 喂给 `createAgent`，模型自然「知道」能调什么。
- 现状只注册 knowledge / domain / project；**本次把 quiz / grade 等 learning 能力也注册进去**。
- 加能力 = 注册 descriptor，不再硬编码聊天模式。descriptor 复用基线 §6.8 `TaskDefinition` 的 role + schemaVersion。

### 5.2 混合路由（D5）

| 能力类 | 路由方式 | 理由 |
|---|---|---|
| 考察类（socratic / feynman / quiz） | **确定性状态机** | 保教学节奏，不能让模型乱跳 |
| 知识查询 / 变更类 | **tool 路由** | 灵活，框架原生工具循环 |

写工具仍走 `humanInTheLoopMiddleware` 审批（基线 §7.2），变更单 ≥11 op 或高风险二次确认。

### 5.3 记忆（三种分开，基线 §8.1）

| 记忆 | 载体 | 谁写 |
|---|---|---|
| 会话消息树 | `assistant_sessions` / messages | 问答图 `commit` |
| 模式进度 | `assistant_sessions.mode_state_json` | `commit` |
| 能力状态 | learning 表 | 能力内核经 graph 落库 |

### 5.4 编排层挂框架 tracer

`createAgent` 与三张图（问答 / 编译 / 检验）的 `RunnableConfig.callbacks` 挂同一个 `RunCollector` 子类实例（§7）。框架自动发 `handleChainStart/End`（节点）、`handleToolStart/End/Error`（工具）、`handleLLM*`（模型步），编排层**零散埋点**拿到节点级 span。`streamMode:'updates'` 继续喂 UI，与 trace 互不干扰。

## 6. 模型层迁移（方案二：GlossaChatModel）

### 6.1 目标架构与组件映射

新建**一个**自研模型类 `GlossaChatModel extends BaseChatModel`，直接包 @langchain providers + 定制能力，暴露原生 `.stream()/.invoke()/.bindTools()/.withStructuredOutput()`。

```
UI ── AssistantEvent ── runAgent ── createAgent(LangGraph)
                                      └ GlossaChatModel(BaseChatModel)   [agent 原生，删 GatewayChatModel]
非agent消费方 ── Gateway.stream → GatewayChunk ── ModelGateway(薄适配)
                                      └ GlossaChatModel
                                          └ @langchain providers + 11 项定制能力
```

| 组件 | 现状 | 目标 | 动作 |
|---|---|---|---|
| 传输实现 | `HttpClientGateway`（AI SDK） | `GlossaChatModel` 内 @langchain providers | 重写 |
| 自研模型桥 | `GatewayChatModel`（包 Gateway） | `GlossaChatModel`（包 providers） | 替换 / 删除 |
| agent 装配 | `createAgentGraph(deps.stream)` | `createAgentGraph(deps.model)` | 改签名 |
| 流式契约 | `Gateway/GatewayChunk` | 保留为薄适配 `ModelGateway` | 降级为适配层 |
| 翻译 / 编译端口 / 测验 | 依赖 `Gateway.stream` | 不变（背后换芯） | 不动 |
| 编译图 / legacy | LangGraph / 手写，共用 PipelinePorts | 不变 | 不动（D3） |
| 检查点 | SqliteCheckpointSaver（实现 BaseCheckpointSaver） | 不变（框架引擎） | 不动 |
| 审批 / 步数预算 | 中间件 | 不变 | 不动 |
| 预算 / 账本 / 脱敏 / 超时策略 / presets | budget.ts / ai-policy.ts / presets.ts | 不变（传输无关） | 不动 |
| M0 门控 | mock gateway 验运行时 | 保留 + 新增 provider parity 门 | 扩展 |

### 6.2 11 项定制能力重宿主

全是自研、与 AI SDK 无本质绑定，换栈仍自研，只换宿主形态。**凡涉及 @langchain provider 具体 API 的标「待 G0/G1 验证」——这些包未装，不凭空断言其能力。**

| # | 能力 | 现状（AI SDK） | 目标（LangChain） | 风险 |
|---|---|---|---|---|
| 1 | 三级超时 total/first-token/idle | AbortController + 3×setTimeout | 同逻辑包 `_streamResponseChunks`；LangChain 无内置 first-token/idle，仍自研 | 低 |
| 2 | 预算守卫 | `budget.checkRequest` / `AgentBudgetError` | 不变 | 无 |
| 3 | 钥匙串取密钥 | 每请求 `runtime.getKey` | 构造 provider 前 getKey 注入 | 低 |
| 4 | thinking 开关 | OpenAI `transformRequestBody`；Anthropic/Gemini `providerOptions` | **待验证**：ChatOpenAI 透传 body；ChatAnthropic `thinking`、ChatGoogleGenerativeAI `thinkingConfig` | 高 |
| 5 | usage 记账 | fullStream finish `totalUsage` | 读 `usage_metadata`/`response_metadata`；estimateTokens 兜底 | 中 |
| 6 | 错误映射 | `LoadAPIKeyError/APICallError`→GatewayError | **待验证**：provider 错误类型 / HTTP status，重写 mapError | 中 |
| 7 | missingFinish 启发式 | `/without a finish reason/`+outputChars>0 | **待验证**：LangChain 流结束语义，可能可删 | 中 |
| 8 | 离线检查 | `runtime.isOnline` | 不变 | 无 |
| 9 | fetch 包装 | 自定义 fetch | **待验证**：`configuration.fetch`/`clientOptions.fetch` | 中 |
| 10 | Anthropic 浏览器直连头 | `anthropic-dangerous-direct-browser-access:true` | **待验证**：`clientOptions.defaultHeaders` | 高 |
| 11 | OpenAI 流式 usage | `includeUsage:true` | **待验证**：`streamUsage`/`stream_options.include_usage` | 中 |

1/2/3/8 纯自研逻辑平移；4/5/6/7/9/10/11 依赖 provider 入口，**必须 G0/G1 用真实包验证**。

### 6.3 结构化输出

- 现状 prompt+parse，**传输无关，换栈不动**。
- `generateObject/streamObject`（基线 §6.6）已设计未用；迁移**不强制**改用 `withStructuredOutput`。
- 可选增强：统一模型层稳定后，按 §6.6 把高频结构化任务（quiz/grade）切到 `withStructuredOutput(schema)`。**待 G1 验证各 provider 支持度后再拍，不阻塞迁移。**

### 6.4 Provider parity 矩阵（6 预设）

| 预设 | kind | 关思考字段（现状） | LangChain 目标类（待验证） | 必验 |
|---|---|---|---|---|
| bailian 百炼 | openai | body `enable_thinking:false` | ChatOpenAI(baseURL) | body 透传 + usage |
| ark 方舟 | openai | body `thinking:{type:disabled}` | ChatOpenAI(baseURL) | body 透传 + usage |
| ollama | openai(local) | body `reasoning_effort:none` | ChatOpenAI(baseURL) | body 透传 + 本地流式 + missingFinish |
| lmstudio | openai(local) | body `reasoning_effort:none` | ChatOpenAI(baseURL) | 同上 |
| anthropic | anthropic | providerOptions `thinking:{type:disabled}` | ChatAnthropic | thinking 参数 + 浏览器头 + WebView |
| gemini | gemini | providerOptions `thinkingConfig.thinkingBudget:0` | ChatGoogleGenerativeAI | thinkingConfig + WebView |

未知端点（`resolveAiPreset` 返回 undefined）→ 不下发厂商字段，规则保留。

### 6.5 角色路由落地（补齐 §6.2，效率红利）

- 现状仅 chat.main/fast。本次补齐 9 角色：每个能力 descriptor 带 role，模型层按 role 选 provider+model。
- 分档：translate / grade / embed → 小快模型；compile / socratic / feynman → 思考模型。
- 角色配置变更写账本与运行记录，解释「同一问题回答为什么变了」。

### 6.6 模型层自动参与回调（trace 几乎免费）

`GlossaChatModel extends BaseChatModel` → 框架自动发 `handleLLMStart/End/Error/NewToken`。模型步的 role / thinking / tokens / 延迟 / finish_reason 经回调进 run 树，**不用在 gateway 里手写埋点**——这正好补上现状「ai trace 只记 token、无耗时无失败」的缺口（§2.6）。11 项定制能力里的超时 / 错误 / usage 本来就要经模型层，trace 顺路拿到。

## 7. 过程数据底座（D7/D8：复用框架引擎）

### 7.1 复用框架，不自研引擎

| 能力 | 框架现成 | 自研只做 |
|---|---|---|
| span 树（trace_id/parent_run_id/dotted_order） | `BaseTracer`（`core/tracers/base.d.ts:32`） | 无 |
| LLM/工具/检索/链生命周期 + 计时 + token | `handleLLM/Tool/Retriever/Chain*`（`:106-258`） | 无 |
| 本地 run 收集 | `RunCollectorCallbackHandler`（`run_collector.d.ts:7`，`tracedRuns: Run[]`） | 子类化重写 `persistRun` → 本地落库 |
| run 数据模型 | `langsmith/schemas`（`Run`/`BaseRun`） | 本地复用，不发云 |
| checkpoint 引擎 | `BaseCheckpointSaver`（`langgraph-checkpoint/base.d.ts:84`） | 存储适配（已有 SqliteCheckpointSaver） |
| 挂接 | `RunnableConfig.callbacks`（`config.d.ts:12`） | 把 tracer 实例挂到 model/agent/graph |

**不用 LangSmith 云后端**（`LogStreamTracer`）：本地优先 / 隐私 / 不上传 / WebView。但复用它的 run 数据模型。checkpoint 官方 sqlite saver 用 `better-sqlite3`（原生 Node，WebView 不可用），故存储适配自研——这是硬约束逼的薄适配，不是重造引擎。

### 7.2 采集方式（取代旁挂事件流）

[assistant-trace-and-evolution.md](assistant-trace-and-evolution.md) §4.1 原设计「TraceRecorder 旁挂 AssistantEvent 流」。**本方案改为框架回调**：

```
createAgent / 三张图 / GlossaChatModel
  └ RunnableConfig.callbacks = [GlossaRunCollector]
       ├─ 框架自动发 LLM/工具/链/检索生命周期 → run 树（span 框架建）
       ├─ persistRun(run) → 隐私白名单过滤 → TraceStore 端口 → Rust → assistant_runs/events
       └─ 能力层质量信号（§4.5）作为自定义事件挂到同一棵树
```

- 不在每个工具里散埋点；工具结果里的 `kind/auditId/truncated` 由框架 `handleToolEnd` 统一带出。
- `runId` 已贯穿网关 / 事件流 / 账本（`phase2.ts:2959`），直接当 `trace_id`，不新造概念。
- 回写 assistant-trace-and-evolution.md §4.1 的采集方式（见 §15）。

### 7.3 三层采集面（一个 runId 串全链路）

| 层 | 吐什么 | 机制 |
|---|---|---|
| 编排层 | 节点 span（ingest/recall/agent/verify/commit）+ 工具/审批 span | 框架 `handleChain/Tool*` + `streamMode:'updates'` |
| 模型层 | 每步 role/thinking/tokens/延迟/finish_reason + prompt_version | 框架 `handleLLM*`（§6.6） |
| 能力层 | 召回判定 / 引用校验 / 评分（质量信号） | 自定义事件挂 run 树（§4.5） |
| 反馈 | 每条回答 up/down + 原因 | `assistant_feedback`（用户主动） |

### 7.4 自研的产品层（框架给不了）

1. **本地落库适配**：`GlossaRunCollector.persistRun` → `TraceStore` 端口 → Rust 命令 → `assistant_runs`/`assistant_run_events`。WebView + 本地优先逼的。
2. **隐私白名单 / 脱敏**：框架默认存正文；我们的策略是不存正文（assistant-trace-and-evolution.md §3.2 白名单 + §5 脱敏）。`persistRun` 写库前过白名单 + `redactSecrets`（`budget.ts:89`）；工具参数只存 `argsHash`。
3. **效果信号关联**：把 §4.5 的质量信号按 span 挂到 run 树。
4. **保留限额 / 聚合**：单事件 4KB、单 run 500 事件、原始 30 天、汇总 180 天、单库 200MB（trace doc §4.4）。

### 7.5 与运维 trace 的关系

`runtime_traces`（迁移 87）保留作**运维元数据**（插件 / 检索 / 评测的轻量记录），不删。`assistant_runs` 是**效果时间线**，两者经 `run_id` 关联，不复制。观测面板（`ObservabilitySection.tsx`）扩一个「助手时间线」视图读 `assistant_runs`。

## 8. 效果分析与优化闭环（D9：L2 人批）

细节维护方是 [assistant-trace-and-evolution.md](assistant-trace-and-evolution.md) §7（指标口径）/ §8（闭环）；本节定它与本架构的整合与边界。

### 8.1 闭环总览

```
Collect ──> Diagnose ──> Propose ──> Verify ──> Approve ──> Canary ──> Learn
 trace+反馈    确定性脚本     提案文件      离线评测      人批       时间窗灰度   决策日志
```

「自主」体现在诊断 / 提案 / 回滚自动化；**不**体现在无人批准上线。目标 **L2**，L3 不做（单用户样本不足，护栏成本高于收益）。

### 8.2 原料从哪来（接 §7）

- Collect：trace 导出包（JSONL）+ `assistant_feedback` + 评测报告。脱敏派生特征，不含正文。
- 指标全部从 trace 派生，定义固定（trace doc §7）：成功率 / 工具错误率 / 自愈率 / 冗余率 / 空召回率 / 无依据率 / 引用保留率 / p50/p95 时延 / 单轮成本等。**样本 < 30 只给计数不给比率**，避免小样本误判。

### 8.3 只调配置面，禁改代码与权限

| 允许调 | 禁止 |
|---|---|
| 系统提示规则 / 工具描述 / 上下文策略（top-k、facts 条数）/ 路由与超时 / 工具合并别名 | 权限与审批策略 / 写工具实现 / 数据库结构 / 评测用例定义 / 任何代码逻辑 |

每个提案落 `docs/evolution/proposals/`，含证据（run id + 指标）/ 假设 / 精确 diff / 影响面 / 预期指标 / 回滚方式。

### 8.4 验证与灰度护栏

- Verify：contract 100% 通过；regression 不回退；**holdout 与 regression 分离**（防「对着评测集调提示」过拟合）；单次验证预算写死。
- Approve：任何行为变更人批，写决策日志。
- Canary：桌面单用户用**时间窗灰度**（24–72h 或 ≥30 run）；自动回滚阈值（成功率 -5pp / 工具错误率 +3pp / p95 +30% / 成本 +30%，样本 ≥30）。回滚 = 切回上一 `prompt_version`，trace 不迁移。
- 护栏：同时最多 1 个实验版本；评测集与 holdout 是「宪法」只能人改；提案不得扩权 / 新增写路径 / 减少审批；全程本地无默认联网；一键回滚不依赖 trace。

### 8.5 诚实边界

- 过程数据是**原料**，不是优化本身。没有评测基线 + 人批闸门，采了数据也不会自动变好。
- 闭环产生的是**提案**，落地靠人批 + 灰度。不承诺「采了就高效」「自动进化无人值守」。
- 效果判断由用户拍板；agent 只给指标 diff 与提案，不替用户判「变好了」。

## 9. LLM 使用效率（按用户可感知效果排序）

现状已有：per-task thinking + 超时、编译缓存 + fanout 并发、agent 步数预算 8、quiz/grade 结构化一次调用、chat.main/fast 分档。还能拧的螺丝：

1. **补齐 9 角色分档选模型**（§6.5）：最大杠杆，更快更省。
2. **无工具直答跳过 agent 循环**：直答无工具时单次模型调用即可，首字更快。
3. **recall / embedding 跨轮缓存**：重复追问可复用。
4. 结构化输出 / 编译并发：已做，保持。

1/2/3 是效果 + 成本收益，属调优；**§7 的过程数据是判断这些螺丝有没有拧对的依据**（p50/p95 时延、单轮成本、空召回率环比）。架构迁移给的是让它们能系统性落地与度量的结构。

## 10. WebView 同构硬门（go/no-go）

ADR 0002 否 Mastra 的唯一硬理由 = 无浏览器构建、import Node 内建。**这条对 @langchain providers 同样适用，尚未验证。**

G0 必须验：
1. 三个 provider 包有浏览器 export（不拉 fs/child_process/net/ws）；
2. Tauri WebView 里真实发请求并流式返回；
3. Anthropic 带浏览器直连头不被 CORS/SDK 拦；
4. **`RunCollectorCallbackHandler` 在 WebView 可用**（属 `@langchain/core`，已验浏览器导出，预期可用，复核 `persistRun` 落库链路）。

**任一 provider 在 WebView 跑不起 → 该 provider 迁移阻塞**：找浏览器替代，或该 provider 暂留 AI SDK（破坏「一套框架」目标，需回用户重拍）。这是第一道生死门。

## 11. 验证方案

| 门 | 验什么 | 怎么验 | 复用 |
|---|---|---|---|
| G0 WebView 同构 | 三 provider + RunCollector 浏览器可运行 | 开发构建真实 WebView 发请求 | 新增 |
| G1 provider parity | 6 预设 ×（文本/工具/usage/关思考/超时/错误/结构化）对齐 | 同 prompt 双跑 AI SDK vs LangChain 逐字段 diff；本地模型实跑 | 新增 |
| G2 编译图对齐 | 换芯后编译产物与换前一致 | 同书同章 legacy+graph 各跑，比对 concepts/relations/溯源 | 复用编译缓存 |
| G3 运行时门 | agent 循环 / interrupt / 检查点恢复 | 现有 M0 三段（mock） | 复用 `ai-runtime-gate.ts` |
| G4 非 agent 回归 | 翻译 / 测验 / 问答流式与超时 | 现有 TS 测试 + 真机抽查 | 复用 |
| **G5 trace 接线** | run 树完整落本地、span 父子正确、隐私白名单生效（无正文/密钥）、WebView 落库可用 | 真实 run 后查 `assistant_runs/events`，断言白名单 | 新增 |
| **G6 效果基线** | 指标可派生、评测可跑、诊断脚本产出 | 导出 JSONL 跑评测 + diagnose.mjs | 新增 |

G1 是传输核心新增（现有 M0 全程 `createMockGateway`，没验真实 provider）；G5/G6 是过程数据核心新增。验证与正式环境同路线（真实 WebView + 真实 provider）；效果类判断由用户拍板，agent 只给 diff 数据。敏捷规矩：开发未完成前不跑全量 pytest / 不启真实 LLM；e2e 与耗时测试不由 agent 主动发起。

## 12. 分阶段迁移

- **Phase 0 · 验证（不改业务代码）**：隔离环境装三个 @langchain provider 包，验 G0 + G1 的 provider API 入口 + RunCollector WebView 复核。产出 provider 能力清单 + parity 可行性结论。任一硬项不成立 → 停，回用户重拍。**装包属环境变更，需用户点头。**
- **Phase 1 · 建模型层 + trace 采集**：写 `GlossaChatModel`（包 providers + 11 项能力）+ `GlossaRunCollector`（挂 callbacks）+ G1 双跑 parity harness。AI SDK 仍在，两套并存可对比。
- **Phase 2 · 切 agent + 能力去重 + 质量信号**：`createAgentGraph` 改收 model，删 `GatewayChatModel`；socratic/feynman 收敛到 learning 共享内核；能力层质量信号挂 run 树；过 G3。
- **Phase 3 · 切非 agent + 暴露 learning + 过程数据底座 + 删 AI SDK**：`ModelGateway` 薄适配换芯；quiz/grade 注册为助手 descriptor；`assistant_runs/events` 落库 + 反馈接回 + 隐私白名单；翻译/编译/测验过 G2/G4；过 G5；删 `HttpClientGateway` + `ai/@ai-sdk`。
- **Phase 4 · 效果闭环**：评测基线 + 诊断页 + 诊断脚本 + 提案流程（L2 人批）；过 G6。
- **Phase 5（暂不做，D2）**：收掉薄 Gateway 接缝，消费方直连模型层。

每阶段独立可提交、可回滚；Phase 0 是闸门，不过不动业务。能力去重（Phase 2）不依赖传输迁移，可先行；过程数据底座（Phase 3）依赖模型层 tracer（Phase 1）；效果闭环（Phase 4）依赖底座。

## 13. 测试策略

- 保留 `createMockGateway`（薄适配层仍可 mock），现有 agent/approval/chat 测试不动。
- 新增 `GlossaChatModel` 单测：三级超时、错误映射、usage 提取、thinking 下发（mock fetch 断言请求体）。
- 新增能力内核单测：socratic/feynman 共享机器（NL 适配 + 两种投影）。
- 新增 `GlossaRunCollector` 单测：span 父子正确、隐私白名单（固定 `sk-*`/`Bearer *`/`api_key=*` 样例断言不入库）、`persistRun` 落库形状。
- 新增 G1 parity harness：双跑 diff，进 CI 回归门。
- 能力 descriptor 注册测试：助手能路由到 quiz/grade，考察类状态机不被模型乱跳。
- 诊断脚本测试：固定 fixture 产出指标与阈值告警（确定性，不用模型）。

## 14. 风险登记

| 风险 | 等级 | 缓解 |
|---|---|---|
| @langchain provider 无浏览器构建 / WebView 跑不起 | 致命 | G0 先验；不过则停 |
| thinking 关不掉（body 透传入口缺失） | 高 | G1 逐预设验；本地实跑 |
| Anthropic 浏览器头被拦 | 高 | G0 专项验 |
| RunCollector 在 WebView 落库链路不通 | 高 | G0/G5 复核；属 core 预期可用 |
| 隐私白名单漏正文 / 密钥 | 高 | G5 断言 + 固定脱敏样例测试 |
| usage 字段形状变化致账本漏记 | 中 | G1 diff + estimateTokens 兜底 |
| 本地模型流式结束语义差异 | 中 | ollama/lmstudio 实跑 |
| 框架 run 树与 assistant_runs 映射错位 | 中 | G5 span 父子断言 |
| 双重包装删除引入 agent 回归 | 中 | G3 复用 M0 |
| 能力去重改变考察节奏 | 中 | 状态机单测 + 真机抽查 |
| 效果闭环过拟合评测集 | 中 | holdout 与 regression 分离 |
| 小样本误判「变好了」 | 中 | <30 样本只给计数 |
| 迁移期两套并存一致性 | 低 | Phase 1-2 并存对比，Phase 3 才删 |

## 15. ADR 与文档回写

- **ADR 0003**：增 D7/D8/D9（trace/checkpoint 复用框架引擎、过程数据底座、效果闭环 L2）；反转 ADR 0002 第 43 行；保留 ADR 0002 其余结论。
- **ADR 0002**：加取代指针指向 ADR 0003，冻结正文不动（已做）。
- **assistant-trace-and-evolution.md**：§4.1 采集方式从「旁挂 AssistantEvent」回写为「框架 RunCollector 子类挂 callbacks」；加指向本文的整合指针。事件白名单 / 指标 / 闭环细节仍由它维护，本文不复制。
- **基线设计 ai-runtime-design.md**：§3.1/§6.9 的「AI SDK 只做单步」改为「@langchain providers + GlossaChatModel」；§6.6 标注现状 prompt+parse；§6.2 标注已实现 2/9；§8–§9 加过程数据底座指针。只改「照做会错」的当前态。
- 本文评审通过后执行回写。

## 16. 未决项 / 遗留

1. G0/G1 验证结论（provider 能力清单）——静态 + 构建时门已回填 §17（2026-11-14，无阻塞）；真实 WebView 流式 + 六预设双跑 parity 仍待用户驱动。
2. RunCollector WebView 落库复核——G0/G5。
3. 结构化输出是否切 `withStructuredOutput`（§6.3）——G1 验证支持度后拍。
4. 编译 runtime legacy→graph 默认化（D3 分离）——另出设计。
5. 移动端 provider parity（基线 §11.2 CORS/SSE 桥）——G0 在 Android 模拟器/真机复跑。
6. 效果基线阈值定标（§8.4 初版阈值）——Phase 4 用真实 trace 校准。

## 17. Phase 0 验证记录（2026-11-14，静态 + 构建时门）

用户放行装包后施工。**装包版本（core 保持 1.3.5 不动，选 peer 兼容版，避免动共享编排层）**：`@langchain/openai@1.8.2`、`@langchain/anthropic@1.6.2`、`@langchain/google-genai@2.3.6`（peer 均 `^1.3.5`；最新 1.8.4/1.6.5 需 core ≥1.4，Phase 0 不追）。装后 assistant 177/177 绿、core 版本未变。

**G0.1 浏览器同构（静态 + esbuild 构建时）——通过**：
- 三包 dist **零 Node 内建 import**（fs/child_process/net/tls/ws/os/path/http/https/stream/crypto/worker_threads 全 0 命中）。
- 底层 SDK：`@google/generative-ai` 零 Node import；`@anthropic-ai/sdk` 有 `browser` 字段映射（`internal/node.js→node.browser.js`）；`openai@7.57` 的 Node import 仅在外围 `realtime/ws`、`helpers/audio`、`auth/x509-transport`、`helpers/beta/agents/filesystem`，主 chat client/core 无 `node:http/net`（fetch 传输）。
- esbuild `--platform=browser --bundle` 打包「三 provider + RunCollectorCallbackHandler」探针 **EXIT=0、零解析错误**（产物 4.4MB）。残留 `node:` 引用全部无害：`node:buffer`×3 是错误提示字符串字面量；`node:util`×1 在 `captureNativeProxyDetector()` 内、首行 `if (typeof process === "undefined") return` 守卫，WebView 无 process 永不执行。openai 外围 Node 模块被 tree-shake。
- 三包均**无 `browser` 导出字段**（exports 仅 `.`），单 bundle；不拉 Node 内建即满足 WebView 同构必要条件（与 Mastra 被否的硬理由相反）。

**G1 provider API 入口（读 .d.ts 静态核验）——11 项能力入口齐全**：
- ChatOpenAI：`configuration: ClientOptions`（含 `baseURL`/`fetch`:130/`defaultHeaders`:144，注释明示）；`modelKwargs` 经 `...this.modelKwargs` 直接展开进请求体（`chat_models/completions.js:60`）→ 关思考字段 `enable_thinking/reasoning_effort/thinking` 可下发，等价替代 AI SDK `transformRequestBody`；`streamUsage`（`base.d.ts:184`）。
- ChatAnthropic：`clientOptions`（`fetch`:119/`defaultHeaders`:144 → 浏览器直连头 `anthropic-dangerous-direct-browser-access`）、`thinking`、`streamUsage`、`maxTokens`、`temperature`。
- ChatGoogleGenerativeAI：`apiKey`/`baseUrl`/`thinkingConfig`/`thinkingBudget`/`streamUsage`/`maxOutputTokens`。
- 1/2/3/8（超时/预算/钥匙串/离线）纯自研平移；4/5/6/7/9/10/11 入口已确认存在，**真实行为仍待 G1 实跑双跑 diff**。

**仍未验（需用户驱动真实 provider，不主动启真实 LLM）**：G0.2/3 真实 WebView 流式 + Anthropic CORS 头实跑 + tree-shake 后运行时行为；G1 六预设双跑 parity（usage 形状/错误类型/流结束语义）。**结论：静态与构建时门无阻塞，可进 Phase 1 建 GlossaChatModel；真实 WebView/parity 门并行待用户驱动。**

**Phase 1 模型层已建（2026-11-14，AI SDK 并存、未切 agent）**：
- `models/providers.ts`：`createLangChainProvider` 工厂，按 transportKind 构造 ChatOpenAI/ChatAnthropic/ChatGoogleGenerativeAI；关思考字段复用 presets（openai `modelKwargs`、anthropic `thinking`、gemini `thinkingConfig`），fetch 包装/浏览器头/流式 usage 平移自 gateway。**ChatAnthropic 端点走 `clientOptions.baseURL`（无顶层 baseUrl）**。
- `graphs/agent/glossa-model.ts`：`GlossaChatModel extends BaseChatModel` 包工厂 + 三级超时/预算/钥匙串/离线/usage_metadata/错误映射；`bindTools` 把 descriptor 转函数声明喂 provider。
- 验证：新增 10 测试（provider 构造映射 6 + GlossaChatModel mock OpenAI SSE 流式 4），assistant 187/187 绿、新文件 typecheck 0 错。GlossaChatModel 测试用 mock SSE 喂**真实 ChatOpenAI**，验文本适配 + usage 记账 + 离线/预算守卫，不启真实 LLM。
- **未做**：G1 双跑 parity harness（需真实 provider 逐字段 diff）；Phase 2 切 `createAgentGraph` 收 model + 删 GatewayChatModel（gated on G1 parity 通过）。

## 附录 A：关键事实与证据

- AI SDK 唯一所在：`gateway.ts:12-15`；接缝 `events.ts:88`；agent 桥 `model.ts:51`。
- 问答图共享：`chat/graph.ts:56`、`Reader.tsx:3555`、`KnowledgePanel.tsx:468`、`phase2.ts:3388`。
- 苏格拉底/费曼两套：`learning/socratic/machine.ts` vs `assistant/graphs/chat/modes.ts`；assistant 零 import learning。
- 角色路由 2/9：`models/router.ts:10`、`phase2.ts:3067/3078`。
- 结构化输出 prompt+parse：`learning/quiz/contracts.ts:497`、`quiz/grade.ts:83`；`jsonSchema` 仅工具声明 `gateway.ts:222`。
- 编译共用端口：`compile/ports.ts:67`、`phase2.ts:777/803`。
- 依赖：`packages/assistant/package.json`（@langchain/core 1.3.5 / langgraph 1.7.2 / langchain 1.6.3；ai@7 + @ai-sdk/*）。
- M0 门控：`apps/desktop/src/composition/ai-runtime-gate.ts`（全程 createMockGateway）。
- 框架 trace 引擎：`core/tracers/base.d.ts:23-32`（Run span 树）、`:106-258`（生命周期）、`run_collector.d.ts:7`（本地收集）、`core/runnables/config.d.ts:12`（callbacks 挂接）。
- 框架 checkpoint 引擎：`langgraph-checkpoint/base.d.ts:84`（BaseCheckpointSaver）。
- 过程数据现状：`db.rs:1366`（runtime_traces 迁移 87）、`phase2.ts:753`（ai trace 仅成功+token）、`plugin-provider-bridge.ts:29/41`（plugin 全）、`phase2.ts:320`（retrieval）、`model.ts:89`（回调已接吐字）、`agent/run.ts:124`（streamMode）。
- 效果闭环详设：`assistant-trace-and-evolution.md` §3（数据模型）/§5（隐私）/§7（指标）/§8（闭环 L2）。
