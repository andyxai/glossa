# AI 运行时 M0 门控记录

日期：2026-11-07（当日晚更新：agent 装配改为 LangChain `createAgent` + 中间件）；2026-11-09 回写落地状态
范围：LangGraph 1.7.2 + AI SDK 7 + 项目 SQLite 检查点，在进入问答图（M1）前的五项门控。

结论：**代码侧四项已通，真实环境两项（WebView 杀进程、移动端 CORS）与冷启动测量待跑**。问答图、编译图与出题图已于 2026-11-08 随 `glossa@6eaf565` 落地，M0 的未关闭项不阻塞代码交付，但发布前必须补齐真机证据；不把「代码侧已通」写成「门控全过」。

## 五项状态

| # | 门控项 | 状态 | 证据 |
|---|---|---|---|
| 1 | 打包与冷启动 | 部分 | `vite build` 主 chunk 921.83 kB（`index-D8ILHeyF.js`），产物中无 `langgraph`；图代码在 `@glossa/assistant/graph` 子路径，落到按需 chunk（`graph` 188.54 kB + 共享 `store` 768.11 kB）。冷启动与 `import()` 耗时待真机记录 |
| 2 | 检查点往返与杀进程恢复 | 代码侧已通 | 5 项 TS 测试（含换新图实例从检查点恢复、`interrupt` 后 `Command({ resume })`）；3 项 Rust 测试（往返、分页、写增量排序、删除、1MB 拒绝）。真机 `kill -9` 待跑 |
| 3 | 移动端流式 | 未开始 | 需 Android WebView 直连百炼探测 CORS；被拦则做 `ai_stream.rs` |
| 4 | agent 工具与审批 | 已通 | `graphs/agent/graph.test.ts` 8 项；读工具循环、原生流事件、写工具允许/拒绝、跨进程恢复允许/拒绝、预算拒绝、步数上限 |
| 5 | 最小 `interrupt` 恢复 | 已通 | 门控第一阶段停审批、第二阶段新实例恢复；允许与拒绝两条路径各 5 项检查全过（Node + 内存 store 干跑） |

## 代码落点

| 能力 | 位置 |
|---|---|
| agent 装配（`createAgent` + 中间件） | `glossa/packages/assistant/src/graphs/agent/graph.ts` |
| 模型适配（网关 → `BaseChatModel`） | `glossa/packages/assistant/src/graphs/agent/model.ts` |
| 工具适配（`ToolExecutor` → LangChain tool） | `glossa/packages/assistant/src/graphs/agent/tools.ts` |
| 原生流 → `AssistantEvent` | `glossa/packages/assistant/src/graphs/agent/run.ts` |
| 消息转换 | `glossa/packages/assistant/src/graphs/agent/messages.ts` |
| 工具执行（共用） | `glossa/packages/assistant/src/tool-runner.ts` |
| 检查点 saver | `glossa/packages/assistant/src/checkpoint/{sqlite-saver,store}.ts` |
| 图运行子入口 | `glossa/packages/assistant/src/graph.ts`（`@glossa/assistant/graph`） |
| Rust 表与命令 | `apps/desktop/src-tauri/src/db.rs` 迁移 72/73；`lib.rs` 七个 `checkpoint_*` 命令 |
| 壳适配 | `apps/desktop/src/lib/checkpoints.ts`、`composition/checkpoint-store.ts` |
| 门控入口 | `apps/desktop/src/composition/ai-runtime-gate.ts`、`components/RuntimeGatePanel.tsx`；仅 DEV 注册 |

## 已验证的行为

- 循环、工具路由与 `ToolMessage` 回灌由 `createAgent` 的 `ToolNode` 负责；写工具审批由 `humanInTheLoopMiddleware`（`interruptMode: 'per_call'`）负责；步数上限由 `modelCallLimitMiddleware`（`exitBehavior: 'error'`）负责。自写部分只剩 `GatewayChatModel` 与 `SqliteCheckpointSaver`。
- 流式事件来自框架原生流：`streamMode: ['messages', 'tools', 'updates']` 直接给出 token（`text.delta`）与工具生命周期（`tool.started` / `tool.finished`），不再用节点第二参数 `runtime.writer` 或自定义 writer。
- 审批中断后，**新图实例 + 同一 `thread_id`** 即可从 SQLite 检查点恢复，不依赖进程内状态；待确认项用 `getState().tasks[].interrupts` 读回。
- 拒绝写工具时框架不执行工具、也不发工具流事件；`runAgent` 从待确认项补一条 `ok=false` 的 `tool.finished`，表示「未执行」；框架另生成 `ToolMessage(status: 'error')` 回灌模型。
- 步数用尽时中间件抛 `ModelCallLimitMiddlewareError`，事件层映射为 `run.finished(reason='max_steps')`；预算拒绝映射为 `reason='budget'`。
- 检查点行按 `checkpoint_id` 字典序排序（UUIDv6 即时间序），与 LangGraph 内存 saver 一致；写增量按 `(task_path, task_id, idx)` 排序（用 `writesSortKey` / `compareWritesSortKeys`）。
- 同一 `checkpoint_id` 重放覆盖；同一 `(task, idx)` 写增量只留首份。

## 待办（人工）

1. 打开桌面应用（dev 构建）→ 设置 → 运行时门控 → 第一阶段；`kill -9` 应用后重开 → 第二阶段（允许/拒绝各一次）。把面板结果贴回本文。
2. Android WebView 直连百炼，记录是否被 CORS 拦截、首 token 时延、取消与超时表现。
3. 记录冷启动时间、图代码 `import()` 耗时、助手面板首次可交互时间。
