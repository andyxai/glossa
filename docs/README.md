# Glossa 文档

## 按任务阅读

| 我想做什么 | 从哪里开始 |
|---|---|
| 试用、启动桌面应用、接手第一项改动 | [仓库入口](../README.md) · [协作与接手指南](HANDOFF.md) · [开发与验证](DEVELOPMENT.md) |
| 理解模块、调用和数据边界 | [架构与代码地图](ARCHITECTURE.md) · [11 月 18 日代码质量复核](QUALITY_REVIEW.md) |
| 确认支持范围、验证与发布缺口 | [0.1 定版基线](releases/v0.1.0.md) · [本仓交接验证](releases/v0.1.0.md#本仓交接验证) · [发版规范](releases/README.md) · [打包交付](DEVELOPMENT.md#打包交付流程) |
| 验收 macOS 和 Android 安装包、功能及 UI | [双端测试方案](releases/TEST_PLAN.md) |
| 编写或调试插件 | [插件架构](PLUGIN_ARCHITECTURE.md) · [插件开发指南](PLUGIN_DEVELOPER_GUIDE.md) · [SDK 样板](../examples/sdk-sample/README.md) |
| 理解为什么这样做，查产品需求或以前的结论 | [产品与设计](project/README.md) · [决策、迭代与复盘](history/README.md) |
| 了解助手、知识和学习的设计 | [助手技能与记忆](assistant-skill-memory-v2.md) · [反馈与诊断](evolution/README.md) · [学习与知识设计](learning-knowledge-design.md) |

## 文档的事实来源

- 当前行为以源码与可复现测试为准。协议以 `packages/plugin-api/src/` 的公开契约为准。数据库版本和迁移看 `apps/desktop/src-tauri/src/db.rs` 与 `db/schema.rs`。
- 已验证的版本能力和验证缺口在[版本基线](releases/v0.1.0.md)维护。平台构建条件看 `apps/desktop/platform-profiles.json`。
- [产品与设计](project/README.md)保留需求、方案、ADR、原型与调研。[历史](history/README.md)保留原时点的证据和结论。遇到差异，先定位文档日期、适用范围和实现状态。

## 文档维护

代码、接口、平台能力或迁移改变时，同批更新对应的架构、开发指南或版本基线。设计记录写清问题、取舍、证据和下一步。迭代记录保留时间与来源提交，后来得出的结论写到当前维护入口。

协作文档使用仓内相对链接。测试、模型评测和打包产生的原始证据在本机 `runs/`、`releases/`，正文记录可复现命令、来源和结论。提交前运行 `npm run check:repository` 校验 Markdown 文件链接与锚点。
