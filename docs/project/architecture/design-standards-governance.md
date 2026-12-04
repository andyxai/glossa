# 设计标准与治理机制技术方案

- 版本：v1.1（2026-11-21）
- 状态：两批施工完成、检查门已生效；观感/裁决类确认项见 §9，设计走查（人工出口）待用户执行
- 关联：[PRODUCT_DESIGN.md](../PRODUCT_DESIGN.md)（视觉与交互规范正文）、[DEVELOPMENT.md](../../DEVELOPMENT.md) §2（检查入口）、[PLUGIN_ARCHITECTURE.md](../../PLUGIN_ARCHITECTURE.md)（插件契约）
- 适用仓库：glossa（apps/desktop、packages/*、extensions/plugins）

本文回答三个问题：标准固定在哪里、靠什么机制保证没人绕开、发现新标准时怎么把它固定下来。存量清理的施工计划附在 §6。

---

## 1. 背景：问题不是「没设计」，是「设计无治理」

设计文档（PRODUCT_DESIGN.md v0.1.7）有完整的信息架构、色彩 token、字体规则；顶层导航「书房/书库/学习/知识」与文档 §2.2 一致。但设计基线停在一期（2026-11-09），之后二/三/3.5 期、插件化、助手、观测面板的界面各自生长，文档规则没有强制手段。2026-11-21 对代码的实测清点：

| 偏差 | 实测证据 | 违反的标准 |
|---|---|---|
| 字号刻度过密 | styles.css:24-34 定义 11→24px 共 11 档、每档差 1px；另有 16 处字面量字号（25/26/27/28/30/34/38/44px、0.6875rem 等） | §3.3 只给了 12/13/14 + 标题 20/23/32 几档 |
| 宋体越界 | 16 个组件 CSS 把 `var(--serif)` 用在 UI 标题：assistant.css:57、notes.css:43、domains-panel.css:27、learning-workbench.css:110 等 | §3.3「宋体只用于阅读正文、书名封面与引文符号」 |
| 中文字距 | 组件 CSS 中非零 letter-spacing 共 39 处（assistant.css:60、notes.css:46、learning-view.css:47 等） | §3.3「不使用字距拉开的中文标题」 |
| 等宽字体私拼 | `--mono` 未定义；至少 4 种不同的 mono 栈各自硬拼（observability.css:523、ai-onboarding.css:177、licenses.css:54、domains-panel.css:59） | §3.3 规定统一 mono 栈 |
| 颜色绕开 token | 组件 CSS 中 63 处硬编码 hex（styles.css 之外） | §3.2 色彩 token 体系 |
| 设置分区脱节 | sections.tsx 实际为「学习/语义检索/语言/翻译/阅读工具/通用/AI 服务/能力与插件/观测与评测」，开发者项与用户项平级 | §2.2 定为「阅读/学习/AI/插件/数据/同步/外观/关于」 |
| 浮层各造一套 | 14 个 Dialog + 13 个 Panel/Popover 各自实现头部/关闭/遮罩；Reader.tsx 3857 行内含 13 个浮层开关，App.tsx 1222 行再管一批 | §2.3 阅读器结构、§3.8 组件清单 |
| 插件侧无字体契约 | frame 握手协议 FrameTheme（plugin-api/src/protocol.ts:55-63）只传 7 个颜色值，无字号/字体/间距通道 | 插件 UI 应与宿主同一套视觉语言 |

根因四条：

1. **刻度太细给了随意性**——11 档字号里 13/14/15/16/17px 人眼不可分辨，每个组件都在「合法地」随手挑一档。
2. **规则只写在文档里**——仓库有 prettier、tsc、架构边界、token 对比度等机器检查（scripts/check-all.sh），唯独设计规则没有任何一条被机器执行。
3. **没有共享组件层**——每个面板/弹窗重复造头部与关闭行为，形态必然漂移。
4. **验收不查设计**——各期验收口径是功能出口 + 测试数；设计文档 11-18 被加注「原型不作为界面已验收的证据」，设计侧没有验收环。

## 2. 目标与验收口径

目标一句话：**存量偏差清零；增量偏差在检查门直接失败；标准只有一个事实源，且有一条让新标准「顺手就固定下来」的通道。**

| 验收项 | 现状（2026-11-21 实测） | 目标 |
|---|---|---|
| 组件 CSS 字面量字号 | 16 处 | 0 |
| UI 标题宋体 | 16 个文件 | 仅白名单内的阅读/封面/引文选择器 |
| 非零 letter-spacing | 39 处 | 仅白名单内的英文装饰类 |
| 组件 CSS 硬编码颜色 | 63 处 | 0（透明叠加用 color-mix 引用 token） |
| mono 字体栈 | ≥4 种私拼 | 1 个 `--mono` token |
| 字号档位 | 11 档 + 字面量 | 7 档 + 具名语义 token |
| 设计检查门 | 无 | check-design 进 check-all.sh，违例即失败 |
| 新浮层复用原语 | 无原语 | 新文件强制，存量按基线豁免并逐步清零 |
| 每期验收 | 无设计出口 | 增加「设计走查」出口（§4.4） |

## 3. 标准层：每条标准固定在哪

原则：**标准值只允许有一个定义点，业务代码只消费、不定义。** 事实源分布如下：

| 标准类别 | 唯一事实源 | 消费方 |
|---|---|---|
| 字号/字体/颜色/阴影 token | apps/desktop/src/styles.css 的 `:root`（含暗色覆盖） | 全部组件 CSS、TSX、主题插件、frame 插件 |
| 组件形态（头部/弹窗壳/工具条/空态） | apps/desktop/src/components/ui/ 原语（§3.2 新建） | 全部面板与弹窗 |
| 信息架构（一级入口/设置分区/浮层层级） | PRODUCT_DESIGN.md §2 | 导航、设置、阅读器 |
| 机器可判定的使用规则与白名单 | scripts/lib/design-rules.mjs（检查器内置） | check-design 检查门 |
| 界面文案与术语 | PRODUCT_DESIGN.md §1.4 + 本文 §3.4 术语表 | 所有 t() 文案 |
| 标准变更记录 | 本文档 §8 台账 | 每次标准新增/修改 |

### 3.1 视觉 token 标准（CSS 层）

**字号：11 档收敛为 7 档。** 通用刻度只保留可分辨的档位；超出刻度的大字号（首页时钟、统计数字等）必须以具名语义 token 定义在 styles.css 并写注释说明用途——「例外」也是标准的一部分，不允许散落在组件里。

| 新 token | 值 | 用途 | 旧档映射（施工时全量替换） |
|---|---|---|---|
| --text-xs | 12px | 元信息、标签 | 2xs(11)→xs；xs 保留 |
| --text-sm | 13px | 次级正文、表格 | sm 保留 |
| --text-base | 14px | 界面正文 | base 保留；md(15)→base |
| --text-lg | 16px | 面板小标题、强调正文 | lg 保留；xl(17)→lg |
| --text-xl | 20px | 面板/页面标题 | 2xl(18)→xl；3xl(20)→xl |
| --text-2xl | 24px | 大标题、统计数字 | 4xl(22)→2xl；5xl(24)→2xl |
| --text-3xl | 32px | 展示级大字 | 字面量 25-38px 默认归此档 |

字面量 44px（首页时钟类）与个别展示尺寸：施工时逐个认定为语义 token（如 `--home-clock-size`）或归 32px 档，认定结果记入 §8 台账。旧 token 名不留别名——单仓内部工具，同一提交内全量替换即可。

**字体：三个 token，边界明确。**

- `--sans`：一切界面文字（含所有标题）。
- `--serif`：只允许出现在白名单选择器——阅读正文（reader 内容区）、书名封面、引文块。白名单初始清单在施工第一步从现有 16 个文件中甄别登记，其余一律改 `--sans`。
- `--mono`（新增）：`"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace`。替换全部私拼栈。

**字距：** 组件 CSS 默认禁止非零 letter-spacing；确需字距的英文装饰类（如 overline 小标签）登记进白名单（文件 + 选择器），中文标题一律不加字距。

**颜色：** 组件 CSS 禁止 hex/rgb/hsl 字面量；只允许 `var(--token)` 与 `color-mix(in srgb, var(--token) N%, transparent)` 形式的透明叠加。现有 63 处 hex 逐个映射到既有 token；确属新语义的（如某状态色）在 styles.css 新增 token 并记台账。暗色主题同步补值，contrast-check.py 的配对表随之扩充。

**间距/圆角/阴影：** 标准值维持 PRODUCT_DESIGN.md §3.4（间距 4/8/12/16/24/32/48；圆角 6/8/12/14/16/999；阴影两档）。本期只固定标准值并纳入走查，不进机器硬检查——全量替换间距字面量改动面过大，收益低于字体/颜色四项，列为后续可选批次。

**token 定义权：** 组件 CSS 不得定义与 styles.css 全局 token 同名的自定义属性（防止局部影子覆盖）；组件局部辅助变量允许，但不得承载全局语义。主题插件只能按既有 palette 契约覆盖 token 值（hello-theme manifest 的 contributes.themes.palette 路径），不得新增语义名。

### 3.2 组件原语标准（TS/React 层）

新建 `apps/desktop/src/components/ui/`，第一批四个原语：

| 原语 | 收编的现状 | 统一的行为 |
|---|---|---|
| PanelHeader | 各面板自写的 head/h2/关闭按钮（notes、assistant、domains、knowledge 等） | 标题一律 --sans + --text-xl；操作区右置；可选关闭/返回 |
| DialogShell | 14 个 Dialog 各自的遮罩/居中/Esc/焦点管理 | 统一遮罩、Esc 关闭、焦点圈定、关闭后焦点归还 |
| Toolbar | 阅读器顶部/底部/选区工具条的按钮排布 | 按钮尺寸、图标 16px、间距 8px、禁用态 |
| EmptyState | 各面板自写的空态文案块 | 图标 + 一句话 + 可选动作，文案走 t() |

配套规则：

- **新浮层强制复用**：新增 *Dialog.tsx / *Panel.tsx 必须基于 DialogShell / PanelHeader。存量 27 个浮层组件进豁免基线（§4.2），第二批迁移后基线清零。
- **浮层层级集中管理（第二批落地形态，与原计划有偏差，见 §9-12）**：z-index 统一为三个 token——`--z-panel:40`（侧栏面板）/ `--z-popover:200`（菜单/悬浮坞）/ `--z-dialog:340`（模态弹窗，高于设置页覆盖层 320 与拖放遮罩 250）；阅读器内部 31-38 细粒度分层保留字面量。Esc 顺序由三层机制保证而非状态注册表：DialogShell 在 document 捕获阶段拦截 Esc/Tab 且只有 DOM 序最上层响应（stopPropagation 阻断下层）、面板焦点在自身内时由面板本地 handler 处理、其余情况落 Reader.tsx 既有 window 级联（浮层→侧栏→chrome→退出阅读）。原计划的「开关状态收进 overlay 注册表」未实施：13+ 个开关迁入 context 属大 refactor，现有三层机制已交付同一保证，收益不抵回归风险；若后续出现真实 Esc 顺序缺陷再启动。
- **TSX 内联样式同规**：style 属性中禁止 fontFamily/fontSize/color 字面量，检查器同时扫 CSS 与 TSX。

### 3.3 信息架构标准

- **一级入口冻结为四个**（书房/书库/学习/知识）。新功能默认挂进既有一级页或阅读器现场；新增一级入口属于标准变更，必须走 §5 流程并回写 PRODUCT_DESIGN.md §2。
- **设置分区重排**（对齐文档 §2.2 并容纳现状）：

| 新分区 | 收编现状（sections.tsx） |
|---|---|
| 阅读 | 阅读工具 |
| 学习 | 学习 |
| 语言与翻译 | 语言 + 翻译 |
| AI 与模型 | AI 服务 |
| 插件 | 能力与插件（含插件注入分区，注入分区跟随宿主分类） |
| 外观 | 从「通用」拆出（施工时按现有控件归属清点） |
| 数据与同步 | 从「通用」拆出 |
| 高级（默认折叠） | 语义检索、观测与评测 |
| 关于 | 从「通用」拆出 |

  规则：**用户项与开发者项不平级**——开发者向功能一律进「高级」折叠组；分区命名用可读中文，不用内部术语。
- **知识页内部 tab 冻结现状**（图谱/领域/检索/冲突/导图），新增 tab 走标准变更流程，防止二级入口继续膨胀。

### 3.4 各语言与文案的标准覆盖

「每种语言都有标准」的落点——已有检查继续生效，新增项并入同一个检查门：

| 面 | 已有机制（保持） | 本方案新增 |
|---|---|---|
| CSS | contrast-check.py（token 对比度 WCAG AA） | check-design 的 R1-R6（§4.1）；对比度配对表随新 token 扩充 |
| TS/React | prettier、tsc、check-boundaries（分层/循环依赖）、node --test | TSX 内联样式禁令、新浮层原语强制（R7/R8）；浮层状态进注册表 |
| Rust | cargo fmt --check、cargo test（--features ai,local-infer,cloud） | 建议追加 cargo clippy -D warnings 进检查门（待确认项，见 §9） |
| 插件 | manifest 契约校验、FrameTheme 颜色通道 | FrameTheme 扩展字号/字体/间距字段（§4.3）；frame 内 CSS 同受 token 规则约束 |
| 界面文案 | t() 国际化框架 | 术语表固定：书房/书库/学习/知识/助手/编译/掌握度等核心名词不得同义改写；中文为源语言，禁止全大写英文标题与字距拉开的中文标题 |

## 4. 执行机制：让偏差在检查门失败

### 4.1 check-design 检查器

沿用仓库既有模式（check-boundaries.mjs + scripts/lib/ 纯函数 + node --test 单测），**不引入 eslint/stylelint 新依赖**——现有检查链全是确定性脚本，设计检查同构接入，维护成本最低。

- 入口：`scripts/check-design.mjs`，规则实现在 `scripts/lib/design-rules.mjs`，单测 `scripts/design-rules.test.mjs`。
- 接入：`npm run check:design`，插入 check-all.sh 的「对比度」之后；各期 acceptance 脚本同步引用。
- 扫描范围：apps/desktop/src 与 packages/*/src 的 .css/.tsx；排除 vendor（foliate-js、pdfjs）、阅读正文内容样式（用户可调字体属书内排版，不受 UI 标准管辖）、node_modules、dist。

