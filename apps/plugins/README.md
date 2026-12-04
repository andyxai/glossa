# apps/plugins — 系统内置插件

0.1 当前代码职责与依赖图见 [架构地图](../../docs/ARCHITECTURE.md)，实际交付与验证范围见 [定版基线](../../docs/releases/v0.1.0.md)。

随应用分发的内置插件源码，编译进产物、在宿主进程内执行。它们仍是清单声明的插件：经 `registerBuiltin` / `registerBuiltinUi` 进 `registry`，和外部插件走同一套槽位解析、启停与排序，区别只在执行面是 in-process 函数，不拉起 iframe。

## 目录约定

二级目录 = 插件提供的**功能**（槽位族），一个功能一个目录，目录名用功能名而不是"语言"这类设置维度。目录与设置页分组（`SLOT_CATEGORIES`）是两件事：分组只决定「功能开关」里显示在哪一组，不决定源码放哪。**语言设置与功能解耦**：功能不得读取界面语言设置；语言只作为功能自己的参数出现（查词取书的语言，翻译取翻译设置里的目标语言），见下方「语言维度」表。

```
src/
├── index.ts              # 唯一导出面
├── catalog/index.ts      # builtin.core：书库/书房/阅读/知识/学习五模块功能目录（仅展示，无槽位）
├── lookup/
│   ├── contract.ts       # 查词契约：结果类型、来源接口、来源语种路由、结果聚合
│   └── index.ts          # builtin.lookup（action.lookup）、builtin.knowledge（action.lookup）
├── export/
│   ├── contract.ts       # 导出契约：ExportTarget、二进制载荷、base64 与上限校验
│   └── index.ts          # builtin.export：5 个 export.target
├── learning/index.ts     # builtin.quiz（action.quiz）、builtin.fsrs（review.scheduler）
├── retrieval/index.ts    # FTS / 向量候选与 embedding，宿主端口注入
├── knowledge/index.ts    # knowledge.processor 的内置编译 provider
├── graph/index.ts        # graph.layout 的内置布局 provider
└── feynman/index.ts      # 费曼工作台模块 manifest 与报告数据集声明
```

槽位 → 目录对照（新增插件按此落位）：

| 槽位 / 扩展点 | 当前源码位置 | 说明 |
|---|---|---|
| `action.lookup` | `lookup/` | 含义查询，多来源聚合；与界面语言设置无关 |
| `action.quiz` / `review.scheduler` | `learning/` | 练习与复习 |
| `export.target` | `export/` | 导出 |
| `import.provider` | `apps/desktop/src/components/importers/` | 尚未迁入本包 |
| `reader.format` / `reader.textFlow` | `packages/reader` / `packages/text-flow` | 由库注册与消费 |
| 检索 / embedding 能力 | `retrieval/` | 宿主提供 IO 端口，knowledge 负责融合 |
| `knowledge.processor` | `knowledge/` | 知识处理与编译管线 |
| `graph.layout` | `graph/` | 知识图谱布局 |
| `action.ask` | `apps/desktop/src/composition/providers.ts` | 尚未迁入本包 |
| 费曼工作台模块 | `feynman/` | manifest / 数据集声明，界面由通用工作台消费 |
| UI 贡献与主题 | 桌面侧 `components/` 与 `lib/` | React 界面贡献；具体文件见下文 |

## 语言维度

语言参数（展示名、文字方向、长度单位与倍率）是系统级数据：内置语种是种子，插件用 `manifest.catalog.languages` 传入，激活时合并进 `@glossa/core` 的语言表、停用时撤回；未注册标签按自身补齐，不会因缺表崩溃。`provides[].languages` 只声明能力覆盖，进入语言表的是 `catalog.languages`。

同名的 `languages` 字段在不同的槽位含义不同，路由依据也不同；两者都**不读界面语言设置**：

| 能力 | `languages` 表示 | 路由依据 | 不匹配时 |
|---|---|---|---|
| 查词（`action.lookup`） | 来源能覆盖的语种 | 书的语言（`book.language`） | 回退全部来源，避免小众语种被整体挡掉 |

翻译与讲解由桌面的统一翻译管线承载，不再占插件槽位。

## 参数契约

可调参数由系统槽位声明（`SLOTS[slot].parameters`），插件只能在 `provides[].parameters` 给已声明键赋值；槽位没有声明参数时写 `parameters` 会校验失败。当前只有 `review.scheduler` 开放参数：`desiredRetention`（0.7–0.99）与 `maximumIntervalDays`（30–3650），`builtin.fsrs` 按清单声明构造调度器。其他功能要加参数，先改 `@glossa/plugin-api` 的槽位定义，不在插件里自造键。

后续类别目录（按迁移顺序）：

| 目录 | 槽位 | 计划放入 | 前置条件 |
|---|---|---|---|
| `import/` | `import.provider` | direct / gdrive / baidu | 需要 React 面板、桌面图标与 i18n，先定界面端口口径 |
| `ui/` | `settings.sections` / `home.modules` / `command.palette` / `selection.toolbar` | 设置分区、书房模块、命令、划词动作 | 贡献值是 React 组件与页面上下文 |
| `agent/` | `action.ask` | 学习助手 | `AssistantProvider` 依赖桌面的请求/流式类型 |

## 仍留在桌面侧的内置插件

以下内置插件暂不迁入本包，原因是它们直接持有界面或桌面运行时类型，迁出需要先设计值端口，属于独立改造：

- `import.provider`（`apps/desktop/src/components/importers/`）：贡献值含 React 导入面板、桌面图标与提示文案。
- `builtin.assistant`（`apps/desktop/src/composition/providers.ts`）：注册位于启动装配；请求、开始与待审批类型位于 `services/assistant/contracts.ts`。
- 6 个 UI 贡献插件（`lib/ui-slots.ts`、`components/settings/display.tsx`、`components/settings/runtime-gate-section.tsx`、`lib/commands.ts`、`components/settings/sections.tsx`、`components/home/modules.tsx`）：贡献值是 React 组件。
- `reader.format` / `reader.textFlow`（`packages/reader`、`packages/text-flow`）：注册在库内部、由库自身消费，迁出会造成包环依赖。

这些条目仍是清单声明的内置插件，启停、排序与槽位解析与其他插件一致，只是源码位置在桌面侧。

## 约束

- 本包只能依赖 `@glossa/core`、`@glossa/plugin-api`、`@glossa/learning`、`@glossa/knowledge`，不得依赖桌面应用（`scripts/check-boundaries.mjs` 强制）。
- 需要宿主能力（AI、存储、Tauri）时由组合根以端口注入，不要直接 import 桌面代码。
- 每个内置插件必须带完整 `PluginManifest`（`provides` / `contributes` 与注册内容对齐），否则 `registerBuiltin` 会抛错。

外部插件（需要打包成 `.glossa.zip` 安装的）放仓根 `extensions/plugins`，每个插件一个独立包目录，不再按类别分组；运行时安装目录在应用数据目录 `plugins/<id>/<version>/`。三者的区别见 `docs/PLUGIN_ARCHITECTURE.md` §1.5。
