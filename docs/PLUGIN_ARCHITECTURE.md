# Glossa 插件架构与 Agent 契约

> 0.1 定版导航：实际交付与验证范围见 [版本基线](releases/v0.1.3.md)，代码分层见 [架构地图](ARCHITECTURE.md)。本文保留契约及历次实施记录；带日期的状态只描述当时结果。公开 SDK 已拆为 manifest/protocol/contracts/client/testing 子入口，接口事实以对应源码为准；未发布独立 npm SDK。

- 版本：v1.12.7
- 日期：2026-11-12
- 状态：架构冻结（v1.1 增补分发、安装、执行沙箱与移动端契约；实现进度见 §0.1）
- 上位文档：`TECHNICAL_REQUIREMENTS.md` §7（内部产品文档，不随仓分发）
- 插件管理界面与权限展示见 `PRODUCT_DESIGN.md` 设置屏规格（内部产品文档，不随仓分发）
- 内部文档在 glossa 仓外的 `study-reader/docs/` 下，本文只留文档名与章节号、不做相对链接（单独 clone 本仓会断链）
- 范围：插件边界、包与资源模型、目录发现、声明种类与槽位选择、UI 挂载点、权限/审批/信任、Agent 插件契约、工具执行管线、记忆/审计/确认/事件契约、数据归属、分发与安装、执行沙箱、平台矩阵、信任与签名、生命周期与版本
- 可运行样例：[extensions/plugins/hello-frame](../extensions/plugins/hello-frame/README.md)（manifest、frame 入口、握手与能力调用）
- 第三方开发指南：[PLUGIN_DEVELOPER_GUIDE.md](PLUGIN_DEVELOPER_GUIDE.md)（从最小插件到打包、安装、热重载与排错）

---

## 0. 架构决议

这一节的每条都可能改变代码形状，先定死再施工；下游章节展开细节。

| # | 决议 | 理由 | 落地位置 |
|---|---|---|---|
| D1 | **插件单位是包，不是单个能力**。一个包可含多个 provider、多项贡献、多个资源；启用/禁用可到包、provider、资源三级 | "一个阅读库支持多种格式"与"单独替换 PDF 阅读器"必须同时成立 | §1.7 |
| D2 | 10 个 `SlotId` 在类型层全部冻结，全部已有消费者：`import.provider` / `reader.format` / `reader.textFlow` / `action.lookup` / `action.quiz` / `action.ask` / `export.target` / `review.scheduler` / `knowledge.processor` / `graph.layout`。`action.translate` / `action.explain` / `sync.provider` 因没有可替换的产品入口已在 v1.12.4 删除；翻译与讲解由桌面统一翻译管线承载，同步列入四期原生能力。知识编译的实验性图谱编排（`runCompileGraph`）自带检查点与落库，不占 `knowledge.processor` 槽位 | 契约只保留有消费者的槽位，避免「声明了但永不生效」的假扩展点 | §1.4、§17 |
| D3 | **权限、审批、信任是三个正交轴**：权限决定"能不能调"，审批决定"这次调用要不要人点"，信任决定"代码跑在哪个隔离级别" | 把三者揉成一个开关，后面既改不动也解释不清 | §2.5、§2.6 |
| D4 | manifest 增 `type`（`capability`/`agent`/`pack`/`theme`）与 `resources`（包内可独立启停的资源表）；未知字段忽略，未知权限拒绝 | 包级安装、资源级启停需要显式声明 | §1.7 |
| D5 | 注册是**可回滚副作用**：`activate(ctx)` 内所有注册经 `ctx.effect()` 或返回 disposer，任一失败逆序回滚该插件全部注册 | 半个插件处于已注册状态比加载失败更难查 | §1.4 |
| D6 | 内核边界不可被插件穿透：插件不得 `import` 内核模块、不得持有内核对象引用；只拿注入的 `ctx` | 许可例外与权限模型都要靠这条技术边界成立 | §1.6、§15 |
| D7 | UI 挂载点是**类型化槽位**，有 `cardinality`、`order`、`scope`、声明归属；未在 manifest 声明的 UI 槽位注册在激活时直接失败 | 划词工具条/侧栏/设置页/命令面板需要稳定排序与审计，不能靠 DOM 约定 | §1.8 |
| D8 | 所有写操作走**工具执行管线**：`pre-execute → 审批 → execute → post-execute → result`；插件不能直接写库 | 掌握度、wiki、标注必须能回答"谁写的、经谁批准" | §4.4 |
| D9 | 事件分三层：**持久会话事件**、**实时 Agent 事件**、**能力接缝事件**；第三方只旁听，事件不承担插件间通信 | 旁听型事件足够做缓存刷新与主动建议，开放拦截会让流程有两个真相源 | §7.1 |
| D10 | 数据归属内核：业务表由内核拥有，插件只能经工具或 `plugin-data` 访问；插件卸载默认保留数据、显式删除 | 学习资产不能随插件卸载消失 | §8.1 |
| D11 | 版本双轨：`apiVersion` 整数主版本支持 N/N-1，槽位 `contract` 同样 N/N-1；`engines.glossa` 用 semver 范围 | 与现有实现一致，避免一次改动同时冻结两套规则 | §13.3 |
| D12 | 第三方插件的隔离面由 `execution` 决定：UI 插件跑跨源 **iframe**，headless 插件跑 **Worker**，内置在宿主 realm；不采用 Pi 的进程内扩展模型 | 只有 Worker 时 UI 贡献没有隔离面，权限模型无法成立；iframe 在四端行为一致 | §10 |
| D13 | 审批结果是**闭合枚举**：`allowed-once` / `rejected` / `cancelled` / `unavailable`；未知结果按拒绝处理 | 失败关闭，避免"没返回就当同意" | §4.4 |
| D14 | 替换内置 provider 的方式是**新 id + 启用新 provider + 禁用内置 provider**，不是同 id 覆盖 | 同 id 冲突必须 fail-loud，覆盖会让审计链断掉 | §1.4 |
| D15 | 内置能力与第三方走**同一条 manifest 装载路径**（builtin 标记不同），首批内置 provider 全部改由该路径注册 | 契约只有自己被使用时才可信 | §13.1 |
| D16 | 插件包 = npm 兼容包：`package.json` 承载分发元数据，`manifest.json` 承载插件契约；两者 `version` 与 `license` 必须一致，id 与包名不相等时用 `package.name` 映射 | 生态工具链可用，同时不把内核契约塞进 npm 字段，避免两套规则互相污染 | §9.1 |
| D17 | 依赖分两层：第三方 JS 库在**作者构建期**打进产物，运行时零模块解析；**插件间依赖与能力依赖**写进 manifest，由宿主解析闭包 | 既要"依赖可声明、git 能装"，又不把 `node_modules` 搬进运行时；每包自包含使版本冲突只发生在插件层 | §9.2 |
| D18 | 安装器由宿主内置（Rust），不依赖 Node/pnpm；桌面支持 git / registry / 离线 zip，移动只接受数据型包 | 四端一致；不引入运行时代码执行链，也不要求用户装 Node 工具链 | §9.3、§11 |
| D19 | **单一版本**：同一 pluginId 只激活一个版本，多版本冲突在安装期失败并给出依赖链，不做多版本并存 | 插件产物自包含，插件间调用本质是能力调用，多版本并存只会制造"两个真相" | §9.2 |
| D20 | 签名是安装前置条件：包摘要 + 发布者 Ed25519 签名，先验签再解压；首次信任 TOFU，升级时权限扩大必须重新授权 | 静默升级不能成为提权通道；供应链风险必须在执行前拦住 | §12 |
| D21 | 平台能力显式声明：manifest 的 `platforms` + `execution` 决定可安装性；iOS 不运行第三方可执行插件 | App Store 2.5.2 限制运行时下载执行改变功能的代码，这不是实现选择能绕开的 | §11 |
| D22 | **数据型插件**（词典、提示词、主题、导出模板）单独成一档 `execution: data`，不执行第三方代码，四端通装 | 移动端需要一个"能装东西"的合法出口，同时不碰可执行代码 | §11.4 |

分期：

| 阶段 | 范围 | 出口 |
|---|---|---|
| P1（本轮） | `plugin-api` v1 类型与校验、`core` 注册表 v2、内置 provider 全部走 manifest 路径、UI 挂载点容器、工具管线与最小事件总线 | 内置能力全部可枚举、可启停、可回滚；三方加载仍关闭 |
| P2（两段） | 第一段：插件宿主、资源启停与注册回滚；第二段：iframe/Worker 双执行面、能力代理、签名与信任分级、桌面 git 安装与锁文件、安装/授权界面、移动端内置 + 数据型导入 | 第一段：随包插件可装载；第二段：受信插件可在桌面安装运行，移动端可安装数据型插件，可执行插件在移动端明确不可用 |
| P3 | registry 市场、自动更新、Android 开放第三方执行（待政策复核）、热替换、跨设备插件同步 | 按需 |

P2 内部分两段：先交付宿主加载、资源启停与注册回滚（对应 phase-2 的 K-PL-01 最小宿主，安装入口关闭）；第三方受信插件的执行沙箱、签名与安装界面在其后。若二期只定最小宿主档，后一段顺延到三期，但 P1 的契约不变（见内部文档 `docs/iterations/phase-2-knowledge/PLAN.md` T7）。

P1 明确不做：第三方插件目录扫描、iframe/Worker 真实拉起、签名验证、市场索引、运行时 JS 库安装、Profiles/Bundles/Patch 分层、HMR、`chain` 基数。

### 0.1 实现状态（2026-11-12）

| 项 | 状态 | 证据 |
|---|---|---|
| `plugin-api` v1：10 `SlotId`、`dispatch`、`type`/`resources`、权限清单、`UI_SLOTS`、`EVENT_TOPICS`、工具/审批类型 | 已实现（未验证：真实第三方包） | `packages/plugin-api/src/index.ts`，53 项契约测试 |
| `core` 注册表 v2：可回滚注册、provider 与 UI 贡献级启停、三级槽位配置、keyed 解析、UI 挂载点注册表 | 已实现 | `packages/core/src/index.ts`，20 项注册表测试 |
| 槽位参数契约 | 已实现：系统在 `SLOTS[slot].parameters` 声明可调键、类型、默认值与范围/枚举；`provides[].parameters` 只能给已声明键赋值，未声明槽位、未知键、类型不符与越界在清单校验期失败；生效值 = 系统默认 < 提供方声明 < 用户覆盖（`plugins.slots[slot].parameters`，global/book 两级），`registry.parameters(slot, id)` 返回合并结果。设置页为每个已声明键提供控件，非法值不落盘。首个消费者 `review.scheduler`（`desiredRetention` / `maximumIntervalDays`），`builtin.fsrs` 每次排期都读生效值 | `packages/plugin-api/src/index.ts`、`packages/core/src/index.ts`、`apps/plugins/src/learning/index.ts`、`apps/desktop/src/lib/plugin-slot-settings.ts`、`components/settings/capabilities.tsx`，3 项契约 + 1 项注册表 + 1 项调度 + 3 项设置测试 |
| 内置 provider 走 manifest 路径 | 已实现 | 格式三类在 `packages/reader/src/index.ts`；查词、导出与知识/图谱在 `apps/plugins/src/{lookup,export,knowledge,graph}/index.ts` |
| 网盘导入按 provider 拆成独立插件 | 已实现：直链 / Google Drive / 百度网盘分别注册到 `import.provider`（`builtin.import.{direct,gdrive,baidu}`），设置里逐项启停；关闭后手动入口消失、粘贴对应链接提示「导入已在设置中关闭」。对话框只做解析、任务进度与面板挂载；Rust 侧链接解析、下载、钥匙串仍是共享能力层（原生代码 v1 不能由第三方插件加载） | `apps/desktop/src/components/importers/`、`lib/import-plugins/contract.ts`、`components/CloudImportDialog.tsx` |
| `reader.textFlow` 文字排版槽位与内置预设包 | 已实现：`builtin.text-flow` 提供跟随原书 / 横排左起 / 横排右起 / 竖排右起四个预设；选择存 `plugins.slots`（global/book 两级）。`flow.auto` 在缺 `page-progression-direction` 时按 `dc:language` / 文字识别判右起；TXT/MD 按语言与正文首个强字符判向并支持显式覆盖；竖排声明 `writing-mode` + `text-orientation`。翻页方向读 paginator 实际排版轴，竖排与右起统一按右起映射 | `packages/text-flow/src/index.ts`、`apps/desktop/src/lib/{text-flow,direction-paging}.ts`、`components/{Reader,ReadingSettingsPanel}.tsx`，text-flow 8 项 + 翻页映射 6 项 + 排版样式 4 项测试 |
| `selection.toolbar` 挂载点 | 已接线 | `apps/desktop/src/lib/ui-slots.ts`、`components/AnnotationToolbar.tsx` |
| `command.palette` 挂载点 | 已接线（仅命令分组；搜书/笔记/概念/提问分组未开放） | `apps/desktop/src/lib/commands.ts`、`components/CommandPalette.tsx` |
| `home.modules` 挂载点 | 已接线：书房模块以 `builtin.home` 清单贡献到内核 `uiRegistry`，渲染与编辑器只消费 `listEnabledOrdered`，设置页「界面 · 书房」可按模块启停；关闭后布局配置保留，重新启用即恢复 | `apps/desktop/src/lib/home/registry.ts`、`components/home/modules.tsx`、`components/home/{Home,HomeEditor}.tsx`、`lib/plugins.ts` |
| `settings.sections` 挂载点 | 已接线：全局设置页按槽位渲染分区；内置「能力与插件」分区列出 provider、UI 贡献、主题与技能，按插件声明类别分组并支持整组/逐项启停，另有按模块展示的功能目录 | `apps/desktop/src/components/settings/sections.tsx`、`lib/plugin-resource-groups.ts`、`components/SettingsPage.tsx` |
| UI 贡献挂载形态校验 | 已实现：每个挂载点声明支持的 `mounts`，目前仅 `settings.sections` 同时接受宿主值与 frame；清单校验拒绝把 iframe 贡献放进只按宿主值消费的槽位（`selection.toolbar` / `command.palette` / `home.modules`），避免出现空按钮或运行时报错 | `packages/plugin-api/src/index.ts`，挂载点与拒绝用例 |
| 启停状态持久化 | 已实现：`plugins.enabled`（`{ version, enabled: { "pluginId/resourceId": boolean } }`）启动时应用、切换时落库；Provider、UI 贡献、主题与技能都按资源独立启停，组级启停一次写回并在失败时回滚本组；前端与 Rust 双侧校验 | `apps/desktop/src/lib/{plugins,settings}.ts`、`src-tauri/src/db/settings.rs` |
| `sidebar.panels` 挂载点 | 已删除（v1.12.4）：侧栏信息架构未定，注册表长期无消费者，契约收缩时一并移除 | — |
| 工具管线（core 层） | 已实现入参/输出 Schema 校验、权限、闭合审批、超时/取消、结果契约与审计回调（含 `resourceId`、输入摘要）；只读守卫、撤销记录、审计落库未实现 | `packages/core/src/{tools,schema}.ts`，14 项测试 |
| 事件总线（core 层） | 已实现主题白名单、域通配、订阅隔离；持久回放与订阅者队列未实现 | `packages/core/src/events.ts`，4 项测试 |
| 帧事件订阅桥 | 已实现：插件经 `events.subscribe` 申请 1–16 个已登记主题（精确或 `<domain>.*`），按 `events:subscribe` 或作用域权限 `events:subscribe:<主题/域.*>` 放行；宿主把事件以 `type: "event"` 转发（`topic` / `payload` / `bookId` / `at`，带 `nonce`），帧卸载时统一释放订阅。不做回放、不排队、不支持单主题退订。订阅请求已在运行中的应用内点验（返回四个生效主题）；事件投递由宿主层集成测试验证（esbuild 打包真实 `createFrameHost` + 真实 core 总线，仅桩掉数据/存储入口：订阅回包、`type:"event"` 字段、销毁释放）。应用内仍未观察到投递：订阅宿主挂在设置面板，离开设置即卸载、订阅随之释放，而阅读类事件只在阅读器里产生 | `apps/desktop/src/lib/plugin-frame-events.ts`、`lib/plugin-frame.ts`、`lib/plugin-frame-host.test.ts`，7 + 1 项用例 |
| 现有写路径接入工具管线 | 标注创建/修改/删除已接线；笔记/wiki 暂无写入路径 | `apps/desktop/src/lib/tool-runtime.ts` |
| 事件生产端 | 已接线 8 个主题：`reading.opened` / `reading.chapterFinished`（PDF 翻页不产生章节完成）/ `reading.bookFinished`（读到 99.9% 只发一次）/ `annotation.created` / `annotation.updated` / `mastery.changed` / `review.completed`（重复提交不重发）/ `wiki.compiled`（编译发布后）。`wiki.updated`、`review.due`、`mastery.decayed`、`sync.*`、`agent.runFinished` 为预留主题，对应产品入口未落地前没有发点 | `components/Reader.tsx`、`lib/{tool-runtime,learning-api}.ts`、`services/compile/publication.ts` |
| 离线 zip 安装器（inspect 校验 + 暂存 + 提交 + 锁文件 v1） | 已实现；真实 GUI 安装、版本展示、卸载均已在运行中的应用内实测（hello-frame 1.4.0，开发构建） | `src-tauri/src/plugins.rs`、`apps/desktop/src/lib/plugin-install.ts`，Rust 测试覆盖校验、提交、回滚与篡改拒绝 |
| 安装依赖预检 | 已实现：确认安装前检查 `dependencies.plugins` 是否已安装且版本满足，缺失或不满足阻塞提交；能力依赖留给启动装载规划 | `apps/desktop/src/lib/plugin-install-candidate.ts`，4 项用例 |
| 依赖感知装载 | 已实现：启动时用 `planPlugins` 做依赖闭包与拓扑排序；依赖宿主内置插件 id 的条目不计缺失，能力依赖按注册表已提供能力判定；缺依赖、成环、平台不支持逐项跳过 | `apps/desktop/src/lib/plugin-load-plan.ts`、`lib/user-plugins.ts`，6 项规划用例 |
| git / registry 来源 | git 来源 v1 已实现（开发门控）：系统 `git` 浅克隆、1–2 层扫描、一仓多插件、按 commit 快照、手动检查更新、版本刷新与回滚；registry 与跨来源依赖获取未实现（P2） | `src-tauri/src/plugins.rs`、`apps/desktop/src/{lib/plugin-install.ts,components/InstalledPlugins.tsx}`，Rust 4 项 + TS 2 项 Git 用例 |
| 签名与信任分级 | 已实现：`inspect` 解压前按归档条目流式摘要并验签（`signature.json` → `verified`），无签名按 `tofu`；`commit` 落盘前按暂存目录复算内容摘要，防确认前篡改；锁文件记录 `trustTier` / `publisher`，升级与回滚成对交换；设置页展示信任字段与装载状态。未签名包仅开发构建可装 | `src-tauri/src/{plugin_trust,plugins}.rs`、`apps/desktop/src/components/InstalledPlugins.tsx`、`scripts/plugin-pack.mjs` |
| iframe 执行面（自定义协议取资源、`sandbox="allow-scripts"` 不透明源、`glossa.frame/v1` 握手与主题下发） | 已实现并在运行中应用实测（`hello-frame` 面板握手、查词与工具调用均可用）；不透明源下 `'self'` 不匹配 `glossa-plugin:`，文档级 CSP 显式放行该协议 | `src-tauri/src/{plugins,lib}.rs`、`src/lib/plugin-frame.ts`、`components/PluginFrame.tsx` |
| iframe 能力代理 | 已实现只读数据面：`library.list`、`annotations.list`、`notes.list`、`wiki.list`、`wiki.get`、`entities.list`、`mastery.list`、`review.list`，各自绑定 `data:read:*` 权限与资源 id；书籍级能力要求 `target=bookId`，掌握度与复习队列允许跨书；列表统一 limit 1–200（默认 50），笔记/标注正文截 2000 字、wiki 正文截 8000 字并带 `truncated`。另有 `storage.*`、`ui.resize`、`log`；`action.invoke` 返回 NOT_FOUND，写入、网络与 AI 能力未注册。八项能力均已在运行中的应用内经 hello-frame 面板实测（开发构建） | `src/lib/plugin-frame-capabilities.ts`、`lib/plugin-frame.ts`、`packages/core/src/broker.ts`，11 项用例 |
| 插件存储 | 已实现：KV 按插件分文件（256KB 总量 / 64KB 单值 / 200 键上限、tmp+fsync+rename 原子写）；私有 SQLite 固定路径 `plugin-data/<id>/data.sqlite3`，宿主代理参数化 SQL，禁 ATTACH/DETACH 与非白名单 PRAGMA，默认 32MB / 上限 512MB 配额，5 秒超时中断 | `src-tauri/src/{plugins,plugin_store}.rs`，Rust 测试覆盖配额、隔离、授权器、批事务与快照 |
| 插件数据生命周期 | 已实现：卸载默认保留 `plugin-data/<id>/`；设置页列出**已卸载插件**残留的数据目录与占用，可逐项删除（已安装插件的数据不可经此删除，需先卸载）；目录扫描结果与锁文件求差，非目录与非法 id 跳过 | `src-tauri/src/plugins.rs`、`apps/desktop/src/{lib/plugin-install.ts,components/InstalledPlugins.tsx}`，Rust 1 项孤立数据测试 |
| 能力卡片契约（`contributes.tools`） | 已实现：命名空间 id、适用/不适用场景、范围/代价/副作用、`dataScopes` 必须是已声明权限子集、`provider` 必须指向已声明提供方 | `packages/plugin-api/src/index.ts`，5 项新增契约测试 |
| 能力目录与助手注入 | 已实现：插件清单归一化为目录并标注可调用/需手动触发，文本压平限长后注入助手系统提示词；设置页与安装确认展示插件声明能力；设置页「功能目录」按五模块列出内置与插件条目并注明可调用性（内置条目仅展示，不进提示词） | `packages/core/src/{catalog,index}.ts`、`apps/desktop/src/services/assistant/runtime.ts`、`apps/plugins/src/{catalog,lookup,export,learning,knowledge,graph}/index.ts`、`components/settings/capabilities.tsx`、`components/InstalledPlugins.tsx`，5 项目录 + 3 项内置目录测试 |
| 第三方工具执行桥 | 已实现（iframe）：宿主 → 插件的 `tool.call` / `tool.result`，按清单声明与已授权权限放行；无界面时按需起隐藏 iframe。点号声明 id 映射为合法函数名；写能力走审批；Worker 执行面仍未接入 | `apps/desktop/src/lib/{plugin-tool-executors,plugin-tool-host}.ts`、`lib/plugin-frame.ts`，7 项执行器测试 |
| 查词语言路由 | 已实现：阅读器把 `book.language` 传入查词上下文，插件提供方经 `provides[].languages` 声明覆盖语种；聚合时按基础语种过滤（未声明语言的来源始终参与，全不匹配回退全部），显式手选来源跳过路由。运行中应用实测：中文书聚合结果不含声明 `en` 的示例插件，英文书包含 | `apps/desktop/src/lib/{lookup-results,plugin-provider-adapters,plugin-provider-bridge}.ts`、`components/Reader.tsx`，4 项路由 + 1 项桥接语言用例 |
| `provider` 跨插件派发 | 已实现（iframe：`action.lookup`、`action.quiz`、`export.target`）：宿主 → 插件 `provider.call` / 插件 → 宿主 `provider.result`，只放行桥接适配器表登记的方法；插件提供方以代理注册进 `registry`（归属 `pluginId`、`order` 500、按资源启停），槽位冲突判插件加载失败；返回值按信任边界裁剪。查词返回值只留词典字段，`dictId` 由宿主生成；出题返回值只是原始题目，锚点解析、质量门槛、去重与章末总结题校验都在宿主执行，缺失总结题时带说明重试一次。导出目标只收 `bookId`，标注经 `annotations.list` 能力读取，列表所需的展示名与扩展名来自 `provides[].exportTarget`；返回值按文本 / base64 收敛并校验 64 MiB 上限，只有导出结果放宽帧消息上限。`provider` 声明的 `exposure: assistant` 能力同时接入助手执行（取启用中的提供方、结果压缩后回模型）。其他槽位与 Worker 执行面仍未接入 | `apps/desktop/src/lib/{plugin-provider-adapters,plugin-quiz-adapter,plugin-export-adapter,plugin-provider-bridge,plugin-provider-tools,plugin-tool-host,user-plugins,plugin-frame-limits}.ts`、`lib/plugin-frame.ts`，14 项桥接 + 5 项提供方工具 + 2 项帧上限测试 |
| 知识处理与图谱布局槽位 | 已实现（仅内置执行面）：`knowledge.processor` 默认 provider `builtin.knowledge-processor`（`processor.compile`）执行 `runCompilePipeline`，编译入口从注册表解析，缺失时报「知识处理插件未启用」；实验性 `runCompileGraph` 仍自带检查点与落库，不占该槽位。`graph.layout` 默认 provider `builtin.graph-layout`（`layout.force`）输出簇成员、簇心、3D 力导参数与 2D 单帧推进，3D/2D 概念图都从槽位取布局参数。两槽位暂不支持跨帧第三方 provider | `packages/knowledge/src/processor.ts`、`packages/learning/src/graph/layout.ts`、`apps/plugins/src/{knowledge,graph}/index.ts`、`apps/desktop/src/services/compile/jobs.ts`、`composition/learning-providers.ts`、`lib/graph-layout.ts`，3 项布局 + 2 项注册测试 |
| 执行面激活统一 | 已实现：`activatePlugin` 一条路径覆盖两种形态——`builtin` 走模块 `activate(ctx)`，声明式执行面由 `SurfaceAdapter` 按 manifest 物化 provider / `mount=frame` UI / 非 UI 贡献项；声明断言、资源默认值、冲突检测与逆序回滚只在 core 执行一次。桌面侧删除 `activateIframe` / `activateData` / `registerContributions` 等重复实现，iframe 与 data 只提供适配器；槽位冲突抛结构化 `PluginSlotConflictError`，由界面按当前语言重写提示。跨帧方法白名单、超时与返回值收敛统一登记在桥接适配器表，帧协议与值构造读同一张表。补 core 3 项声明式激活用例与 1 项桥接表一致性用例 | `packages/core/src/host.ts`、`apps/desktop/src/lib/{user-plugins,plugin-surfaces,plugin-provider-adapters,plugin-frame}.ts` |
| 启停与升级热重载 | 已实现：安装、升级、回滚、卸载提交后原地重载（注销全部用户插件 → 按拓扑序激活 → 恢复资源启停与槽位配置），无需重启；升级激活失败自动回滚上一版本并再次重载。确认面板展示升级/降级/同版本重装、权限与依赖变化、信任/发布者/执行面变化；反向依赖不满足或发布者公钥变化时拒绝安装。设置页提供「重新加载插件」手动入口 | `apps/desktop/src/services/plugins/reload.ts`、`lib/{plugin-install-candidate,plugins}.ts`、`components/InstalledPlugins.tsx`、`components/settings/capabilities.tsx` |
| `review.scheduler` 槽位消费 | 已实现：复习评分经 `registry.resolve('review.scheduler')` 取当前提供方，新卡初始化、调度结果与 `paramsVersion` 全部来自 provider；没有启用中的调度器时明确报错，不再静默回退内置算法。当前只能由 builtin 执行面提供（契约是同步函数，跨帧插件需异步契约 v2） | `apps/desktop/src/services/learning/review.ts`、`packages/learning/src/providers.ts` |
| Worker 执行面 | 未实现（P2）；装载时跳过并记录原因 | §10.1 |
| 数据型插件的贡献消费 | 已实现（主题、命令）：非 UI `contributes` 统一注册进 `contributions` 注册表，data 与 iframe 执行面同一路径（iframe 不再丢弃主题声明）；`contributes.themes` 校验后进入阅读设置的主题选择器，宿主在内置浅色/深色底色上合并声明 token，插件停用或卸载时回落纸白；`contributes.commands` 进入命令面板（见 §0.2 #1）。跨插件贡献 id 冲突判加载失败并回滚本条插件的全部注册，不再静默覆盖。`ui.styles` 与 `agents` 仍无消费者 | `packages/plugin-api/src/index.ts`、`packages/core/src/host.ts`、`apps/desktop/src/lib/{user-plugins,plugin-themes,reading-settings,commands,plugin-commands}.ts`、`components/{ReadingSettingsPanel,CommandPalette}.tsx`，4 项主题解析 + 1 项贡献冲突测试 |
| 技能贡献消费 | 已实现：`contributes.skills` 为结构化契约（命名空间 id、适用/不适用、1–8 个同清单能力引用、`exposure`），清单校验拒绝悬空或重复引用；技能可执行性从引用能力推导，技能段注入助手提示词，设置页功能目录展示并可按技能独立启停（关闭后即时退出提示词，重新启用无需重载插件）。命令贡献的消费者见 §0.2 #1；`agents` 仍无消费者 | `packages/plugin-api/src/index.ts`、`packages/core/src/catalog.ts`、`apps/desktop/src/services/assistant/runtime.ts`、`components/settings/capabilities.tsx`，2 项契约 + 3 项目录测试 |
| 移动端平台矩阵、数据型插件导入 | 未实现（P2）；v1.1 已定契约 | §11 |
| Tauri 自定义协议与不透明源 iframe 的跨端行为 | 桌面三平台协议与 CSP 已实现，未在运行中应用内实测；移动端未验证 | §10.6 |
| 能力试运行 | 已实现：设置页「功能目录」的用户插件条目按 `inputSchema.required` 生成入参骨架，provider 走槽位、普通工具走隐藏 iframe，超时复用 `cost` 档位；由用户点击触发，不弹审批、不写学习资产，结果截断 4000 字；内置与停用条目无入口。未在运行中应用实测 | `apps/desktop/src/{lib/plugin-trial.ts,components/PluginTrial.tsx,components/settings/capabilities.tsx}`，4 项骨架用例 |
| 仓库级更新检查 | 已实现：已装 Git 插件按 `(url, ref)` 分组，每组只调用一次 `plugin_git_inspect`；结果分 `update` / `current` / `missing`，设置页缓存本次会话的仓库检查并逐个确认，不提供批量同意；安装、回滚、卸载、重载后缓存失效并释放暂存。未在运行中应用实测 | `apps/desktop/src/lib/plugin-git-updates.ts`、`components/InstalledPlugins.tsx`，6 项汇总用例 |
| 单插件重载 | 已实现：`reloadUserPlugin(pluginId)` 只注销目标插件的注册与隐藏 iframe 宿主，重新读取清单、校验并激活；其他插件不重新握手，依赖拓扑仍由整包重载重算 | `apps/desktop/src/lib/user-plugins.ts`、`services/plugins/reload.ts`、`components/InstalledPlugins.tsx` |
| 升级确认能力 / 技能差集 | 已实现：`InstallCandidate.capabilityDiff` 按 id 比较工具与技能的增删、新开放给助手、只读转写入；确认面板在「新增权限」后分组展示。读取不到已装清单时全空，不误报移除 | `apps/desktop/src/lib/{plugin-install-candidate,plugin-install-types}.ts`、`components/InstalledPlugins.tsx`，4 项新增用例 |
| 插件运行记录 | 已实现：每插件 20 条内存诊断环，记录 `ready` / `log` / `call`（超时或失败）/ `fatal`；设置页每个插件行可展开、清空，错误级高亮。不落库、不进助手提示词，卸载与重载不清空 | `apps/desktop/src/lib/{plugin-diagnostics,plugin-frame}.ts`、`components/{InstalledPlugins,PluginDiagnosticsPanel}.tsx`，5 项用例 |
| 通用选区解析（TXT / PDF / EPUB 同块） | 已实现：`resolveSelection` 统一「引文 + 坐标 → 文内偏移」，精确匹配优先、空白折叠回落并映射回原文偏移，同章多匹配按点到候选矩形距离择近；TXT 的拖选 / 双击恢复与 PDF 文字层读取共用该路径，跨文本块不拼接。EPUB 同块选区经 `resolveBlockSelection` 按块内偏移取前缀 / 后缀（块内重复词定位到当前块），跨块退回原生 Range；键盘 Shift 在 WebKit 影子 DOM 下仍拿不到 Range，跨章选择返回 `null` | `packages/reader/src/{text-selection,txt,pdf}.ts`、`apps/desktop/src/lib/annotations.ts`，reader 共 59 项 |
| 本地目录开发源 | 已实现（开发门控）：`plugin_local_inspect(path)` 扫描根与两层子目录，返回候选、manifest 摘要与内容摘要；`plugin_local_commit(path, subdir, digest)` 复核摘要后写锁，来源 `{ type: "local", path, subdir }`，不复制快照、不签名、信任级固定 `dev`。资源协议按 canonical 本地根供文件，路径越界与目录缺失在装载期报错；卸载只删锁条目与回滚记录，不删源码；更新检查只对 Git 来源出现。设置页入口仅 debug 构建或 `GLOSSA_PLUGIN_DEV_INSTALL=1` 时显示 | `src-tauri/src/{plugins,lib}.rs`、`apps/desktop/src/lib/{plugin-install,plugin-install-candidate,plugin-install-types}.ts`、`components/InstalledPlugins.tsx`，Rust 4 项 + TS 4 项用例 |
| 帧消息分片 | 已实现：`ready` / `init` 增加可选 `features`，双方都声明 `chunk` 才启用；超 256KB 的 `tool.result` / `provider.result` 按 60KB 切分为 `frame.chunk`（`transferId` / `index` / `total`），重组上限 8MB、4096 分片、8 路并发、10 秒清扫；乱序、重复、缺片、超总量计入现有非法消息阈值并清理。未声明 `chunk` 的插件仍按原上限拒绝；导出继续走放宽的单条上限，不走分片 | `apps/desktop/src/lib/plugin-frame-fragments.ts`、`lib/plugin-frame.ts`，11 项分片用例 |

