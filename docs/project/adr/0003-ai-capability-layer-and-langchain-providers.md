# ADR 0003：AI 能力层复用 + 模型传输收进 LangChain 生态

- 状态：草案（2026-11-13），待评审。
- 相关：[AI 能力层与 LangChain 生态统一设计](../architecture/ai-capability-and-langchain-design.md)（完整方案）、[ADR 0002](0002-ai-runtime-langgraph.md)（被部分取代）、基线 [AI 运行时设计](../architecture/ai-runtime-design.md) §3/§6/§7。
- 取代：ADR 0002 第 43 行「不使用 LangChain 的供应商模型类（ChatOpenAI 等），避免两套 provider 配置」。ADR 0002 其余结论保留。

## 背景

ADR 0002 定了「LangGraph 拥有编排 + AI SDK 只做单步模型调用」的两层结构。落地后出现两个新问题：

1. **两套 AI 框架的维护成本**：传输用 AI SDK（`ai@7 + @ai-sdk/*`），编排用 LangChain/LangGraph。用户明确希望统一一套框架，长期低维护、复用同一框架能力。
2. **能力重复与孤岛**：助手提问与划线问含义已共享问答图；但苏格拉底/费曼在 `assistant/chat/modes.ts` 与 `learning/{socratic,feynman}` 各有一套状态机；quiz/grade 等 learning 能力未暴露给助手，助手无法对话式考察。

核验现状（证据见方案文档附录 A）：AI SDK 被关在 `gateway.ts` 一个文件，唯一接缝是 `Gateway.stream`；角色路由已设计 9 个但只实现 chat.main/fast 2 个；结构化输出实际是 prompt+parse（传输无关），`generateObject` 已设计未用。

## 决策

**采用三层结构：助手编排层（LangGraph）→ 能力层（纯内核 + descriptor）→ 模型层（一个自研 `GlossaChatModel` 包 @langchain providers）。**

1. **模型传输收进 LangChain 生态**：删 `ai@7 + @ai-sdk/*`，新增 `@langchain/openai|anthropic|google-genai`。新建 `GlossaChatModel extends BaseChatModel` 直接包 providers + 11 项定制能力（三级超时/预算/钥匙串/thinking/usage/错误映射/离线/fetch 包装/浏览器头/流式 usage/missingFinish）。agent 直接用原生模型，删 `GatewayChatModel` 双重包装；非 agent 消费方保留薄 `Gateway` 适配（`ModelGateway`），接口与 mock 测试缝不动。
2. **能力层复用**：纯内核留 learning/knowledge（基线 §3.3 已允许 assistant→learning，不新建包）；苏格拉底/费曼收敛到 learning 共享机器，助手做自然语言适配 + 对话投影，learning 工作台保留打分投影；quiz/grade 注册成助手 descriptor。
3. **助手能力感知用混合路由**：考察类（socratic/feynman/quiz）走确定性状态机保教学节奏，知识查询/变更类走 LangChain tool 路由。
4. **补齐 §6.2 角色路由**（9 角色分档选模型）作为效率红利；结构化输出维持 prompt+parse，`withStructuredOutput` 为可选增强。
5. **过程数据底座复用框架引擎（D7/D8）**：trace 用 `RunCollectorCallbackHandler` 子类（框架 `BaseTracer` 自动建 span 树、发 LLM/工具/检索/链生命周期），checkpoint 用 `BaseCheckpointSaver`（已有 SqliteCheckpointSaver）。**不自研 trace/checkpoint 引擎，不用 LangSmith 云后端**（本地优先/隐私/不上传/WebView）；自研收窄到本地落库适配 + 隐私白名单 + 效果信号关联。框架 run 树落本地 `assistant_runs`/`assistant_run_events`，`runId` 当 `trace_id`。采集方式取代「旁挂 AssistantEvent」（回写 assistant-trace-and-evolution.md §4.1）。
6. **效果分析与优化闭环（D9）**：整体过程数据用于效果分析；闭环 Collect→Diagnose→Propose→Verify→Approve→Canary→Learn，目标 **L2**（自动诊断+提案、人批、自动回滚），L3 不做。只调提示/工具描述/上下文策略/路由/阈值，禁改权限/写路径/库结构/评测定义/代码。holdout 与 regression 分离防过拟合；样本 <30 只给计数。

## 保留的硬约束（来自 ADR 0002）

- WebView 必须可运行（移动端同 Tauri crate 交叉编译 + 能力裁剪，不依赖 Node/sidecar）。这是 @langchain providers 的第一道生死门（G0）。
- 不自写通用 loop；循环/审批/步数/恢复归 LangGraph。
- 桌面与移动不写两套 AI 方案。

## 后果

- 反转 ADR 0002「避免两套 provider 配置」的顾虑：统一用 @langchain providers 后只剩一套 provider 配置（presets.ts 保留，新增 provider 构造映射）。
- 新增 G0（WebView 同构）+ G1（provider parity 双跑 diff）两道验证门；现有 M0 只验 mock 运行时，不覆盖真实 provider 传输。
- 任一 provider 在 WebView 跑不起或 parity 不成立 → 该 provider 迁移阻塞，回用户重拍（必要时该 provider 暂留 AI SDK，但破坏「一套框架」目标）。
- 编译 runtime legacy→graph 默认化与本决议正交，不混入。
- 基线设计 §3.1/§6.9 的「AI SDK 只做单步」描述被取代；§6.2/§6.6 标注实现态。冻结基线只加取代指针，不做全篇清扫。
- 过程数据是横切三层的关注点（非第四层）：框架回调汇入一棵 run 树，是连接「结构目标（一套框架）」与「效果目标（可分析可优化）」的枢纽。assistant-trace-and-evolution.md §4.1 采集方式从「旁挂 AssistantEvent」改为「框架 RunCollector 子类经 callbacks」，迁移号按当时 `SCHEMA_VERSION` 顺延（当前 87，trace 登记 88）。

## 验证门（未过不动业务）

- G0：三 provider 浏览器 export + WebView 真实流式 + Anthropic 浏览器头。
- G1：6 预设 ×（文本/工具/usage/关思考/超时/错误）双跑 diff，本地模型实跑。
- G2：编译产物换芯前后一致。G3：复用 M0 运行时门。G4：非 agent 回归。
- G5：trace 接线——任取一条真实 run，框架 run 树落本地后可按序重建（召回→上下文→模型步→工具→审批→校验→落库），正文/密钥不可检出。
- G6：效果基线——用脱敏 trace 算出方案 §7 指标并建立首版基线；诊断脚本可聚类失败、产提案草稿。

任一项失败按方案文档 §10/§11 回退路径处理，不在失败基础上继续铺。
