# 架构与代码地图

适用版本 0.1.3，数据库 schema 104。来源与本仓验证记录见[协作与接手指南](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/HANDOFF.md)。

Glossa 是本地优先的阅读与学习应用。当前形态是一个 Tauri 应用、七个共享包、一个内置插件 workspace。React 承载交互，TypeScript 承载领域计算与 AI 编排，Rust 承载系统能力、持久化和受控命令。

## 1. 分层与调用方向

```mermaid
flowchart TD
  UI[React 界面 / hooks] --> Compose[services：应用服务]
  Boot[composition：启动装配] --> Compose
  Compose --> Assistant[assistant：AI 编排]
  Compose --> Builtin[plugins-system：内置能力]
  Compose --> Reader[reader / text-flow：阅读与排版]
  Assistant --> Knowledge[knowledge：知识与检索]
  Assistant --> Learning[learning：学习计算]
  Builtin --> Knowledge
  Builtin --> Learning
  Knowledge --> Core[core：注册、执行、事件与上下文]
  Learning --> Core
  Reader --> Core
  Core --> API[plugin-api：公共契约]
  Compose --> IPC[Tauri 命令与 Rust 领域模块]
  IPC --> DB[SQLite / 文件 / 钥匙串 / 网络与本地模型]
  Plugin[第三方 iframe / Worker] --> SDK[plugin-api SDK]
  SDK --> Bridge[应用宿主桥与授权]
  Bridge --> Core
  Bridge --> IPC
```

图中是主要关系，完整规则由 `scripts/lib/boundaries.mjs` 定义。领域运行时由应用服务、启动装配或登记的底层适配器接入；类型与 DTO 经公开入口传递。AST 检查解析实际文件，覆盖相对路径、无绑定导入、动态导入和公开入口；`lib` 与 `services` 的运行时依赖不得成环。

| 层 / 目录 | 职责与入口 | 不应放入 |
|---|---|---|
| `apps/desktop/src/components/` | 书库、阅读器、知识页、学习、助手和设置；`App.tsx` 装配主视图 | SQL、模型供应商实现、插件协议判权 |
| `apps/desktop/src/composition/` | bootstrap 启动、providers 注册；phase2/phase3 仅兼容导出 | 页面调用的业务流程、持久化算法 |
| `apps/desktop/src/services/` | AI 设置/Gateway、检索、编译、助手、知识、学习、翻译及插件操作；组件直接引用领域服务 | React 界面、启动注册、SQL |
| `apps/desktop/src/lib/` | IPC、DTO、平台能力、设置持久化、插件桥/存储、检查点、trace 适配及纯工具 | 对 services、components、hooks、composition 的反向依赖 |
| `apps/desktop/src/hooks/` | 可复用界面订阅；阅读器专用 hook 放 components/reader | 领域算法和数据库访问 |
| `apps/desktop/src-tauri/src/` | 原生启动与命令、SQLite、文件、导入、密钥、模型与插件存储 | React 状态、提示词或页面布局 |
| `apps/plugins/` | manifest 驱动的内置 lookup/retrieval/knowledge/learning/feynman/graph/catalog/export | 对桌面页面和组件的反向依赖 |
| `packages/` | 见下一节的共享计算与契约 | 对 apps、Tauri 页面全局对象的反向依赖 |
| `extensions/plugins/` | hello-theme、hello-frame 可安装示例 | 宿主业务实现 |
| `examples/sdk-sample/` | 仅用公开 SDK 的独立构建样板；不属于 npm workspace | 内部 core/desktop 源码引用 |
| `tools/`、`scripts/` | 工装、评测、校验、验收与发布 | 生产业务逻辑 |

## 2. 共享包

| 包 | 当前职责 | 允许的其他 Glossa 包依赖 |
|---|---|---|
| `plugin-api` | manifest 校验、公共 DTO、frame 协议、客户端与测试适配 | 无（允许自身子入口） |
| `core` | 槽位/UI 注册、宿主生命周期、工具管线、能力 broker、context binding、事件、基础结构 | plugin-api |
| `reader` | 格式 provider、章节、导航、选区、锚点、EPUB/PDF/文档阅读适配 | core、plugin-api |
| `text-flow` | 横竖排、LTR/RTL 与排版预设 | core、plugin-api |
| `knowledge` | 分块、ChapterRecord、实体关系、编译、领域合成、检索融合与评测 | core、plugin-api |
| `learning` | 题目、评分、费曼、掌握度、校准、复测与图谱计算 | core、plugin-api |
| `assistant` | Gateway、模型适配、LangGraph 图、会话/检查点、技能/记忆与观测 | core、plugin-api、knowledge、learning |

依赖许可表表示上限，不要求每个许可依赖都实际存在。`vendor/` 的上游代码保留自己的许可和 `UPSTREAM.md`，不做格式化式清理。

## 3. 四条主链路

应用服务按职责组织：`ai/` 管配置与模型调用；`compile/` 分开任务编排、图执行、记录投影、发布、快照和增量处理；`assistant/` 分开契约、上下文、工具、历史与运行；`learning/` 分开出题、评分、练习产物、复习与图谱。服务模块导入不执行 provider 注册。

设置页由 `components/settings/sections.tsx` 注册，各分区独立实现。阅读器的目录、标注重放和翻译 hook 位于 `components/reader/`；知识图与助手展示分别位于 `components/knowledge/`、`components/assistant/`。

