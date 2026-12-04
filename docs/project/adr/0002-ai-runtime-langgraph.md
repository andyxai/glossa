# ADR 0002：AI 编排运行时选型（LangGraph + AI SDK）

- 状态：已采纳（2026-11-08 起）；代码随 `glossa@6eaf565` 落地。M0 代码侧四项通过，WebView 杀进程恢复与移动端 CORS 两项真机门控待跑，未关闭项见 [M0 记录](../architecture/ai-runtime-m0-gate.md)。
- 部分取代：第 43 行「不使用 LangChain 供应商模型类」被 [ADR 0003](0003-ai-capability-layer-and-langchain-providers.md) 取代（2026-11-13 草案，待评审）；其余结论（LangGraph 拥有编排、WebView 同构、不自写 loop）保留。
- 相关：[AI 运行时与多端能力设计](../architecture/ai-runtime-design.md)、TRD §6.8 / §16.2
- 证据：npm registry 与包内构建产物检查（2026-11-07）；本机 `ai@7.0.163` 运行时导出面；`@langchain/langgraph@1.7.2` 的 `package.json`、类型声明与 `browser` 导出条件

## 背景

决议前的助手循环是自写的：`packages/assistant/src/loop.ts`（252 行）实现了「请求模型 → 解析工具调用 → 权限审批 → 执行工具 → 回灌结果 → 继续或结束」，步数默认 8，写工具在循环内等待确认，超步以 `run.finished(reason='max_steps')` 结束。模型传输已经交给 Vercel AI SDK v7，但编排、恢复、状态机都在自己维护。该文件已在本决议落地时删除，现由框架 `createAgent` 与中间件接管（见下文「决策」）。

本轮讨论明确了两条硬约束：

1. 不再自己写 loop 这类通用环节，优先用成熟开源实现。
2. 移动端能力尽量全面，且不要为移动端和桌面写两套 AI 方案。

第 2 条把「框架能否在各端 WebView 里直接运行」变成了第一道门槛。Glossa 的移动端不是独立应用，而是同一个 Tauri v2 crate 的交叉编译 + 能力裁剪（见 [MOBILE_ADAPTATION.md](../MOBILE_ADAPTATION.md)），因此 AI 代码必须能在 iOS WKWebView / Android System WebView 中运行，不能依赖 Node 运行时、sidecar 或本机服务。

## 候选对比

| 候选 | 能在 WebView 跑 | 编排能力 | 持久化 / 中断 | 依赖负担 | 许可 | 结论 |
|---|---|---|---|---|---|---|
| 自写 loop | 能 | 单 agent 循环 | 自己实现 | 最轻 | 自有 | 否：本轮明确不再自写通用 loop |
| AI SDK（`streamText` / `generateObject`） | 能 | 单步模型调用、工具声明、结构化输出 | 无图状态、无检查点 | 已在依赖里 | Apache-2.0 | 作为模型传输层采用；循环不交给它 |
| Mastra 1.82.0 | **不能** | agent/workflow/记忆齐全 | 有 | 重（hono、ws、posthog、execa 等） | Apache-2.0 | 否：见下 |
| LangGraph.js 1.7.2 | 能（`browser` 导出 → `dist/web.js`） | 有状态图、并行分支、子图 | 检查点、`interrupt` / `Command` 恢复 | 中（新增 `@langchain/langgraph` 与 peer `@langchain/core`） | MIT | 作为编排与恢复层采用 |

### Mastra 被排除的直接证据

- `package.json` 没有浏览器导出条件，也没有 `browser` 字段；入口是 Node 侧构建。
- 源码直接 import `child_process`、`fs`、`net`、`os`、`path`、`ws` 等 Node 内建模块，WebView 中无法解析。
- 结论：要让移动端可用，只能把 Mastra 放到自建服务端或 Node sidecar。前者违背「不做自己的服务端」，后者在 iOS 上不可行（禁止 fork/exec，sidecar 仅桌面）。于是必然变成桌面一套、移动一套，与第 2 条硬约束冲突。
- Mastra 本身质量不差（29k stars、466 contributors、3.1M weekly downloads），问题不是质量，而是运行形态不匹配。

### LangGraph 被采用的理由

- `package.json` 的 `exports` 带 `browser` 条件，浏览器构建落到 `dist/web.js`；核心 API 不依赖 Node 内建模块。
- 提供了本项目真正缺的能力：有状态图、条件边、`Send` 并行分发、`interrupt` / `Command` 人工确认与恢复、可插拔检查点、流式自定义事件。这些正好对应知识编译的长任务恢复、成本确认、苏格拉底/费曼状态机。
- MIT，与 AGPL-3.0 主项目兼容；4.9M weekly downloads，生态成熟。
- 与 AI SDK 的职责边界清楚：AI SDK 只做单步模型调用、工具声明、结构化输出与流；**agent 的工具循环、审批等待、步数控制、分支与恢复全部由 LangGraph 图拥有**。这样审批与检查点在同一套状态里，不会出现「SDK 循环跑到一半、图不知道」。`streamText` 的 `tools` 不带 `execute`，调用一次即返回工具调用，天然是单步。

