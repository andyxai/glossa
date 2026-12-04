# 迭代过程文档

> 历史实施总览。以下阶段状态、提交和预留迁移号都属于各自的快照。新仓版本及当前 schema 见 [0.1 定版基线](../../releases/v0.1.0.md)和[架构地图](../../ARCHITECTURE.md#4-持久化与平台边界)。

本文及各期手册里的 `scripts/acceptance.sh`、`acceptance-phase*.sh` 和 `baseline-phase4.sh` 是原 `study-reader/glossa/` 的历史入口。新仓复查同类行为时运行[开发指南](../../DEVELOPMENT.md#2-检查入口)的公共检查和知识、学习专项。原批次路径见[历史证据索引](../README.md#旧证据路径与复现入口)。

- **定位**：把项目级基线拆成可独立开工的期与专项。项目级文档（[PRD](../../project/PRODUCT_REQUIREMENTS.md)、[TRD](../../project/TECHNICAL_REQUIREMENTS.md)、[PD](../../project/PRODUCT_DESIGN.md)、[PLUGIN_ARCHITECTURE.md](../../PLUGIN_ARCHITECTURE.md)）描述产品最终形态；本目录只记录“这一期做到什么、怎么验收、当前进度”。
- **分层**：项目级文档在 [project/](../../project/README.md)；本目录放分期、专项执行册、验收与进度台账。总索引见 [docs/README.md](../WORKSPACE-INDEX.md#2-文档体系与权威边界)。
- **口径**：范围与验收以分期文档为准；完成后回写项目级文档。跨期功能只在当期留接缝，不做半成品入口。
- **历史状态**（下块以 2026-11-09 的 `6eaf565`、schema 84 为起点，并包含后续 `e1b5a22`、schema 88 的对账）：
  - **一期**开发收口，自动检查全绿，出口 1/2/4/5/6/7/8 待人工验收；插件底座已于一期后期提前落地。
  - **二期**知识库需求/技术/计划 v0.44、代码主体已落地但仍有未完成项；P1 知识库释义（K-IN-08）已实现并完成实机走查，残余未实机项见二期 ACCEPTANCE §4.1；出口 3/4/5/9 待真机。
  - **三期**代码已收口、当时自动验收全绿，八条出口的人工/真机取证待执行。
  - **3.5 期**输入扩展代码已提交（`e82179f`）；11-08 追加长尾格式（`ccc8324`，迁移 80）与 Markdown 目录/合集导入（`6eaf565`，迁移 82）。`e82179f` 时 TS 409 项、Rust 140 项全绿；12 条出口的人工回归待执行，11-08 追加项未单独重跑 3.5 全量回归。
  - **3.6 期**阅读项目已提交（`6eaf565`，迁移 84）：一切皆项目、递归项目树与项目页；走查时 typecheck、TS 95 项、Rust 253 例全绿；10 条人工出口 7 通过、3 条部分覆盖（真实图片目录导入、系统文件对话框导入、≤760px 布局）。
  - **四期**W0 已提交（`6eaf565`）：S7-1 插件纯验签、S2-1 导出契约与二进制落盘、S2-2 Anki CSV、S2-3 Obsidian zip；2026-11-09 工作树追加 S2-4 Readwise CSV 与 S2-5 统计/共享导出对话框/JSON 回导入口（未提交），`acceptance-phase4.sh` 9/7/11 段通过（`runs/phase4-acceptance/20261109/`）。S0-1 已生成 v84 基线快照与八条出口签收底稿（`runs/phase4-baseline/20261109/`），人工/真机签收待执行，v69 历史快照不可得；同步、MCP、弱提醒、插件分发与 Worker 未开工、无出口证据。82–84 已落地后同步迁移原顺延为 **85**，但 85–88 已依次被导入来源、学习记录托管、trace、助手运行占用（2026-11-16 核对 `db.rs`），须重新取号（81 为空号，`migrate()` 会永久跳过）。
  - **知识层**K0–K5 已实现（`6eaf565`），`acceptance-knowledge.sh` 九段通过（2026-11-08，夹具 90/90）；K5-2 移动端只读、真实模型编译质量与 5 条查询人工复核仍待验收。
  - **学习质量**LQ-0～LQ-10 已实现（`6eaf565`），`acceptance-learning.sh` 通过（2026-11-08，TS 163 项 + Rust 定向 18 例）；真机 UI 走查与真实模型质量未覆盖。
  - **学习项目**（迁移 83）与**知识页**已实现（`6eaf565`），在 macOS 调试构建跑通主路径；新建对话框、手机 390、冲突/导图分段等未测，见 [learning-projects](../../project/learning-projects/README.md)、[knowledge-page](../../project/knowledge-page/README.md)。
  - **AI 运行时**已迁到 LangGraph + AI SDK（`6eaf565`）；M0 代码侧四项通过，M1/M2 图已实现并有本地效果批，真机门控两项待跑，见 [ai-runtime-m0-gate.md](../../project/architecture/ai-runtime-m0-gate.md)。
  - **移动端**适配方案已出（[MOBILE_ADAPTATION.md](../../project/MOBILE_ADAPTATION.md) v0.3），构建设施、前端平台识别与 M1 能力裁剪已落地（自动检查绿），真机走查与打包待跑。

## 分期总表

| 期 | 主题 | 一句话目标 | 核心范围 | 出口条件 | 文档 |
|---|---|---|---|---|---|
| 一期 | 阅读器 | 用户可以不打开其他阅读器读完一本 EPUB / PDF / TXT | 四端可构建（桌面三平台为功能全集，移动端按 [TRD §1.3](../../project/TECHNICAL_REQUIREMENTS.md#13-端能力基线) 为阅读子集）；书库与导入、EPUB/PDF/TXT 阅读、导航、搜索、标注与笔记、本地查词、阅读设置、导出与备份；插件契约冻结，插件宿主底座提前落地（锁文件、离线 zip 安装、iframe 沙箱、能力代理、插件存储） | 见 [一期出口条件](phase-1-reader/README.md#出口条件)；代码收口，人工出口待跑 | [phase-1-reader](phase-1-reader/) |
| 二期 | 知识库 | 读过的书能变成可检索、可追溯的 wiki | AI 网关、书内问答、统一助手、翻译与多源词典、知识库释义（P1）、md/docx 转换、PDF 重排（P2 后置）、单书编译、概念卡、图谱档 1、外部标注导入、稳定页码；插件底座消费与安装门槛（不再新建宿主） | 编译产物可溯源、可增量、可回退；问答默认带引用 | [phase-2-knowledge](phase-2-knowledge/) |
| 三期 | 学习闭环 | 检验、掌握度、复习转起来 | 选择题/简答、费曼、苏格拉底、章末关卡、掌握度模型、FSRS 调度、图谱档 2、读后理解地图、助手检验与写工具 | 一次完整"读→考→讲→复习"闭环可走通 | [phase-3-learning](phase-3-learning/) |
| 3.5 期 | 输入扩展 | 一组照片/板书与 Markdown/HTML/DOCX 能直接进书库 | 图片书导入与阅读、PDF 框选标注、页级笔记、Markdown/HTML/DOCX 原样导入与转 EPUB、格式能力画像、长尾格式、Markdown 目录导入与文件夹合集；原样文档占 migration 70，长尾格式占 80，合集占 82 | 图片书可看可标；文档可读；同组图片跨设备同 `book_id`；无文字能力入口有明确提示；代码已提交（`e82179f` + `ccc8324` + `6eaf565`），12 条人工出口待跑 | [phase-3.5-input](phase-3.5-input/)（含 [README](phase-3.5-input/README.md)、[PLAN](phase-3.5-input/PLAN.md)、[格式能力画像](phase-3.5-input/FORMAT-CAPABILITIES.md)） |
| 3.6 期 | 阅读项目 | 一个文件夹拖进来就是一个项目，项目内按真实目录层级展开 | 「一切皆项目」、`projects` + `project_nodes`、单书项目、递归文件夹导入、项目树页、删除收敛；占 migration 84 | 迁移后每本书都有项目；三层目录导入后树与源目录一致；阅读器返回仍在项目页；删除最后一本书后项目消失；已提交 `6eaf565`，10 条人工出口 7 通过 / 3 部分覆盖 | [phase-3.6-project](phase-3.6-project/)（含 [README](phase-3.6-project/README.md)、[PLAN](phase-3.6-project/PLAN.md)） |
| 四期 | 连接与开放 | 资产可同步、可带走、可被外部调用 | 多端同步、导出 target、MCP/CLI、弱知识提醒、助手多步任务；插件生态：签名分发、registry/git 来源、市场、Worker 执行面、移动端数据型插件导入 | 两设备冲突不静默覆盖；导出可回导；插件可受信安装与分发。W0 已提交（`6eaf565`），其余工作包无出口证据 | [phase-4-connect](phase-4-connect/)（含 [PLAN](phase-4-connect/PLAN.md)） |
| 支线 | TTS | 听读能力独立推进 | 引擎选型、逐词高亮、后台播放 | 不阻塞主线 | 见 TRD §13 |

迁移号：70 原样文档格式、71 知识库查词、72–73 助手运行时、74–77 知识层、78 学习质量、79 编译发布、80 长尾格式、82 合集（3.5 期）、83 学习项目、84 阅读项目（3.6 期）、85 导入来源、86 学习记录托管、87 运行时 trace、88 助手运行；当前 `SCHEMA_VERSION = 88`。**81 为空号且不可补写**：`migrate()` 只执行 `current < version` 的迁移，已被 84 版本打开过的库会永久跳过 81。四期同步**不能取 85**（已被导入来源占用），须重新取号；新增专项从 89 起（已被知识框架方案预留）按升序分配。编号总表见 [文档总索引 §3](../WORKSPACE-INDEX.md#3-数据与迁移)。

## 依赖与接缝

```
一期（阅读器）──► 二期（知识库）──► 三期（学习闭环）──► 3.5（输入扩展）──► 3.6（阅读项目）──► 四期（连接与开放）
      │                 │                 │                    │                    │
      └─ 锚点/标注/设置  └─ wiki/实体/检索  └─ 掌握度/复习队列    └─ 复用 PDF/EPUB 阅读与锚点  └─ 项目树留 AI 整理接缝
```

一期必须留下的接缝：

1. **锚定服务**：CFI + 文本回退 + PDF 页/框定位，二期编译与图谱直接复用。
2. **标注与笔记存储**：字段预留 `source`，二期导入外部标注时不改表结构。
3. **设置模型**：全局默认 + 单书覆盖两级，二期插件配置沿用同一套。
4. **检索接口**：书内 FTS5 封装为内部接口，二期加向量检索时不改调用方。
5. **格式、查词与导出槽位**：一期即用 `reader.format` / `action.lookup` / `export.target` 槽位注册内置实现，二期加 provider 与选择界面不改调用方。
6. **插件契约与宿主底座**：`packages/plugin-api` 一期冻结 manifest/槽位/权限/版本/错误语义并配契约测试；宿主底座（锁文件、离线 zip 安装、iframe 沙箱、能力代理、插件存储、资源级启停）已在一期后期落地，二期直接消费，不再新建宿主。

一期**未按原计划只冻结契约**：插件底座已提前交付，包括安装、卸载、回滚、启动加载与沙箱界面。仍未交付的是签名与信任分级、git/registry 来源、Worker 执行面、插件市场与移动端数据型导入，这些归四期；二期只补消费点与安装门槛。

## 跨期专项

- [Glossa 移动阅读与本地化技术方案](mobile-reading-experience/README.md) · 参考 ReadEra，覆盖外部提问、第三方搜索、文件导入、续读、书库与阅读控制、朗读、多语言和 Android 单包验收。

知识层（书级 wiki → 领域 wiki + 助手可管理的关联）横跨二/三/四期，不在上表单独占一期，按专项执行册推进：[README](knowledge-layer/README.md)（范围与起手点）、[TECHNICAL](knowledge-layer/TECHNICAL.md)（数据模型与协议）、[PLAN](knowledge-layer/PLAN.md)（22 个工作包、关键路径与进度台账）、[ACCEPTANCE](knowledge-layer/ACCEPTANCE.md)（波次验收）。

- 状态：K0–K5 已实现并提交（`6eaf565`），`acceptance-knowledge.sh` 九段通过（2026-11-08，夹具 90/90），证据在 `runs/knowledge-layer/20261108-eval/`。K5-2 移动端只读、真实模型编译质量与 5 条查询人工复核仍待验收。
- 迁移号：74–77 已落地；85 已被导入来源占用（2026-11-16 核对 `db.rs`），四期同步须重新取号（81 空号不可补写）。编号总表见 [文档总索引 §3](../WORKSPACE-INDEX.md#3-数据与迁移)。

学习质量（把复习、做题、章末的「再认 + 自评」升级为「提取 → 判定 → 证据」）是三期学习闭环的增强专项，同样不单占一期，按 [README](learning-quality/README.md)、[DESIGN](learning-quality/DESIGN.md)、[PLAN](learning-quality/PLAN.md)、[ACCEPTANCE](learning-quality/ACCEPTANCE.md) 推进。

- 范围：回忆判定与保守评分、交错与变式、错题归因与复测、章末先总结、用户自己的定义/例子、把握度校准；不加新页面，不换 FSRS。
- 状态：LQ-0～LQ-10 已实现并提交（`6eaf565`），`acceptance-learning.sh` 通过（2026-11-08，TS 163 项 + Rust 定向 18 例），证据在 `runs/learning-quality/20261108/`。真机 UI 走查与真实模型质量未覆盖。
- 迁移号：78 已落地；不与知识层争号。
- 边界：领域掌握与领域复习归知识层 K4，思维导图归 K1-4/K3-5，本专项只改概念级证据与题目级复测。

知识框架（章节知识骨架 ChapterRecord）在书级 wiki 之下再下沉一层：每章产出一份机器可读记录（论点、结构、关键点、概念归属、带证据的关系），图谱/检索/出题/复习统一从它派生，LLM 只补 body 关系与自然语言表述。

- 文档：[knowledge-framework/TECHNICAL_DESIGN.md](knowledge-framework/TECHNICAL_DESIGN.md)。
- 状态：v0.2 设计稿，**未施工**；预留迁移 89–90。
- 边界：记录是书内层，领域是跨书层；不替换知识层 K0–K5，也不改 FSRS 与阅读器行为。`Related` 只作为 L0 的一条可选输入，不作为通用书籍结构假设。

### 未单独立期的已实施能力

| 能力 | 状态 | 文档 | 迁移 |
|---|---|---|---|
| 学习项目（学习页总览 → 项目 → 书/章节） | 已实现并跑通 macOS 主路径（`6eaf565`） | [learning-projects](../../project/learning-projects/README.md) | 83 |
| 知识页（导航“知识”，图谱优先，领域作筛选） | 已实现并跑通图谱/领域/检索（`6eaf565`） | [knowledge-page](../../project/knowledge-page/README.md) | 无 |
| 三视图顶栏、整页设置、≤760px 响应式、i18n 四语种 | 已随 `e82179f` 提交 | PRD F-IN-20、[phase-3.5 PLAN](phase-3.5-input/PLAN.md) | 无 |
| 竖排/RTL 插件预设槽位 | 已随 `5a63c70` 提交；真机/滚动/移动端未验 | [PLUGIN_ARCHITECTURE](../../PLUGIN_ARCHITECTURE.md) | 无 |
| AI 运行时迁到 LangGraph + AI SDK | 已随 `6eaf565` 落地；真机门控两项待跑 | [AI 运行时设计](../../project/architecture/ai-runtime-design.md)、[ADR 0002](../../project/adr/0002-ai-runtime-langgraph.md) | 72–73 |

### 后续开工顺序

| 波次 | 可开工内容 | 前置 | 说明 |
|---|---|---|---|
| A | 四期 W0 余项：S0-1 八条出口人工签收、S0-3 双引擎夹具、S0-4 ADR；S2-4/S2-5 真实导出/导入验证 | 无 | S0-1 的 v84 基线快照与签收底稿已生成，v69 历史快照不可得；S1 同步仍等钥匙串前置；原定的 85 已被导入来源占用，同步迁移须重新取号 |
| B | 移动端真机打包与排版验收；3.5 的 12 条人工出口 | Android 工具链可用；iOS 需 Xcode | 不阻塞桌面主线，但阻塞“三端可构建”口径 |
| C | 知识层 K5-2 移动端只读、真实模型编译质量；学习质量真机走查 | 真机与在线/本地模型 | 属专项验收缺口，不是新功能 |
| D | 四期 S1 同步（取号待定，不能用 85）→ S3/S4/S5/S6 | S1-1 同步迁移落号并落地；Windows/Linux 钥匙串真机验收（代码已补、只过编译级交叉检查） | 保持升序；81 已空号，不回收 |

同一波次内仍按各专项 PLAN 的文件所有权切并行；`db.rs` 与 `learning.rs` 不设双所有者。

## 与总纲的差异登记

| # | 原总纲 | 现口径 | 原因 |
|---|---|---|---|
| 1 | 一期含"书内直答"（F-AI-01，P0） | 顺延到二期开头 | 先保证阅读体验达标；AI 依赖网关、成本与溯源，放二期更稳 |
| 2 | PDF/TXT 阅读在二期（F-IN-09/10） | 前移到一期 | 阅读器完整性：缺 PDF/TXT 不能算"阅读器做好" |
| 3 | 词典在二期以插件形态提供（F-IN-15） | 一期内置本地词典，但即走 `action.lookup` 槽位；二期加多 provider 与设置界面 | 查词是阅读刚需；槽位一期冻结可避免二期返工，宿主仍在二期 |
| 4 | 备份/恢复在二期（F-SD-08） | 前移到一期 | 本地数据安全属于阅读器底线 |
| 5 | 一期卖点"划词就能问" | 一期卖点改为"读得舒服、划线即存、查词不打断" | 与第 1 条一致；学习卖点从二期开始 |
| 6 | PDF→EPUB 重排在总纲列三期（F-IN-13） | 移到二期后置（P2，不阻塞出口） | 输入能力随知识库一期可用；仍限桌面，质量不达标不发布入口 |
| 7 | 无障碍/国际化在总纲列二期（F-IN-18） | 一期先做键盘与对比度 AA，二期补国际化与 e-ink | 阅读器验收需要可访问性底线；i18n 与 e-ink 不阻塞一期出口 |
| 8 | 一期只冻结插件契约、不建宿主（R-13） | 宿主底座已在一期后期交付：锁文件、离线 zip 安装/卸载/回滚、sandbox iframe、能力代理、插件存储、设置页启停 | 安装与沙箱是平台能力，早交付让二期直接消费；签名、Worker、市场仍未交付 |
| 9 | 插件市场在总纲列三期；二期 P2 含"市场与签名分发" | 签名验证/信任门槛留二期 P1（公开安装前必须）；市场、registry/git 来源、Worker、移动端数据型导入移至四期 | 三期主题是学习闭环，市场属于分发与开放；安全门槛是开放安装的前提，不与市场同批 |
| 10 | 平台范围：macOS/Windows 桌面验收 + iOS/Android 冒烟 | 2026-11-07 起桌面三平台 macOS/Linux/Windows 为功能全集；iOS/Android 以阅读学习为主，端上不跑本地模型，AI 只接在线 API，查询只用 FTS5 关键词；移动端构建不编入 ONNX Runtime 与模型权重 | 用户定平台口径；技术唯一口径见 [TRD §1.3](../../project/TECHNICAL_REQUIREMENTS.md#13-端能力基线)。Windows/Linux 钥匙串、移动端 Keychain/Keystore、AI 与本地推理的构建特性拆分、Linux 发布与三平台全量验收需补，不回改已签收的一/二/三期记录。**移动端范围已被第 11 条取代** |
| 11 | 移动端范围：2026-11-07 定的「能力尽量全，只砍本地模型与向量化」 | 2026-11-13 回摆为「桌面三平台先做全，移动端只留阅读 + 轻量问答」：学习域（复习/测验/费曼/苏格拉底/校准/学习项目）与知识生成（编译/图谱）整块砍掉，知识域降为只读浏览，翻译只留划词与按章；裁剪方式是入口不出现而非置灰。iOS 暂缓（分发需开发者账号 + App Store 审核），Android 为移动端首版出口 | 用户定口径；取代第 10 条的移动端部分，桌面全集口径不变。唯一口径见 [TRD §1.3](../../project/TECHNICAL_REQUIREMENTS.md#13-端能力基线)（v0.4.5），实施见 [MOBILE_ADAPTATION.md](../../project/MOBILE_ADAPTATION.md)（v0.3，M1 已施工）。领域包 JSON 导出/导入已实装（`knowledge_pack.rs`），移动端只读浏览不依赖四期；未实装的是书级 zip 知识包。不回改已签收的一/二/三期记录 |

## 未排期新增需求（待拍板）

| 需求 | 内容 | 状态 |
|---|---|---|
| F-IN-20 界面多语言 | 首批中简/中繁/英/日；语言注册表覆盖 11 个标签，其余语种补文案目录 | 首批四语种已落地：中文源键 + `zh-Hant`/`en`/`ja` 目录，运行时切换，应用外壳、书库、阅读器、设置与学习/知识库/助手/测验面板均已迁移；日期/数字按 locale 格式化，英文计数文案已按 `Intl.PluralRules` 分单复数；插件握手下发界面语言与方向，内置插件名在渲染处翻译。测试锁定 key 覆盖（含标签表字段）、占位符一致与单复数选择。RTL 方向已接入，阿语目录与镜像样式待补；插件清单文案命名空间、Rust 技术错误串仍待补 |
| F-IN-21 多语言翻译 | LLM 单引擎（云端或本地模型）；划词 / 按章 / 全文三种形态 | 已排入二期（K-IN-02），见 [phase-2](phase-2-knowledge/) |
| F-IN-22/23 外部导入源 | Git 仓库、网盘导入 | 已记录，未排期 |

以上除 F-IN-21 外均为 PRD v0.3 新增，不进当期范围；拍板落期后先改对应分期文档再开工。

## 分期规则

1. 每期有独立 DoD，未过不出期。
2. 当期只做当期范围；未开放功能可以占位，但必须明示"未开放"，不做假功能。
3. 一期不使用网络：所有已交付功能离线可用，验收时抓包确认零请求。
4. 数据 schema 变更必须带迁移与回滚；分期升级不得丢用户标注。
5. 范围变化先改分期文档，再回写总纲，并在两侧变更记录登记。
6. 提前落地的能力不重复立项：后续期只列消费、验收与缺口补齐，不计入新建工作量；若因此改变档位，须同步更新该期 PLAN 与估算。

## 更新记录

| 日期 | 变更 |
|---|---|
| 2026-11-04 | 一期状态改为开发收口、待人工出口；插件宿主底座提前落地，二期不再新建宿主；插件市场/来源/Worker/移动端导入归四期，签名门槛留二期；新增差异登记 8–9 与提前落地规则 |
| 2026-11-05 | 二期状态更新为代码主体已落地、仍有未完成项；三期从纲要升级为开发计划 v0.1（[PLAN.md](phase-3-learning/PLAN.md)），明确 S0–S5、66.5 人日 P0、并行波次与 14 个待定项 |
| 2026-11-06 | 四期从需求/技术文档升级为可开工计划（[PLAN.md](phase-4-connect/PLAN.md)）：S0–S8、74.5 人日 P0、并行波次、文件所有权、13 个待定项与九条出口映射；含备份恢复同步身份隔离；未开工 |
| 2026-11-06 | 新增 3.5 期输入扩展（[PLAN.md](phase-3.5-input/PLAN.md)）：图片书 → PDF、Markdown/HTML/DOCX → EPUB、PDF 框选与页笔记；16 人日 P0；不改 schema，不占用四期 migration 70；未开工（该口径已被下方 2026-11-06 落地记录取代） |
| 2026-11-06 | 3.5 期补充[格式能力画像](phase-3.5-input/FORMAT-CAPABILITIES.md)：format / origin / profile 三层模型，来源 sidecar 统一为 `origin.json`；新增 I0-2，计划升至 17 人日、12 条出口；未开工（该口径已被下方 2026-11-06 落地记录取代） |
| 2026-11-06 | 二期新增 P1 知识库释义（K-IN-08）：复用查词与实体/概念卡/wiki 表，`lookup.knowledge` provider + `knowledge_lookup` 命令，migration 71 仅增检索结构；不调用 LLM、不阻塞二期出口；S6 5–6 人日，已立项未开工 |
| 2026-11-06 | 二期 K-IN-08 知识库释义实现收口（S6-1~S6-4）：`knowledge_lookup` 五级检索、`lookup.knowledge` provider（order 5）、来源「全部」聚合、知识字段渲染与跨书跳转；migration 71 仅索引；typecheck / TS 18 项 / Rust 127 项 / `acceptance-phase2.sh` 通过；UI 实机与三期脚本未跑 |
| 2026-11-06 | 二期 K-IN-08 实机走查收口（S6-5）：ACCEPTANCE §4.1 逐项执行，6 项通过、2 项部分、1 项未实机、1 项代码核对；修复 wiki 结果重复与跨书跳转丢目标；typecheck、TS 329 项、Rust 131 项与两期验收脚本全绿 |
| 2026-11-06 | schema 编号顺延：70 已被 3.5 原版文档格式迁移占用、71 已被知识库查词索引占用，四期同步迁移由 70 改为 72；四期文档已补编号说明，三期脚本断言已是 `>= 69` |
| 2026-11-06 | 3.5 期代码落地（工作树未提交）：图片书导入与阅读、PDF 框选与页笔记、Markdown/HTML/DOCX 原样导入与转 EPUB、能力画像与来源徽标；`books.format` 扩到六种（migration 70），`SCHEMA_VERSION = 71`。自动检查 `npm run typecheck` 通过、`npm test` 329 项全绿；Rust 用例本轮因本机 Xcode 许可未复跑；12 条出口人工回归待跑 |
| 2026-11-06 | 工作树另有未归档界面改版：`AppHeader` 三视图导航、整页设置、桌面/手机排版切换与 ≤760px 响应式、阅读器与翻译链路重构；尚未写入任何分期范围，待确认归属后补文档 |
| 2026-11-07 | 平台口径定稿（差异登记 10）：桌面三平台 macOS/Linux/Windows 为功能全集且功能对齐；iOS/Android 以阅读学习为主，端上不跑任何本地模型，AI 只接在线 API，查询只用 FTS5 关键词。TRD 新增 §1.3 端能力基线作为唯一口径，PRD/设计文档改为引用；移动端构建不得编入 ONNX Runtime/模型权重，需拆分 AI 与本地推理编译特性。Linux 钥匙串与全量验收列为待补缺口 |
| 2026-11-07 | 移动端适配开工：Cargo 特性拆为 `ai` / `local-infer`，桌面 `tauri:dev`/`tauri:build` 用 `ai,local-infer`，新增 `tauri:android:*` 只用 `ai`；前端新增 `isMobileShell`/`isDesktopShell`，移动壳不读桌面窗口排版、不探测本机 Ollama、不展示桌面窗口/本地向量/本地模型服务商选项，补安全区适配。方案与缺口见 [MOBILE_ADAPTATION.md](../../project/MOBILE_ADAPTATION.md) |
| 2026-11-07 | 更正二期文档口径：本地 embedding 不是「暂缓/未实现」，`embedding.rs` 已在工作树完整落地（仅桌面，`local-infer`），真机下载、索引与召回验收未跑；`infer.rs` 仍为状态桩，OCR 未就绪。二期 ACCEPTANCE 的历史记录保留，性能与内存项由「不适用（未实现）」改为「待实测」 |
| 2026-11-07 | 工作树整体提交（`e82179f`，180 文件）：3.5 期输入扩展、三视图顶栏/整页设置/手机排版、i18n 四语种、本地 embedding、AI 首启引导与 AI 稳定性改动一并入库；复跑 typecheck、TS 409 项、Rust 140 项与两期验收脚本均通过，日志在 `runs/phase2-acceptance/20261107/` 与 `runs/phase3-acceptance/20261107/`。3.5 的 12 条人工出口仍未跑 |
| 2026-11-07 | 新增跨期专项「知识层」执行册 [docs/iterations/knowledge-layer/](knowledge-layer/README.md)：书级 wiki 契约收敛、领域对象与领域 wiki、助手 changeset、冲突与领域掌握度；22 个工作包约 80 人日，占迁移 74–77（72–73 已被助手运行时占用），四期同步迁移顺延为 80；设计完成、未开工 |
| 2026-11-07 | 新增跨期专项「学习质量」执行册 [docs/iterations/learning-quality/](learning-quality/README.md)：回忆判定与保守评分、交错与变式、错题归因与复测、章末先总结、用户定义/例子、把握度校准；11 个工作包约 23 人日，占迁移 78（须在知识层 74–77 之后合并）；设计完成、未开工 |
| 2026-11-07 | 四期迁移编号由 72 改为 80：72–73 助手运行时、74–77 知识层、78 学习质量已占用，79 预留；四期 README/REQUIREMENTS/PLAN/TECHNICAL 的编号说明、S1-1、出口与基线快照同步更新 |
| 2026-11-08 | 四期开工 W0：S7-1 插件包纯验签落地（`plugin_trust.rs` 9 例、全量 Rust 224 例，新增 `ed25519-dalek 2.2.0`/BSD-3-Clause），S0-2 的 `acceptance-phase4.sh` 骨架与 `accept:phase4` 可跑；核对代码已到 `SCHEMA_VERSION = 79`（79 被编译发布占用），同步迁移保持 80；无出口证据，未提交 |
| 2026-11-08 | 四期 S2-1 落地：`export-contract.ts` 扩展 `binary/renderBinary/stats`、base64 与 64 MiB 校验；`write_binary_file` + `.partial` 原子写；旧 target 不变；TS 6 例、Rust 4 例，全量 Rust 226 例通过；三种格式与 `stats()` 对话框留在后续工作包 |
| 2026-11-08 | 四期 S2-2 落地：`export_formats.rs` 生成 Anki CSV（指令行、三列、HTML/CSV 转义、`glossa::`/`type::`/`color::` 标签、空导出仍合法），`render_export` 接 `anki`，前端注册 Anki target；4 例通过，全量 Rust 230 例；真实 Anki 导入与导出对话框统计待后续 |
| 2026-11-08 | 四期 S2-3 落地：`render_obsidian_zip` 生成 vault zip（`_index.md`、每书每章 Markdown、frontmatter 逐条字段、重名后缀、未分章、deflate UTF-8），`render_export` 接 `obsidian` 并返回 base64 + 条数，前端新增 `decodeBase64` 与二进制 `count`；导出格式 8 例、全量 Rust 234 例；真实 vault 打开待验证 |
| 2026-11-08 | 长尾格式接通把迁移号推到 80（`SCHEMA_VERSION = 80`，重建 `books` 表扩展 format 白名单）；四期同步迁移再由 80 顺延为 81，README/PLAN/TECHNICAL/REQUIREMENTS 与知识层编号说明同步更新 |
| 2026-11-08 | 新增 3.6 期阅读项目（[README](phase-3.6-project/README.md)、[PLAN](phase-3.6-project/PLAN.md)）：一切皆项目、`projects` + `project_nodes`、递归文件夹导入、项目树页与删除收敛，10 人日 P0；设计完成并开始实施 |
| 2026-11-08 | 3.6 期阅读项目代码实施完成：迁移 84（83 让给并行学习项目）、单书项目自动补建、递归导入、书库项目化与项目树页；typecheck 通过、Rust 251 例通过、项目派生 5 条通过，10 条人工出口待跑 |
| 2026-11-08 | 3.6 期走查收口：补项目树内单本书删除入口与项目化筛选空态文案；修复删书后项目节点残留（外键 `ON DELETE SET NULL` 先于清节点触发，改为先删节点、再删书并逐层剪空目录，新增 1 条 Rust 回归测试）；`npm test` 95 项、Rust 253 例、typecheck 全绿；人工出口 7 通过 / 3 部分覆盖（真实图片目录导入、系统文件对话框导入、≤760px），详见 [PLAN §7.3](phase-3.6-project/PLAN.md#73-人工出口走查2026-11-08) |
| 2026-11-09 | 文档与代码基线对齐（`6eaf565`、`SCHEMA_VERSION = 84`）：知识层 K0–K5、学习质量 LQ-0～LQ-10、学习项目（83）、阅读项目（84）、知识页、AI 运行时与四期 W0 均已提交；更新分期状态、迁移总表、专项开工顺序，并新增 [文档总索引](../WORKSPACE-INDEX.md)。历史“未开工”记录保留不改写 |
| 2026-11-13 | 平台口径回摆（差异登记 11，取代 10 的移动端部分）：桌面三平台先做全，移动端只留阅读 + 轻量问答。学习域与知识生成整块砍掉、知识域降只读、翻译只留划词与按章，裁剪方式改为「入口不出现」；iOS 暂缓、Android 为首版出口。TRD 升 v0.4.5 重写 §1.1/§1.3，MOBILE_ADAPTATION 升 v0.2 重写目标/分层/验收/排期（14–21 人日降为 9–14）。同时登记两处实现与文档不一致：平台门控实际是 UA 正则而非 capability 表；知识编译守卫用 `isDesktop()` 在移动壳失效，移动端仍能发起编译 |
| 2026-11-15 | 桌面 Windows/Linux 钥匙串补齐：Windows 走 Credential Manager（`CredWriteW`/`CredReadW`/`CredDeleteW`，2560 字节上限显式报错不截断），Linux 走 Secret Service D-Bus（`secret-service` 5.2，Dh 加密 + 纯 Rust crypto，无 OpenSSL），无密钥环时明确报错不降级明文。验证只到编译级：仓外 scratch crate 交叉 `cargo check` 通过（`x86_64-pc-windows-msvc` / `x86_64-unknown-linux-gnu`），macOS 与 `--features ai` 检查 0 错误；两平台均无真机与密钥环守护进程，运行时行为未验 |
| 2026-11-15 | 移动端 M1 能力层施工完成，2026-11-13 登记的两处不一致均已消除：能力表收口到 `src/lib/capabilities.ts`（八个布尔位，渲染用 `!isMobileShell()`、执行守卫用 `isDesktopShell()`）；主导航砍「学习」且任何入口落到学习页改回书库；知识页/领域页只读，图谱 2D/3D 与冲突 tab 不渲染；助手「练/写/办」三组不渲染、工具表去掉 5 个学习与编译工具；全文翻译/云盘导入/观测面板入口移除；设置功能目录去掉学习模块与编译条目；Rust 侧 `reject_on_mobile` 拒绝编译与领域包导出（导入保留）。随后用浏览器内假壳 + CDP UA 覆盖做移动/桌面双向渲染走查，补掉四处静态审计漏口：首启 AI 引导弹窗（Ollama 安装与本机模型推荐）、领域「掌握度」子页（并实测 `domain_mastery_view` 未被调用）、领域详情概览/书单/概念/页面四处空态文案、助手「下一步该复习什么」快捷提问。typecheck 0、TS 984 通过、`cargo check --features ai` 0 错误；假壳走查只验渲染分支不验真机，真机裁剪走查与桌面回归未跑。MOBILE_ADAPTATION 升 v0.3 |
| 2026-11-16 | 新增跨期专项设计稿「章节知识骨架」[knowledge-framework/TECHNICAL_DESIGN.md](knowledge-framework/TECHNICAL_DESIGN.md)：每章一份 `ChapterRecord`（论点/结构/关键点/概念归属/带证据关系），图谱、检索、出题、复习统一从它派生；L0 纯代码骨架 + 重要性优先 LLM 补 body 关系；预留迁移 89–90，切片 S0–S6，**未施工**。同期核对 `SCHEMA_VERSION = 88`，85–88 已被导入来源/学习记录/trace/助手运行占用，四期同步迁移须重新取号（原文「顺延 85」已失效） |
| 2026-11-16 | 新增发布层 `glossa/scripts/release.mjs`（零依赖，`node scripts/release.mjs [--platform …] [--skip-build] [--force]`）：跑 Tauri 生产打包 → 把交付物**复制**到 `glossa/releases/<版本>/<平台>/`（glossa 是独立发布单元，产物留仓内并已 gitignore；`target/` 仍只是构建缓存，`cargo clean` 不再毁掉已发布的包）→ 校验 → 写 manifest（commit、是否 dirty、features、时间、sha256、架构、签名）。过程中修掉三个真实缺陷：① Tauri 只给二进制做 linker adhoc 签名，塞进 Resources 后没重签，`codesign -v` 报 `code has no resources but signature indicates they must be present`（已安装版因安装环重签过才通过），发布件按需 adhoc 重签后 `valid on disk`，`target/` 原件不动；② create-dmg 失败残留的 `rw.<pid>.*.dmg`（137MB 读写中间态）以 `.dmg` 结尾被当成交付物，导致「dmg 缺失」判据失效，改为收集前清理 + 收集时过滤；③ dmg 因 Finder 自动化权限 `-1743` 失败时整轮 exit 1，改为「`.app` 已产出、dmg 待权限」的 partial 收口。另加：已发布目录默认拒绝覆盖（需 `--force`，失败记录允许重跑）、移动端符号门槛（`unzip -l` 扫 libonnxruntime/tokenizer/`.onnx`/models）、android 构建带 `local-infer` 直接拒绝、manifest 记 `commitDirty` 与 `sourceMtime`。验证：macOS 真构建跑通，发布件 `codesign -v` 通过、前端 asset hash 与本轮 dist 一致（`index-1MGoAhEn.js`）、19 个文件与可执行位复制忠实、覆盖守卫与 gitignore 生效、两轮 sha256 一致；现有 APK 只读扫描 0 命中（native 仅 `libglossa_lib.so`）。**未做**：dmg 仍缺权限（系统设置 > 隐私与安全性 > 自动化，Qoder → Finder）；Windows/Linux 无本机工具链，脚本按扩展名收产物但未实跑；android 发布路径未端到端跑（M0 真实 NDK 未做，现有 APK 是 11-6 旧包、早于 M1 裁剪，故未发布）；Developer ID 签名/公证与 universal 二进制未做，只在 manifest 报状态 |
