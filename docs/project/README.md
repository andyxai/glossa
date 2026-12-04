# 项目级文档

需求和交互稿说明用户要完成的事，技术方案和 ADR 记录约束、取舍和当时的实施状态。以各稿所标日期读设计与历史结论。当前实现和本仓证据见[架构地图](../ARCHITECTURE.md)及[版本验收](../releases/v0.1.3.md)，分期计划与签收过程见[迭代记录](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/iterations/README.md)。

### 当前产品轮廓

桌面以书库、阅读、知识与学习为主线。从原文或标注发起问答、知识整理和章节练习，并保留可回到原文的来源。Android 优先覆盖移动阅读、选段或章节翻译和带来源的轻量问答。产品原型用于理解布局和交互取舍，平台能力按[当前配置](../../apps/desktop/platform-profiles.json)核对。

| 类别 | 文档 | 回答什么 |
|---|---|---|
| 产品 | [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md)（PRD） | 产品是什么、有哪些功能、优先级与阶段 |
| 技术 | [TECHNICAL_REQUIREMENTS.md](TECHNICAL_REQUIREMENTS.md)（TRD） | 技术约束、架构、数据契约、非功能指标 |
| 设计 | [PRODUCT_DESIGN.md](PRODUCT_DESIGN.md)（PD） | 界面长什么样、信息架构与交互 |
| 助手 | [产品需求](assistant/PRODUCT_REQUIREMENTS.md) · [功能与交互设计](assistant/MODEL_AND_UI_DESIGN.md) · [技术方案](assistant/TECHNICAL_DESIGN.md) · [工具系统](assistant/TOOL_SYSTEM.md) | 助手的需求、交互、技术方案与工具接入 |
| 功能设计 | [learning-projects/README.md](learning-projects/README.md) | 学习页“总览 → 项目 → 书/章节” |
| 功能设计 | [knowledge-page/README.md](knowledge-page/README.md) | 导航“知识”页：图谱优先，领域/检索/冲突/导图作工具 |
| 移动端 | [MOBILE_ADAPTATION.md](MOBILE_ADAPTATION.md) | iOS / Android 交叉编译、能力裁剪与缺口 |
| 多语言与地区发行 | [LOCALIZATION_AND_MARKET_DESIGN.md](LOCALIZATION_AND_MARKET_DESIGN.md) | 界面语言、翻译服务地区、阿语 RTL 与 Google Play 单包发行 |
| 架构与决策 | [历史架构图](architecture/index.html) · [架构决策索引](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/README.md#按问题回查) | 图示快照、AI 运行时选型与后续修订 |
| AI 架构 | [自有助手与外部助手架构](architecture/local-and-cli-ai.md) | 自有助手的本地模型与在线 LLM、CLI 委派、资料授权和验收 |
| 架构审查 | [2026-11-17 架构审查与演进建议](architecture/ARCHITECTURE_REVIEW_2026-11-17.md) | 项目上下文、第三方插件闭环、证据可信度、执行治理与分阶段改造建议 |
| 平台设计 | [学习与插件平台设计](architecture/platform-design/README.md) | 分域详细设计：项目与上下文、插件 SDK、证据检索、执行治理、任务生命周期、技能产物、迁移验收和决策登记 |
| 参考 | [research/](research/2026-11-open-source-and-local-models.md) · [prototype/](prototype/index.html) · [design-refresh/](design-refresh/2026-11-08/learning-knowledge.html) | 调研快照、原型与改版设计稿 |