规则清单（全部确定性判定，无 LLM 参与）：

| 规则 | 内容 | 判定方式 |
|---|---|---|
| R1 | font-size 只允许 var(--text-*) 或 inherit/0 | 正则扫 CSS 声明 + TSX style 对象 |
| R2 | font-family 只允许 var(--sans/--serif/--mono) 或 inherit | 同上 |
| R3 | --serif 只允许白名单选择器 | 文件+选择器白名单比对 |
| R4 | 非零 letter-spacing 只允许白名单选择器 | 同上 |
| R5 | 组件 CSS/TSX 禁止颜色字面量；color-mix 必须引用 var | 正则 + color-mix 参数校验 |
| R6 | 组件 CSS 不得重定义全局 token 名 | 与 styles.css 提取的 token 名集合比对 |
| R7 | 新增 *Dialog.tsx/*Panel.tsx 必须 import DialogShell/PanelHeader | 豁免基线之外的文件做 import 检查 |
| R8 | TSX style 禁止 fontFamily/fontSize/color 字面量 | 正则扫 style 属性 |

输出与 check-boundaries 同风格：违例逐条列「文件:行号:规则:内容」，通过时报扫描文件数与规则数。

### 4.2 存量豁免基线：先卡增量，再清存量

检查器落地当天存量必然不达标。采用**基线冻结**机制：

1. 首次运行生成 `scripts/design-baseline.json`：按「文件 × 规则」记录存量违例数。
2. 门槛判定：任一文件违例数**超过基线**、或**基线外新文件**出现违例 → 失败。等于「老账冻结、新账零容忍」。
3. 第一批清理后基线中 R1-R6 相关计数归零，第二批后 R7 归零（已达成）。R5 剩 10 处为 ConceptGraph3D 的 three.js/WebGL 场景色（见 §9-6 裁决），属长期冻结的数据型例外——基线文件即例外登记表，不追求清空；「基线清空转严格模式」仅在未来该例外也被语义化后适用。
4. 基线文件入库，其变更只允许减小——检查器对基线自身的修改做校验（防止随手把新违例塞进基线绕过）。

### 4.3 插件侧契约

- **主题插件**：维持 palette 覆盖契约不变；新增 token（--mono、--z-*、字号档）自动随宿主 :root 生效，主题无需声明。
- **frame 插件**：FrameTheme 现只有 7 个颜色字段（protocol.ts:55-63），扩展为携带宿主 token 表（字号档、--sans/--serif/--mono、间距档），宿主在握手时注入；PLUGIN_DEVELOPER_GUIDE 增补「frame UI 必须消费宿主 token，禁止私拼字体/字号/颜色」条款与示例。示例插件 hello-frame 同步改造作为参照。
- frame 内 CSS 不在宿主仓库检查范围，靠契约文档 + 示例约束；宿主侧检查器覆盖 plugins-system 的注入代码。

### 4.4 验收出口：设计走查进每期验收

- 各期 acceptance 脚本增加一步：`npm run check:design` 零违例（或基线内）。
- 人工出口增加一条「设计走查」：本期新增/改动的每个界面，对照 PRODUCT_DESIGN.md §2/§3 与本文标准过一遍（字体、字号、颜色、头部形态、浮层层级、文案术语），走查记录落 docs/iterations/<期>/。
- 每期收口时把实现引起的标准变化**回写** PRODUCT_DESIGN.md 当前态（只改「照做会错」的段落，不做全篇清扫）。

## 5. 标准增长机制：发现新标准时怎么固定

这是本方案的核心诉求：**以后的功能需要新标准值/新形态时，唯一可走的路就是把它登记成标准，而不是自己写一套。** 机制设计上让「正确的方式」同时是「最省事的方式」——检查器对未知值直接失败，私拼的成本高于登记。

流程四步，全部发生在同一个提交里：

1. **命中缺口**：实现中发现现有 token/原语/分区不够用（例如需要一个新的状态色、一种新的展示字号、一类新的面板形态）。
2. **登记**：在本文档 §8 台账加一行（日期/触发功能/新增标准/理由），格式沿用 glossa/docs/evolution/DECISIONS.md 的台账风格。
3. **落事实源**：新值写进 styles.css（token）、或 ui/ 原语、或 PRODUCT_DESIGN.md（IA/文案）、或 design-rules.mjs 白名单——按 §3 的事实源分布表落，**不允许落在业务组件里**。
4. **消费**：业务代码引用新标准。检查器随事实源自动放行（token 名集合、白名单都是从事实源提取的，无需二次维护）。

约束与裁决：

- 事实源/白名单的变更必须与触发它的功能**同提交**，提交说明点名「标准新增：××」，可抽查、可回溯。
- 不提供注释豁免、不提供行内跳过开关——内部工具不需要防篡改式防御，但需要「例外可见」：一切例外都在事实源文件里，diff 一眼可见。
- 裁决人：用户。token/白名单/IA 变更属设计决策，agent 施工中可先按最接近的既有标准落地并标记，攒到批次收口时一并提请确认；阻塞实现的缺口即时提请。
- 台账定期（每期收口）回看一次：同类新增合并成通用标准（例如连续三个功能都要「警告色」，就升级为语义 token 而非三个具名 token）。

## 6. 存量清理施工计划（两批）

### 第一批：token 收敛 + 检查门落地（预计 1-2 天量级）

| 步 | 内容 | 落点 |
|---|---|---|
| 1 | 甄别 serif 合法使用，登记 R3/R4 白名单初始清单 | design-rules.mjs |
| 2 | styles.css：字号 7 档重定义、新增 --mono 与 --z-*、按映射表全量替换旧档引用 | styles.css + 37 个组件 CSS |
| 3 | 16 处字面量字号、4 种 mono 私拼、39 处字距、63 处 hex 逐项清理；例外登记语义 token + 台账 | 组件 CSS/TSX |
| 4 | check-design 检查器 + 单测 + 基线生成，接入 check-all.sh 与 acceptance 脚本 | scripts/ |
| 5 | contrast-check.py 配对表扩充新 token；暗色主题补值 | scripts/contrast-check.py、styles.css |
| 6 | 验证：npm run check 全绿；npm run test:ui 指标基线不回退；字号映射涉及的界面截图走查（重点：助手/笔记/领域/费曼/观测面板头部） | runs/ 留证据 |

出口：R1-R6 基线计数归零；检查门对增量生效。

**第一批落地记录（2026-11-21）**：四工作包并发完成（WP-A 样式清理 / WP-B 检查器 / WP-C 原语 / WP-D 插件契约）。实测：805 处旧字号引用单遍查表替换、字面量字号清零、118 行颜色字面量清零、21 处私拼 mono 收敛、57 处字距删除（39 组件 + 18 全局）、43 处 UI 宋体改无衬线；顺带修复 10 处既有 undefined token 笔误（--ink-mute/--surface-1/--border 等）。验证：typecheck 绿、contrast-check 双主题 AA（新增 7 对，最低 5.26:1）、全仓单测 1268 绿、check-design 基线收缩至 65（R5×32 为 TSX 场景/调色板字符串待第二波语义化，R7×33 为浮层待迁移）；R3 白名单登记 4 条后归零。检查门已接入 check-all.sh 与五个 acceptance 脚本。遗留：i18n/index.tsx 有一处 prettier 告警属另一会话在途改动，不在本线处理。

### 第二批：组件原语 + 信息架构对齐（预计 2-4 天量级）

| 步 | 内容 | 落点 |
|---|---|---|
| 1 | ui/ 四原语实现 + 单测 | components/ui/ |
| 2 | 27 个存量浮层分批迁移（先 14 Dialog 后 13 Panel/Popover），R7 基线随之缩减 | components/ |
| 3 | overlay 注册表：Reader.tsx 13 个开关 + App.tsx 开关迁入，Esc 顺序与 z-index 统一 | Reader.tsx、App.tsx、lib/ |
| 4 | 设置分区按 §3.3 重排，「通用」拆分清点，高级组折叠 | components/settings/ |
| 5 | FrameTheme 扩展 + hello-frame 改造 + PLUGIN_DEVELOPER_GUIDE 增补 | plugin-api、extensions、glossa/docs |
| 6 | PRODUCT_DESIGN.md §2.2/§3.3 回写当前态；基线清零转严格模式 | docs、scripts |
| 7 | 验证：npm run check 全绿 + test:ui 基线 + 全浮层开合/Esc/焦点走查 + 设置页走查 | runs/ 留证据 |

出口：§2 验收表全部达标；此后新功能只消费标准。

**第二批落地记录（2026-11-21）**：三工作包并发（WP-E 弹窗迁移 / WP-F 面板迁移 / WP-G 设置重排）+ 主 agent 集成收尾。实测：16 个 Dialog 迁入 DialogShell、17 个 Panel 迁入 PanelHeader（props API 不变，App.tsx/Reader.tsx 未动）；R7 基线 33→0，其中 ConfirmDialog 委托型弹窗由 R7 扩展规则放行（import ConfirmDialog 且不自绘 createPortal 即视为复用，单测覆盖正反例）。设置页重排为九分区（阅读/学习/语言与翻译/AI 与模型/插件/外观/数据与同步/关于 + 默认折叠「高级」收语义检索与观测与评测），插件注入分区跟随「插件」；12 条新增分区文案以具名常量暂挂，待另一会话的 i18n 目录工作合入后补 en 词条。集成收尾：z-index 三 token 重定义为 340/200/40 并替换菜单/悬浮坞/旧弹窗层字面量（修复迁移引入的模态被菜单压住回归）；删除 assistant-memory-panel、pd-overlay 等死规则块；学习域色板收敛——--spine-1..5 与 --mastery-* 落 styles.css，新建 components/learning/palette.ts 统一出口，ProjectWorkspace/LearningOverview 删除重复字面量数组；书房强调色六预设落 --home-accent-* token，data-accent 作用域与 HomeEditor 色板预览同源消费；阅读主题预览色板合并事实源——删 --reader-swatch-*，内置主题 swatch 改由 lib/reading-settings.ts 的 paletteOf().bg 注入（与插件主题 swatch 同一模式，预览色改为真实主题底色）。基线 65→16→10（仅剩 ConceptGraph3D WebGL 场景色，§9-6）。验证：typecheck 绿、desktop 单测 278 绿、检查器单测 19 绿、contrast-check 双主题 AA、check-design 通过。偏差：overlay 状态注册表未实施（§3.2 已改写为实际交付的三层机制，待确认 §9-12）；test:ui 与全浮层人工走查属用户出口，未由 AI 发起。

## 7. 风险与边界

- **书内排版不受管辖**：阅读正文字体/字号是用户可调项，foliate-js、pdfjs 为 vendor，均排除在检查外；「阅读字体与界面字体分离」的既有裁决不变。
- **字号映射的视觉回归**：17→16、18→20 等合并会改变局部观感。缓解：映射取相邻档、test:ui 指标基线把关、第一批第 6 步人工截图走查，观感争议由用户看实际界面裁定。
- **浮层迁移的行为回归**：Esc 顺序/焦点归还集中化可能改变个别弹窗的既有手感。缓解：第二批按 Dialog→Panel 分波迁移，每波跑开合/Esc/焦点走查。
- **插件兼容**：FrameTheme 扩展为新增字段，旧 frame 插件不受影响（颜色通道不变）；主题 palette 契约不动。
- **不做的事**：不引入组件库/设计系统框架，不重做色彩体系，不动间距/圆角的存量字面量（仅固定标准值）——token 普及率已经很高（字号 794 处 var 引用），问题在治理不在地基。

## 8. 标准变更台账

每行一条。类型取 `新增` / `收敛` / `白名单` / `裁决`；「事实源落点」写实际修改的文件。

| 日期 | 类型 | 触发功能 | 标准内容 | 事实源落点 | 理由 |
|---|---|---|---|---|---|
| 2026-11-21 | 收敛 | 全局字体治理 | 字号 11 档→7 档，映射表见 §3.1 | styles.css（待施工） | 1px 级差不可分辨，导致随意选档 |
| 2026-11-21 | 新增 | 全局字体治理 | --mono 统一等宽栈 | styles.css（待施工） | 4 种私拼栈并存 |
| 2026-11-21 | 裁决 | 设置重排 | 用户项/开发者项分组，开发者项进「高级」折叠 | PRODUCT_DESIGN.md §2.2（待回写） | 观测/语义检索与语言/翻译平级造成层级混乱 |
| 2026-11-21 | 新增 | 第一批颜色清理 | --success(#256d43/暗#7fc98f)、--teal、--scrim(恒暗)、--on-scrim、--highlight、--graph-annotation/note/concept、--reader-swatch-light/sepia/dark | styles.css | 成功/类别/遮罩/图谱/主题预览语义无对应 token；原成功色对 surface-2 仅 4.26:1 不达 AA，加深至 5.32+ |
| 2026-11-21 | 新增 | 第一批字号清理 | --home-clock-size:38px、--cover-glyph-size:44px | styles.css | 实测首页时钟 38px、封面首字 44px（方案 §9 原假设 44px 时钟与实测不符，已纠正） |
| 2026-11-21 | 新增 | 第一批分层 | --z-panel:40 / --z-dialog:60 / --z-popover:80 | styles.css | 按存量分层实测取值；本批只定义，第二波替换 |
| 2026-11-21 | 白名单 | 第一批 serif 甄别 | R3 放行 4 条：annotation-editor-quote、pv-spine、pw-book-spine、pw-annotation-text；R4 白名单为空（唯一英文装饰候选 .cover-fallback-format 在 styles.css，属 token 事实源不受检） | scripts/design-allowlist.json | 引文块/书脊属书内内容；39 处组件字距经文案逐条核查全为中文，无一合法保留 |
| 2026-11-21 | 收敛 | 第一批颜色清理 | 警告类 6 种琥珀色并入既有 --warm，未新增 --warning | styles.css + 组件 CSS | 同语义不另立 token；待用户认可合并 |
| 2026-11-21 | 裁决 | 第二波浮层迁移 | z 层重定义：--z-panel:40 / --z-popover:200 / --z-dialog:340（取代第一批的 40/80/60），菜单/悬浮坞/旧弹窗层字面量同步替换 | styles.css、components/ui/ui.css | 迁移暴露模态会被菜单(200)与设置页(320)压住；模态必须最顶，阅读器内部 31-38 细分层保留 |
| 2026-11-21 | 新增 | 第二波学习域色板 | --spine-1..5（书脊类别色）、--mastery-untested/weak/learning/solid/mastered（掌握度分布色）；components/learning/palette.ts 为 TSX 共享出口 | styles.css、palette.ts、ProjectWorkspace/LearningOverview | 两处组件各持一份重复字面量数组，正是「自己又写一套」模式；3D 图谱场景色不并入（§9-6） |
| 2026-11-21 | 新增 | 第二波书房色板 | --home-accent-sky/jade/cinnabar/indigo/ochre/ink 六预设基值 | styles.css（data-accent 作用域与 HomeEditor 预览共同消费） | 色板预览 hex 与 :root[data-accent] 作用域双事实源，改一处漏一处 |
| 2026-11-21 | 收敛 | 第二波阅读主题预览 | 删 --reader-swatch-*；内置主题 swatch 改消费 lib/reading-settings.ts 的 paletteOf().bg | ReadingSettingsPanel.tsx、reading-settings.css、styles.css | lib 是阅读主题底色权威（书内排版域）；预览色随之变为真实底色（light #f3f0e8 / sepia #efe4cd / dark #171512），观感待走查 |
| 2026-11-21 | 收敛 | 第二波 R7 判定 | 委托 ConfirmDialog 的浮层（import 之且不自绘 createPortal）视为原语复用 | scripts/lib/design-rules.mjs + design-rules.test.mjs | 确认类浮层已经 ConfirmDialog 共享遮罩/Esc/焦点行为，再包一层 DialogShell 属重复建设 |
| 2026-11-21 | 裁决 | 第二波设置重排 | 九分区 + 「高级」默认折叠落地；PRODUCT_DESIGN.md §4.17 已回写（v0.1.8） | components/settings/、PRODUCT_DESIGN.md | §3.3 标准实施；12 条新分区文案 en 词条待 i18n 目录会话合入 |
| 2026-11-21 | 新增 | 第二波插件契约 | FrameTheme 可选通道 fontSans/fontSerif/fontMono/textSizes/spacing；握手注入宿主 token，缺省回退 | packages/plugin-api/src/protocol.ts、lib/plugin-frame.ts、PLUGIN_DEVELOPER_GUIDE.md §5.8、hello-frame | 插件 UI 与宿主同一套字体/字号/间距语言；旧插件不受影响 |

## 9. 待确认项（均有默认值或已按默认落地，不阻塞使用）

两批已按默认值落地，以下为观感/裁决类确认项：

1. 字号映射观感：17→16、18→20 等合并已全量替换，重点走查助手/笔记/领域/费曼/观测面板头部与 quiz 标题。
2. 展示字号实测纠正：首页时钟 38px（--home-clock-size）、封面首字 44px（--cover-glyph-size），命名与取值已落地待走查认可。
3. `.home-stat strong` 原 25px 按映射归 3xl(32)；若按「统计数字→2xl(24)」语义更合适，走查后裁定。
4. --success 亮色加深为 #256d43（AA 强制，原 #2e8b57 仅 4.26:1），观感待走查。
5. 警告色并入 --warm（未设 --warning），待认可。
6. ConceptGraph3D 场景色 10 处字面量（R5 基线内长期冻结）：标签文字/描边、canvas 描边、透明清屏、连线四态色，喂 three.js/3D-force-graph 的固定深色场景，WebGL 不能消费 var()。裁决为数据型例外，基线文件即登记表；若未来要随主题联动，需运行时 getComputedStyle 解析 token 再喂场景，届时另立批次。
7. 阅读主题预览双事实源已合并（第二批）：--reader-swatch-* 删除，swatch 消费 lib/reading-settings.ts 的 paletteOf().bg；预览色变为真实主题底色，观感待走查。
8. 设置九分区命名已落地并回写 PRODUCT_DESIGN.md §4.17（v0.1.8），待走查认可；分区标题与描述的多语词条已补齐（en/ja/zh-Hant/es/ko/pt-BR/ar 各 9 键，i18n 键集测试 23 绿），不再依赖另一会话。
9. Rust 侧是否追加 clippy -D warnings 进检查门（建议加，成本低；未实施）。
10. TSX 调色板字符串 32→10：HomeEditor 六预设已语义化为 --home-accent-*（第二批），剩 10 处即第 6 项 WebGL 例外。
11. 掌握度双色板并存：概念图 STATE_COLORS（concept-graph-theme.ts，蓝/红/琥珀/绿高饱和，2D SVG 与 3D 共享，喂 WebGL）与学习工作台 --mastery-*（土色系分布条）语义同为五档掌握度但取值不同。是否统一属观感裁决：统一会改变图谱节点观感，且 3D 侧需运行时解析 token，未擅自合并。
12. overlay 状态注册表未实施（§3.2 已改写为实际交付的三层机制：DialogShell 捕获拦截 + 面板本地 handler + Reader 级联 + z-token）。偏差理由：状态集中化是大 refactor，现有机制已交付同一 Esc/层级保证；待用户认可该收缩，或出现真实顺序缺陷后再启动。
13. 第二批行为/观感变化走查清单：面板标题统一 --text-xl 无衬线；弹窗统一 DialogShell 头部（含关闭按钮）与遮罩点击关闭；焦点圈定/归还与初始焦点（4 个弹窗初始焦点落面板体）；ConfirmDialog 头部新增关闭按钮；ProjectDialog 移动端底部抽屉媒体行为随旧壳移除；设置页「高级」折叠与分区顺序。
14. 残留自绘浮层：AiOnboarding.tsx 仍自带 createPortal，未迁 DialogShell；R7 只守卫 *Dialog.tsx/*Panel.tsx 命名，故该文件漏网（检查器命名缺口）。其字号/颜色已走 token，观感与其余弹窗一致度待走查。下一批要么迁移该浮层、要么把 R7 改为按 createPortal 行为守卫。

## 下一步

1. 用户按 §9 清单做设计走查（重点：字号合并观感、设置九分区、弹窗/面板统一形态、swatch 与掌握度色板），裁定结果回写本文与 PRODUCT_DESIGN.md。
2. 认可 §9-12 的注册表收缩（或指出真实 Esc/层级缺陷后重启该项）；裁定 §9-11 掌握度双色板是否统一。
3. Rust clippy 门（§9-9）待拍板后接入。
4. 把「设计走查」出口写进后续各期验收模板；标准增长机制（§5）随即可用——新功能命中缺口时按「台账一行 + 事实源 + 消费」同提交落地。