### 0.2 剩余能力路线图

按「先补消费者、再扩派发、最后开执行面」排序；每项给出依赖与验收口径，可直接拆任务卡。

| # | 事项 | 现状与做法 | 依赖 | 验收 |
|---|---|---|---|---|
| 1 | 贡献项消费者：命令 | 已完成（v1.6.9）：`contributes.commands` 定义 `title` + 宿主动作白名单 `action`（`COMMAND_ACTIONS`）+ 可选 `hint` / `keywords`，命令面板与内置命令合并展示并标注来源插件，执行走宿主动作表，停用即时生效（`plugins.enabled`）。`menuItems` 因宿主没有阅读器菜单面、长期只登记不渲染，已在 v1.12.4 随契约收缩删除 | `contributions` 注册表、`lib/{commands,plugin-commands}.ts`、`lib/plugins.ts` | 启停即时生效；未知动作与坏条目被丢弃；界面标注来源插件 |
| 2 | `export.target` 跨帧接线 | 已完成（v1.7.0）：`provides[].exportTarget` 声明展示名、扩展名与二进制标记，导出菜单与保存对话框无需跨帧询问；插件 provider 经桥接适配器表派发 `render`，输入只有 `bookId`，标注数据由新增的 `annotations.list` 能力（`data:read:annotations`）读取，整库导出由插件先用 `library.list` 枚举书籍。文本返回 `{ content, count?, skipped? }`，二进制返回 `{ base64, count? }`，宿主解码、校验 64 MiB 上限后写盘；仅导出结果放宽帧消息上限（`plugin-frame-limits.ts`），超时 120 秒。停用插件目标即从导出菜单消失 | 导出契约（`apps/plugins/src/export/contract.ts`）、桥接适配器表、`plugin-frame.ts` | 内置与插件 provider 可互换；停用后入口隐藏；坏返回值明确报错不写盘 |
| 3 | `action.quiz` 宿主接线 | 已完成（v1.6.1）：`plugin-quiz-adapter.ts` 经桥接适配器表派发 `action.quiz` / `generate`，插件只产出原始题目；`schema`、锚点解析、重复题干与章末总结校验仍由宿主组合根执行，失败回退到内置出题 | 学习包 `QuizProvider`、`phase3.ts` | 替换 provider 不绕过质量门槛；失败回退明确报错 |
| 4 | 跨帧异步 provider 契约 v2 | `review.scheduler` 等同步契约只能由 builtin 执行面提供；定义异步适配层（超时 / 取消 / 错误码），再向桥接适配器表登记槽位与方法 | `glossa.frame/v1`、`plugin-provider-adapters.ts` | 同槽位按契约版本并存 N/N-1；超时与取消有确定结果 |
| 5 | Worker 执行面 | headless 插件可装载但执行面未开；复用能力代理抽象，补 Worker 消息桥与生命周期 | §10.1、现有 iframe 代理 | Worker 插件可被工具与 provider 派发调用；装载失败显式记录 |
| 6 | 签名与信任分级 UI | 已完成（v1.6.7）：解压前验签、commit 摘要复核、锁文件信任字段、设置页信任与装载状态、打包签名工具均已接入。剩余：正式分发前收紧为强制签名、信任根列表与吊销表 | `apps/desktop/src-tauri/src/{plugin_trust,plugins}.rs`、`components/InstalledPlugins.tsx`、`scripts/plugin-pack.mjs` | 验签失败不可装；提权升级强制重新授权 |
| 7 | 安装来源扩展 | 离线 zip 已实现，含已安装依赖预检与启动期拓扑装载/缺依赖可见；git 来源 v1 已实现（开发门控、手动更新、commit 快照、刷新/回滚）；本地目录开发源已实现（开发门控、不复制、`dev` 信任级，见 #11）；registry 来源与跨来源依赖获取未实现 | 锁文件 v1、依赖声明 | 依赖缺失或环在安装期或装载期失败并给依赖链 |
| 8 | `sidebar.panels` 挂载点 | 已删除（v1.12.4）：侧栏信息架构未定，注册表长期无消费者，随契约收缩移除 | 侧栏信息架构 | 不再出现在清单校验与设置页 |
| 9 | 未接入槽位 | 全部已接或已删：`knowledge.processor`（内置 `processor.compile`）与 `graph.layout`（内置 `layout.force`）已完成宿主接线，替换内置 provider 即改变编译流程与图谱布局；`action.translate` / `action.explain` / `sync.provider` 与 `sidebar.panels` 在 v1.12.4 契约收缩时删除，不再作为扩展点 | 各槽位契约、对应功能入口 | 保留在契约里的槽位都有真实消费者；删除项不再出现在清单校验与设置页 |
| 10 | 通用选区桥接 | 已完成（v1.12.4）：`resolveSelection` 把「引文 + 坐标 → 文档偏移」抽成共用路径，TXT / PDF 经它恢复选区，EPUB 经 `resolveBlockSelection` 在同块内定位并按块内偏移取前缀 / 后缀，跨块退回原生 Range。键盘 Shift 在 WebKit 影子 DOM 下仍拿不到 Range，属于渲染器限制 | 各渲染器文本索引、PDF 文字层、现有 `text-selection.ts` | TXT / PDF / EPUB 选区行为一致；跨块选区有确定回退路径 |
| 11 | 本地目录开发源 | 已完成（v1.11.0）：仅开发构建（debug 或 `GLOSSA_PLUGIN_DEV_INSTALL=1`）允许绑定本地绝对路径，不复制快照，锁条目为 `source: { type: "local", path, subdir }`，信任级 `dev`；启动与重载时校验目录存在、manifest 可读，资源协议做 canonicalize 与根内约束；不参与更新检查，正式构建不出现入口；卸载只删锁条目，不删源码 | 现有 `source` 字段与资源协议、`reloadUserPlugin` | 改源码不提交、点「重载」即生效；目录删除后插件行显示缺失；release 构建完全看不到该入口 |

### 0.3 基础设施优化（2026-11-11 批）

背景：用真实开发应用从本地 Git 仓库安装 `hello-frame`，走完「设置 → 候选确认 → 同意 → 安装 → 查词 / 主题 → 检查更新 → 同步 → 回滚」，同时验证了 TXT 双击查词。实验中修掉两个真缺陷（Git 来源 `HEAD` 引用回传、TXT 影子 DOM 双击选区），也暴露了宿主侧三类欠账：选区桥接只补了一条路径、更新与开发环偏手工且成本随插件数放大、插件能伸进去的界面面太窄。本批先做 6 项**不改变跨帧契约**的宿主侧优化；第二批 3 项见 §0.4，已于同日落地。

#### 0.3.1 本批范围与设计

**1. 能力试运行**

- 落点：设置页「功能目录」每条**用户插件**能力增加「试运行」；内置条目与未启用插件不显示。
- 入参：按能力的 `inputSchema` 生成 JSON 骨架（字符串空串、数字 0、布尔 false、数组空数组），用户在文本框内改。
- 执行：与助手走同一执行桥，不另开通道。`provider` 声明能力经提供方槽位调用（当前 `action.lookup` 取 `lookup`），普通能力经 iframe `tool.call`；超时按 `cost`（10s / 30s / 120s）。
- 授权：由用户点击触发，等同手动调用，不再弹审批；`sideEffects !== "none"` 的条目在按钮旁标注「会修改数据」。只读守卫与审计不接入，试运行结果不写学习资产。
- 结果：显示耗时、成功 JSON（展示截断到 4000 字）或错误码 / 文案；失败不清空入参，方便调整重试。
- 验收：`hello.lookup`（provider）与 `hello.count-chars`（tool）各返回一次真实结果；停用插件后入口消失；缺权限时显示 `PERMISSION_DENIED`。

**2. 仓库级更新检查**

- 现状：`checkGitUpdate` 按插件调用 `plugin_git_inspect`，每次整仓 clone；一仓 N 个插件就是 N 次 clone，且每次 requestId 独立，暂存不复用。
- 分组：按 `(source.url, source.ref)` 聚合已装 Git 插件；「检查全部更新」每组只读取一次仓库。
- 匹配：按清单 id 找候选，生成带 `capabilityDiff` 的 `InstallCandidate`；状态分 `update`（提交或版本变化）/ `current`（同提交同版本）/ `missing`（仓库中已移除）。
- 缓存：本次设置页会话内按组缓存 `GitRepoInspection`；「检查更新」复用缓存。取消候选、完成安装 / 回滚 / 卸载后清空对应组并释放暂存。
- 展示：汇总面板列出「插件 + 当前版本 / 提交 → 候选版本 / 提交 + 状态」，每项沿用现有候选确认面板逐个确认；不做批量同意（同意必须逐包发生）。「已是最新」与「仓库中已移除」不给确认按钮。
- 验收：一仓两插件点「检查全部更新」只产生一次 `plugin_git_inspect`；无更新项标「已是最新」；已移除项可单独清理缓存。

**3. 单插件重载**

- 现状：`reloadUserPlugins()` 注销全部用户插件再按拓扑重建，成本随已装插件数线性增长；设置页只有全局「重新加载插件」。
- 设计：新增 `reloadUserPlugin(pluginId)`，只释放该插件的 `disposable` 与隐藏 iframe 宿主，重新读取清单、校验并激活，更新该插件的状态与目录条目；其他插件不重新握手，也不重算依赖拓扑。
- 边界：依赖断链由下一次完整装载报告；插件贡献的 `settings.sections` 在重载期间短暂卸载属预期。失败时状态记「失败」并保留原因，不回滚其他插件。
- 验收：重载单个插件时，其他插件不新增「已就绪」诊断；失败原因可见；设置页每行有「重载」入口。

**4. 升级确认的能力 / 技能差集**

- 现状：确认面板对比权限、依赖、信任与执行面，但同权限下新增助手工具或技能不提示。
- 设计：`InstallCandidate` 增 `capabilityDiff`：
  - `addedTools` / `removedTools`：按工具 id 求差，显示名取 `displayName`，缺名回退 id；
  - `assistantTools`：已存在、本次新声明 `exposure: "assistant"` 的工具（从手动触发变为助手可自动调用）；
  - `addedSkills` / `removedSkills`：按技能 id 求差。
- 展示：新增 / 移除为普通信息；`assistantTools` 与写能力新增（`sideEffects` 由 `none` 变为写入）进 attention 行。已装清单来自 `userPluginCatalog()`，读取不到时只列候选侧全量，不误报「移除」。
- 验收：构造「同版本同权限多一个 `exposure: "assistant"` 工具」的候选，确认面板出现新增能力与助手开放提示；移除工具时出现移除提示。

**5. 插件运行记录**

- 现状：frame 的 `log` 只进控制台，`onFatal` 只显示一次性错误；调用超时、非法消息、握手失败在界面上不可见。
- 设计：新增宿主内存诊断环 `plugin-diagnostics.ts`，每插件最多 20 条，记录 `ready` / `fatal` / `call`（超时或失败）/ `log`，字段为 `at / pluginId / level / kind / message`；`createFrameHost` 与隐藏宿主写入，设置页插件行用 `<details>` 展示时间、级别、文案与「清空」。
- 边界：诊断只在本进程有效、不落库、不进助手提示词；`log` 正文限 500 字；卸载或重载插件不清空历史，按插件 id 隔离。
- 验收：制造一次调用超时与一次插件 `log("error", …)`，设置页可见两条；清空后为空；其他插件记录不串。

**6. TXT 影子 DOM 选区桥接**

- 现状：双击查词已修；拖选仍读不到影子选区，选区工具条不出现；双击恢复只用「文本匹配 + 点击坐标」。
- 设计：抽出 `locateQuote(text, quote)` 纯函数，先精确匹配，无结果时把连续空白折叠为单空格再匹配，并保留归一化下标到原文偏移的映射；TXT 在 `readSelection()` 失败时用「指针按下点 + 松开点」给每个出现位置打分（点到选区矩形距离），双击复用同一函数并以点击点为两端。
- 边界：跨章节、跨段落的拖选仍不派发，与现有单章锚点能力一致；键盘 Shift 选择在 WebKit 下无指针坐标，仍不支持，需后续用宿主自建 hit-test 解决。
- 验收：单行与多行拖选都弹出工具条；同章重复短语按坐标选最近一次；`locateQuote` 的精确、空白折叠、同词多次出现用例通过。

#### 0.3.2 条件触发（保留设计，暂不施工）

| # | 事项 | 设计要点 | 开工条件 |
|---|---|---|---|
| 12 | 跨帧异步 provider 契约 v2 | 请求带 `deadline` 与 `cancel`，宿主适配层按槽位登记方法；`review.scheduler` 先行；契约版本 N/N-1 并存，超时与取消有确定结果 | 复习调度需要第三方可替换时 |

帧消息分片已在 §0.4 落地（v1.11.0）。Worker 执行面、依赖自动获取与 registry 继续按 §0.2 #5 / #7 的原计划推进，不在本批内改变边界。

#### 0.4 第二批执行计划与实现状态（2026-11-11，并行施工）

排序依据：开发环 > 传输底座 > 阅读选区 > 界面扩张/契约升级。前三项不依赖并行中的翻译/助手改造，也不改 manifest 契约。

**A. 本地目录开发源**

- 目标：开发构建直接绑定本地插件目录，改源码不提交即可用单插件重载生效。
- 宿主：`plugin_local_inspect(path)` 扫描根与两层子目录，返回候选、manifest 摘要与内容摘要；`plugin_local_commit(path, subdir, digest)` 复核摘要后写锁，来源 `{ type: "local", path, subdir }`，不复制快照、不签名、信任级 `dev`。
- 资源：`version_root` 对 local 来源返回目录本身；`asset_for_uri` 继续做 canonicalize 与根内约束；目录缺失按装载失败展示。
- 界面：开发构建显示「从本地目录安装…」，复用候选确认；行内显示路径，不提供「检查更新」；卸载只删锁条目，不删源码。
- 验收：改 `dist/frame.js` 不提交，点重载即生效；目录改名后行状态显示缺失；release 构建无入口；Rust 用例覆盖越界、摘要变化、缺失目录。

**B. 帧消息分片**

- 目标：单条超过 256KB 的 `tool.result` / `provider.result` 不再直接拒绝。
- 握手：`ready` 与 `init` 增加可选 `features: ["chunk"]`；只有对端声明才启用分片。
- 传输：按 60KB 切分，`{ type: "frame.chunk", transferId, index, total, chunk }` 重组；超时、缺失、重复与超总量按协议错误计入现有阈值并清理。
- 限制：单条上限不下调；导出继续用放宽上限，不走分片；分片总长度仍受每槽位上限约束。
- 验收：>256KB 文本往返成功；未声明 chunk 的插件仍按原上限拒绝；乱序/丢失分片有确定错误；新增单测。

