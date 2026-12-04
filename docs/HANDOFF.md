# 协作与接手指南

## 第一次接手

1. 用[浏览器演示](../README.zh-CN.md#试用浏览器演示)试读一本样书，打开目录、选文和阅读设置。英文入口见 [README](../README.md)。
2. 从[架构与代码地图](ARCHITECTURE.md)找到要改的入口及其下游模块。阅读器改动从界面和 provider 查起，知识与助手先确认来源、作用域和数据所有权。
3. 用邻近的测试定下预期。模型相关改动先验证确定性逻辑，再用固定语料、模型和提示做质量评测。
4. 提交时说明改动入口、可见行为、数据兼容、实际执行过的验证和未覆盖的端。涉及公开协议、数据迁移或平台能力时，同批更新其权威文档。

## 协作分工

| 领域 | 主要改动位置 | 最小验证 |
|---|---|---|
| 界面与阅读体验 | `apps/desktop/src/components/`、`packages/reader/`、`packages/text-flow/` | 类型、单测、相关浏览器场景 |
| 知识、助手与学习 | `packages/{knowledge,assistant,learning}/` 与桌面服务 | 工作区单测、相关专项评测 |
| 原生与数据 | `apps/desktop/src-tauri/` | Rust 单测；改数据库时覆盖新装与升级 |
| 插件契约 | `packages/plugin-api/`、`apps/plugins/` 与应用宿主 | 契约单测、样例构建与宿主验证 |
| 端侧能力与发布 | `apps/desktop/platform-profiles.json`、`scripts/` | 工装单测、目标平台构建和安装 |

具体命令见[开发指南](DEVELOPMENT.md)。优先按功能提交。能在同一已定边界内修复的事留在小改动内，跨包协议或产品方向先记录决策和要验证的事实。

## 迁入基线

代码取自原工作区 `study-reader/glossa` 的 `dev` 工作树，基准提交为 `8855aed992e9811b5dc32e64d3341153e382da4b`。新仓以独立提交起步。2026-11-26 工作树中的平台配置、桌面 CLI 与在线 AI 来源、移动问答和凭证、阅读翻页与选段翻译、打包和回归工具随源码一起迁入。应用标识仍为 `com.glossa.reader`，版本为 0.1.0，数据库 schema 为 104。

| 范围 | 新仓位置 |
|---|---|
| 桌面与 Android | `apps/desktop/`、Tauri 配置与 Cargo 锁文件、Android 原生插件与启动入口、平台配置和生成脚本 |
| 核心实现与测试 | `packages/`、`apps/plugins/`、`tools/`、npm 锁文件和当前验收脚本 |
| 扩展与许可 | `extensions/plugins/` 中的 hello-theme 和 hello-frame、`examples/sdk-sample/`、根许可及上游许可与来源声明 |
| 文档 | [产品与设计](project/README.md)、[决策与迭代](history/README.md)、[版本验收](releases/v0.1.3.md) |

参考仓库、逆向资料、私有书稿与配置、密钥、构建缓存、安装包、原始运行证据，以及早期快照和分期验收脚本由原工作区保存。日期、来源提交和当轮未完成项保留原口径。[旧证据路径与复现入口](history/README.md#旧证据路径与复现入口)提供回查位置，[当前版本验收](releases/v0.1.3.md)记录独立检出的结果。

交接中的工装调整包括 Node 24 的测试文件发现、macOS Bash 的专项验收以及拆分后的 Rust 迁移测试定位。hello-frame 的三个手写入口位于 `dist/`，随样例一起进入 Git。其他生成目录由各构建入口按需创建。