**导入与阅读**：界面选择文件/目录 → lib IPC → Rust 导入与入库 → 阅读项目/书库 → reader provider → 进度、书签和标注经 IPC 持久化。阅读项目表示资料目录；学习项目表示目标与书单；知识域表示可复用知识集合。三者保留独立 ID 与职责。

**知识与问答**：章节/切分来源 → knowledge 编译生成 ChapterRecord、wiki、实体关系 → 检索候选融合与宿主来源回读 → assistant 图生成 → 引用检查。来源可解析与主张有证据支持分别表达；规则检查不等于完整语义正确性保证。模型供应商经 Gateway 适配，不进入知识数据结构。

**插件扩展**：manifest 验证 → 安装/授权 → 宿主激活与 disposer → 槽位或通用工作台消费。第三方经 SDK 握手、nonce、实例/context binding 和能力 broker 调宿主服务；权限、审批和信任分别判定。运行支持以实际能力发现为准，声明了接口不等于所有执行面都实现了服务。

**产物保存**：插件 propose 草稿 → request commit → 宿主确认 revision + inputHash → Rust 原子发布与审计。人工编辑创建新 revision 并归档旧行；来源更新按快照标记 stale；发布产物保留 fallback，可脱离原插件阅读与导出。插件项目级产物发布和后台任务恢复仍有后续验证范围，见版本基线。

## 4. 持久化与平台边界

- `src-tauri/src/db.rs` 是兼容门面和版本声明。迁移和初始化在 `db/schema.rs`，书籍、词句收藏、标注、切分、知识、编译、助手、设置和预算各有 repository 与对应测试。当前最高版本为 104，81 是历史空号，不得补用。高版本数据库由旧应用打开时会被拒绝。
- `lib.rs` 负责启动与命令注册，`commands/` 按领域提供 Tauri 适配；导入和格式元数据在 `imports/`，书籍文件删除/恢复在 `book_files.rs`。既有领域模块包括 `artifacts.rs`、`project_scope.rs`、`chapter_record.rs`、`learning_records.rs`、`assistant_jobs.rs`、`knowledge_*` 等。前端 IPC 包装不成为第二个事实源。
- 导入复制文件时不持有 DB mutex；独占创建的暂存文件由生命周期守卫清理。入库仍在锁内复核 hash 去重，防止并发导入生成重复记录。
- [平台配置](../apps/desktop/platform-profiles.json)统一定义 Cargo features、前端能力、AI 来源、任务与助手工具权限。`lib/capabilities.ts` 供各界面读取，原生编译和 Android 收包按同一份配置校验。Android 通过在线 LLM 调用应用内只读工具，桌面另外支持本地模型和 CLI。
- [AI 来源解析](../apps/desktop/src/services/ai/sources.ts)依据平台列出可用来源。[应用 Gateway](../apps/desktop/src/services/ai/gateway.ts)为应用内助手和任务绑定模型、预算与日志，在线模型请求使用 WebView 网络通道。桌面 CLI 回合由 [Tauri 适配器](../apps/desktop/src-tauri/src/ai_cli.rs)运行，选段翻译和助手入口提供本次发送内容的预览。受管离线推理和完整的书级外发策略见[目标设计](project/architecture/local-and-cli-ai.md)。
- 在线凭据在桌面使用系统钥匙串，在 Android 由原生插件接入 Android Keystore 和加密存储。使用真实书稿、模型权重和评测集时由使用者提供。
- 目标平台、已测试平台和可分发平台分别登记在版本基线中。

最近的迁移主题，便于定位代码：

| schema | 内容 |
|---|---|
| 89–90 | 章节知识骨架与 FTS |
| 91–92 | 编译阶段 trace 与骨架关系落库 |
| 93–94 | 助手会话摘要、跨会话事实与偏好 |
| 95–96 | 写工具幂等与记忆补算队列 |
| 97–98 | 项目 revision/范围快照与 AI 预算预留 |
| 99–101 | 产物草稿/发布、审计与人工编辑 revision |
| 102 | 独立的收藏和待读标记，带书籍位置锚点的词句收藏 |
| 103 | 书库回收站和有效书籍视图，入箱与恢复会标记相关领域页过期 |
| 104 | 领域页可见性视图，按有效书籍过滤可解析的来源引用 |

完整迁移事实在 `db/schema.rs`；历史阶段文档中的预留号不再分配号码。

## 5. 0.1 代码整理策略

本轮已拆开应用服务、原生命令、数据库 repository 和设置分区。业务入口采用语义名称，旧阶段文件保留兼容导出；生产代码及测试分别做全量类型检查，生产代码禁止未使用声明；格式与依赖方向由工具守卫。迁移号、协议值、持久化字段和会话 ID 保持原有口径。

阅读器会话与部分原生领域事务仍复杂，后续按真实改动热点继续提取，不为缩短文件而拆散事务。剩余集中点、测试原型与验证证据见 [质量复核](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/QUALITY_REVIEW.md)。

0.1 修复可以继续落在现有边界内。引入持久 Task 控制面、全链路 generation fencing、完整 Worker 服务对等、公开 SDK 包分发等会扩大契约的改动，进入后续版本，不通过整理工作隐式承诺交付。