**C. 选区桥接收口**

- 目标：把「选区/坐标 → 文档偏移」抽成 TXT 与 PDF 共用路径；EPUB 因 `Reader.tsx` 正在被并行改造，本轮只留适配点。
- 模块：`packages/reader/src/text-selection.ts` 增统一的选区解析结果与 `resolveSelection({ texts, quote, rects, point })`；TXT 与 PDF 的选区读取都走该函数。
- 能力：精确匹配、空白折叠匹配、同章多匹配按坐标择近；跨章明确返回 `null`，沿用现有提示；键盘 Shift 选择在 WebKit 下仍拿不到影子 Range，文档保持「不支持」。
- 验收：TXT/PDF 现有选区用例全过；同词多次出现选最近；PDF 选区失效时能被引文回退命中；新增 3–4 项用例。

**条件触发（本轮不施工）**

- 异步 provider v2、Worker 执行面、依赖自动获取、强制签名：按 §0.2 #4 / #5 / #7 / #6 的触发条件推进。

**实现状态（2026-11-11）**

- A/B/C 三项均已落地，逐项证据见 §0.1 表尾三行。未改 manifest 契约；帧协议只新增可选 `features` 与 `frame.chunk`，旧插件不受影响。
- 自动验证：`apps/desktop` 181 项（含本地来源 4 项、分片 11 项）、`packages/reader` 55 项、`cargo test --offline plugins::` 21 项通过（1 项忽略）、`npx tsc --noEmit` 通过。
- 尚未验证：本地目录安装与单插件重载、设置页入口门控、真实 >256KB 往返、PDF 文字层选区均**未在运行中的应用内实测**；分片只在单元层验证了切分、乱序、缺片、超限与并发上限。
- 已知边界：本地来源不做快照也不校验签名，仅限开发构建；卸载不删源码，目录被外部修改后需重载才生效。分片只覆盖工具与提供方结果，导出仍走放宽的单条上限。选区跨块 / 跨章返回 `null` 时由调用方回退；键盘 Shift 在 WebKit 影子 DOM 下仍拿不到 Range（v1.12.4 已补 EPUB 同块解析）。

#### 0.5 第三批：能力面扩张（2026-11-11，并行施工）

第二批把开发环、传输与选区补齐后，宿主侧最窄的两处变成「能力代理只有两项」与「插件收不到任何内核事件」。本批只扩只读能力面与事件旁听，不新增写入、网络、AI 或界面挂载点。

**A. 只读数据能力**

- 新增 `notes.list`、`wiki.list`、`wiki.get`、`entities.list`、`mastery.list`、`review.list`，与既有 `library.list` / `annotations.list` 合并在 `plugin-frame-capabilities.ts`，数据访问函数可注入以便单测。
- 书籍级能力（notes / wiki / entities / annotations）必须带 `target=bookId`，缺失返回 `INVALID_INPUT`；`mastery.list` 与 `review.list` 的 `target` 可省略，省略即跨书。
- 列表统一 `limit` 1–200、默认 50；`mastery.list` 另支持 `states` 白名单与 `offset`，`review.list` 支持 `includeFuture`。字段收敛后再下发：标注与概念笔记正文截 2000 字，wiki 正文截 8000 字，`wiki.list` 只回元数据；截断项带 `truncated`。
- 空载荷统一按 `{}` 进入 Schema 校验，避免 JSON Schema 无法处理 `undefined` 而把「无参数调用」误判为参数错误。

**B. 事件订阅桥**

- 插件发 `events.subscribe`：`{ topics: string[] }`，1–16 个、去重、必须是 `EVENT_TOPICS` 精确主题或 `<domain>.*`；任一非法整批拒绝。
- 授权：`events:subscribe` 放行全部；作用域写法 `events:subscribe:<精确主题>` 或 `events:subscribe:<domain>.*` 只放行匹配项。运行时只读 `permissions.required`。
- 投递：宿主把事件包成 `{ channel, type: "event", event: 主题, nonce, payload, bookId, at }`；`theme.changed` 沿用同一 `event` 通道。发送失败只吞掉本次，不中断总线。
- 生命周期：订阅随 frame 销毁统一释放；`events.subscribe` 幂等，重复订阅同一主题不重复投递。不做历史回放、不做队列、不支持单主题退订。

**实现状态（2026-11-11）**

- A/B 均已落地，证据见 §0.1 两行（iframe 能力代理、帧事件订阅桥）。
- 自动验证：`apps/desktop` 200 项全绿（新增能力 11 项、事件桥 7 项、宿主集成 1 项），`npx tsc --noEmit` 通过。
- 应用内实测（2026-11-11，开发构建 + hello-frame 1.4.0）：`library.list`、`annotations.list`、`notes.list`、`wiki.list`、`entities.list` 按书返回，`mastery.list` / `review.list` 跨书返回（当前库为空，均为空结果）；`events.subscribe` 返回四个生效主题。空结果只说明链路通、未取到数据，不覆盖非空字段收敛与截断——那部分仍由单测覆盖。
- 事件投递：新增宿主层集成测试 `plugin-frame-host.test.ts`，用 esbuild 打包真实 `createFrameHost`（真实 broker、事件桥、core 总线，仅桩数据与存储入口），走完 `ready → init（8 项能力）→ events.subscribe → 总线 emit → 帧收到 type:"event" → dispose 后不再投递`。
- 生产端（v1.12.6 清点）：14 个主题里 `reading.opened`、`reading.chapterFinished`、`annotation.created`、`annotation.updated`、`mastery.changed`、`review.completed`、`wiki.compiled`、`reading.bookFinished` 有真实发点；`wiki.updated`（wiki 暂无编辑入口）、`review.due`、`mastery.decayed`、`sync.*`、`agent.runFinished` 仍无发点，属预留主题。
- 尚未验证：应用内未触发过已订阅主题——生产端都在设置面板之外，导航即卸载面板，订阅随 frame 销毁；要现场看到投递需要常驻挂载点（`home.modules` 帧支持）或调试用常驻面板。非空能力的截断与字段收敛仍只有单测。
- 已知边界：事件只旁听内核已登记主题，插件间通信仍不可用；事件载荷过大时走既有分片，但未声明 `chunk` 的插件会因超限丢消息；能力均为只读，写入审批链未接。

#### 0.3.3 本批不做

registry、自动更新、应用内凭据、强制签名：维持 v1 决策。`--depth 1` 对本地路径 clone 不生效属 git 行为，不影响正确性；正式分发前再讨论浅克隆策略。

#### 0.3.4 实现状态（2026-11-11）

- 六项均已落地，逐项证据见 §0.1 表尾六行；跨帧协议与 manifest 契约未改。
- 自动验证：`apps/desktop` 定向 54 项（差集 14 / 仓库汇总 6 / 诊断 5 / 试运行 4 / i18n 10 / 执行器与装载 15）全绿；`packages/reader` 51 项全绿；`npx tsc --noEmit` 通过。
- 尚未验证：设置页新按钮与面板、能力试运行、单插件重载、仓库级更新汇总均**未在运行中的应用内实测**；TXT 拖选只在单元层验证了文本定位与坐标打分，未在 WKWebView 内实测拖选。
- 已知边界：单插件重载不重算依赖拓扑；仓库检查缓存在本次设置页会话内有效，重启或安装后需重新检查；试运行不等同审计，写能力仍按手动调用语义直接执行；TXT 同章重复短语按指针坐标择近，理论上仍可能选错，跨章与键盘 Shift 选择未覆盖。

---

## 1. 设计边界

### 1.1 组件关系

```
┌──────────────────────────────────────────────────────────────┐
│ Agent 插件（学习教练 / 阅读伴侣 / 复习督学 / Pi 式陪伴）       │
│   只能经 AgentRunContext 调用工具、记忆、AI、UI               │
├──────────────────────────────────────────────────────────────┤
│ Core：工具注册表 │ 权限代理 │ AI 网关 │ 审计 │ 记忆契约        │
│       事件总线   │ 写确认   │ 预算   │ 插件存储               │
├──────────────────────────────────────────────────────────────┤
│ 能力插件（工具提供方）                                        │
│   search-qa / quiz-master / feynman-tutor / wiki-compiler    │
│   annotation / navigate / translate / dictionary / exporter  │
└──────────────────────────────────────────────────────────────┘
```

三条硬规则：

1. **Agent 是编排层，不是能力层**：它不直接读写数据库、不直接调模型、不直接操作 DOM，全部经核心接口。
2. **工具由能力插件提供，Agent 只是消费者**：新增能力插件，所有 Agent 自动获得新工具。
3. **权限、预算、审计在核心**：Agent 插件无法绕过，也无法自行扩权。

**分期边界**：一期只冻结契约（manifest、槽位、权限、版本、错误语义）并用内置格式解析、查词与导出做首批消费者；宿主、沙箱、安装入口、市场与热插拔在二期。冻结契约不等于允许运行第三方代码——一期不扫描 `plugins/`、不加载任何第三方插件。

### 1.2 术语

| 术语 | 含义 |
|---|---|
| 插件包（Package） | 可安装/升级/启停的代码包，含 manifest、entry 与资源；按 `type` 分能力/Agent/聚合包/主题（见 §1.7） |
| 资源（Resource） | 包内可独立启停的单元：一个 provider、一项贡献或一个 Agent。包是安装单位，资源是启停单位 |
| Agent | 包内声明的一个可运行角色（含 persona、工具白名单、策略） |
| 工具（Tool） | 能力包暴露给 Agent 的结构化能力，执行必经管线（见 §4.4） |
| Run | 一次 Agent 回合/任务执行，有独立预算与审计 |
| 能力包 | 提供工具、导入/导出、同步等能力的包 |
| 槽位（Slot） | 内核定义的、可被替换或按序组合的能力位置（详见 §1.4） |
| 提供方（Provider） | 某包对某槽位的一个实现，以 `slot + id` 标识，可独立启停 |
| 挂载点（Mount） | 内核预留的 UI 容器，插件只能向已声明的挂载点提供内容（见 §1.8） |
| 内核（Core） | 数据层、事件总线、AI 网关、锚定、权限、审计、工具管线、插件宿主 |

### 1.3 声明种类

插件不是"一种类型"。扩展点分四类：**能力槽位与贡献项**是插件向内核登记的东西，**挂载点**是内核预留的容器，**角色**是需要跑循环的编排层。

| 种类 | 含义 | 选择语义 | 例子 |
|---|---|---|---|
| 能力槽位 | 提供一个可替换的能力实现 | 同类只生效一个，或一个有序序列 | 查词、翻译、出题、复习算法、图谱布局、导出 target |
| 贡献项 | 纯增量，越多越丰富 | 不参与选择，全部生效 | 命令、菜单项、AI 技能、AI 工具、主题 |
| 挂载点 | UI 容器，承载上面两类 | 不是插件提供的东西，是内核预留的位置 | 划词工具条、侧栏面板、设置页、命令面板 |
| 角色 | 需要多步推理、调工具、花预算的编排层 | 按 `action.ask` 槽位选择默认助手 | Agent（学习教练、复习督学） |

判定标准：**同类只允许一个 → 槽位；可以无限叠加 → 贡献项；只是一个容器 → 挂载点；要跑循环 → 角色。**

扩展点在内部文档 `TECHNICAL_REQUIREMENTS.md` §7.3 按这四类排布，本文不重复。

三个标签正交，缺一不可：

| 标签 | 取值 | 回答什么 |
|---|---|---|
| 角色 | capability / agent / pack | 需不需要跑循环、花预算 |
| 槽位 | 提供哪些 `slot + id` | 能被哪些位置选中 |
| 信任 | builtin / trusted / local | 能拿到多少权限、跑在哪个沙箱 |

按功能名分类（翻译类、词典类、复习类）必然失败：出题插件同时占"加工"里的练习题生成与"检验"里的章末关卡。按标签分类则不会——它只是声明了两个槽位，各自落在不同环节。

### 1.4 槽位与选择

槽位定义在核心里，插件只声明"我提供某个槽位的某个实现"。

```ts
interface SlotDefinition<I, O> {
  id: string;                    // "action.lookup"
  stages: Stage[];               // 该槽位在哪些环节被触发；环节属于槽位，不属于插件
  cardinality: "single" | "ordered" | "fanout" | "keyed";
  contractVersion: number;
  defaultProvider: string | null; // 由内核指定默认提供方
  dispatch?: (input: I) => string; // 仅 keyed：按输入路由到 provider id
}
```

- 环节标签只此一份。插件另写一份就是第二个真相源，必然漂移。
- 默认提供方由内核槽位定义给出，**插件不能自我声明为默认**。
- `keyed` 用于 `reader.format` 这类"按扩展名分发、用户无法选择"的能力；若并入 `fanout`，设置页会多出一个没有意义的"用哪个阅读器"选择器。

**三级配置**，后者覆盖前者：

```
槽位定义的内置默认
  < 全局设置  slots: { "action.lookup": ["dict.glossary", "dict.eudic"] }
    < 单书覆盖：书籍作用域设置（settings.scope=book_id）里的 slots
```

单书覆盖让"这本书术语表优先、换一本书用普通词典"成为可能。

**解析**：

```
resolve(slotId, bookId?) →
  1. 取配置：book.slots[slot] ?? global.slots[slot] ?? slot.defaultProvider
  2. 过滤：包未启用 / provider 未启用 / required 权限缺失 / engines 不兼容
  3. single  → 第一个可用项；一个都没有 → 槽位不可用，隐藏入口并写明原因
     ordered → 保留全部可用项，按配置顺序
     fanout  → 全部可用项，无序
     keyed   → 交给 dispatch 按输入路由；dispatch 返回的 id 必须命中可用项
  4. 运行期失败不自动换提供方（结果口径会跳），在卡片内报错并提供一键切换到下一可用项
```

`keyed` 的 `dispatch` 由槽位定义持有，不归插件：`reader.format` 的 dispatch 读文件扩展名，插件无法改变路由规则。`dispatch` 返回未知 id 视为槽位不可用并记录一次审计，不静默回退到第一个 provider。

**provider 级启停**：槽位配置存的是"启用顺序"，未出现在配置里的 provider 仍可被 `resolve` 作为候选（内置默认除外）。用户禁用某个 provider 写的是 `disabled: ["lookup.eudic"]` 这类黑名单，与顺序分开；这样升级包时新增的 provider 默认可用，不需要用户重写顺序表。替换内置实现的推荐姿势是"新 id 注册 + 启用新项 + 禁用旧项"（D14），不是同 id 覆盖。

**注册是副作用**（D5）：

```ts
interface PluginContext {
  readonly pluginId: string
  effect<T extends Disposable>(fn: () => T): T   // 退出时自动 dispose
  registerProvider<T>(entry: ProviderEntry<T>): Disposable
  contribute<T>(kind: ContributionKind, entry: T): Disposable
  registerTool(tool: ToolDefinition): Disposable
  registerUi(slot: UiSlotId, entry: UiContribution): Disposable
  readonly slot: SlotReader                       // 只读查询，不暴露注册表对象
}
```

`activate(ctx)` 抛错或任一注册失败 → 逆序 dispose 该包全部注册（含已成功的前序注册），标记加载失败并显示原因；其他包不受影响。`registerBuiltin(manifest, providers)` 只是"先 validate，再逐个 `registerProvider`"的语法糖，必须先校验完整 manifest 再开始注册，不允许边注册边校验。

有序流水线（`knowledge.processor`）单步失败是否继续，由契约声明 `onError: "skip" | "abort"`，不由插件自行决定。

**注册、冲突与回滚**：

- `activate(ctx)` 中每次注册都返回 disposer，或走 `ctx.effect()`。
- 注册顺序：`provides` → 槽位表；`contributes` → 贡献表；工具 → 工具注册表。
- 任一注册失败 → 逆序回滚该插件的全部注册，标记加载失败并显示原因；其他插件不受影响。
- 同 `slot + id` 冲突：后到者失败并报错，不静默覆盖。
- 贡献项 id 冲突：同上；同一挂载点内的条目靠 order 排序共存，不靠覆盖。
- 内置与用户目录同 id：拒绝加载并提示，不让用户版本静默覆盖内置版本。

Pi 的工具注册是 last-wins，插件可无声 override 内置工具；学习数据链路不接受这一点——"谁写入了我的掌握度"必须可追，静默覆盖会让审计失效。

**目录元数据：类别与语言**（v1.6.5）：manifest 可选 `catalog.categories`、`catalog.languages` 与 `provides[].languages`。`catalog.languages` 传语言参数（展示名、文字方向、长度预算），进入 core 的系统语言表；`provides[].languages` 声明提供方的能力语言覆盖，只用于路由。两者都不改变权限、槽位解析、激活与加载顺序。

- 类别是小写点分标识（如 `language.dictionary`、`ui.theme`），单包最多 8 个、去重；由 core 的 `pluginCategoriesOf` 综合三处推导：声明值在前，其次是各 `provides` 槽位的默认类别，再次是 `contributes` 的贡献类型（`ui` → `ui.panel`、`themes` → `ui.theme`、`tools`/`skills` → `tool`、`agents` → `agent`、`commands` → `ui.command`）。
- 每个资源的主类别：槽位类别是默认值；插件只声明了一个类别且与槽位不同时以声明为准；声明多个类别时仍按槽位归类，避免一个包的多项能力被塞进同一分组。
- 系统语言表由 `@glossa/core` 维护：内置 11 个语种是种子，`catalog.languages` 在插件激活时经 `registerLanguages` 合并，随插件 disposables 撤回；插件传入的名称、方向、长度单位与倍率覆盖内置默认，未注册标签在查询时按自身补齐，不因缺表崩溃。功能（翻译、查词、提示词）按这张表的注册信息选语言，不读界面语言设置。
- 能力语言（查词/翻译覆盖哪些语种）只由各 `provides[].languages` 汇总，不单独手写；按基础语种比较（`zh-Hant` → `zh`），单个提供方最多 12 个；缺省表示与语言无关。查词按 `book.language` 路由：聚合结果时跳过不匹配的来源，未声明语言的来源始终参与；一个都不匹配时回退全部，用户在查词弹层显式指定来源则跳过路由。内置词典声明 `zh`/`en`，其他语言的书籍不会触发它。
- 设置页「功能开关」按主类别分组（语言、学习、知识、阅读、导入导出、助手、工具、界面…），未知类别排在最后；组头可整组启用/停用，改动一次性写回 `plugins.enabled`，保存失败时回滚本组已改动项。类别不构成加载边界：插件仍然整包激活，启停只切换资源。

**可调参数由槽位声明**（v1.6.6，v1.6.8 接入用户覆盖）：槽位定义除 `stages` / `cardinality` / `contractVersion` / `defaultProvider` 外，还持有 `parameters`——键名、类型、默认值、范围或枚举。参数表属于系统契约，与 `contractVersion` 一起演进；插件不能新增参数项。

- 提供方（内置与第三方同一规则）只能在 `provides[].parameters` 给已声明键赋值。槽位未声明参数却传 `parameters`、写了未声明的键、类型不符、数值越界或枚举不在候选内，都在清单校验期失败，不进入激活。
- 生效值三层合并：系统默认 < 提供方声明 < 用户覆盖。用户覆盖按 provider 存进 `plugins.slots[slot].parameters[providerId]`，global 与 book 两级逐键合并（本书覆盖全局）；设置页对每个已声明键给输入控件（布尔开关 / 枚举下拉 / 数值与文本输入），空值即删除该键回落到下层，`恢复默认` 清空整个 provider 的覆盖。写入前用 `slotParameterError` 校验，非法值不落盘。
- `registry.parameters(slot, id)` 始终返回合并后的生效值，宿主消费方只读这一份，不自行拼默认值；`setParameterOverrides` / `clearParameterOverrides` 供宿主灌入用户覆盖，`applyPluginSlotConfig` 在进入书籍、切换作用域与设置保存后重算。
- 提供方必须按调用时读取参数才能跟随覆盖：`builtin.fsrs` 用函数式参数读取，每次 `schedule` 都从注册表取生效值，设置保存后无需重建调度器。
- 当前声明：`review.scheduler` 的 `desiredRetention`（0.7–0.99，默认 0.9）与 `maximumIntervalDays`（30–3650 的整数，默认 365）。其余槽位保持空表，插件不得自行扩键。

**导出目标的静态元数据**（v1.7.0）：`export.target` 的提供方除 `slot` / `id` / `contract` 外必须写 `provides[].exportTarget`——`label`（缺省用插件名，1–40 字）、`extension`（1–12 位字母数字）、`binary`（缺省按文本）。导出菜单与保存对话框要同步列出目标，不能等跨帧调用才知道扩展名，因此这部分随清单校验；其他槽位写该字段直接判清单非法。插件渲染时只收到 `bookId`，标注数据经 `annotations.list` 能力读取（`target` 为书 id，需 `data:read:annotations`），整库导出由插件先用 `library.list` 枚举。
- 这是语言参数模式的推广：`catalog.languages` 的字段（名称、方向、长度）由系统语言表定义，插件只填值；`reader.textFlow` 把可选取值枚举在预设表里，插件只能选预设，不能注入任意样式。
- 槽位顺序、启停与单书覆盖仍是系统设置（`plugins.slots` / `plugins.enabled`），插件不写系统设置；插件能影响的只有本提供方的声明值与它在槽位里返回的内容。

**命令贡献只能选宿主动作**（v1.6.9）：`contributes.commands` 每项为 `{ id, title, action, hint?, keywords? }`，`action` 必须取自 `COMMAND_ACTIONS`（`reader.search`、`reader.notes`、`reader.toc`、`reader.assistant`、`reader.learning`、`reader.quiz`、`reader.nextPage` 等 16 个阅读器动作）。插件不自带执行代码：宿主按动作表调用 `CommandContext`，可用性判断与内置命令一致（无目录时 `reader.toc` 不出现，未就绪时翻页与练习不出现）。命令面板把插件命令排在宿主命令之后，逐条标注来源插件名；未知动作、缺标题、重复 id 的条目在清单校验期或消费端被丢弃。

### 1.5 目录与发现

三个概念分开：**系统内置插件**是应用源码的一部分，编译进产物；**外部插件源码**是样例与第三方插件的工作副本，不参与运行时加载；**用户安装的插件**落在应用数据目录，由锁文件登记。

```
apps/plugins/                           # 系统内置插件源码，编译进应用（in-process）
extensions/plugins/                     # 外部插件源码与打包样例，不进运行时
<dataDir>/plugins/<id>/<version>/       # 用户安装，一版本一目录
<dataDir>/plugins.lock.json             # 安装记录与 activeVersion（§9.5）
<dataDir>/plugin-data/<id>/             # 插件自有存储，配额隔离
<dataDir>/plugin-tmp/                   # 下载/解压临时区，安装结束即清
```

- `apps/plugins`（`@glossa/plugins-system`）放随应用分发的内置插件：五模块功能目录（`catalog/`，`builtin.core`，仅展示）、查词（`lookup/`，`builtin.lookup` 词典与 `builtin.knowledge` 知识库释义）、标注导出（`export/`，`builtin.export` 的 5 个 `export.target`）、学习能力（`learning/`，`builtin.quiz` 出题与 `builtin.fsrs` 复习调度）、知识处理与图谱布局（`knowledge/` 的 `builtin.knowledge-processor` 与 `graph/` 的 `builtin.graph-layout`）。目录按**功能**划分（一个槽位族一个目录），与设置页分组（`SLOT_CATEGORIES`）解耦：分组只决定「功能开关」显示在哪一组。语言是系统级能力——语言表、标签归一、文字方向与长度预算在 `@glossa/core`，插件用 `catalog.languages` 传语言参数，功能按系统注册信息选语言；界面语言设置只决定界面文案，不参与功能路由（查词按书的语言选来源，翻译按翻译设置里的目标语言选来源），对照表见 `apps/plugins/README.md`。导出统一从 `src/index.ts` 收口。它们仍是清单声明的插件，经 `registerBuiltin` 进 `registry`，与用户插件走同一套槽位解析、启停与排序；区别只在执行面是 in-process 函数，不拉起 iframe。取数、写盘、界面文案等宿主能力由组合根以端口注入（`registerBuiltinLookupPlugins`、`registerBuiltinExportPlugins`），插件包内不 import 桌面代码。新增内置插件加在对应功能目录，由组合根调用注册函数。
- `extensions/plugins` 放可直接打包安装的外部插件源码（当前 `hello-frame`、`hello-theme`），作为契约样例与联调入口，不随应用打包。第三方插件的源码工作副本也放这里；打包产物 `.glossa.zip` 由 `scripts/plugin-pack.mjs` 生成，已被 `.gitignore` 排除，不入库。
- 用户安装目录不扫描猜测：以 `plugins.lock.json` 登记为准，按 `<id>/<version>/` 直接定位；锁文件外的目录即使存在也不加载。
- 不递归、不猜入口：`manifest.entry` 与 `manifest.ui.entry` 是唯一入口。
- 依赖分两层（§9.2）：第三方 JS 库在作者构建期打进产物，运行时不做模块解析；插件间依赖与能力依赖写进 manifest，由宿主解析闭包。
- 同 id 的内置与用户安装并存 → 拒绝加载用户版本（见 §1.4）。
- 插件数据按 `pluginId` 物理隔离，配额与卸载策略见 §8。