不采用的部分：

- 不使用 LangChain 的供应商模型类（`ChatOpenAI` 等），避免两套 provider 配置。模型由自写的 `GatewayChatModel` 包住既有 AI SDK 网关，只实现 `BaseChatModel` 契约（`_generate` / `_streamResponseChunks` / `bindTools`）。
- 使用 LangChain 的 `createAgent`（`langchain@1.6.3`）承载 agent 循环与 `ToolNode`，配 `humanInTheLoopMiddleware`（写工具审批）与 `modelCallLimitMiddleware`（步数上限）；不再自组 `model → tools / approval → model` 子图。能复用框架能力就不自己写。
- 不使用 AI SDK `ToolLoopAgent`：循环会脱离 LangGraph 的状态与检查点，审批与恢复无法落在同一套状态里。
- 不使用官方 `@langchain/langgraph-checkpoint-sqlite`：它依赖 `better-sqlite3`（原生 Node 绑定），WebView 不可用；检查点自己存进项目 SQLite。

## 决策

**采用「LangGraph.js 拥有全部编排与 agent 交互 + AI SDK 只做单步模型调用」的两层结构，作为桌面与移动端唯一的 AI 运行时。**

- 图内部用 LangChain 消息（`createAgent` 的契约），在边界与产品侧 `ModelMessage` 互转（`graphs/agent/messages.ts`）；会话树仍是产品真相，不把 LangChain 消息类写进会话表。
- 三张图：问答（含直答/苏格拉底/费曼）、知识编译、检验出题。
- 检查点通过自定义 `BaseCheckpointSaver` 落到项目 SQLite（Rust 命令），桌面与移动端同一条路径。
- 问答 agent 用 `createAgent` 装配：循环、工具路由、`ToolMessage` 回灌来自框架；写工具审批是 `humanInTheLoopMiddleware` 的 `interrupt`（`interruptMode: 'per_call'`），不是 SDK 回调；步数上限是 `modelCallLimitMiddleware`；事件取自 `streamMode: ['messages','tools','updates']` 原生流。编译计划与成本确认同样用 `interrupt`。
- 循环的每一步都可检查点、可中断、可恢复；这是选 LangGraph 而不是让 SDK 跑循环的核心原因。
- 长任务按「章 / 单元」粒度检查点，写库先落 staging，校验通过后单事务发布；因此恢复是廉价的，失败不会污染已有知识。

## 后果

- 新增依赖 `@langchain/langgraph`、`@langchain/core`；AI 相关前端 bundle 会变大，必须按需加载并设体积门槛（数值在 M0 实测后写入 CI，不先拍）。
- 需要自己实现检查点 saver 与 pruning；这是可控的小模块，换来的是一套跨端可用的恢复机制。
- 旧 `runAssistantLoop` 已删除，不留回退开关：框架路径的测试（读循环、写审批、跨进程恢复、预算、步数上限）已覆盖原循环行为，保留两套反而分叉。
- TRD §6.8「助手运行时（采用 Pi 方案）」被本文取代；§16.2 的运行时描述同步改写。结构层面的要求（工具注册、会话树、事件流、预算、注入防护）保留，只是实现载体从「借鉴 Pi 结构」变为「LangGraph + AI SDK」。
- M0 门控未通过时回退：AI SDK 仍只做单步调用，编排与循环用显式状态表实现；不强行引入 LangGraph，也不把循环塞回 SDK。若连显式状态表都不可行，才单独评估 `ToolLoopAgent` 过渡，并另出 ADR。

## M0 门控（代码侧已过，真机待跑）

代码侧与构建侧已过（详见 [M0 门控记录](../architecture/ai-runtime-m0-gate.md)）；下列真实 Tauri WebView（macOS + Android 模拟器/真机）验证仍待跑：

1. LangGraph + AI SDK 能打包进 WebView，冷启动与 bundle 体积可接受。
2. 自定义 SQLite 检查点可写入、读取、杀进程后恢复。
3. 移动端到百炼/方舟的流式输出可用（CORS 与 SSE 两条路径至少一条成立）。
4. `createAgent` 在 WebView 内正常：单步流式 → 工具执行 → 写工具 `interrupt` 审批 → `Command({ resume })` 继续，杀进程后仍能恢复。
5. 一个最小编译图能 `interrupt` 等待确认，再用 `Command({ resume })` 继续。

任一项失败，按「后果」中的回退路径处理，不在失败基础上继续铺图。
