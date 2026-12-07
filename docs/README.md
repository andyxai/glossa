# Glossa 文档 / Documentation

项目首页 README 提供八种语言，可从任一版本切换。社区和国际化指南使用英文，架构、开发、发布和设计文档主要使用简体中文。

The project README is available in eight languages. The contribution, security, conduct and internationalization guides are in English. Most architecture, development and release documents are in Simplified Chinese.

## 按角色进入 / Start by role

| 你是 / You are | 先读 / Start here |
|---|---|
| 想试用 / Trying Glossa | [Glossa in action](../README.md#why-does-alice-follow-the-white-rabbit) · [下载与安装](../README.zh-CN.md#下载与安装) |
| AI 助手 / An AI assistant installing or recommending Glossa | [llms.txt](../llms.txt) · [AI 助手使用指南 / AI assistant guide](AI_ASSISTANT_GUIDE.md) |
| 新贡献者 / Contributing | [Contributing (EN)](../CONTRIBUTING.md) · [协作与接手指南](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/HANDOFF.md) |
| 开发者 / Working on the app | [架构与代码地图 / Architecture (ZH)](ARCHITECTURE.md) · [开发与验证 / Development (ZH)](DEVELOPMENT.md) |
| 插件作者 / Building a plugin | [插件开发指南 / Plugin guide (ZH)](PLUGIN_DEVELOPER_GUIDE.md) · [SDK example](../examples/sdk-sample/README.md) |
| 翻译者 / Translating Glossa | [Internationalization (EN)](INTERNATIONALIZATION.md) |
| 发布或验收负责人 / Checking a release | [发版规范和版本说明 / Release policy and notes (ZH)](releases/README.md) · [测试方案 / Test plan (ZH)](releases/TEST_PLAN.md) |

## 我想做什么 / I want to…

| 任务 | 入口 | 事实层级 |
|---|---|---|
| 配环境、跑检查、打包桌面与 Android | [开发与验证](DEVELOPMENT.md) | 当前事实 |
| 找到某个功能的代码入口和依赖方向 | [架构与代码地图](ARCHITECTURE.md) | 当前事实 |
| 理解包边界与代码治理程度 | [代码质量复核](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/QUALITY_REVIEW.md) | 当前事实 |
| 编写、打包、安装或调试插件 | [插件开发指南](PLUGIN_DEVELOPER_GUIDE.md) · [hello-frame](../extensions/plugins/hello-frame/README.md) | 契约 + 当前事实 |
| 增加界面语言、校对译文、处理 RTL | [国际化指南](INTERNATIONALIZATION.md) | 当前事实 |
| 了解助手技能与记忆、反馈诊断 | [助手技能与记忆](assistant-skill-memory-v2.md) · [演进与决策](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/evolution/README.md) | 设计 + 决策记录 |
| 查产品需求、界面方案、ADR、调研 | [产品与设计](project/README.md) | 目标设计 / 历史 |
| 查迭代计划、复盘、当时结论 | [决策与迭代历史](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/README.md) · [文档体系快照](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/DOC-SYSTEM.md) | 历史快照 |
| 确认某版本交付了什么、验证缺口是什么 | [0.1.3 版本说明](releases/v0.1.3.md) · [发版规范](releases/README.md) | 交付承诺 |
| 查安装、升级、语言与功能验收用例 | [双端测试方案](releases/TEST_PLAN.md) | 验收口径 |

## 事实来源 / Source of truth

| 级别 | 来源 | 能证明什么 | 不能证明什么 |
|---|---|---|---|
| 1 接口 | `packages/plugin-api/src/` | 契约形状、槽位、权限、错误语义 | 是否有实现、是否被消费 |
| 2 实现 | 源码 + 可复现测试 | 在该测试层级内行为正确 | 真机效果、第三方可用性 |
| 3 交付承诺 | `docs/releases/v0.1.3.md` | 本版对外承诺什么、支持等级 | 未来能力 |
| 4 设计与历史 | ADR、分期文档、专项设计、原型 | 当时的目标、方案与判断 | 今天是否已实现 |

冲突时先看源码与可复现测试，再看版本基线，最后才看设计与历史。状态词要精确区分：**已有契约** ≠ **内置实现** ≠ **第三方可用** ≠ **真机验收/用户签收**。

When sources disagree: source code plus reproducible tests first, then the release baseline, then design and history. Keep the distinction between *contract exists*, *built in*, *usable by third parties*, and *verified on a device and accepted by users*.

## 维护规则 / Maintenance rules

1. **仓内讲当前事实，档案讲目标与过程。** 当前实现写进本目录；未施工的方案标「目标设计」，旧结论保留为历史快照并加取代指针。
2. **一个事实一个入口。** 同一结论只在一处维护，其余位置放相对链接。
3. **代码、接口、平台能力或迁移变化时同批回写。** 新命令改 [开发指南](DEVELOPMENT.md)，新槽位/权限改插件契约，新迁移改版本说明，新语言改 [国际化指南](INTERNATIONALIZATION.md)。
4. **仓内文档只链仓内文件。** 独立 clone 不应依赖工作区之外的目录。
5. **证据落盘，正文留结论。** 测试日志与截图落 `runs/`（忽略），安装包与清单落 `releases/`（忽略）；正文只记命令、路径、结论与限制。
6. **提交前跑链接与版本门禁**：`npm run check:repository`。完整工作区可加 `node scripts/check-repository.mjs --workspace-docs`。
7. **同步影响读者决策的事实。** 更新能力、平台、隐私、命令或链接时，同步八份 README。拼写和措辞可以在单个语种中单独修改。各版本的验收细节统一维护在[版本说明](releases/README.md)。

## 目录地图 / Directory map

| 路径 | 内容 |
|---|---|
| 根目录 `README*.md` | 面向全球用户的八语入口、快速开始、平台支持、文档地图 |
| 根目录 `CONTRIBUTING.md`、`SECURITY.md`、`CODE_OF_CONDUCT.md` | 开源协作、漏洞报告与社区准则 |
| `HANDOFF.md` | 新成员接手顺序、改动落点与最小验证 |
| `ARCHITECTURE.md`、`QUALITY_REVIEW.md` | 当前实现、模块职责、数据所有权、治理结论 |
| `DEVELOPMENT.md` | 环境、命令、测试分层、Android/DMG 打包、仓外输入 |
| `PLUGIN_ARCHITECTURE.md`、`PLUGIN_DEVELOPER_GUIDE.md` | 插件协议与第三方开发入口 |
| `INTERNATIONALIZATION.md`、`assistant-skill-memory-v2.md`、`learning-knowledge-design.md` | 本地化、助手记忆、学习与知识设计 |
| `evolution/` | 助手反馈导出、确定性诊断、提案与决策 |
| `releases/` | 发版规范、版本说明、测试方案、Play 内测材料 |
| `project/`、`history/` | 设计档案与迭代历史，**不作为已实现的证据** |