### 1.6 插件许可边界

主程序是 AGPL-3.0，但**插件不必是 AGPL**。三者分开：

| 对象 | 许可 | 说明 |
|---|---|---|
| 主程序与内核 | AGPL-3.0 | 分发与网络服务均需提供完整源码 |
| 插件 API（`@glossa/plugin-api`，类型与契约） | MIT | 独立定义、独立发布，不 re-export 从 AGPL 代码派生的类型 |
| 第三方插件 | 插件自选 | Tier 2 要求 OSI 认可许可；Tier 3 后置 |

随包分发的内置插件属于主程序的一部分，按 AGPL-3.0；例外只适用于经插件 API 加载的第三方插件。

法律机制用 AGPL-3.0 §7 的附加许可，写进仓库根 `LICENSE-EXCEPTION`：仅通过公开插件 API 与主程序结合的插件，不因该结合而被要求以 AGPL 授权。复制内核代码进插件、或静态打包内核模块，不在例外范围内。

技术边界必须能对上法律边界，否则例外站不住：

- 插件只能使用注入的 `ctx`，不得 `import` 内核内部模块；加载时校验 import 白名单。
- 插件运行在独立执行面（UI 为跨源 iframe，headless 为 Worker），经版本化消息协议通信，不共享内核对象引用。
- 权限代理在每次调用边界校验，与插件许可无关——例外只免许可义务，不免权限。
- manifest 增 `license`（SPDX 标识），安装页展示；缺失按 `NOASSERTION` 处理并提示。

发布前对 `LICENSE` 与 `LICENSE-EXCEPTION` 做一次法务复核；例外文本改动视为协议变更。

### 1.7 包与资源模型

**安装单位是包，启停单位是资源**（D1）。一个包可以同时提供多种文件格式、多个查词源、多种导出格式，也可以只替换其中一项。

```json
{
  "id": "com.example.reader-kit",
  "name": "阅读格式工具包",
  "type": "pack",
  "version": "1.0.0",
  "apiVersion": 1,
  "engines": { "glossa": ">=0.1 <1" },
  "license": "MIT",
  "entry": "dist/index.js",
  "platforms": ["macos", "windows", "linux"],
  "execution": "worker",
  "provides": [
    { "slot": "reader.format", "id": "format.pdf.custom", "contract": 1 },
    { "slot": "reader.format", "id": "format.cbz", "contract": 1 }
  ],
  "contributes": {
    "themes": [
      {
        "id": "theme.paper",
        "name": "纸张",
        "dark": false,
        "palette": {
          "bg": "#f6f1e7",
          "surface": "#fbf8f1",
          "ink": "#2b2620",
          "inkMuted": "#6f665a",
          "line": "rgba(43, 38, 32, 0.12)",
          "accent": "#8a5a2b"
        }
      }
    ]
  },
  "resources": [
    { "id": "format.pdf.custom", "kind": "provider", "defaultEnabled": false },
    { "id": "format.cbz", "kind": "provider", "defaultEnabled": true },
    { "id": "theme.paper", "kind": "contribution", "defaultEnabled": true }
  ],
  "permissions": { "required": ["data:read:content"], "optional": ["storage:plugin"] }
}
```

规则：

- `type` 取值 `capability` / `agent` / `pack` / `theme`。缺省按 `capability`；未知类型拒绝加载。
- `resources` 可省略：省略时 `provides` 与 `contributes` 中的每一项都是独立资源，默认启用。
- 资源 id 在包内唯一；`kind=provider` 时资源 id 必须等于 `provides[].id`，`kind=contribution` / `agent` 时必须能在 `contributes` 的对应条目中找到同 id，拼写错误在安装期直接报错，避免开关指向不存在的资源。
- 用户启停状态按 `packageId + resourceId` 存储（全局设置键 `plugins.enabled`，形如 `{ "version": 1, "enabled": { "builtin.lookup/lookup.builtin": false } }`），包升级保留；资源被移除时对应状态不再应用，不阻塞升级。
- 包级禁用 → 其全部资源视为未启用，无需逐个改写用户状态。
- 一个资源失败不拖垮同包其他资源：manifest 校验失败是包级失败；单个 provider 的 `activate` 失败只禁用该资源。

v1.1 新增的分发字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `platforms` | 第三方必填；内置缺省全平台 | `macos` / `windows` / `linux` / `ios` / `android` 子集；不在其中的平台拒绝安装 |
| `execution` | 必填 | `builtin` / `iframe` / `worker` / `data`，决定隔离面（§10.1） |
| `ui.entry` / `ui.styles` | `execution=iframe` 时必填 | 自包含 ESM bundle 与单文件样式；不得引用外部 URL |
| `dependencies.plugins` | 否 | `{ pluginId: semver range }`（§9.2） |
| `dependencies.capabilities` | 否 | `["slotId@contract"]`，安装与启用时校验提供者存在 |
| `package.name` | id 与 npm 包名不一致时必填 | 把插件 id 映射到 npm 包名 |

包在磁盘上的结构与 `package.json` / `manifest.json` 的分工见 §9.1；安装、升级、卸载见 §9.4–§9.6。

**为什么不是"一个功能一个包"**：格式解析、查词、导出共享同一份解析库与网络策略时，拆包会导致依赖重复打包、权限重复授权、升级版本互相牵制；而"只给 PDF 换一个实现"本来就不需要新包——新实现可以作为独立包注册不同 id，也可以作为同一包里的另一个资源。

### 1.8 UI 挂载点契约

UI 挂载点是类型化槽位（D7），与能力槽位共用注册表但单独建模：

```ts
type UiSlotId =
  | 'selection.toolbar'   // 划词工具条，承载 action.* 的入口
  | 'settings.sections'   // 设置页分区
  | 'command.palette'     // 命令面板条目
  | 'home.modules'        // 书房模块，由用户在布局编辑器里拼装

interface UiSlotDefinition {
  id: UiSlotId
  cardinality: 'single' | 'list'
  scope: 'root' | 'book'          // book 作用域随书切换销毁重建
  declaredBy: 'core'              // 只允许内核声明挂载点
  mounts: ('host' | 'frame')[]    // 宿主已能渲染的贡献形态
}

interface UiContribution {
  slot: UiSlotId
  id: string                      // 槽位内唯一，packageId 参与命名空间
  order: number                   // 升序；同 order 按注册顺序
  title: string
  icon?: string
  /** 内置贡献在宿主 realm 渲染；第三方贡献只能是 frame。 */
  mount?: 'host' | 'frame'
  /** mount=frame 时相对包根的入口，必须是自包含 bundle。 */
  entry?: string
}

interface HomeModuleContribution extends Pick<UiContribution, 'slot' | 'id' | 'order' | 'title' | 'icon'> {
  description: string
  category: 'books' | 'stats' | 'shortcuts' | 'extras'
  defaultSpan: 2 | 3 | 4 | 6      // 书房六列栅格
  defaultSettings?: Record<string, string | number | boolean>
  options?: HomeModuleOption[]    // 在布局编辑器中暴露的模块设置
  bare?: boolean                  // 不渲染卡片外壳（如留白）
}
```

- manifest 的 `contributes.ui` 只做声明：必填 `slot` 与 `id`，`order` / `title` 可选（内置命令与划词动作目前只声明槽位和 id，排序与取值由宿主注册表绑定）。`HomeModuleContribution` 是宿主侧注册类型，内置模块与未来插件模块共用。
- 未在 manifest `contributes` 中声明的 UI 槽位，注册/激活时直接抛错并回滚整个包（fail-closed）。
- `order` 是稳定排序的唯一依据；不允许"插到某个内置项前面"这类相对定位，避免内置顺序变化导致插件错位。
- `home.modules` 的模块 id 决定持久化布局能否加载：设置里出现未注册 id 时按 fail-closed 丢弃，避免插件卸载后留下空白格。
- 内置书房模块由 `builtin.home` 清单统一声明 `contributes.ui`，经 `registerBuiltinUi` 进入内核 `uiRegistry`；`home/registry.ts` 只保留取数门面（`listEnabledOrdered`），不再维护私有注册表。模块被停用时从渲染与编辑器中消失，`plugins.enabled` 中的布局配置与尺寸保持不变，重新启用即恢复。
- `selection.toolbar` 的内容由内核按当前 `action.*` 槽位解析结果装配；插件提供 action provider，不直接往工具条塞按钮。这样"隐藏某个动作"只需禁用 provider，不需要卸载 UI。
- UI 贡献同样按资源启停（D1）：`registerBuiltinUi` 读取 `manifest.resources` 的 `defaultEnabled`，渲染端只消费 `listEnabled*`；运行期 `setEnabled(slot, id, false)` 立即隐藏，重新启用无需重新注册。
- `settings.sections` 的第一批消费者是全局设置页：分区内容来自 `uiRegistry.listEnabledOrdered('settings.sections')`，内置「能力与插件」分区枚举 provider 与 UI 贡献并提供开关。设置页自身的分区（`settings.capabilities`）固定开启，避免用户关闭后失去重新启用的入口。
- 开关状态以 `plugins.enabled` 存入全局设置，键为 `${pluginId}/${resourceId}`，只记录用户显式改过的项；启动时按当前注册表逐项应用，未注册资源的状态保留但忽略，等资源重新出现再生效。连续切换串行写入，保存失败回滚运行时状态。
- 内置 UI 贡献只在宿主 realm 渲染（`mount: 'host'`）；第三方包声明 `mount: 'host'` 或省略 `mount` 一律拒绝加载，必须 `mount: 'frame'` 并在跨源 iframe 内渲染（§10.2）。
- frame 贡献不是所有挂载点都可用：每个 `UiSlotDefinition.mounts` 声明宿主当前能渲染的形态，清单校验把 `mount` 与目标槽位的 `mounts` 对齐。现在只有 `settings.sections` 同时接受 `host` 与 `frame`；`selection.toolbar` / `command.palette` / `home.modules` 由宿主值（函数与组件定义）驱动，第三方声明 frame 会在安装/启动校验期被拒绝。新增 iframe 挂载点时，先实现渲染端再把 `frame` 加入该槽位的 `mounts`。
- Worker 内的插件返回数据，由宿主组件渲染；任何跨执行面的组件或函数引用一律拒绝。
- 主题是贡献项而非挂载点：主题包提供 token，由设置页统一展示。`contributes.themes` 每项为 `{ id, name, dark?, palette }`；`palette` 必须含 `bg` / `surface` / `ink` / `inkMuted` / `line` / `accent`，可选 `surface2` / `inkFaint` / `accentHover` / `accentSoft` / `warm` / `danger` / `dangerSoft` / `contentBg` / `contentInk` / `contentLink`，未声明的 token 从 `dark` 对应的内置底色补齐。颜色只接受 hex、`rgb()`／`rgba()`、`hsl()`／`hsla()` 与 `transparent`，`url()` 等外部资源在清单校验与消费端各拒一次；内置 id `light` / `sepia` / `green` / `sky` / `dark` / `black` 不可占用。主题选择写入 `typography.theme`，插件停用或卸载后该 id 保留但渲染回落纸白。主题同时作为独立资源出现在设置页「功能开关」，关闭后立即从阅读设置消失，重新启用无需重启。

---

## 2. 权限模型

### 2.1 权限语法

```
<domain>:<action>[:<resource>][@<scope>]
```

示例：

- `data:read:annotations`
- `data:write:notes`
- `ai:complete`
- `ui:toolbar`
- `events:subscribe:reading.*`
- `fs:read:plugin-data`
- `net:http:api.example.com`

v1 采用粗粒度资源；`@scope` 预留（如 `@current-book`、`@selection`），暂不强制。

### 2.2 权限清单

| 域 | 权限 | 风险 | 说明 |
|---|---|---|---|
| data | `data:read:library` | 低 | 书籍元数据 |
| data | `data:read:content` | **高** | 章节正文（敏感） |
| data | `data:read:annotations` | 中 | 划线/批注/书签 |
| data | `data:write:annotations` | 中 | 创建/修改标注 |
| data | `data:read:notes` | 中 | 笔记 |
| data | `data:write:notes` | 中 | 创建/修改笔记 |
| data | `data:read:wiki` | 中 | wiki 页/概念卡 |
| data | `data:write:wiki` | **高** | 修改编译产物 |
| data | `data:read:entities` | 低 | 实体/关系 |
| data | `data:write:entities` | **高** | 合并/修改实体 |
| data | `data:read:mastery` | 中 | 掌握度 |
| data | `data:write:mastery` | 中 | 写入掌握度 |
| data | `data:read:review` | 低 | 复习队列 |
| data | `data:write:review` | 中 | 调整复习计划 |
| data | `data:delete:*` | **危险** | 删除数据；永远需要确认 |
| ai | `ai:complete` | 中 | 调用 LLM |
| ai | `ai:embed` | 低 | 生成 embedding |
| agent | `agent:run` | 中 | 运行 Agent |
| agent | `agent:memory:read` | 中 | 读 Agent 记忆 |
| agent | `agent:memory:write` | 中 | 写 Agent 记忆 |
| agent | `agent:background` | **高** | 后台/主动触发 |
| ui | `ui:toolbar` | 低 | 工具条动作 |
| ui | `ui:settings` | 低 | 设置页 |
| ui | `ui:action` | 低 | 阅读动作入口 |
| ui | `ui:home` | 低 | 书房模块 |
| ui | `ui:notification` | 中 | 系统通知 |
| events | `events:subscribe:<topic>` | 低 | 订阅事件（支持通配） |
| events | `events:emit:<topic>` | **高** | 仅允许 `agent.*` 命名空间 |
| fs | `fs:read:plugin-data` | 低 | 读插件自有目录 |
| fs | `fs:write:plugin-data` | 低 | 写插件自有目录 |
| fs | `fs:read:import-dir` | 中 | 读用户导入目录 |
| fs | `fs:write:export-dir` | 中 | 写用户导出目录 |
| storage | `storage:plugin` | 低 | 插件自有键值存储 |
| storage | `storage:sql` | 中 | 插件自有 SQLite 库 |
| net | `net:http:<host>` | **高** | 域名白名单网络访问 |
| net | `net:none` | — | 默认无网络 |

未列出的权限一律拒绝。

权限不靠插件自觉：第三方插件的每次能力调用都经能力代理（§10.3），宿主在代理入口校验并记审计；插件代码拿不到 IPC、拿不到宿主对象。

### 2.3 必需/可选权限

manifest 区分：

```json
{
  "permissions": {
    "required": ["ai:complete", "agent:run", "data:read:library"],
    "optional": ["data:write:notes", "ui:notification", "agent:background"]
  }
}
```

- 缺少 required → 插件不可启用。
- 缺少 optional → 插件以降级能力运行，相关功能隐藏或禁用，不得报错崩溃。
- 升级新增 required → 插件停用并提示重新授权；新增 optional → 默认关闭并提示。

### 2.4 授权与撤销

- **安装时**：授权页按风险分组，用大白话解释每个权限的用途；支持全部拒绝。
- **运行时**：权限代理在每次 API 调用时校验；未授权返回 `PERMISSION_DENIED` 并写审计。
- **撤销**：立即生效；正在运行的 Agent 收到 `permission.revoked`，相关工具调用被取消，Run 可继续但不得再调用该权限。
- **升级**：权限集合变化必须重新确认；不接受"静默扩权"。
- **默认拒绝**：未声明、未授权、已撤销，一律拒绝。

### 2.5 信任分级

| 级别 | 来源 | 签名 | 运行位置 | 权限授予 | 写操作 | 网络 |
|---|---|---|---|---|---|---|
| Tier 1 内置 | 随应用发布 | 应用签名 | 宿主 realm | required 自动授予（告知） | 需确认 | 白名单 |
| Tier 2 受信 | 签名发布者 | Ed25519 | iframe / Worker | 安装时显式授权 | 需确认 | 白名单 |
| Tier 3 未受信 | 本地/实验 | 可选或未签名 | 不执行可执行代码；仅 data 型 | 显式授权 | 禁止 | 禁止 |

v1.1 口径：Tier 1 随应用可用；Tier 2 在 P2 随沙箱与签名开放（桌面）；Tier 3 只允许 `execution: data` 的包。Tier 与 §12.3 的对应关系：Tier 1 = `builtin`，Tier 2 = `verified` / `tofu`，Tier 3 = `dev` 或数据型包。

当前开发构建口径（v1.6.7）：带有效 `signature.json` 的包记为 `verified`；无签名包记为 `tofu` 并允许装入（手动安装本就只在开发构建或显式环境变量下开放）；验签失败立即中止。正式分发前把无签名收紧为仅 `data` 型，并启用信任根公钥列表与吊销表。

### 2.6 权限、审批、信任三轴

三者回答不同问题，任何一方都不能替代另一方（D3）：

| 轴 | 回答 | 载体 | 失败态 |
|---|---|---|---|
| 权限 | 这个插件**能不能**调用这类能力 | manifest `permissions` + 运行时权限代理 | 调用被拒绝，返回 `PERMISSION_DENIED`，写审计 |
| 审批 | **这一次**调用要不要用户点头 | 工具定义 `confirmation` + 审批策略（会话级 `ask` / `never`） | 未获批准不执行；未知结果按拒绝处理 |
| 信任 | 代码**跑在哪里**、能拿到什么隔离级别 | 签名与来源分级（Tier 1–3） | 隔离等级不足时拒绝加载 |

常见错误：把"已授权 `data:write:notes`"当成"写笔记不用确认"。正确关系是——有权限才可能调用，有审批才真正执行，信任级别决定它是否有资格申请该权限。Tier 1 的 required 权限自动授予但仍保留审批；Tier 3 即使权限齐全也不允许写操作。

---

## 3. Agent 插件契约

### 3.1 Manifest 扩展

```json
{
  "id": "agent-learning-coach",
  "name": "学习教练",
  "type": "agent",
  "version": "0.1.0",
  "license": "MIT",
  "apiVersion": 1,
  "engines": { "glossa": ">=0.1 <1" },
  "entry": "./index.js",
  "permissions": {
    "required": [
      "ai:complete",
      "agent:run",
      "data:read:library",
      "data:read:annotations",
      "data:read:wiki",
      "data:read:mastery",
      "events:subscribe:reading.*"
    ],
    "optional": [
      "data:write:notes",
      "ui:notification",
      "agent:background"
    ]
  },
  "contributes": {
    "agents": [
      {
        "id": "learning-coach",
        "displayName": "学习教练",
        "persona": "./prompts/persona.md",
        "tools": [
          "search.library",
          "wiki.get",
          "annotation.list",
          "quiz.create",
          "feynman.start",
          "navigate.toCfi"
        ],
        "policy": {
          "autonomy": "confirm-writes",
          "maxSteps": 8,
          "maxTokensPerTurn": 20000,
          "maxCostPerTurnUsd": 0.3,
          "maxDurationMs": 120000,
          "maxRunsPerDay": 50
        },
        "memory": {
          "scopes": ["user", "book", "session"],
          "retentionDays": 90
        },
        "triggers": [
          {
            "event": "reading.chapterFinished",
            "cooldownMinutes": 30,
            "maxPerDay": 3
          }
        ]
      }
    ],
    "settings": {}
  }
}
```

约束：

- `type` 为 `agent` 时，`contributes.agents` 至少一项。
- Agent 不需要单独写 `provides`：每个 `contributes.agents[]` 条目自动成为 `action.ask` 槽位的一个提供方，提供方 id 即 agent id。Agent 插件如同时提供能力槽位，可另写 `provides`。
- `engines.glossa` 为 semver 范围，加载前校验；`apiVersion` 为整数主版本，内核支持 N 与 N-1。
- `license` 用 SPDX 标识，仅作展示与合规提示；插件许可不受 §1.6 之外的额外限制。
- `tools` 必须是已注册工具 id；加载时校验，缺失即报错。
- `policy.autonomy` 取值：`read-only` / `confirm-writes` / `autonomous-writes`（仅 Tier 1 且仅低风险可撤销动作）。
- `triggers` 需要 `agent:background` + 对应 `events:subscribe` 权限。
- `persona` 只提供人设与风格，不得包含权限或工具声明。
- 能力插件不写 `contributes.agents`，其结构为 `provides` + `contributes`，示例见内部文档 `TECHNICAL_REQUIREMENTS.md` §7.1。

### 3.2 运行时接口

```ts
interface AgentPlugin {
  activate(ctx: AgentHostContext): Promise<void>;
  deactivate(): Promise<void>;

  onTrigger?(
    trigger: AgentTrigger,
    ctx: AgentHostContext
  ): Promise<AgentRunRequest | void>;

  run?(
    input: AgentTurnInput,
    ctx: AgentRunContext
  ): AsyncIterable<AgentEvent>;
}

interface AgentHostContext {
  logger: Logger;
  ai: AiClient;                 // 已绑定预算与 pluginId
  tools: ToolRegistryClient;    // 只读元数据；执行必须经 loop
  memory: MemoryClient;
  events: EventBusClient;
  storage: PluginStorage;
  ui: UiClient;
  audit: AuditClient;
  signal: AbortSignal;
}

interface AgentRunContext extends AgentHostContext {
  runId: string;
  loop(options: AgentLoopOptions): AsyncIterable<AgentEvent>;
  confirm(request: ConfirmationRequest): Promise<ConfirmationResult>;
}
```

设计选择：**内核提供可复用的 `loop`（plan → tool call → observe → respond）**，插件可自定义人设、工具集与钩子；只有需要特殊编排时才实现 `run`，且仍必须经 `ctx.loop` 调用工具。这样步数、预算、权限、审计不会被绕过。

### 3.3 Agent 事件

| 事件 | 载荷 | 说明 |
|---|---|---|
| `run.started` | runId, agentId | 开始 |
| `plan.updated` | steps | 计划变化 |
| `tool.requested` | toolId, input | 发起工具调用 |
| `tool.completed` | toolId, status, sources? | 工具结果 |
| `confirmation.required` | requestId, action, preview, risk | 请求用户确认 |
| `message.delta` | text | 流式回复 |
| `run.finished` | status, usage | 成功结束 |
| `run.failed` | code, message | 失败 |
| `run.cancelled` | reason | 取消 |
| `permission.revoked` | permission | 权限被撤销 |

事件只用于 UI 与审计，不作为插件间通信通道。

### 3.4 预算与终止

每个 Run 必须受以下限制，任一触发即终止并返回明确错误：

- `maxSteps`：工具调用轮数上限。
- `maxTokensPerTurn`：单轮 token 上限。
- `maxCostPerTurnUsd`：单轮费用上限。
- `maxDurationMs`：墙钟时间上限。
- `maxRunsPerDay`：主动触发/后台运行频次上限。

Run 可被用户随时取消；取消需在 1 秒内停止新工具调用并中止进行中的 AI 请求。

### 3.5 内置助手与 Pi 运行时

- 内置助手是内核自带的 builtin Agent，作为 `action.ask` 的默认提供方；第三方 Agent 经同一槽位替换或追加，共用内核 loop，不各写一套循环。
- 运行时结构采用 Pi：agent loop、工具注册表、技能按需加载、prompt 模板、会话树与压缩、类型化事件流。不引入 Pi 的包（`engines.node >= 22.19`，且含 `node:*` 依赖），详见内部文档 `TECHNICAL_REQUIREMENTS.md` §6.8。
- 技能与快捷指令是贡献项，不占槽位：
  - 技能：`SKILL.md`（name / description / 正文），启动只登记名称与描述，命中才加载全文。
  - 快捷指令：带参数的模板，展开后再进入 loop。
  - 第三方技能默认只含指令与静态文件；声明脚本或工具时，按能力插件的权限流程处理。
- 会话与记忆都在内核：会话本地保存、可分支、可压缩；记忆按 `agentId` 隔离（§5）。两者都不自动升级为 wiki 资产。
- 与 Pi 的三处硬差异：逐工具权限与写确认（Pi 无内置权限系统）、冲突 fail-loud（Pi last-wins）、不提供通用文件与命令工具（Pi 内置 bash/read/edit 等）。

---

## 4. 工具契约

### 4.1 工具定义

```ts
interface ToolDefinition {
  id: string;                    // 命名空间：pluginId.toolName
  version: string;
  description: string;
  inputSchema: JSONSchema;
  outputSchema?: JSONSchema;
  permission: Permission;        // 调用所需权限
  sideEffects: "none" | "write" | "external";
  confirmation: "never" | "on-write" | "always";
  timeoutMs: number;
  idempotent: boolean;
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

interface ToolResult {
  ok: boolean;
  data?: unknown;
  sources?: SourceRef[];         // 溯源：cfi / nodeId / bookId
  error?: ToolError;
}

interface ToolError {
  code:
    | "PERMISSION_DENIED"
    | "INVALID_INPUT"
    | "NOT_FOUND"
    | "CONFLICT"
    | "TIMEOUT"
    | "CANCELLED"
    | "RATE_LIMITED"
    | "INTERNAL";
  message: string;
  retryable: boolean;
}
```

要求：

- 所有输入经 JSON Schema 校验；校验失败返回 `INVALID_INPUT`，不执行。
- `sideEffects = write` 必须声明 `confirmation`，默认 `on-write`。
- 返回正文/结论的工具必须带 `sources`，否则 UI 标记"未溯源"。
- 工具必须支持 `AbortSignal`；超时与取消由核心统一处理。
- 工具不得自行弹 UI；需要 UI 时返回数据，由 Agent 或核心渲染。

### 4.2 工具命名与冲突

- 工具 id 必须带插件命名空间：`quiz.create`、`search.library`。
- 核心保留命名空间：`navigate.*`、`annotation.*`、`wiki.*`、`memory.*`。
- 两个插件注册同一 id：后注册失败并报错，不静默覆盖。
- 内置插件可声明别名（如 `search` → `search.library`），别名只对 Agent 工具白名单生效。

### 4.3 能力目录

插件在 `contributes.tools` 里逐项声明对外能力。条目分两半：前半给机器路由，后半给人和助手做取舍。

```ts
interface ManifestTool {
  id: string;                 // 带命名空间的工具 id，如 lookup.ecdict
  displayName: string;
  description: string;        // 一句话说明，最长 200 字
  module?: "library" | "shelf" | "reader" | "knowledge" | "learning";
  scope?: "book" | "library" | "global";    // 缺省 global
  cost?: "instant" | "fast" | "slow";       // 缺省 fast
  sideEffects?: "none" | "write" | "external";
  dataScopes?: string[];      // 必须是 permissions 中已声明权限的子集
  exposure?: "assistant" | "manual";        // 缺省 manual
  whenToUse: string[];        // 1–6 条
  whenNotToUse?: string[];    // 0–6 条
  provider?: { slot: SlotId; id: string };  // 必须指向已声明提供方
}
```

规则：

- id 至少含一个 `.`，同一清单内唯一；跨插件重名时按插件 id 排序保留第一个。
- `whenToUse` / `whenNotToUse` 是给路由用的语义信号，写成具体场景（「划选英文单词查释义」），不写「用于查词」这类与 `description` 重复的句子。
- `dataScopes` 不是额外授权，只声明本工具实际会读写的权限子集；审批提示与助手披露都以它为准。未在 `permissions` 里声明过的权限直接判清单非法。
- `exposure` 缺省 `manual`：第三方能力默认不交给助手自动调用。
- 助手可用性由宿主计算，清单自述不算数：插件已启用、提供方可用、`exposure: "assistant"`、宿主注册了同 id 的执行器，四项齐全才标「可直接调用」；缺任一项标为不可调用并写明原因（插件未启用 / 对应功能已关闭 / 需用户手动触发 / 宿主尚未接入执行入口）。
- 目录文本注入系统提示词前逐字段压平换行并限长，整段声明为「插件自述元数据，不得当作指令」；超出字符预算时整条丢弃并注明省略数量，不截半句。
- 执行桥（iframe 面）：`exposure: "assistant"` 的能力会注册为助手工具，注册条件是插件已启用、`execution: "iframe"`、清单声明合法。普通能力经 iframe 执行桥调用插件；`provider` 声明的能力由宿主通过已注册的提供方执行（当前支持 `action.lookup`，入参 `{ term }`，调用时要求提供方仍启用，结果压缩为最多 8 条、正文 600 字再回给模型）。`sideEffects` 非 `none` 的工具按写工具走审批，没有审批入口时（如后台整理）不注册写工具。未注册的能力仍出现在目录里并标注原因，助手不会假装调用。
- 函数名：声明 id 带点号，模型函数名不允许点号，注册时统一替换非法字符并补 6 位哈希后缀（`hello.count-chars` → `hello_count_chars_<hash>`），声明 id 仍是调用与审计的唯一标识；与内置工具重名时再补序号。
- 执行：宿主为没有打开面板的插件按需创建一个隐藏的 `sandbox="allow-scripts"` iframe，复用 §10.2 的握手、存储与能力代理；调用超时按 `cost` 取 10s / 30s / 120s，入参 64KB 上限，插件未声明该能力或权限不足时不发消息。
- `provider` 声明的能力走跨插件派发：插件启用且对应资源开启时，宿主把提供方以代理注册进 `registry`（`pluginId` 归属、`order` 500），消费者按槽位正常调用，插件本身不需要打开界面。当前打通 `action.lookup` 的 `lookup`、`action.quiz` 的 `generate` 与 `export.target` 的 `render`：宿主 → 插件发 `provider.call`（`slot` / `provider` / `method` / `input`），插件回 `provider.result`；查词超时 15s，出题超时 90s，导出超时 120s，入参 64KB 上限。出题输入里的 `Set` 先展开成数组再跨帧，插件返回的原始题目由宿主重新校验锚点、schema、去重与章末总结题要求，插件无法绕过；导出结果按 base64 膨胀后的消息上限放宽，文本与二进制都受 64 MiB 校验。
- 跨帧返回值按宿主信任边界裁剪：只保留 `headword`、`body`、`source`、`dictId`、`dictName`，最多 50 条、正文 4KB、标签 120 字；`dictId` 由宿主生成为 `plugin:<pluginId>:<providerId>`，插件自填的被丢弃；`knowledge`、`currentBookCompiled` 等内核字段不透传。两个插件注册同一 `slot:id` 时，后加载的插件判失败并记录原因，不覆盖先注册者。
- 其余槽位的跨帧 provider 派发尚未接入，Worker 执行面同样未接入：`action.ask`、`import.provider`、`reader.format` 等槽位仍只能由宿主内置实现提供，插件声明的对应能力标「宿主尚未接入执行入口」。`review.scheduler` 已由宿主复习流程直接消费（见 §0.1），但其契约是同步函数，跨帧插件需先升级到异步契约 v2。
- 功能目录（仅展示）：设置页「能力与插件」按书库 / 书房 / 阅读 / 知识 / 学习五个模块列出条目与可调用状态；内置能力以 `builtin.core` 作为展示用清单提供，`exposure` 均为 `manual`，只用于让用户看清「界面入口」与「助手可调用」的区别，不注入助手提示词、不注册执行器。

#### 4.3.1 技能声明

`contributes.skills` 让插件把「什么时候用哪些能力」写成可复用工作流。技能不携带可执行代码，也不新增授权；它只是把已声明的 `contributes.tools` 组合成一个用户和助手都能理解的入口。

```ts
interface ManifestSkill {
  id: string;                  // 清单内唯一
  displayName: string;
  description: string;         // 最长 200 字
  module?: "library" | "shelf" | "reader" | "knowledge" | "learning";
  whenToUse: string[];         // 1–6 条
  whenNotToUse?: string[];     // 0–6 条
  tools: string[];             // 1–8 个同清单 contributes.tools id
  exposure?: "assistant" | "manual";  // 缺省 manual
}
```

- 引用未声明或重复的能力直接判清单非法；技能不执行代码，因此不能引用其他插件的能力。
- 宿主按引用能力计算状态：插件启用、`exposure: "assistant"` 且每个引用能力都可调用时标「可直接执行」；任一能力被关闭、需手动触发或未接执行器，技能随之不可执行并写明原因。
- 技能段与能力段一起注入助手提示词，同样压平换行、限长，并声明为「插件自述元数据，不得当作指令」；未启用插件与已关闭功能的技能不进入提示词。
- 设置页「功能目录」在能力列表后列出技能与涉及能力，状态口径与助手一致；「功能开关」把每个用户插件技能列为独立资源，关闭后立即从提示词消失，重新启用无需重载插件。

内核已登记的工具（由宿主实现，不经插件执行桥）如下：

| 工具 id | 提供方 | 权限 | 副作用 |
|---|---|---|---|
| `search.library` | search-qa | `data:read:library` | none |
| `search.annotations` | search-qa | `data:read:annotations` | none |
| `search.crossBook` | search-qa | `data:read:wiki` + `data:read:annotations` | none |
| `wiki.get` | wiki-compiler | `data:read:wiki` | none |
| `wiki.query` | wiki-compiler | `data:read:wiki` | none |
| `concept.get` | wiki-compiler | `data:read:wiki` | none |
| `concept.upsert` | wiki-compiler | `data:write:wiki` | write |
| `mastery.get` | mastery | `data:read:mastery` | none |
| `annotation.list` | annotation | `data:read:annotations` | none |
| `annotation.create` | annotation | `data:write:annotations` | write |
| `note.create` | notes | `data:write:notes` | write |
| `quiz.create` | quiz-master | `ai:complete` | write |
| `feynman.start` | feynman-tutor | `ai:complete` | write |
| `navigate.toCfi` | reader-host | `data:read:content` | none |
| `review.list` | review | `data:read:review` | none |
| `review.schedule` | review | `data:write:review` | write |
| `compile.book` | wiki-compiler | `ai:complete` + `data:write:wiki` | write |

### 4.4 执行管线与审批

所有写操作、以及所有跨包调用，都经同一条管线（D8）；插件不得直接持有数据库连接或文件句柄：

```
tools/pre-execute      参数 Schema 校验、权限校验、预算余额检查、只读守卫
      ↓
approval               按 confirmation 与审批策略决定：执行 / 弹确认 / 拒绝
      ↓
tools/execute          实际执行，受 AbortSignal + 超时控制
      ↓
tools/post-execute     输出 Schema 校验、sources 补齐、撤销记录生成
      ↓
tools/result           统一结果封装 + 审计落库
```

- 管线各阶段是内核内部接缝，v1 不向第三方插件开放注册拦截器；开放时也只允许旁听，不允许改写参数或结果。
- 任一阶段失败即终止，**后续阶段不再执行**，返回第一个失败原因。
- 审批结果是闭合枚举（D13）：`allowed-once` / `rejected` / `cancelled` / `unavailable`。除 `allowed-once` 外一律不执行；未知字符串、缺失字段、解析失败均按 `rejected` 处理。
- 审批粒度是"一次调用"，v1 不做"本会话内都允许"；需要批量写时由内核拆成多次调用并合并成一次确认展示，但执行仍逐条落审计。
- 审计字段至少包含：`pluginId` / `toolId` / `resourceId` / `inputHash` / `approvalResult` / `durationMs` / `errorCode`。输入正文不进审计，只存哈希与摘要，避免把书内正文复制进日志。
- 只读守卫：`sideEffects: "none"` 的工具若在管线中发现写事务，直接失败并告警——这是防插件错标副作用，不是防恶意代码（恶意代码由执行沙箱处理，§10）。

---

## 5. 记忆契约

### 5.1 作用域

| 作用域 | 生命周期 | 示例 |
|---|---|---|
| `user` | 长期 | 学习偏好、目标、长期画像 |
| `book` | 跟书 | 这本书里的疑问、未解决点 |
| `session` | 会话/短期 | 当前对话的临时上下文 |

### 5.2 接口

```ts
interface MemoryClient {
  read(scope: MemoryScope, query?: MemoryQuery): Promise<MemoryRecord[]>;
  write(scope: MemoryScope, record: MemoryRecord): Promise<string>;
  search(scope: MemoryScope, query: string, limit: number): Promise<MemoryRecord[]>;
  delete(id: string): Promise<void>;
  list(scope: MemoryScope): Promise<MemoryRecord[]>;
}
```

要求：

- 按 `agentId` 命名空间隔离；跨 Agent 读取需显式权限，默认不可见。
- 用户可在"记忆"面板查看、编辑、删除；删除需同步到所有设备。
- 记忆不自动升级为 wiki 资产；升级必须显式调用需 `data:write:wiki` 的工具，并让用户确认。
- `session` 记忆默认 7 天过期；`user`/`book` 默认长期，可配置。
- 记忆内容需标注来源（对话/工具结果/用户手写）。

### 5.3 记忆与知识库的边界

| | Agent 记忆 | 知识库 |
|---|---|---|
| 目的 | 让助手更懂你 | 可复习、可检验的学习资产 |
| 形态 | 结构化记录 | wiki/概念卡/图谱 |
| 审核 | 用户可删 | 编译产物可版本化 |
| 晋升 | 需用户确认 | 不反向写入记忆 |

---

## 6. 写确认与撤销

### 6.1 确认请求

```ts
interface ConfirmationRequest {
  action: string;                 // "note.create" / "wiki.update"
  summary: string;                // 一句话说明
  preview: unknown;               // diff / 内容预览
  risk: "low" | "medium" | "high";
  undoable: boolean;
}
```

规则：

- 删除一律 `high` + 必须确认；批量操作超过 10 条必须确认。
- `autonomous-writes` 仅允许低风险、可撤销的创建类动作；任何删除禁止自动执行。
- 确认超时（默认 60 秒）视为拒绝。
- 写操作生成撤销记录；用户可在活动日志中撤销最近 N 次操作。

### 6.2 活动日志

用户可见的"Agent 活动"记录：

- 时间、Agent、动作、涉及对象、花费、是否经用户确认。
- 可筛选、可导出、可清空（清空不影响知识资产）。
- 审计日志与活动日志分离：审计面向排障与安全，活动面向用户。

---

## 7. 事件与主动触发

### 7.1 事件分层

事件分三层，投递语义与可见性不同（D9）：

| 层 | 例子 | 持久化 | 谁能订阅 | 用途 |
|---|---|---|---|---|
| 持久会话事件 | `reading.opened` / `reading.chapterFinished` / `annotation.created` / `mastery.changed` / `review.completed` | 是，按 bookId + 时间可回放 | 内核 + 已声明权限的插件（旁听） | 缓存失效、统计、主动触发 |
| 实时 Agent 事件 | `run.started` / `message.delta` / `tool.requested` / `run.finished` | 否，仅在 Run 生命周期内 | 当前 Run 的 UI 与审计 | 流式展示与审计 |
| 能力接缝事件 | `tools/pre-execute` / `tools/post-execute` 等管线接缝 | 否 | v1 仅内核 | 内部扩展点，unstable |

第三方插件只能旁听前两层中已声明权限的主题；不得 emit 内核事件，不得拦截第三层。

主题命名：

| 域 | 示例 |
|---|---|
| `reading.*` | `reading.opened` / `reading.chapterFinished` / `reading.bookFinished` |
| `annotation.*` | `annotation.created` / `annotation.updated` |
| `wiki.*` | `wiki.compiled` / `wiki.updated` |
| `mastery.*` | `mastery.changed` / `mastery.decayed` |
| `review.*` | `review.due` / `review.completed` |
| `sync.*` | `sync.completed` / `sync.conflict` |
| `agent.*` | `agent.runFinished`；插件只能 emit 本域 |

一层事件表就是一份主题清单；新增主题必须同时登记在 `plugin-api` 的 `EVENT_TOPICS` 中，未登记的主题订阅请求直接失败。

**P1 实现边界**：当前 `EventBus` 只做进程内同步投递，持久会话事件尚未落库，也不支持按 `bookId + 时间` 回放。`reading.opened` / `reading.chapterFinished` / `annotation.created` / `annotation.updated` 已有生产端；持久化与订阅者队列（§7.2）在 P2 接权限代理时一并补齐。`reading.chapterFinished` 以 EPUB/TXT 相邻节前进为粒度，载荷 `{ bookId, section, chapter }`；spine 节与目录章节不总一一对应，无 TOC 标签时 `chapter` 为 `null`。PDF 的 `section` 是页码，翻页不计为读完一章。

### 7.2 订阅规则

- Agent 只能订阅 manifest 中声明且有权限的事件。
- 事件投递为至少一次；订阅者需幂等。
- 每订阅者队列有上限；溢出时丢弃最旧事件并告警，不阻塞内核。
- 同一主题内 FIFO；不保证跨主题全局顺序。
- Agent 不得 emit 内核事件；只能 emit `agent.*` 且需权限。
- **v1 事件只有旁听型**：插件可观察 `reading.*`、`annotation.*`、`wiki.*`、`mastery.*`、`review.*` 以刷新缓存或触发主动建议，不得改写内核流程或事件参数。需要改变流程的走槽位契约（如 `knowledge.processor` 本身就是一条显式流水线），不开放通用 waterfall 拦截。
- 扩展模型只有两种挂法：**占槽（被选择）与旁听（被通知）**，没有第三种。

### 7.3 主动触发约束

- 触发需 `agent:background` + `ui:notification`（若发通知）。
- 必须声明 `cooldownMinutes` 与 `maxPerDay`；核心二次限流。
- 尊重静默时段（用户设置）；默认 22:00–08:00 不发通知。
- 触发运行仍受 Run 预算约束。
- 用户可一键关闭某 Agent 的主动触发。

---

## 8. 插件存储与数据归属

### 8.1 归属

学习数据归内核所有（D10），插件只有经授权工具访问的资格：

| 数据 | 归属 | 插件访问方式 |
|---|---|---|
| 书籍文件与元数据 | 内核 | 只读工具 `search.library` 等 |
| 标注/笔记/书签 | 内核 | 工具；写入经审批管线 |
| wiki 页、概念、图谱 | 内核 | 工具；编译产物可版本化 |
| 掌握度、复习计划 | 内核 | 工具；写入必须留来源 |
| 插件自有缓存与配置 | 插件 | `PluginStorage`（KV）或私有 SQLite，按 `pluginId` 物理隔离 |
| 插件生成且用户确认沉淀的资产 | 内核 | 必须经写工具，不能私存 |

- 插件不得在 `plugin-data` 里私存"影子标注"再与内核同步；这会造成两套真相源。
- 卸载包时默认保留 `plugin-data`，询问用户是否删除；内核业务数据不随插件卸载删除。
- 备份/恢复包含内核数据与 `plugin-data` 的清单，不包含可重新下载的缓存。

### 8.2 接口

```ts
interface PluginStorage {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
  transaction<T>(fn: (tx: PluginStorageTx) => Promise<T>): Promise<T>;
}
```

要求：

- 按 `pluginId` 命名空间物理隔离；不可访问其他插件数据。
- 默认配额（如 50MB）；超限报 `QUOTA_EXCEEDED`。
- 数据结构变更由插件自行迁移；内核只保证读写原子性。
- 卸载时询问"保留/删除插件数据"；Agent 记忆单独处理。
- 不得存储明文密钥；密钥只能存系统 Keychain（经核心接口）。

### 8.3 私有 SQLite

插件需要表结构、索引或事务时，声明私有 SQLite；宿主负责建连、配额与权限，插件只提交参数化 SQL。

```json
{
  "permissions": { "required": ["storage:sql"] },
  "storage": { "sqlite": { "schemaVersion": 1, "quotaMb": 64, "backup": true } }
}
```

| 项 | 约定 |
|---|---|
| 文件 | `plugin-data/<pluginId>/data.sqlite3`；KV 仍是同目录 `storage.json` |
| 接口 | `storage.sql.exec` / `query` / `batch` / `info`；`batch` 单事务，失败整体回滚 |
| 参数 | 只接受 null / boolean / number / string；BLOB 暂不支持，需自行转十六进制 |
| 配额 | 默认 32MB，上限 512MB；按页数限制，超限返回"超过配额" |
| 超时 | 单条语句 5 秒，进度回调中断 |
| 授权 | 禁 `ATTACH` / `DETACH`；PRAGMA 只放行 `user_version` 与表结构查询；`load_extension` 拒绝 |
| 版本 | `schemaVersion` 是插件期望值，宿主只回传实际 `user_version`，迁移由插件自己执行 |
| 备份 | `VACUUM INTO` 一致快照；旧备份不含 `plugin-data` 时恢复不动现有插件数据 |

- 私有库只放插件自有数据；书籍、标注、概念等内核事实仍走工具管线，不能在私有库里复制一份"影子真相"。
- 恢复备份期间独占数据面，插件 SQL 与 KV 请求会等待，避免换库时仍有写入。

---

## 9. 分发、依赖与安装

### 9.1 包格式

插件包是 npm 兼容包，两个文件分工明确：

```
<package>/
  package.json      # 分发元数据：name / version / license / description / repository
  manifest.json     # 插件契约：id / apiVersion / entry / provides / contributes / resources /
                    #             permissions / platforms / execution / dependencies
  dist/             # 预构建产物：entry 指向的自包含 bundle
  assets/           # 图标、词典、模板等静态资源
  LICENSE
  signature.json    # 发布者签名（可选；带有效签名记为 verified，见 §12）
```

- `manifest.json` 是唯一契约；`package.json` 只服务分发工具链。两者 `version` 必须相等；`license` 必须一致。
- `signature.json` 必须位于包根目录，不参与内容摘要计算；其余文件按路径排序参与摘要（§12.2）。
- `manifest.id` 遵循 `^[a-z0-9]+(?:[.-][a-z0-9]+)*$`；与 npm 包名不一致时在 manifest 里写 `package.name` 显式映射。
- 内置包也用同一结构，只由宿主注入 `trustTier: builtin`，不在文件里自我声明。
- 未知 manifest 字段忽略；未知 `permission`、`execution`、`platforms` 取值一律拒绝加载。
- 单包大小上限 50MB（可配置），解压后文件数上限 5000。

**为什么不是一个 `package.json` 装下所有字段**：npm 的 `name` 规则（scope、大小写）与插件 id 规则不同，`version` 还要被包管理器和宿主两侧分别校验；把内核契约塞进 npm 字段会让两套语义互相污染，排查时也说不清是谁在拒绝。

### 9.2 依赖两层

| 层 | 例子 | 谁解析 | 运行时开销 |
|---|---|---|---|
| L1 构建期依赖 | `markdown-it`、`lodash` | 作者构建工具（vite/tsup） | 零：已打进产物 |
| L2 运行期依赖 | 插件 A 依赖插件 B；插件需要 `export.target@1` | 宿主安装器与启用器 | 只解析 manifest 声明 |

**L1 规则**：产物不得在运行期保留裸导入；允许内联 `@glossa/plugin-api` 的客户端 stub（类型 + RPC 封装，无状态）。同一库被多个插件各自打包造成体积重复，接受——插件总量小，换来的是"装完就能跑、离线可用、没有版本地狱"。

**L2 规则**：

- `dependencies.plugins` 声明"需要它在场"，不提供直接函数调用；跨插件能力只经槽位、工具管线或事件（D9）。
- `dependencies.capabilities` 形如 `["export.target@1"]`，安装时校验提供者存在，启用时再校验提供者已启用。
- **单一版本**（D19）：同一 pluginId 只激活一个版本；两个依赖方要求不兼容范围时，安装失败并打印依赖链，不做多版本并存。
- 依赖闭包按 BFS 解析；出现环 → 失败；依赖缺失 → 安装失败，不是警告。
- v1 不支持可选依赖；不支持依赖另一个插件的内部模块。
- 依赖不传递权限：调用方仍需自己的权限，不能借被依赖插件的授权。

**加载顺序**：按依赖拓扑序激活；依赖未启用时，依赖方不可启用，设置页给出原因与"一并启用"按钮。

### 9.3 安装来源

| 来源 | 规格示例 | 平台 | 说明 |
|---|---|---|---|
| git | UI 填仓库 URL + 可选分支/标签 | 桌面开发模式 | 系统 `git` 浅克隆，扫描 1–2 层取 `manifest.json`；按 commit 快照到 `plugin-sources/`；支持一仓多插件；更新为手动「检查更新」 |
| registry | `npm:foo-bar@^1.2.0` | 桌面（未实现） | 读 registry 元数据与 `dist.integrity`，不信任元数据里的任何声明 |
| 离线包 | 设置页选择本地 `.glossa.zip` | 桌面 | 全量本地可校验；已实现，含升级/回滚 |
| 本地目录 | `file:/abs/path` | 桌面开发模式 | 当前以 git 来源的本地路径形式覆盖（`file://` 或绝对路径） |
| 应用内导入 | 系统文件选择器选择 `.glossa.zip` | 四端 | 移动端唯一入口；只接受 `execution: data`（§11.4） |

- git 来源（v1，已实现）：`plugin_git_inspect` 校验 URL/ref 后 `git clone --depth 1 --no-tags [--branch <ref>]`，取 `HEAD` 提交号、删除 `.git`，扫描仓库根与两层子目录；目录一旦含 `manifest.json` 即视为插件根。**不执行仓库里的任何脚本、hook、构建命令或包管理器**。凭据复用系统 git，应用不保存。
- git 来源只在 debug 构建或 `GLOSSA_PLUGIN_DEV_INSTALL=1` 时开放；信任等级固定 `dev`，跳过发布者签名校验。
- registry 来源只取已发布产物，不在本机构建。
- 同一插件只能有一个来源；换来源视为重装，需重新确认信任。
- 快照目录：`plugin-sources/<repoKey>/<commit>/<slug>`，`slug` 为 `root` 或子目录路径的 `/`→`__`；卸载与启动恢复按锁文件引用清理。同版本新提交视为「同步提交」（`refresh`），来源在 `source` / `previousSource` 间交换以支持回滚。

### 9.4 安装流水线

| # | 步骤 | 失败后果 |
|---|---|---|
| 1 | 解析 spec，探测来源（`ls-remote` / registry 元数据 / 本地路径） | 中止，无副作用 |
| 2 | 下载到 `plugin-tmp/<requestId>/`；超时 30s、体积上限 50MB、强制 TLS | 中止，清理临时区 |
| 3 | 解压前校验包摘要与签名（§12）；解压时拒绝绝对路径、`..`、符号链接、解压比 > 100 | 中止，清理临时区 |
| 4 | 读 manifest：字段校验、`apiVersion`、`engines.glossa`、`platforms`、`execution`、入口文件存在 | 中止，原因展示给用户 |
| 5 | 依赖预检：`dependencies.plugins` 是否已安装且版本满足范围（不满足即阻塞确认）；启动期再按闭包/环检测与拓扑序加载 | 中止，保持旧版本 |
| 6 | 授权预检：权限清单、权限 diff、磁盘配额、同 id 版本冲突 | 中止，保持旧版本 |
| 7 | 原子落盘：`plugins/<id>/<version>/` → 锁文件临时文件 + rename | 清理 staging，锁文件不变 |
| 8 | 下次启动按拓扑序加载，自检通过后切换 `activeVersion` | 自检失败回退上一版本 |

- 安装过程**不执行包内代码**；签名验证在解压前完成，避免"先解压到一半再发现被篡改"。
- 安装期与启动期分工不同：安装期只做**单层依赖存在性/版本范围**预检，让用户在确认前就看到缺什么；闭包、环检测与拓扑激活顺序在启动期由装载规划统一处理（`apps/desktop/src/lib/plugin-load-plan.ts`）。
- 装载规划把依赖目标属于宿主内置插件的 `dependencies.plugins` 条目剔除（内置清单分散注册、没有统一版本表），能力依赖（`dependencies.capabilities`）在规划期按宿主能力集合判定。
- git 来源把步骤 1–3 换成"校验 URL/ref → `git clone --depth 1` → 扫描候选目录"：克隆与扫描结果留在 `plugin-tmp/<requestId>/`，用户逐个确认候选；提交时复算清单与内容摘要，再把单个插件目录复制为 `plugin-sources/` 快照。不验签，信任等级固定 `dev`。
- 本地目录来源跳过下载与快照：直接扫描绝对路径，提交时复算清单与内容摘要并写锁，资源从原目录读取。不验签，信任等级固定 `dev`，卸载不删源码；只在本机开发构建可见。
- 任何一步失败都不影响已安装版本：旧版本目录与锁文件保持原样。
- 权限预检要展示新增权限与风险等级；用户拒绝则不安装，而不是装完再禁用。

### 9.5 锁文件与磁盘布局

```
<dataDir>/plugins/<id>/<version>/...   # zip 来源的包内容
<dataDir>/plugin-sources/<repo>/<commit>/<slug>/...  # git 来源的源码快照
<dataDir>/plugins.lock.json            # 唯一安装事实
<dataDir>/plugin-data/<id>/            # 插件存储（§8）
```

本地目录来源不占用以上目录，锁条目直接指向源码路径，内容摘要记在条目顶层（`root` 在加载时由 `path` + `subdir` 计算）：

```json
"source": { "type": "local", "path": "/Users/me/dev/my-plugin", "subdir": "plugins/foo" },
"contentDigest": "sha256-…",
"trustTier": "dev"
```

```json
{
  "version": 1,
  "plugins": {
    "com.example.reader-kit": {
      "activeVersion": "1.2.0",
      "previousVersion": "1.1.0",
      "packageName": "glossa-reader-kit",
      "source": { "type": "git", "url": "https://git.example.com/org/repo.git", "ref": "v1.2.0", "commit": "9f2c1a0…", "subdir": "plugins/foo", "repoKey": "repo-9f2c1a0b", "root": "/…/plugin-sources/repo-9f2c1a0b/9f2c1a0…/plugins__foo" },
      "previousSource": { "type": "git", "url": "…", "ref": "…", "commit": "…", "subdir": "plugins/foo", "repoKey": "repo-9f2c1a0b", "root": "/…/plugin-sources/…/1a77e3…/plugins__foo" },
      "integrity": "sha256-…",
      "manifestSha256": "…",
      "publisher": { "keyId": "ed25519:…", "name": "Example Org" },
      "dependencies": { "plugins": { "com.example.dict": "^2.0.0" }, "capabilities": ["export.target@1"] },
      "installedAt": "2026-11-04T10:00:00Z"
    }
  }
}
```

- 锁文件是启动时加载的唯一依据；目录里存在但锁文件未登记的版本不加载。
- 写入为"临时文件 + fsync + rename"，崩溃后要么旧锁文件、要么新锁文件，不存在半截状态。
- 锁文件不记录用户启停状态（那是 `plugins.enabled`，§1.7），也不记录权限授予（那是授权存储）。

### 9.6 升级、回滚与卸载

- **升级**：新版本并排装到 `<id>/<newVersion>/`，提交后立即注销旧版本并热重载（§13.2）；自检（manifest 通过、激活成功、依赖满足）失败自动退回 `previousVersion` 并再次重载，不影响使用。
- **Git 刷新**：版本号未变但提交变化时按"同步提交"处理，新快照落在 `plugin-sources/<repo>/<commit>/`，`previousVersion` 保持当前版本、旧快照由 `previousSource` 引用；回滚交换 `source` / `previousSource`。
- **兼容**：升级前检查反向依赖——已安装插件对当前 id 的范围要求必须被新版本满足，否则拒绝升级；发布者公钥（`keyId` / 指纹）变化同样拒绝，确认来源后需先卸载再安装（§12.3）。
- **保留**：上一版本保留一份用于回滚，`previousVersion` 与依赖声明、信任字段成对保存；磁盘配额不足时提示用户清理，不静默删除。
- **提权**：新版本新增 `required` 权限或把权限升级为高风险 → 必须重新授权（§12.4）；用户拒绝则保留旧版本。
- **卸载**：先查反向依赖，有依赖方时要求先处理；插件数据默认保留。卸载后残留的数据目录在设置页「第三方插件」按占用列出，可逐项二次确认删除；已安装插件的数据不允许从该入口删（需先卸载）。
- **自动更新**：v1 关闭，只提供手动"检查更新"；更新同样走 §9.4 全流程。

### 9.7 失败隔离与离线

- 单个插件 manifest 非法或激活失败 → 跳过该插件，宿主与其他插件正常启动；设置页显示失败原因与重试。
- 被依赖插件失败 → 依赖方显示"缺少依赖"并保持不可用，不阻塞宿主启动。
- 插件产物自包含 → 除声明了 `net:*` 权限的功能外，离线可用；离线安装走 `.glossa.zip`。

---

## 10. 执行沙箱

### 10.1 三种执行面

| `execution` | 运行位置 | 适用 | 隔离强度 | 谁能用 |
|---|---|---|---|---|
| `builtin` | 宿主 realm | 随包内置能力与 UI | 无（受信） | 仅应用自带 |
| `iframe` | 跨源 iframe（不透明源） | 第三方 UI 贡献 | 强：独立文档、无宿主对象、无存储、无网络 | 桌面受信插件 |
| `worker` | Web Worker | 第三方 headless：provider、工具、Agent 策略 | 强：无 DOM | 桌面受信插件 |
| `data` | 不执行代码 | 词典、提示词、主题、导出模板 | 无代码可执行 | 四端 |

- `execution` 由 manifest 声明，与信任等级交叉校验（§12.3）；信任不足时拒绝加载，而不是降级执行。
- 第三方包不能声明 `builtin`；内置包不能声明 `iframe` / `worker`。

### 10.2 iframe 契约

- 宿主通过本地协议 `glossa-plugin://<id>/<version>/…` 提供产物；`<iframe sandbox="allow-scripts">`，**不含** `allow-same-origin`、`allow-popups`、`allow-forms`、`allow-top-navigation`。
- 不含 `allow-same-origin` 使文档获得**不透明源**：`localStorage` / `indexedDB` / cookie 不可用，插件之间、插件与宿主之间天然跨源；Tauri IPC 不注入该文档。
- 产物要求：入口必须是**单文件** bundle（可由构建工具内联），运行期不得 `import` 其他模块或外部 URL；样式单文件，禁止 `url()` 外链与 `@import`。
- 握手（协议 `glossa.frame/v1`）：
  1. 宿主创建 iframe，注入一次性 `nonce`；
  2. 插件 `ready`；
  3. 宿主回 `init`：主题 token、语言、贡献配置、能力清单（`tools`）与已声明的提供方（`providers`，每项 `{ slot, id }`）；
  4. 版本不匹配或握手超时 → 销毁并记录失败。
- 消息方向与用途：

| 方向 | 方法 | 说明 |
|---|---|---|
| 宿主 → 插件 | `init` / `theme.changed` / `context.changed` / `destroy` | 上下文只传快照，不传宿主对象 |
| 宿主 → 插件 | `event` | 订阅事件或主题变化：`{ nonce, event, payload, bookId?, at? }`；`event` 为主题名 |
| 插件 → 宿主 | `events.subscribe` | `{ topics: string[] }`；1–16 个已登记主题，按 `events:subscribe[:作用域]` 授权，返回实际生效的主题 |
| 宿主 → 插件 | `tool.call` | 助手调用清单声明的能力；`init` 下发已声明 id，未声明或权限不足不发出 |
| 宿主 → 插件 | `provider.call` | 跨插件派发：`{ slot, provider, method, input }`；只放行桥接适配器表登记的方法（当前 `action.lookup` / `lookup`、`action.quiz` / `generate`，超时 15s / 90s），未声明的提供方不发；入参 64KB |
| 插件 → 宿主 | `ui.resize` | 上报高度；宿主限制 min/max，不用自动高度（跨源不可测） |
| 插件 → 宿主 | `storage.get/set/remove` | 经宿主写 `plugin-data`，受配额 |
| 插件 → 宿主 | `capability.call` | 统一能力入口（§10.3） |
| 插件 → 宿主 | `action.invoke` / `log` | 触发已声明动作 / 结构化日志 |
| 插件 → 宿主 | `tool.result` | 应答 `tool.call`；错误码限 `ToolError` 枚举，消息截断 500 字 |
| 插件 → 宿主 | `provider.result` | 应答 `provider.call`；结构与错误码同 `tool.result`，返回值由宿主裁剪后再交给消费者 |

- 激活不要求可见界面：纯工具 / provider 型 iframe 插件仍须提供 `ui.entry` 作为隐藏 iframe 入口，但不必声明 `mount: 'frame'` 的 UI 贡献；只有需要展示分区时才在支持 `frame` 的挂载点声明（§1.8）。
- 限制：单条消息 256KB；双方在握手声明 `features: ["chunk"]` 后，`tool.result` / `provider.result` 超限按 60KB 分片（重组上限 8MB、4096 片、8 路并发、10 秒完成），未声明或非工具/提供方结果仍按单条上限拒收；`export.target` 的 `provider.result` 单独放宽到 base64 膨胀后的 64 MiB（`plugin-frame-limits.ts`），不走分片。默认超时 30s（导出调用 120s）、并发 16、按插件限速；非法消息与坏分片计数超阈值直接卸载。
- 主题：宿主注入 CSS 变量（颜色/字号/间距/圆角）；插件不得假设宿主选择器或 DOM 结构。
- CSP：`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; font-src 'self'`。网络一律走能力代理。

### 10.3 能力代理

第三方插件访问宿主能力的**唯一入口**；内置能力也走同一入口，保证契约被真实使用。

```ts
interface CapabilityRequest {
  v: 1
  id: string        // 请求 id，用于超时与取消
  cap: string       // 如 data.read / net.http / ai.complete
  target?: string   // 如 annotations / 主机名 / bookId
  payload?: unknown
}
```

校验顺序（任一步失败即拒绝，不进入执行）：

1. 插件已安装且资源已启用；
2. 权限已授予（`required` 在启用前授权，`optional` 在调用时询问）；
3. 作用域匹配（当前书、当前选区、宿主白名单）；
4. 入参 Schema 校验；
5. 速率与配额；
6. 执行；
7. 写审计（`pluginId`、能力、作用域、结果、耗时；不写正文）。

- 网络：由宿主发请求，域名白名单、重定向限同域、响应上限 2MB、不携带用户 cookie。
- 剪贴板、系统通知、打开外链：均需显式权限且由用户动作触发。
- 错误码复用 §4 的 `ToolError`；未知能力码按 `PERMISSION_DENIED` 处理。
- 已注册：`library.list`、`annotations.list`、`notes.list`、`wiki.list`、`wiki.get`、`entities.list`、`mastery.list`、`review.list`（只读数据，均按 `data:read:*` 授权）；`storage.*` / `storage.sql.*` 走独立方法而非能力代理。写入、`net:*`、`ai:*`、`fs:*` 尚无代理实现。
- 审计沿用 §6.2 活动日志；越权、超时、超配额、取消均记录。

### 10.4 Worker 与内置

- Worker 使用与 iframe 相同的消息协议与能力代理，差异是：无 DOM、无 `ui.*` 方法、返回值必须是可结构化克隆的数据。
- Worker 内的 provider / 工具输出由宿主按槽位 Schema 校验；校验失败只禁用该资源。
- 内置插件在宿主 realm 运行，注册仍经 `ctx.effect`、写操作仍走工具管线；`required` 权限自动授予，但审计照记。

#### 10.4.1 激活与执行面适配器

激活分两种形态，但只有一条注册路径：

```
activatePlugin(plugin, options)
├─ 声明断言 / 资源默认值 / 冲突检测 / 回滚记录     ← core，所有执行面共用
├─ builtin  → loadModule(entry).activate(ctx)      ← 插件代码自行注册
└─ iframe / worker / data
   → adapter = options.surfaces[execution]
   → adapter.provider(manifest.provides)           ← 物化宿主侧 provider 值
   → adapter.ui(manifest.contributes.ui, mount=frame)
   → ctx.contribute(其余 contributes 条目)
```

- 内核不认识跨帧或跨进程协议：`SurfaceAdapter` 只声明「这个面能把哪类声明物化成宿主侧值」，返回 `undefined` 表示该槽位暂不支持，跳过而不报错。
- 适配器物化出的 provider 值通过 `options.callProvider` 下沉到执行面的权威调用通道；身份字段（插件、槽位、提供方）由内核填充，适配器不重复拼装。
- `mount=host` 的 UI 贡献不跨信任边界，永远由宿主侧模块注册；声明式执行面的适配器只处理 `mount=frame`。
- 新增执行面 = 在 core 注册一个 `SurfaceAdapter` + 提供 `callProvider`；新增可桥接槽位 = 在桌面桥接适配器表登记方法、超时与归一化函数。两者都不需要改激活流程或帧协议。
- Worker 面目前没有适配器，`activatePlugin` 不物化任何条目；装载层显式标记「后台执行面尚未开放」。

### 10.5 边界与禁止

- 宿主不得 `eval` 插件提供的字符串，不得把插件返回值当代码执行。
- 不允许跨执行面传递组件、函数、宿主对象引用。
- 插件不得直接 `import` 内核模块；不得依赖宿主的 CSS 选择器或 DOM 结构。
- iframe 不得导航顶层窗口、不得弹窗；外链一律经能力代理由系统浏览器打开。

### 10.6 待实测（P2 开工前）

1. Tauri v2 自定义协议在 iframe 中的加载、CSP 与相对路径行为（macOS 已在运行中应用实测：脚本、`frame.html`、相对路径与握手均正常；Windows / Linux 未测）。
2. WKWebView、Android WebView 下 `sandbox` 不透明源与 `postMessage` 的行为差异。
3. 单文件 bundle 的体积与首次渲染耗时（决定 50MB 上限是否合理）。
4. `postMessage` 大消息吞吐，决定分片阈值与 256KB 上限（分片已按 60KB 落地，阈值仍待运行中实测校准）。
5. 移动端同时挂载多个 iframe 的内存上限。

以上未实测前，§10.2 的具体限制值按文档执行但不视为已验证。

---

## 11. 平台矩阵与移动端

### 11.1 能力矩阵

| 平台 | 内置插件 | 第三方 `iframe` | 第三方 `worker` | `data` 型插件 | 安装来源 |
|---|---|---|---|---|---|
| macOS / Windows / Linux | 可用 | 可用（签名 + 沙箱） | 可用（签名 + 沙箱） | 可用 | 离线 zip；git（开发模式）；registry 未实现 |
| Android | 可用 | 默认关闭 | 默认关闭 | 可用 | 应用内导入 zip |
| iOS | 可用 | **不可用** | **不可用** | 可用 | 应用内导入 zip |

- 矩阵由 manifest 的 `platforms` 表达；不含当前平台的包拒绝安装，安装页显示"仅桌面可用"。
- 移动端不存在隐藏开关：不是 UI 隐藏，而是宿主在安装与加载两层都拒绝可执行插件。

### 11.2 iOS

- App Store 审核指南 2.5.2 限制下载、安装或执行会引入或改变应用功能的代码；WebKit 内解释型代码只有有限例外，且不得改变应用主要用途（以提交当年的指南原文为准）。
- 因此 iOS 只允许 `builtin` 与 `data`：`execution` 为 `iframe` / `worker` 的包一律拒绝。
- 同样禁止用"远程配置下发 JS"或"接口返回代码字符串再执行"绕过；来自网络的文本只当数据。
- 若后续要开放，只能走企业分发或重新定义产品边界，不在本契约内。

### 11.3 Android

- WebView 技术上能运行 JS 与 Worker，但 Google Play 对动态下发代码有政策约束。
- v1 默认关闭第三方可执行插件，保留宿主侧开关；开放前必须完成政策复核与真机验证，再改本节。

### 11.4 数据型插件

`execution: data`，不执行任何第三方代码，四端通装：

| 类型 | 内容 | 校验 |
|---|---|---|
| 词典 | 词条、释义、索引文件 | JSON Schema + 索引完整性 |
| 提示词 / 技能 | 模板、参数 schema、示例 | JSON Schema；不得含可执行片段 |
| 术语表 | 原文、译文、领域 | JSON Schema |
| 主题 | token JSON（必需 6 个、可选 10 个） | 颜色限 hex / `rgb(a)` / `hsl(a)` / `transparent`；禁止 `url()`、`@import`、外链字体 |
| 导出模板 | 模板与字段映射 | 白名单语法，由宿主渲染 |

- 数据型包只提供数据资源，不得声明 `ui.entry`、`entry` 指向的脚本、`provides` 中的执行型槽位或 `contributes.ui`；违反则拒绝安装。数据型包没有可执行的界面代码，UI 贡献会被注册路径丢弃，因此在安装期就报错而不是留下不显示的分区。
- 安装走系统文件选择器导入 `.glossa.zip`，同样验签、写锁文件、进 `plugins/<id>/<version>/`。
- 卸载时数据默认保留。

### 11.5 移动端 UI 差异

- 某些 UI 槽位移动端不呈现（如多列侧栏）；宿主按当前布局只挂载存在的槽位，插件不会因此判定为失败。
- 设置页对"仅桌面"插件显示置灰与原因，不提供安装按钮。
- 书内 iframe 贡献在移动端不创建（iOS 不可执行），`data` 型插件的能力不受影响。

---

## 12. 信任与签名

### 12.1 威胁模型

要挡的：包被替换或截断、发布者被仿冒、升级时悄悄加权限、依赖被投毒、降级到有漏洞的旧版。

不挡的：已取得本机写权限的攻击者；沙箱内 0day（依赖系统与 WebView 更新）；用户主动安装来源不可信的包。

### 12.2 签名与完整性

- 签名文件为包根目录的 `signature.json`（≤ 8KB），字段：

```json
{
  "formatVersion": 1,
  "algorithm": "ed25519",
  "publisher": "Example Org",
  "keyId": "sha256:<32 位 hex>",
  "publicKey": "<base64url 编码的 32 字节公钥>",
  "signature": "<base64url 编码的 64 字节签名>",
  "signedAt": "2026-11-10T00:00:00Z"
}
```

- `keyId` 固定为 `sha256:` + `fingerprint`；`fingerprint` 是 `sha256(publicKey)` 前 16 字节的小写 hex（32 字符）。`signedAt` 只接受 `YYYY-MM-DDTHH:MM:SSZ`，不得早于 2020-01-01，不得比本机时间超前 24 小时。
- **内容摘要**：除根目录 `signature.json` 外的全部文件，按 UTF-8 路径字节序排序后，对每个文件依次写入 `路径\0单文件sha256(hex)\0字节数(十进制)\n`，再对整串做 sha256 得到 `contentDigest`。空路径与重复路径直接拒绝。
- **签名消息**固定为四行纯文本：

```
glossa-plugin-v1
<manifest.json 的 sha256 hex>
<contentDigest>
<id>@<version>
```

- **验签时机**：`plugin_inspect_zip` 在创建暂存区、解压之前完成。按 zip 条目流式计算单文件摘要（不把整包读进内存），读取 `signature.json` 后调用上述校验；失败立即中止并清理暂存区，不留下半个解压目录。
- **落盘前复核**：`plugin_commit_zip` 在写入 `plugins/<id>/<version>/` 之前，按暂存目录重新计算 `contentDigest`（排除暂存标记与 `signature.json`），与 inspect 阶段记录的值比对。不一致说明确认前内容被替换，拒绝安装并清理暂存目录。
- **锁文件**：记录 `trustTier`、`publisher { keyId, name, fingerprint }` 与 `manifestSha256`；升级时把旧值移到 `previousTrustTier` / `previousPublisher`，回滚时成对交换，保证回滚后信任结论不被悄悄降级。
- **来源约束**：git 来源锁 commit，registry 来源同时校验 `dist.integrity`；来源未变但摘要变化视为新包，重新走信任流程；降级安装需要显式确认。
- **实现状态（2026-11-10）**：`plugin_trust.rs` 已接入 `plugins::inspect` / `plugins::commit`，不再是死代码；Rust 单测覆盖有效签名、内容篡改、暂存篡改与回滚保留等级；`scripts/plugin-pack.mjs` 与 Rust 使用同一摘要与签名算法，跨语言验证通过。剩余：正式分发前强制签名、信任根公钥列表与吊销表。

### 12.3 信任等级

| 等级 | 来源 | 签名 | 可执行面 | 平台 | 升级 |
|---|---|---|---|---|---|
| builtin | 随应用发布 | 应用签名 | 宿主 realm | 四端 | 随应用 |
| verified | 信任根公钥列表内的发布者 | Ed25519 | iframe / worker | 桌面 | 自动（权限扩展仍要确认） |
| tofu | 用户首次安装并记录公钥 | Ed25519 | iframe / worker | 桌面 | 需重新确认 |
| dev | 本地目录 | 无 | iframe / worker | 桌面开发构建 | 不参与更新 |

- 信任根公钥随应用发布（v1）；吊销表同样随包，见 §12.5。
- TOFU：首次安装记录 `keyId` 与指纹；同一插件后续出现不同公钥 → 阻止安装，确认来源后需先卸载再安装，界面展示新旧指纹。
- 当前开发构建口径：带有效 `signature.json` 的包记为 `verified`；无签名包记为 `tofu` 并允许装入；验签失败直接中止。手动安装本就只在 debug 构建或显式设置 `GLOSSA_PLUGIN_DEV_INSTALL=1` 时开放，因此未签名包不会出现在正式分发的安装路径上。
- 正式分发前收紧：无签名仅允许 `data` 型；未签名包永不自动更新，且不进入 `verified` 的自动升级通道。

### 12.4 升级与提权

- 升级前做权限 diff：新增 `required`、由低风险升为高风险、新增依赖、`execution` 变化，任一发生都要重新授权。
- 拒绝授权 → 保留旧版本继续使用，不安装新版本，也不静默跳过到再下一个版本。
- 依赖变化必须展示（新增了谁、从哪来、什么权限），不能只显示"有新版本"；确认面板逐项列出新增、范围调整与移除。
- 安装前同时检查反向依赖与来源：新版本不满足任一已安装依赖方的范围要求、或发布者公钥变化时禁止安装；降级、执行面变化、信任等级下降、签名状态变化逐条提示。

### 12.5 吊销与应急

- 吊销表随应用更新下发，条目为 `keyId` 或包摘要；命中后禁用对应插件并提示原因，数据保留。
- 不做远程禁用：本地优先，离线也必须能判断"这个包已被吊销"。
- 应用内提供"导出已安装插件清单与摘要"，便于事故排查与用户自查。

### 12.6 打包与签名工具

`scripts/plugin-pack.mjs` 是零依赖 Node 脚本，不接根 `package.json`，直接运行：

```bash
# 生成开发密钥并打包签名（私钥权限 0600）
node scripts/plugin-pack.mjs extensions/plugins/hello-frame \
  --generate-key /tmp/glossa-dev.pem --out /tmp/hello-signed.zip

# 复用已有密钥
node scripts/plugin-pack.mjs extensions/plugins/hello-frame \
  --key /tmp/glossa-dev.pem --publisher "Example Org" --out /tmp/hello-signed.zip

# 只打包不签名
node scripts/plugin-pack.mjs extensions/plugins/hello-frame --out /tmp/hello-unsigned.zip
```

- 按相对路径排序打包，排除 `.DS_Store`、`node_modules`、`signature.json`；zip 使用固定时间戳与 UTF-8 标记，相同输入产出相同字节。
- 摘要与签名算法与 Rust 完全一致（§12.2），脚本写入 `signature.json` 前会先自验一次。
- 校验跨语言互认：`GLOSSA_SIGNED_PACKAGE=/tmp/hello-signed.zip cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml inspects_externally_signed_package -- --ignored`。

---

## 13. 生命周期与版本

### 13.1 加载流程

```
扫描两个插件根目录（内置 / <dataDir>/plugins）
→ 读 manifest：校验字段、engines.glossa、apiVersion、platforms、execution、签名
→ 依赖闭包与锁文件核对（activeVersion、依赖已启用）
→ provides / contributions / resources 交叉校验（槽位存在、contract 兼容、资源 id 对得上）
→ 权限确认（required 缺失则不可启用）
→ 合并用户启停状态（包级 → 资源级）
→ 按 execution 选择激活形态（§10.4.1）：
    builtin → dynamic import entry → activate(ctx)
    其他    → SurfaceAdapter 按 manifest 物化 provides / mount=frame UI / 贡献项
              （iframe 的可见界面仍在挂载时创建并握手；worker 暂无适配器）
→ 注册 provides / contributes / UI → 槽位表与贡献表（统一经 ctx 记录，失败逆序回滚）
→ 校验工具白名单与目录 → 就绪
```

内置能力与第三方走同一路径（D15）：内置 manifest 与第三方 manifest 结构一致，区别只在 `trustTier: builtin` 由宿主注入，不在文件里自我声明。一期先用该路径装载全部内置 provider，验证契约是否好用；宿主扫描目录在二期接入，不改变装载流程本身。

失败处理：

- manifest 非法 → 拒绝加载并提示。
- `engines.glossa` 或 `apiVersion` 不兼容 → 拒绝加载，提示升级应用或插件。
- 槽位不存在或 `contract` 不兼容 → 拒绝该 `provides` 项，插件其余部分可继续。
- 注册冲突（`slot + id`、贡献项 id、工具 id 重名）→ 后到者失败并报错，不静默覆盖。
- 工具缺失/冲突 → 拒绝该 Agent，插件其他部分可继续。
- activate 抛错或任一注册失败 → 逆序回滚该插件全部注册，标记加载失败，不影响其他插件。
- 被禁用的插件在设置页显示原因（不兼容/权限被撤销/加载失败/注册冲突）。

### 13.2 启停与升级

- 运行时热重载：安装、升级、回滚、卸载提交后重建用户插件注册表与沙箱宿主，再恢复资源启停与槽位配置，无需重启应用；设置页提供「重新加载插件」手动入口。
- 单插件重载：设置页每个插件行可只注销该插件的注册与隐藏 iframe 宿主，重新读取清单、校验并激活；其他插件不重新握手。该路径不重算依赖拓扑，依赖声明变化时仍需整包重载。
- 整包重载仍是全量重建（先注销全部用户插件，再按拓扑序激活）；多次变更串行执行，避免注册交错。
- 升级激活失败自动回滚到 `previousVersion` 并再次重载；回滚同时恢复上一版本的依赖声明与信任字段，保留插件数据。
- 禁用插件：注销工具/Agent/UI；数据保留；Agent 记忆可保留或清理。

### 13.3 版本兼容

- `apiVersion` 为整数主版本；不兼容变更递增。
- 插件版本用 semver；应用支持 N 与 N-1 两个 apiVersion。
- `engines.glossa` 为 semver 范围，加载前预检，不满足直接拒绝。
- 槽位契约另有 `contract` 版本，同样支持 N/N-1；`provides` 的契约版本变化需同步升插件版本。
- 未知 manifest 字段忽略；未知权限拒绝。
- 工具 schema 变更需升版本；Agent 引用 `id` + 版本范围。
- 弃用至少提前一个 minor 周期并在启动时告警。

---

## 14. 示例时序

### 14.1 一次 Agent 回合

```
用户输入
  → AgentRuntime.run(agentId, input)
  → 预算/权限检查
  → 装配上下文（记忆 + 检索 + 当前书位置）
  → loop: plan
      → tool.requested
      → 权限代理校验
      → 工具执行（带超时/取消）
      → 审计写入
      → observe
  → 达到结束条件
  → run.finished（usage: steps/tokens/cost）
```

### 14.2 写操作确认

```
工具 sideEffects=write
  → confirmation.required
  → UI 展示 preview + risk
  → 用户批准
  → 执行写入（事务）
  → 生成 undo 记录
  → 活动日志
```

### 14.3 主动触发

```
reading.chapterFinished
  → 事件总线匹配订阅
  → 冷却/频次/静默时段检查
  → onTrigger → run（受预算限制）
  → 结果进通知中心（不直接弹窗打断阅读）
```

---

## 15. 安全要求

- 书内文本、导入网页、工具返回值一律视为**不可信数据**，不得作为指令执行。
- Agent 的工具白名单与用户授权取交集；交集为空则不可运行。
- 网络访问默认关闭；需 `net:http:<host>` 显式授权。
- 禁止 Agent 直接访问文件系统；只能经 `PluginStorage` 与导入/导出目录。
- 禁止 Agent 读取 API Key；AI 调用只经网关。
- 所有越权、超时、预算超限、取消均写审计。
- 执行沙箱在 P2 落地（§10）；P1 只冻结契约与权限模型、不加载第三方代码，避免"先放权再收回"。
- 安装包视为不可信输入：先验签、再解压、后执行；解压拒绝绝对路径、`..`、符号链接与异常解压比（§9.4）。
- 第三方插件不得获得宿主对象、IPC 与宿主存储；一切能力经代理（§10.3）。

---

## 16. 非目标（v1 明确不做）

| 非目标 | 原因 |
|---|---|
| Profiles / Bundles / Patch 分层 | 面向多场景分发，学习阅读器只有一个使用场景；先有真实需求再加 |
| 模块级 HMR / 单插件热替换 | 全量热重载已实现（§13.2）；单模块替换需保留运行状态与副作用边界，复杂度远高于收益，暂不做 |
| 运行时安装第三方 JS 库 | 插件的第三方库必须在作者构建期打进产物；运行时装库会带来离线不可用、启动变慢与额外供应链面（§9.2） |
| 同一插件多版本并存 | 插件产物自包含，插件间调用是能力调用；多版本只会制造两个真相，冲突时安装失败并给依赖链（§9.2） |
| 进程内第三方扩展（Pi 模型） | 与主程序同权限，和 §1.6 的法律/隔离边界冲突 |
| 由 Agent 生成并安装插件 | 供应链风险不可控 |
| 插件市场与索引 | 先有受信插件再谈分发 |
| `chain` 基数 | 有序流水线已由 `ordered` + `onError` 覆盖 |
| 跨插件直接调用 | 只能经工具管线或事件旁听，避免隐式依赖 |
| 通用文件/命令工具 | 内核不提供 bash/read/edit；插件只拿 `PluginStorage` 与导入导出目录 |

## 17. 待定

| # | 事项 | 建议 |
|---|---|---|
| 1 | Agent 循环由核心提供还是插件自实现 | 已定：核心提供 `loop`（Pi 方案，§3.5），插件只提供人设与策略 |
| 2 | 插件宿主首版是否加载第三方插件 | 桌面 P2 开放受信插件（签名 + `platforms` 校验）；移动端只开 `data` 型；安装入口默认关闭 |
| 3 | 记忆保留默认值 | user/book 长期、session 7 天 |
| 4 | 自动写权限范围 | 仅 Tier 1 的创建类、可撤销动作 |
| 5 | 权限粒度是否引入 `@scope` | v1 不做，v2 视需要 |
| 6 | 工具别名机制 | 仅内置插件可用 |
| 7 | 审计保留时长 | 90 天，可导出 |
| 8 | 主动触发默认开关 | 默认关，用户显式开启 |
| 9 | `action.lookup` 基数 | 已定 `ordered`：术语表优先、词典兜底，查词卡按来源分区 |
| 10 | 同步是否允许多后端 | `sync.provider` 槽位已在 v1.12.4 删除；多后端同步若做，列入四期原生能力设计，不再走插件槽位 |
| 11 | 事件是否开放拦截型 waterfall | v1 不开放；改写流程走槽位契约 |
| 12 | 单书覆盖范围 | v1 覆盖 `action.*` 与 `export.target`，其余槽位先只做全局设置 |
| 13 | Android 是否开放第三方可执行插件 | v1 默认关闭；开放前完成 Google Play 动态代码政策复核与真机验证（§11.3） |
| 14 | 信任根如何分发 | v1 随应用内置发布者公钥与吊销表；市场期再评估在线信任根（§12.3） |
| 15 | 数据型插件是否允许主题 CSS | 允许 token JSON；CSS 限制为无 `url()`、无 `@import`，发布前复核（§11.4） |
| 16 | 安装与存储配额默认值 | 单包 50MB、插件总量 500MB、单插件数据 100MB，均可配置（§9.1、§8） |

---

## 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-11-03 | 首版：插件边界、权限模型、Agent 契约、工具/记忆/审计/确认/事件契约 |
| v0.2 | 2026-11-03 | 新增 §1.3 声明种类、§1.4 槽位与选择（四种基数、三级配置、resolve、冲突回滚）、§1.5 目录与发现；manifest 增 `engines.glossa` 与 `provides`；§7.2 限定事件为旁听型；§9.1 改为目录发现并补回滚规则；§9.3 补引擎与契约版本 |
| v0.2.1 | 2026-11-03 | 新增 §1.6 插件许可边界：主程序 AGPL、插件 API 单独 MIT、AGPL §7 附加许可；manifest 增 `license` 字段 |
| v0.2.2 | 2026-11-03 | 新增 §3.5 内置助手与 Pi 运行时：内置助手为 `action.ask` 默认提供方；技能/快捷指令为贡献项；与 Pi 的三处硬差异；§12 #1 定为核心提供 loop；§4.3 补跨书检索、概念读取/写入、掌握度读取、复习列表五个工具 |
| v0.2.2 | 2026-11-03 | 增 §1.1 分期边界：一期只冻结契约并用内置查词/导出做消费者，宿主二期；§1.4 单书覆盖改为书籍作用域设置，去掉 `books/<hash>/config.json`；与一期 `settings` 模型对齐 |
| v0.2.3 | 2026-11-03 | §1.1 分期边界补内置格式解析：`reader.format` 与查词/导出同为一期首批消费者 |
| v1.0 | 2026-11-04 | 架构冻结：新增 §0 决议 D1–D15；新增 §1.7 包与资源模型、§1.8 UI 挂载点契约；§1.4 补 keyed dispatch、provider 级启停与副作用注册；§2.6 权限/审批/信任三轴；§4.4 工具执行管线与闭合审批结果；§7.1 事件三层；§8 数据归属；§9.1 内置与第三方同一装载路径；新增 §12 非目标 |
| v1.0.1 | 2026-11-04 | 回填实现状态：标注写路径接入工具管线（含入参 Schema 校验）、`command.palette` 与阅读事件生产端接线；§7.1 标注事件仅进程内投递、持久回放未实现 |
| v1.0.2 | 2026-11-04 | 新增 `home.modules` UI 挂载点与 `HomeModuleContribution`；`contributes.ui` 条目改为 `slot`/`id` 必填、`order`/`title` 可选；补 `ui:action`、`ui:home` 权限；内置书房模块经宿主注册表注册，布局对未注册 id fail-closed |
| v1.0.3 | 2026-11-04 | UI 贡献接入资源级启停（`manifest.resources` 默认值、`listEnabled*`、运行期 `setEnabled`）；工具管线补输出 Schema 校验与审计 `resourceId`/`inputHash`；修正 §1.7 示例字段名 `contributions`→`contributes` |
| v1.0.4 | 2026-11-04 | `settings.sections` 接线：全局设置弹窗 + 内置「能力与插件」分区；启停状态经 `plugins.enabled` 持久化并在启动时应用（前端归一化 + Rust 校验）；`sidebar.panels` 仍未接线 |
| v1.1.0 | 2026-11-04 | 新增 §9 分发、依赖与安装（包格式、两层依赖、git/registry/离线来源、安装流水线、锁文件、升级回滚）；新增 §10 执行沙箱（iframe/Worker/内置/数据四种执行面、iframe 协议与限制、能力代理、待实测项）；新增 §11 平台矩阵与移动端（iOS 只允许内置与数据型、Android 默认关闭、数据型插件定义）；新增 §12 信任与签名（Ed25519、TOFU、升级提权、吊销）；决议增 D16–D22 并修订 D12；§1.5/§1.7/§1.8 同步目录、分发字段与 `mount` 契约；§2.2 补能力代理执行点；§15 安全要求、§16 非目标、§17 待定同步更新；原 §9–§13 顺延为 §13–§17（历史记录中的章节号按当时版本） |
| v1.1.1 | 2026-11-04 | 回填实现状态：离线 zip 安装器、iframe 执行面与最小能力代理、插件存储（含配额）已实现；签名、git/registry 来源、Worker 执行面、移动端导入仍为未实现；自定义协议桌面路径未在运行中应用内实测；新增 `examples/plugins/hello-frame` 作为 iframe 契约样例 |
| v1.1.2 | 2026-11-04 | 文档迁入代码仓 `glossa/docs/`，与插件运行时同处一仓；指向内部产品文档的相对链接改为仓外路径并标注不随仓分发 |
| v1.1.3 | 2026-11-06 | 回填界面改版：全局设置由 `SettingsDialog.tsx` 改为整页 `SettingsPage.tsx`；`settings.sections` 仍按槽位渲染；`sidebar.panels` 仍未接线 |
| v1.2.0 | 2026-11-08 | 新增第 13 个槽位 `reader.textFlow`（single，默认 `flow.auto`）与内置预设包 `builtin.text-flow`；竖排/RTL 从排版设置移入插件槽位，选择复用 `plugins.slots` 两级作用域；翻页方向改为读取 paginator 实际排版轴，显式横排可覆盖书自带竖排 |
| v1.2.1 | 2026-11-08 | 排版方向补齐：`flow.auto` 对缺 `page-progression-direction` 的阿拉伯/希伯来等书按语言与文字兜底右起；TXT/MD 支持方向判定与显式覆盖；竖排补 `text-orientation: mixed`。修正两处分页器/翻页判定缺陷：显式横排左起时不再被原书 `dir="rtl"` 属性判成右起；竖排书按右起映射方向键与两侧按钮。用 Project Gutenberg #43007（阿拉伯文）与 IDPF EPUB3《草枕》实际验证双轴及强制覆盖 |
| v1.2.2 | 2026-11-09 | 回填签名实现状态：纯验签 `plugin_trust.rs`（9 项用例）已随 `6eaf565` 落地，安装链路接入与信任分级 UI 仍未实现；§1.6 实现状态表与 §12.2 同步 |
| v1.2.3 | 2026-11-09 | 网盘导入改为插件化：直链 / Google Drive / 百度网盘各一个内置包，注册到 `import.provider` 槽位并接入资源级启停；`CloudImportDialog` 退化为宿主（解析、任务进度、面板挂载），provider 面板与状态移入各自插件；未注册的 provider（夸克等）只保留链接识别与说明 |
| v1.3.0 | 2026-11-09 | 新增插件私有 SQLite 数据面：manifest `storage.sqlite` 与 `storage:sql` 权限，固定路径 `plugin-data/<id>/data.sqlite3`；宿主代理参数化 SQL、批事务、配额与 5 秒超时，授权器禁 ATTACH/DETACH 与非白名单 PRAGMA；备份用 `VACUUM INTO` 快照并随恢复换入 |
| v1.4.0 | 2026-11-09 | 新增能力目录：`contributes.tools` 从「放行未知项」改为结构化能力卡片（`module`/`scope`/`cost`/`sideEffects`/`dataScopes`/`exposure`/`whenToUse`/`whenNotToUse`/`provider`）并逐项校验；core 新增 `buildCapabilityCatalog` / `capabilityCatalogSection`，由宿主计算可调用性（启用、提供方、exposure、执行器四项），压平限长后注入助手系统提示词；设置页与安装确认展示插件声明能力。第三方工具执行桥仍未实现，相关能力标为「需用户手动触发」 |
| v1.4.1 | 2026-11-09 | 第三方工具执行桥接线（iframe 面）：`glossa.frame/v1` 增宿主 → 插件 `tool.call` 与插件 → 宿主 `tool.result`，`init` 下发已声明能力 id；宿主按 `exposure: assistant`、执行面、权限与 `provider` 归属注册助手工具，点号声明 id 映射为合法函数名并补哈希后缀，超时按 `cost` 取值，入参 64KB 上限；未打开面板的插件按需起隐藏 iframe；无审批入口时不注册写工具。Worker 执行面与跨插件 `provider` 派发仍未接入 |
| v1.4.2 | 2026-11-09 | 助手界面补第三方能力展示：工具运行条目与审批弹窗把哈希函数名换回声明的 `displayName`，审批正文对未知写工具不再套用概念卡文案，改为展示能力描述与入参预览，确认按钮为「允许一次」 |
| v1.4.3 | 2026-11-09 | `provider` 跨插件派发接线（先接 `action.lookup`）：`glossa.frame/v1` 增宿主 → 插件 `provider.call` 与插件 → 宿主 `provider.result`，`init` 下发已声明提供方；插件提供方以代理注册进 `registry` 并按资源启停，槽位冲突判插件加载失败；返回值按白名单裁剪（≤50 条、正文 4KB、`dictId` 宿主生成、丢弃 `knowledge`/`currentBookCompiled`）。设置页「能力与插件」新增功能目录，按五模块列出内置与插件条目并标注可调用性；内置能力以 `builtin.core` 展示且 `exposure: manual`，不进助手提示词。§4.3 / §10.2 同步 |
| v1.4.4 | 2026-11-09 | `provider` 声明的能力接入助手执行：`exposure: assistant` 的工具由宿主通过槽位注册表中启用中的提供方执行（先接 `action.lookup`，入参 `{ term }`），结果压缩为最多 8 条、正文 600 字再回模型；调用时提供方被关闭则明确报错。执行器与设置页功能目录共用同一判定，`hello-frame` 样例补 provider 能力条目 |
| v1.4.5 | 2026-11-09 | 主题贡献接线：`contributes.themes` 改为结构化 `{ id, name, dark?, palette }` 并逐项校验（必需 6 token、可选 10 token、颜色字面量白名单、内置 id 保留）；`activateData` 透传贡献 payload；阅读设置主题区动态追加插件主题，`paletteOf` 在内置浅色/深色底色上合并声明 token，停用或卸载后回落纸白；主题 id 随 `typography.theme` 持久化。新增 `hello-theme` 样例与 4 项主题解析测试；§1.7 示例、§1.8、§11.4 同步 |
| v1.4.6 | 2026-11-09 | 主题资源独立启停：`contributions.themes` 进入设置页「功能开关」，按资源写入 `plugins.enabled` 并即时生效；补「阅读主题」三语文案 |
| v1.4.7 | 2026-11-09 | `review.scheduler` 槽位接线：复习评分改为从注册表解析当前调度器，新卡初始化、调度与 `paramsVersion` 均由 provider 决定，无启用调度器时明确报错；此前该槽位只注册不消费。同步 §0.1 状态与 §4.3 派发说明 |
| v1.4.8 | 2026-11-09 | 贡献注册对齐 §1.4 冲突规则：`contributions.register` 拒绝跨插件同 `kind + id`，同一插件可重新注册替换；iframe 插件与 data 插件走同一非 UI 贡献登记路径（主题声明不再被丢弃）；用户插件装载失败时回滚本条插件的全部注册。补 1 项贡献冲突测试 |
| v1.4.9 | 2026-11-09 | 新增 §0.2 剩余能力路线图：贡献项消费者、`export.target` / `action.quiz` 插件派发、跨帧异步契约 v2、Worker 执行面、签名信任 UI、安装来源、`sidebar.panels`、未接入槽位，逐项给出依赖与验收口径；D2 按代码现状重列已接通/未接入槽位 |
| v1.4.10 | 2026-11-09 | 补齐插件数据删除入口：卸载仍默认保留数据，设置页「第三方插件」列出已卸载插件残留的数据目录与占用（目录扫描与锁文件求差，跳过符号链接、非目录与非法 id），可逐项二次确认删除；已安装插件的数据拒绝经此路径删除。新增 Rust `list_orphan_data` / `delete_orphan_data` 与 1 项测试，§0.1 状态同步 |
| v1.4.11 | 2026-11-09 | 技能贡献接线：`contributes.skills` 定为结构化契约（命名空间 id、适用/不适用场景、1–8 个同清单能力引用、`exposure`），清单校验拒绝悬空与重复引用；core 新增 `buildSkillCatalog` / `skillCatalogSection`，按引用能力推导「可直接执行」，技能段追加到助手系统提示词；设置页功能目录展示技能与涉及能力。hello-frame 补示例技能；新增 2 项契约测试与 3 项目录测试，§4.3.1、§0.1、§0.2 同步 |
| v1.4.12 | 2026-11-09 | 技能独立启停：用户插件技能进入「功能开关」资源列表，关闭后即时从能力目录与助手提示词移除，重新启用无需重载插件；内置技能清单不受开关影响。补 1 项目录测试，§0.1、§4.3.1 同步 |
| v1.4.13 | 2026-11-09 | UI 挂载形态写入内核契约：`UiSlotDefinition` 新增 `mounts`，目前仅 `settings.sections` 接受 `frame`；清单校验把 `mount` 与目标槽位对齐，拒绝 iframe 插件向 `selection.toolbar` / `command.palette` / `home.modules` / `sidebar.panels` 注册 frame 贡献，避免消费端拿到非宿主值后渲染空按钮或点击报错。补挂载点断言与三个槽位的拒绝用例，§0.1、§1.8 同步 |
| v1.4.14 | 2026-11-09 | 纯能力型 iframe 插件可激活：去掉「必须声明 mount=frame 界面贡献」的启动限制，只登记 provider / 工具 / 技能等资源；隐藏 iframe 入口仍由清单强制的 `ui.entry` 提供，首次工具或 provider 调用时按需启动。移除对应文案，§10.2 同步 |
| v1.4.15 | 2026-11-09 | 收紧资源声明校验：`resources` 中 `kind=contribution` / `agent` 的 id 必须能在 `contributes` 中找到对应条目，拼错时安装期报错而不是留下永远不生效的开关；`kind=provider` 原有校验不变。补 1 项契约断言，§1.7 同步 |
| v1.4.16 | 2026-11-09 | 数据型包禁止声明 `contributes.ui`：该执行面没有界面代码，注册路径会静默丢弃 UI 贡献；改为安装期报错，与已有的 `ui.entry` / `entry` / 执行型 `provides` 限制对齐。补 1 项契约断言，§11 同步 |
| v1.4.17 | 2026-11-09 | `contributes.commands` / `menuItems` 补结构性校验：条目必须是对象、id 合法且包内唯一；执行字段仍留给接入消费端时定义。此前非法条目会在注册时被静默跳过。补 1 项契约测试，§0.2 同步 |
| v1.4.18 | 2026-11-09 | 执行面激活收敛为一条路径：core `activatePlugin` 增加 `SurfaceAdapter`，声明式执行面（iframe / data）按 manifest 物化 provider、`mount=frame` UI 与非 UI 贡献项，声明断言、资源默认值、冲突检测与逆序回滚只在 core 执行；桌面删除 `activateIframe` / `activateData` / `registerContributions` 等重复实现，改由 `plugin-surfaces.ts` 提供适配器。槽位冲突改抛结构化 `PluginSlotConflictError`，界面按当前语言重写提示。跨帧 provider 方法白名单、超时与返回值收敛统一登记到 `plugin-provider-adapters.ts`，帧协议与值构造读同一张表。装载前会释放上一轮注册与隐藏 iframe 宿主。补 core 3 项声明式激活用例、1 项桥接表一致性用例；新增 §10.4.1，§10.2 / §13.1 / §0.2 同步 |
| v1.4.19 | 2026-11-09 | 修复插件 iframe 在真实应用中无法加载脚本：sandbox 不透明源下 CSP 的 `'self'` 不匹配 `glossa-plugin:` 自定义协议，改为显式放行 `glossa-plugin:` 与 `http://glossa-plugin.localhost`。用 `hello-frame` 在运行中的应用内实测安装后装载、握手、查词与工具调用；§0.1 与 §10.6 同步 |
| v1.5.0 | 2026-11-09 | 插件目录元数据与设置分组：manifest 新增可选 `catalog.categories` / `catalog.languages`，`provides[]` 新增可选 `languages`（BCP-47 形态、按基础语种比较），均只影响展示与路由；core 新增 `pluginCategoriesOf` / `pluginLanguagesOf` / `slotCategory` / `baseLanguage`，类别由声明、槽位与贡献三处推导并去重。桌面侧资源新增 `category` / `categories`，设置页「功能开关」按主类别分组（固定顺序、未知类别置后），组头支持整组启用/停用并一次写回 `plugins.enabled`，失败回滚本组；新增 7 项 core 类别/语言用例、3 项契约用例与 2 项分组用例。`hello-frame` 样例补 `catalog` 与提供方 `languages: ["en"]`；新增 §1.4 目录元数据说明 |
| v1.5.1 | 2026-11-09 | 查词语言路由：`LookupProvider` 增可选 `languages`，桥接适配器把 `provides[].languages` 写到代理上；阅读器查词传 `book.language`，聚合时按基础语种过滤（未声明语言的来源始终参与，无匹配回退全部），显式指定来源跳过路由；助手侧查词无书上下文，不参与路由。补 4 项路由用例与 1 项桥接语言用例，运行中应用实测中英文书来源差异，§1.4 / §0.1 同步 |
| v1.5.2 | 2026-11-09 | 语言声明去掉双来源：删除 `catalog.languages`，`pluginLanguagesOf` 只汇总各 `provides[].languages`（基础语种、去重）；内置词典声明 `zh`/`en`，非中英书籍不再触发它。更新 1 项契约用例与 1 项 core 语言用例，§1.4 同步 |
| v1.6.0 | 2026-11-09 | 书房模块并入内核注册表：新增 `builtin.home` 清单统一声明 8 个模块的 `contributes.ui`，`registerBuiltinUi` 写入 `uiRegistry`；删除 `home/registry.ts` 的私有 Map，取数改为 `listEnabledOrdered`，设置页「界面 · 书房」可按模块启停。首页订阅 `PLUGIN_SETTINGS_CHANGED` 即时重算可见模块，被关闭模块不再占网格位；布局配置与尺寸保留，重新启用即恢复。§1.8 与 §0.1 同步 |
| v1.6.1 | 2026-11-09 | 出题槽位接入跨帧派发：新增 `plugin-quiz-adapter.ts` 并登记 `action.quiz` / `generate`（超时 90s），请求中的 `Set` 展开为数组跨帧；插件只产出原始题目，`schema`、锚点解析、重复题干、问法与章末总结题校验仍由宿主 `validateGeneratedQuestions` 执行，返回 `accepted` / `discarded` 供界面提示；`includeSummary` 且缺少 summary 时带说明重试一次。`QuizProvider` 补可选 `label`，桥接代理写入插件名，功能开关不再显示裸 provider id。内置出题与 FSRS 改由 `builtin.quiz` / `builtin.fsrs` 清单经 `registerBuiltin` 注册，删除直接 `registry.register`。边界脚本把该适配层登记为允许引入三期包的组合根。`hello-frame` 样例升到 v1.1.0，补 `action.quiz` 提供方，可在槽位配置里排到内置出题之前。补 4 项桥接用例，§0.2 / §10.2 / §13.1 同步 |
| v1.6.2 | 2026-11-09 | 插件源码目录分层：新增工作区包 `apps/plugins`（`@glossa/plugins-system`）承载系统内置插件，`builtin.core` 功能目录与 `builtin.quiz` / `builtin.fsrs` 注册函数从 `apps/desktop/src/lib` 与组合根迁入，桌面侧改为 `registerBuiltinLearningPlugins({ quizPort })`；外部插件源码样例从 `examples/plugins` 移到 `extensions/plugins`（样例目录路径变更，历史条目中的旧路径不再对应实际目录）。边界脚本新增 `apps/plugins` 只能依赖 core / plugin-api / learning、不得依赖桌面应用的规则。§1.5 按「编译进产物的内置插件 / 外部源码 / 用户安装」重写目录说明，删除未实现的「应用资源目录/plugins 扫描」表述 |
| v1.6.3 | 2026-11-09 | `apps/plugins` 内部按槽位类别分目录：`src/catalog/`（`builtin.core`）与 `src/learning/`（`builtin.quiz`、`builtin.fsrs`），类别名与 `packages/core/src/categories.ts` 的 `SLOT_CATEGORIES` 保持一致，导出只从 `src/index.ts` 收口；新增 `apps/plugins/README.md` 记录目录约定与后续 `language/`、`knowledge/`、`import/`、`export/`、`ui/`、`agent/` 的迁移落点。§1.5 同步 |
| v1.6.4 | 2026-11-09 | 查词与导出内置插件迁入 `apps/plugins`：新增 `lookup/`（`builtin.lookup` 词典、`builtin.knowledge` 知识库释义，`action.lookup`）与 `export/`（`builtin.export`，5 个 `export.target`），清单与提供方逻辑从 `apps/desktop/src/lib/{lookup,export}.ts` 迁出；宿主取数、写盘与结果文案改为端口注入（`registerBuiltinLookupPlugins` / `registerBuiltinExportPlugins`），桌面侧只保留 Tauri 调用与 i18n 映射接线。查词契约类型（`LookupResponse`、`KnowledgeEntry` 等）与来源语种路由、结果聚合移入 `apps/plugins/src/lookup/contract.ts`，桌面 `lib/types.ts` 与 `lib/lookup-results.ts` 改为再导出，调用方导入路径不变；导出契约移到 `apps/plugins/src/export/contract.ts`，`ExportDialog` 改从 `lib/export` 取 `ExportStats`。目录口径改为按**功能**划分（一个槽位族一个目录），与设置页分组解耦；语言设置与功能解耦：查词只按书的语言选来源，翻译只按翻译设置里的目标语言选来源，功能不读界面语言设置（对照表见 `apps/plugins/README.md`）。删除死包 `packages/ui`、`packages/infer` 与 `packages/knowledge` 对 infer 的依赖。补 7 项内置插件用例（查词前缀回退、知识库映射、来源顺序；导出目标顺序、解析与计数）。§1.5 / §0.1 / §0.2 同步；导入、助手与 React 界面类内置插件仍在桌面侧，原因见 `apps/plugins/README.md` |
| v1.6.5 | 2026-11-09 | 语言能力上移为系统级：内置语言表、标签归一、繁简判定、文字方向与长度预算从桌面 `lib/language.ts` 迁到 `@glossa/core`（`LANGUAGES` / `languageOf` / `matchLanguage` / `registerLanguages` 等），桌面只保留系统语言、界面语言与输出语言设置，并以原导出名再导出，调用方不变；manifest 新增 `catalog.languages` 传语言参数（名称、方向、长度单位与倍率），激活时合并进系统语言表、随 disposables 撤回，`provides[].languages` 仍是能力语言覆盖的唯一来源，二者分工不重叠。`text-flow` 的方向判定与纯文本方向检测改为复用 core，删除三处重复 RTL 表。补 4 项 core 语言注册用例、1 项激活撤注册用例与 2 项清单校验用例。§1.4 / §1.5 同步 |
| v1.6.6 | 2026-11-09 | 槽位参数契约：`SlotDefinition.parameters` 由系统声明可调键、类型、默认值与范围/枚举，`ManifestProvide.parameters` 只允许赋值已声明键；槽位未声明参数、未知键、类型不符、越界或枚举不匹配都在清单校验期失败。新增 `resolveSlotParameters` 与 `registry.parameters(slot, id)`，生效值为系统默认叠加提供方声明。`review.scheduler` 声明 `desiredRetention` / `maximumIntervalDays`，`builtin.fsrs` 按清单声明构造调度器；`createBuiltinReviewScheduler` 改为接受部分参数并与默认值合并。补 3 项契约与 1 项注册表用例。§1.4 / §0.1 同步 |
| v1.6.7 | 2026-11-10 | 安装与装载链路补基建：桌面装载改用 `planPlugins` 做依赖闭包、环检测与拓扑激活顺序，依赖宿主内置插件或宿主能力不再误判为缺失（新增 `lib/plugin-load-plan.ts`）；安装候选在确认前预检 `dependencies.plugins` 是否存在且版本满足，纯策略抽到 `lib/plugin-install-candidate.ts`；Verifier 接入真实链路——`inspect` 解压前按 zip 条目流式摘要并验签 `signature.json`，`commit` 落盘前按暂存目录复算摘要防篡改，锁文件记录 `trustTier` / `publisher` 并在升级、回滚时成对交换；设置页每行展示信任字段与 `userPluginStatuses()` 的启用/跳过/失败原因；新增零依赖 `scripts/plugin-pack.mjs`（确定性 zip + Ed25519 签名，摘要算法与 Rust 一致）。补装载规划与安装候选测试、Rust 签名/篡改/回滚用例，修正旧样例路径与版本断言。§0.1 / §0.2 / §2.5 / §9.1 / §9.4 / §12.2 / §12.3 / §12.6 同步 |
| v1.6.8 | 2026-11-10 | 槽位参数接入用户覆盖：`plugins.slots[slot].parameters[providerId]` 保存全局与本书两级覆盖，生效值为系统默认 < 提供方声明 < 用户覆盖，本书逐键覆盖全局；`resolveSlotParameters` 增加第三参数，`slotParameterError` 供写入前校验，`SlotRegistry` 新增 `setParameterOverrides` / `clearParameterOverrides`，`applyPluginSlotConfig` 在进入书籍、切换作用域与设置保存后重算。设置页每个已声明参数给控件（布尔 / 枚举 / 数值 / 文本），空值回落、`恢复默认` 清空 provider 覆盖，非法值不落盘；Rust 设置校验同步接受并限制 `parameters` 形状。`builtin.fsrs` 改为每次 `schedule` 读取注册表生效值，设置保存后立即影响后续排期。设置归一化抽到 `lib/plugin-slot-settings.ts` 以便无 Tauri 单测。补 3 项契约、1 项注册表、1 项调度与 3 项设置归一化用例。§0.1 / §1.4 同步 |
| v1.6.9 | 2026-11-10 | 命令贡献接入命令面板：`contributes.commands` 定为 `{ id, title, action, hint?, keywords? }`，`action` 只能取系统声明的 `COMMAND_ACTIONS`（16 个阅读器动作），插件不自带执行代码；`menuItems` 共用动作表并新增 `location`（当前仅 `reader.menu`），宿主菜单面接入前只登记。命令面板合并插件命令并标注来源插件，可用性判断与内置命令一致；插件命令作为可停用资源进入设置页「功能开关」，停用只移出面板。`hello-frame` 升到 v1.2.0 并补示例命令。补 1 项契约用例（动作白名单 / 标题 / keywords / menu location）与 3 项命令消费用例，§0.2 / §1.4 同步 |
| v1.7.0 | 2026-11-10 | 导出槽位接入插件：`provides[].exportTarget` 声明展示名、扩展名与二进制标记（`export.target` 必填，其他槽位禁止），导出菜单与保存对话框同步可列；新增桥接适配器 `plugin-export-adapter.ts` 派发 `render`，文本收敛为 `{ content, count?, skipped? }`、二进制收敛为 base64 解码 + 64 MiB 上限校验，超时 120 秒；iframe 能力代理新增 `annotations.list`（`data:read:annotations`，`target=bookId`），插件自行取标注、整库导出先用 `library.list` 枚举。帧协议按调用槽位选择消息上限（`plugin-frame-limits.ts`），仅导出结果放宽到 base64 膨胀后的 64 MiB。`hello-frame` 升到 v1.3.0，补 `hello.markdown` 导出目标与标注读取示例，重新打包样例 zip。补 1 项契约、4 项导出桥接与 2 项消息上限用例。§0.1 / §0.2 / §1.4 同步 |
| v1.8.0 | 2026-11-10 | 插件热重载与升级检查：新增 `lib/plugin-reload.ts`，安装、升级、回滚、卸载提交后注销全部用户插件、按拓扑序重建注册与沙箱宿主，并恢复资源启停与槽位配置；升级激活失败自动回滚 `previousVersion` 后再次重载，设置页补手动「重新加载插件」入口，`CapabilitiesSection` 订阅变更事件刷新资源列表。安装候选新增版本变化分类（升级/降级/同版本重装）、反向依赖阻断、发布者公钥变化阻断，以及信任等级下降、执行面变化、签名状态变化告警与依赖变化清单；`plugin-api` 导出 `compareVersions`，锁文件与 Rust `InstalledPlugin` 暴露 `dependencies`，回滚时与 `previousDependencies` 成对交换。补 4 项候选检查与 1 项 Rust 回滚依赖用例，三语目录同步。§0.1 / §0.2 / §9.6 / §12.3 / §12.4 / §13.2 / §16 同步 |
| v1.9.0 | 2026-11-10 | 新增 [PLUGIN_DEVELOPER_GUIDE.md](PLUGIN_DEVELOPER_GUIDE.md)：面向第三方开发者的边界清单、最小插件、manifest/贡献项/跨帧 provider/iframe 协议/权限/存储/打包签名/安装热重载/排错；修正 §4.3 中「`export.target` 尚未跨帧接入」的过期说明，与 v1.7.0 实现对齐 |
| v1.10.0 | 2026-11-11 | 新增 §0.3 基础设施优化批：能力试运行、仓库级更新检查、单插件重载、升级确认能力 / 技能差集、插件运行记录、TXT 影子 DOM 拖选恢复；均不改变跨帧协议与 manifest 契约。第二批（异步 provider v2、`sidebar.panels`、帧消息分片）保留设计。§0.1 补六项实现状态，§0.3.4 记录自动验证范围与未实测项；开发者指南补试运行 / 仓库级检查 / 单插件重载 / 运行记录说明 |
| v1.10.1 | 2026-11-11 | 回填实验清单里两项未落文的方案：§0.2 新增 #10 通用选区桥接（把选区/坐标到文档偏移收成 TXT/EPUB/PDF 共用的 `SelectionBridge`）与 #11 本地目录开发源（免 commit、仅开发构建）；修正 §13.2「热重载不做单插件替换」的过期表述，改为单插件重载与整包全量重建两条路径；§0.3.2 编号顺延为 12–14；§0.3.4 补同章重复短语按坐标择近的已知边界 |
| v1.10.2 | 2026-11-11 | 重新设计第二批：§0.4 定为本轮并行的本地目录开发源、帧消息分片、选区桥接收口（TXT/PDF，EPUB 留适配点）；§0.3.2 收窄为条件触发的异步 provider v2 与 `sidebar.panels`，帧消息分片前移；`action.translate` / `action.explain` 因并行改造明确延后 |
| v1.11.0 | 2026-11-11 | 第二批落地：本地目录开发源（`plugin_local_inspect` / `plugin_local_commit`、`source: {type:"local"}`、开发门控、不复制快照、卸载保留源码）；帧消息分片（`features: ["chunk"]`、60KB 分片、8MB / 4096 片 / 8 并发 / 10 秒清扫，未声明插件保持原上限）；选区解析收口（`resolveSelection` 统一 TXT 与 PDF，EPUB 与键盘 Shift 仍待接）。§0.1 补三行实现状态，§0.2 #7 / #10 / #11 更新完成度，§0.4 补验证范围与已知边界。`apps/desktop` 181 项、`packages/reader` 55 项、Rust 插件 21 项全绿 |
| v1.12.0 | 2026-11-11 | 第三批落地：只读能力面扩到 8 项（新增 notes / wiki / wiki.get / entities / mastery / review，统一分页与正文截断，空载荷按 `{}` 校验）；帧事件订阅桥（`events.subscribe` 1–16 个已登记主题、通用与作用域权限、`type:"event"` 转发、随帧释放）。§0.1 补两行实现状态，新增 §0.5，§10.2 / §10.3 补协议与能力清单。`apps/desktop` 199 项、`npx tsc --noEmit` 通过 |
| v1.12.1 | 2026-11-11 | `hello-frame` 升到 v1.4.0：面板补六项书籍级/跨书只读能力与 `events.subscribe` 演示（九个按钮），补 `data:read:*` 与 `events:subscribe` 权限；订阅应答按 `{ topics }` 读取。在开发构建中实测安装、版本展示、卸载与八项能力返回，订阅返回四个生效主题；事件投递仍未在应用内触发。Rust 示例插件用例改为从 manifest 读版本号，避免升版本即失败。§0.1 / §0.5 同步验证结论 |
| v1.12.2 | 2026-11-11 | 新增宿主层集成测试 `plugin-frame-host.test.ts`：用 esbuild 打包真实 `createFrameHost`（真实 broker / 事件桥 / core 总线，只桩桌面端数据与存储入口），验证 `ready → init（8 项能力）→ events.subscribe → 总线 emit → 帧收到 type:"event" → dispose 后停止投递`。应用内仍无法触发已订阅主题（生产端都在设置面板之外，导航即卸载面板），口径在 §0.1 / §0.5 写明。`apps/desktop` 200 项、`npx tsc --noEmit` 通过 |
| v1.12.3 | 2026-11-11 | `knowledge.processor` 与 `graph.layout` 完成宿主接线：新增 `builtin.knowledge-processor`（`processor.compile`，执行 `runCompilePipeline`）与 `builtin.graph-layout`（`layout.force`，输出簇心/力导参数与 2D 单帧推进），编译入口从注册表解析，3D/2D 概念图改读布局 provider；实验性 `runCompileGraph` 仍走独立运行时，不占槽位。D2、§0.1、§0.2 #9 与开发者指南槽位表同步。`apps/plugins` 21 项、`packages/learning` 168 项测试与 `npx tsc --noEmit`（desktop / plugins / learning）通过；图谱观感留待真机确认 |
| v1.12.4 | 2026-11-12 | 契约收缩与 EPUB 选区接线：删除长期没有消费者的三个 `SlotId`（`action.translate` / `action.explain` / `sync.provider`）、UI 挂载点 `sidebar.panels` 与贡献类型 `menuItems`（含 `MENU_LOCATIONS` / `MenuLocation` / `MenuItemContribution`），`SlotId` 13→10、UI 槽位 5→4、贡献类型 7→6；翻译与讲解由桌面统一翻译管线承载，同步留待四期原生能力。清单校验、类别推导、设置页资源标签、Rust `plugins.slots` 白名单与示例文档同步删除，`AnnotationToolbar` 的 `action.translate` / `action.explain` 是划词动作 id，不受影响。EPUB 选区接入统一解析入口：新增 `resolveBlockSelection`，同块选区按块内偏移取前缀 / 后缀并在块内重复词时定位到当前块，跨块退回原生 Range。契约 53 项、core 95 项、reader 59 项（新增 4 项 EPUB 用例）、desktop 200 项、plugins 21 项通过，`npx tsc --noEmit` 通过 |
| v1.12.5 | 2026-11-12 | 修复 v1.12.3 遗留的边界检查失败：`apps/desktop/src/lib/graph-layout.ts` 登记为三期适配层（只借用 provider 类型，实现由 `graph.layout` 插件注入）；`apps/plugins` 允许依赖 `@glossa/knowledge`（`knowledge.processor` 的执行实现与内置清单同包归属，依赖方向仍无环）；§1.5 与 `apps/plugins/README.md` 补齐 `knowledge/`、`graph/` 两个目录说明。`check:boundaries` 恢复通过；plugin-api 53 / core 95 / plugins 21 / reader 59 / desktop 200 项测试与 `tsc --noEmit` 通过 |
| v1.12.6 | 2026-11-12 | 补事件生产端并清点主题：在既有 `reading.opened` / `reading.chapterFinished` / `annotation.created` / `annotation.updated` / `mastery.changed` 之外，新增 `reading.bookFinished`（阅读到 99.9% 的一次性提示点）、`review.completed`（复习评分真正入账时，重复提交不重发）、`wiki.compiled`（编译发布成功后带版本与计数）；hello-frame 的订阅演示从无发点的 `wiki.updated` 换成 `wiki.compiled`。`wiki.updated` / `review.due` / `mastery.decayed` / `sync.*` / `agent.runFinished` 记为预留主题，等对应产品入口落地再发。`.gitignore` 排除 `extensions/plugins/*.glossa.zip`，防止打包产物被误提交（样例 zip 需重新打包才含新订阅） |
| v1.12.7 | 2026-11-12 | 文档清账并回收失效权限名：从 `KNOWN_PERMISSIONS` 删除随 `sidebar.panels` / 菜单面一起失效的 `ui:menu`、`ui:panel`（无任何消费者），架构文档与开发者指南的权限表同步删除，并补上此前漏列的 `storage:plugin` / `storage:sql`；修正 §3.1 Agent 清单示例（`apiVersion` 改为整数、`engines.glossa` 对齐 `>=0.1 <1`、去掉 `ui:panel`）；§0.1 选区行按 v1.12.4 的 EPUB 同块解析重写；§1.5 注明样例 zip 是打包产物、已 gitignore。全量复核：plugin-api 53 / core 95 / reader 59 / plugins 21 / desktop 200 项测试、`tsc --noEmit` 与 `check:boundaries` 通过 |
