# Glossa 第三方插件开发指南

> 0.1 补充：公开 SDK 子入口与构建样板见 [sdk-sample](../examples/sdk-sample/README.md)。运行支持以宿主 `init.capabilities` 为准；已实现接口和已验证平台见 [版本基线](releases/v0.1.3.md)。下文带日期的实现记录保留历史口径，不代表 SDK 已独立分发。

- 版本：v1.4
- 日期：2026-11-12
- 适用：插件 API v1。当前 `HOST_VERSION` 见[清单校验实现](../packages/plugin-api/src/manifest.ts)。
- 读者：要开发、打包、安装第三方插件的开发者
- 配套文档：[插件架构与 Agent 契约](PLUGIN_ARCHITECTURE.md)（决策与完整契约）、[hello-frame 示例](../extensions/plugins/hello-frame/README.md)

这份指南只回答三个问题：

1. 今天能开发什么、不能开发什么；
2. 一个插件从源码到在应用里跑起来要经过哪些步骤；
3. 每个字段、消息和限制的准确写法。

架构文档解释「为什么这样设计」，本指南解释「照着做什么」。两者冲突时以本指南引用的代码为准，并欢迎提 issue 修正文档。

---

## 0. 先看边界：今天能做什么

### 0.1 执行面

| `execution` | 含义 | 第三方能否安装 | 现状 |
|---|---|---|---|
| `builtin` | 编译进宿主，运行在宿主 realm | 不能 | 内置能力专用，安装器直接拒绝 |
| `iframe` | `sandbox="allow-scripts"` 的不透明源 iframe | 能（桌面端） | **当前唯一可执行第三方代码的形态** |
| `worker` | 独立 Worker | 不能 | 契约已声明，运行时未实现，装载时跳过 |
| `data` | 无代码，只声明主题等数据 | 能（桌面端） | 可用；禁止 `entry` / `ui` / `provides` / `contributes.ui` |

结论：**第三方可执行插件请用 `iframe`；只换配色请用 `data`。** 移动端尚未开放第三方可执行插件，zip、Git 与本地目录安装入口也只在桌面端出现。

### 0.2 槽位支持

第三方 iframe 插件可接入下表中开放跨帧 provider 的槽位。

| 槽位 | 宿主消费 | 跨帧 provider | 方法 | 超时 |
|---|---|---|---|---|
| `action.lookup` | 是 | 是 | `lookup` | 15s |
| `action.quiz` | 是 | 是 | `generate` | 90s |
| `export.target` | 是 | 是 | `render` | 120s |
| `import.provider` | 是 | 否 | — | 仅内置实现 |
| `document.ocr` | 是 | 否 | — | 桌面内置插件，由宿主启动本机 OCR 运行库 |
| `reader.format` | 是 | 否 | — | 仅内置实现 |
| `reader.textFlow` | 是 | 否 | — | 仅内置实现 |
| `action.ask` | 是 | 否 | — | 助手运行时未对外开放 |
| `review.scheduler` | 是 | 否 | — | 同步函数契约，跨帧需等 v2 |
| `knowledge.processor` | 是 | 否 | `process` | 仅内置实现 |
| `graph.layout` | 是 | 否 | `plan` / `step2d` | 仅内置实现 |

第三方清单声明 `document.ocr` 会在验证时被拒绝。其余未开放跨帧 provider 的槽位不会注册第三方提供方，界面上会标成「宿主尚未接入执行入口」。

### 0.3 贡献支持

| `contributes` | 今天是否生效 | 说明 |
|---|---|---|
| `tools` | 是 | 助手可调用；普通工具走隐藏 iframe，`provider` 工具走宿主提供方 |
| `skills` | 是 | 只影响能力目录与助手提示词，不执行代码 |
| `commands` | 是 | 命令面板出现条目，只能指向 16 个宿主动作 |
| `themes` | 是 | 阅读设置的主题选择器 |
| `ui` | 部分 | 第三方只有 `settings.sections` + `mount: "frame"` 可用 |
| `agents` | 否 | Agent 运行时未对外开放；第三方不要依赖 |

另外：

- `ui.styles` 会被校验，但当前没有消费者；样式请写在 frame 的 `<style>` 里或用相对路径外链 CSS。
- `catalog.languages` 是语言元数据，`provides[].languages` 才是能力语言路由的唯一来源。
- 安装来源：本地 zip 与 Git 仓库（Git 来源仅开发模式可用，见 §8.8）；registry 安装尚未实现。

### 0.4 明确不可用清单

- 网络请求：iframe 的 CSP 是 `connect-src 'none'`，没有 `net:http` 代理。
- `localStorage` / `sessionStorage`：沙箱是不透明源。
- 宿主 DOM、Tauri IPC、文件系统：都拿不到。
- 内联 `<script>`、`eval`、内联事件属性（如 `onclick="..."`）：CSP 禁止。
- 第三方 Agent（`contributes.agents`、`action.ask` 提供方）。
- 移动端可执行插件。
- `ui.styles` 的运行时消费。

---

## 1. 十分钟快速开始

最快的路径是复制 `extensions/plugins/hello-frame`，先删到最小，再逐步加能力。

### 1.1 目录结构

```
my-dict/
├── manifest.json          # 必须位于 zip 根目录
├── package.json           # 可选，仅用于记录 npm 包信息
└── dist/
    ├── index.js           # iframe 包必须声明 entry，但运行时不加载它
    ├── frame.html         # 真正的界面/无界面入口
    └── frame.js           # 握手与业务逻辑
```

`entry` 是安装校验的一部分，文件必须存在；对 iframe 包它不参与运行。实际加载的是 `ui.entry`，界面面板和隐藏工具宿主都加载同一个 `ui.entry`。示例里 `dist/index.js` 只是一个空壳，照做即可。

### 1.2 最小 manifest

```json
{
  "id": "com.example.my-dict",
  "name": "My Dictionary",
  "i18n": {
    "version": 1,
    "messages": {
      "en": { "plugin.name": "My Dictionary", "panel.connected": "Connected to host" },
      "zh-Hans": { "plugin.name": "我的词典", "panel.connected": "已连接宿主" }
    }
  },
  "type": "capability",
  "version": "0.1.0",
  "apiVersion": 1,
  "engines": {
    "glossa": ">=0.1 <1"
  },
  "license": "MIT",
  "execution": "iframe",
  "platforms": ["macos", "windows", "linux"],
  "entry": "dist/index.js",
  "ui": {
    "entry": "dist/frame.html"
  },
  "provides": [
    {
      "slot": "action.lookup",
      "id": "mydict.lookup",
      "contract": 1,
      "languages": ["en"]
    }
  ],
  "permissions": {
    "required": []
  }
}
```

清单至少要声明一个 `provides`、一个 `contributes` 条目或一个 `resources` 条目，否则校验失败。

### 1.3 frame.html

CSP 不允许内联脚本，必须外链：

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>My Dictionary</title>
    <style>
      /* 兜底默认 + 只消费变量：frame UI 视觉契约见 5.8 */
      :root { --surface: #fbfaf7; --ink: #1f2328; --sans: -apple-system, "PingFang SC", sans-serif; --text-sm: 13px; --space-3: 12px; }
      body { margin: 0; padding: var(--space-3); background: var(--surface); color: var(--ink); font-family: var(--sans); font-size: var(--text-sm); line-height: 1.6; }
    </style>
  </head>
  <body>
    <p id="status">Connecting to host…</p>
    <script src="./frame.js"></script>
  </body>
</html>
```

### 1.4 frame.js：最小握手 + 查词

```js
const CHANNEL = 'glossa.frame/v1'
let nonce = null

const send = (message) => parent.postMessage({ channel: CHANNEL, ...message }, '*')

const lookup = (input) => {
  const term = typeof input?.term === 'string' ? input.term.trim() : ''
  if (!term) {
    return { ok: false, error: { code: 'INVALID_INPUT', message: 'term 不能为空' } }
  }
  const hit = term.toLowerCase() === 'hello'
  return {
    ok: true,
    result: {
      term,
      results: hit
        ? [{ headword: 'hello', body: '你好；问候语。', source: '我的词典' }]
        : []
    }
  }
}

const renderLanguage = ({ locale, dir, messages }) => {
  document.documentElement.lang = locale
  document.documentElement.dir = dir
  document.title = messages['plugin.name'].message
  document.getElementById('status').textContent = messages['panel.connected'].message
}

window.addEventListener('message', (event) => {
  if (event.source !== parent) return
  const data = event.data
  if (!data || data.channel !== CHANNEL) return

  if (data.type === 'init') {
    nonce = data.nonce
    if (data.localization) renderLanguage(data.localization)
    return;
  }

  if (data.type === 'event' && data.nonce === nonce && data.event === 'locale.changed') {
    renderLanguage(data.payload)
    return
  }

  if (data.type === 'provider.call' && data.nonce === nonce) {
    let reply
    try {
      reply = lookup(data.input || {})
    } catch (error) {
      reply = { ok: false, error: { code: 'INTERNAL', message: error.message } }
    }
    send({ type: 'provider.result', nonce, id: data.id, ...reply })
  }
})

send({ type: 'ready', features: ['i18n.v1'] })
```

要点：

- 先发 `ready`，收到 `init` 后保存 `nonce`；
- 之后每条上行消息都必须带 `nonce`；
- `init.theme` 与 `theme.changed` 携带宿主主题 token，按 5.8 的视觉契约注入为 CSS 变量消费，不要私拼字体/字号/颜色；
- 成功回 `{ ok: true, result }`，失败回 `{ ok: false, error: { code, message } }`；
- 无论成败都要回，否则宿主会等到超时。

### 1.5 打包

```sh
node scripts/plugin-pack.mjs extensions/plugins/my-dict \
  --out /tmp/my-dict.glossa.zip
```

脚本会做确定性打包（按 UTF-8 路径字节排序），自动排除 `.DS_Store`、`node_modules` 和旧的 `signature.json`。zip 根目录直接包含 `manifest.json`。发布包默认要求 `i18n.version: 1` 和完整英文基础目录。既有插件重打包可显式使用 `--legacy-i18n`。

### 1.6 运行与安装

```sh
npm run dev
```

开发构建（debug）默认允许手动安装。然后在应用里：

1. 打开 **设置 → 能力与插件 → 第三方插件**；
2. 点 **安装插件包…**，选择 `/tmp/my-dict.glossa.zip`；
3. 确认面板会显示版本、执行面、信任等级、权限与依赖变化；
4. 确认后自动安装并热重载，**不需要重启应用**。

正式构建默认隐藏安装入口；确实需要时用环境变量启动：

```sh
GLOSSA_PLUGIN_DEV_INSTALL=1 /Applications/Glossa.app/Contents/MacOS/glossa
```

### 1.7 验证

- 阅读器里划选英文单词，查词卡应出现来源「我的词典」（可在槽位配置里调整来源顺序）；
- 设置页底部应出现 frame 面板（如果加了 `settings.sections` 贡献）；
- 如果声明了 `exposure: "assistant"` 的工具，助手应能调用；普通工具会在后台起一个隐藏 iframe；
- 控制台插件日志统一带 `[plugin]` 前缀。

### 1.8 迭代

改完 `dist/` 后重新打包安装即可。注意：

- **同版本不能覆盖安装**，会报「同版本 x.y.z 已安装；如需重装请先卸载」。开发时每次改 `version`，或先卸载旧版；
- 安装、升级、回滚、卸载都会自动热重载；
- 设置页还有 **重新加载插件** 按钮，用于手动重载；
- 升级后激活失败会自动回滚到上一版本并再次热重载；
- 卸载默认保留 `plugin-data/<id>/`，设置页可单独清理残留数据。

---

## 2. manifest 参考

### 2.1 顶层字段

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | `^[a-z0-9]+(?:[.-][a-z0-9]+)*$`，如 `com.example.my-dict` |
| `name` | 是 | 非空，最长 80 字符 |
| `type` | 否 | `capability`（默认）/ `agent` / `pack` / `theme`；未知值拒绝 |
| `version` | 是 | 严格 semver，如 `1.2.0`、`1.2.0-beta.1`；不接受 `v` 前缀和构建元数据 |
| `apiVersion` | 是 | 当前填 `1`；宿主接受 N / N-1（即 1 或 0） |
| `engines.glossa` | 是 | semver range，且必须满足宿主 `0.1.0`；示例 `>=0.1 <1` |
| `license` | 是 | 非空 SPDX 标识，如 `MIT`、`AGPL-3.0-only` |
| `execution` | 安装时必填 | `iframe` / `data` / `worker` / `builtin`；第三方只能用 `iframe` / `data` |
| `platforms` | 否 | `macos` / `windows` / `linux` / `ios` / `android`；缺省视为全平台 |
| `entry` | 非 data 必填 | 相对路径，不允许 `..` 或反斜杠；iframe 运行时不加载 |
| `ui.entry` | iframe 必填 | frame 的 HTML 入口，相对路径；面板与隐藏宿主都用它 |
| `ui.styles` | 否 | 会校验路径，当前无消费者 |
| `provides` | 否 | 槽位提供方，见 2.2 |
| `contributes` | 否 | 工具、技能、命令、主题、UI、Agent，见 2.3 |
| `resources` | 否 | 包内可独立启停的资源，见 2.4 |
| `catalog` | 否 | 归类与语言元数据，见 2.5 |
| `dependencies` | 否 | 插件/能力依赖，见 2.6 |
| `storage` | 否 | 私有 SQLite 数据面，见 2.7 |
| `package.name` | 否 | npm 包名与插件 id 不一致时显式映射 |
| `permissions.required` | 是 | 权限数组，见第 6 节 |

一套最容易踩的校验规则：

- `data` 包禁止 `entry`、`ui`、`provides`、`contributes.ui`；
- `iframe` 包必须有 `ui.entry`；
- 非 data 包的 `entry` 必须是安全相对路径；
- `contributes.agents` 只在 `type: "agent"` 时允许；
- 至少声明一个 provider、贡献项或资源；
- 未知贡献种类、未知权限直接判清单非法。

### 2.2 `provides`（提供方）

```ts
{
  slot: SlotId
  id: string
  contract: number
  languages?: string[]
  parameters?: Record<string, unknown>
  exportTarget?: { label?: string; extension: string; binary?: boolean }
}
```

| 字段 | 规则 |
|---|---|
| `slot` | 必须是 10 个已声明槽位之一 |
| `id` | 与插件 `id` 同规则；同一清单内不要重复 |
| `contract` | 槽位契约版本或前一个版本（当前都是 1，所以填 1） |
| `languages` | 可选，BCP-47，最多 12 条；目前只用于 `action.lookup` 的语言路由 |
| `parameters` | 只能写槽位声明过的参数；目前只有 `review.scheduler` 有参数，而该槽位不走跨帧派发，所以 iframe 插件实际用不到 |
| `exportTarget` | **仅** `export.target` 允许且必填；其他槽位写了判非法 |

`exportTarget`：

- `label`：导出菜单名，1–40 字，缺省用插件名；
- `extension`：1–12 位字母或数字，不带点；
- `binary`：为 `true` 时插件必须返回 base64，宿主按二进制写盘。

同一 `slot + id` 被两个插件声明时，后加载的插件判失败，不覆盖先注册者。

### 2.3 `contributes`（贡献项）

可用的键只有：`tools`、`skills`、`commands`、`themes`、`ui`、`agents`。写其他键会报 `unknown contribution kind`。注意旧版架构文档里的 `"settings": {}` 是过期示例，不要照抄。

各贡献项的字段与行为见第 4 节。

### 2.4 `resources`（资源级启停）

```ts
{
  id: string
  kind: 'provider' | 'contribution' | 'agent'
  defaultEnabled?: boolean
}
```

- `kind: "provider"` 的 `id` 必须能在 `provides` 里找到；
- `kind: "contribution"` / `"agent"` 的 `id` 必须能在 `contributes` 里找到；
- 省略 `resources` 时，`provides` / `contributes` 的每一项各视为一个资源；
- `defaultEnabled: false` 表示安装后默认关闭，用户可在设置页「功能开关」打开；
- 用户选择以 `${pluginId}/${resourceId}` 存在 `plugins.enabled`。

资源是用户可见的启停单位。把「查词」和「出题」拆成两个资源，用户就能只关其中一个。

### 2.5 `catalog`

```json
{
  "catalog": {
    "categories": ["language.dictionary", "tool"],
    "languages": [
      {
        "tag": "en",
        "nativeName": "English",
        "zhName": "英语",
        "script": "latin",
        "direction": "ltr",
        "length": { "unit": "字符", "ratio": 2 }
      }
    ]
  }
}
```

- `categories`：最多 8 条，小写点分形式，如 `ui.theme`；
- `languages`：最多 12 条，是**语言元数据**，激活时合并进系统语言表；
- 能力路由只看 `provides[].languages`，不要用 `catalog.languages` 做查词来源筛选；
- 两者都只影响展示/语言参数，不参与权限与加载顺序。

### 2.6 `dependencies`

```json
{
  "dependencies": {
    "plugins": {
      "com.example.base": ">=1.0 <2"
    },
    "capabilities": ["action.lookup@1"]
  }
}
```

- `plugins`：插件 id → semver range；缺失或不满足会阻止安装；
- 已安装插件反向依赖新版本时，新版本不满足范围也会阻止安装；
- `capabilities`：`slotId@contract` 形式，用于声明需要某槽位能力；
- 插件不能依赖自己。

### 2.7 `storage`

```json
{
  "storage": {
    "sqlite": {
      "schemaVersion": 1,
      "quotaMb": 32,
      "backup": true
    }
  }
}
```

- `schemaVersion`：1–1000000 的整数；
- `quotaMb`：1–512，缺省 32；
- `backup`：布尔；
- 声明 `storage.sqlite` 必须同时申请 `storage:sql` 权限。

### 2.8 `package`

```json
{ "package": { "name": "@acme/glossa-dict" } }
```

只用于 npm 包名与插件 id 不一致时的映射，必须是合法 npm 包名。安装器不会校验 `package.json` 的版本/许可证是否与 manifest 一致，manifest 才是唯一事实源。

---

## 3. Provider 契约

Provider 是「界面槽位/助手」与插件能力之间的桥。跨帧只能传 JSON，所以宿主只桥接白名单方法，并对返回值做字段收敛。

### 3.1 `action.lookup`

声明：

```json
{
  "provides": [
    {
      "slot": "action.lookup",
      "id": "mydict.lookup",
      "contract": 1,
      "languages": ["en"]
    }
  ]
}
```

宿主调用时下发：

```json
{
  "term": "hello",
  "context": { "bookId": "book-1", "lang": "en" }
}
```

`context` 可能为 `null`。`lang` 是当前书语言，仅在阅读器查词时有值。

插件返回：

```json
{
  "term": "hello",
  "results": [
    {
      "headword": "hello",
      "body": "你好；问候语。",
      "source": "我的词典",
      "dictName": "我的词典"
    }
  ]
}
```

宿主侧规则：

- `headword` 和 `body` 都为空的条目会被丢弃；
- `headword` 最多 200 字，`body` 最多 4000 字，`source` / `dictName` 最多 120 字；
- 最多保留 50 条；
- `dictId` 由宿主生成为 `plugin:<pluginId>:<providerId>`，插件自填的被丢弃；
- `knowledge`、`currentBookCompiled` 等内核字段不透传；
- 结果为空时 `missing` 自动为 `true`；
- 超时 15 秒，入参上限 64KB，普通结果上限 256KB。

语言路由：

- `provides[].languages` 声明该来源覆盖的语言；
- 阅读器按书语言过滤，未声明语言的来源始终参与；
- 没有匹配来源时回退全部来源；
- 显式指定来源时跳过路由；
- 助手侧查词没有书上下文，不参与路由。

如果还要让助手直接调用同一份查询能力，可以再加一条工具并用 `provider` 引用：

```json
{
  "id": "mydict.lookup",
  "displayName": "我的词典",
  "description": "查询英文单词释义",
  "module": "reader",
  "cost": "instant",
  "sideEffects": "none",
  "exposure": "assistant",
  "whenToUse": ["用户询问英文单词释义时"],
  "inputSchema": {
    "type": "object",
    "properties": { "term": { "type": "string" } },
    "required": ["term"],
    "additionalProperties": false
  },
  "provider": { "slot": "action.lookup", "id": "mydict.lookup" }
}
```

这类工具由宿主直接调用已注册的提供方，不再经过 `tool.call`。**当前只有 `action.lookup` 的 provider 工具接入了助手执行入口**；`action.quiz` / `export.target` 的 provider 工具不会注册。助手拿到的结果是压缩版：最多 8 条、正文 600 字。

### 3.2 `action.quiz`

声明：

```json
{
  "provides": [
    { "slot": "action.quiz", "id": "mydict.quiz", "contract": 1 }
  ]
}
```

宿主下发（`QuizGenerateRequest` 的 JSON 形式）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `bookId` | string | 书籍 id |
| `chapterId` | string? | 章节 id |
| `bookTitle` | string | 书名 |
| `chapterTitle` | string | 章节名 |
| `conceptName` | string | 概念名 |
| `definition` | string | 定义 |
| `points` | string[] | 要点 |
| `excerpts` | `{cfi,text}[]` | 材料与锚点 |
| `count` | number | 题量，宿主保证 1–20 |
| `difficulty` | `easy` / `standard` / `hard` | 难度 |
| `includeSummary` | boolean? | 章末关卡要求恰好 1 道总结题 |
| `retryNote` | string? | 定向重试说明 |
| `variants` | object[]? | 变式出题材料 |
| `questionFocus` | string[]? | 领域出题偏好 |
| `questionAvoid` | string[]? | 需要回避的内容 |
| `originalQuestionIds` | string[]? | 变式题允许引用的原题 id |
| `model` | string | 模型名（审计用） |
| `validCfis` | string[] | 本次可用的锚点集合（宿主已把 `Set` 展开） |

插件返回：

```json
{
  "questions": [
    {
      "type": "short_answer",
      "stem": "请说明本段的关键主张",
      "rubric": ["指出主张", "说明依据"],
      "sourceCfis": ["epubcfi(...)"]
    }
  ]
}
```

题型与校验：

- `type` 只能是 `single_choice` / `short_answer` / `summary`；
- `sourceCfis` 必须非空，且每个值都要在 `validCfis` 里；
- 四选一必须有 4 个唯一选项、`answerIndex` 在 0–3、并有非空 `explanation`；
- 简答题和总结题必须有 2–4 条 `rubric`；
- 题干重复、与既有题干哈希重复、同一实体问法重复都会被丢弃；
- 变式题的 `variantOf` 必须落在 `originalQuestionIds` 里。

**插件只负责产出原始题目。** 锚点解析、schema、去重、问法与章末总结题校验都由宿主 `validateGeneratedQuestions` 重新执行，返回 `accepted` / `discarded`。插件无法绕过。

`includeSummary` 为真但结果里没有 `summary` 题时，宿主会自动带一条明确的 `retryNote` 重试一次。

超时 90 秒，入参上限 64KB。

### 3.3 `export.target`

声明：

```json
{
  "provides": [
    {
      "slot": "export.target",
      "id": "mydict.markdown",
      "contract": 1,
      "exportTarget": {
        "label": "我的标注 Markdown",
        "extension": "md"
      }
    }
  ]
}
```

宿主下发：

```json
{ "bookId": "book-1" }
```

整库导出时 `bookId` 为 `null`。插件需要自己读取数据：

- `capability.call` 的 `library.list` 枚举书籍；
- `annotations.list` 读取单本标注（`target` 传书 id）；
- 两者都需要对应 `data:read:*` 权限。

文本目标返回：

```json
{ "content": "# 标注\n…", "count": 12, "skipped": 0 }
```

二进制目标（`exportTarget.binary: true`）返回：

```json
{ "base64": "JVBERi0x…", "count": 12 }
```

宿主侧规则：

- 文本按 UTF-8 字节数校验，最大 64 MiB；
- 二进制先 base64 解码，再校验 64 MiB；
- 缺 `content` 或 `base64` 直接报错，不写盘；
- 超时 120 秒；
- 只有导出结果放宽帧消息上限（base64 膨胀 + 128 KiB 余量），其他消息仍按 256KB；
- 写盘、文件扩展名、条数统计都由宿主完成，插件不接触文件系统。

导出的展示名与扩展名来自清单，所以导出菜单不需要先跨帧询问插件。

### 3.4 未接入的槽位

以下情况不会报错，但也不会生效：

- 在 `provides` 里声明 `action.ask`、`import.provider`、`reader.format`、`reader.textFlow`、`knowledge.processor`、`graph.layout`；
- 在 `provides` 里声明 `review.scheduler`（同步契约，跨帧需等 v2）；
- 用 `contributes.tools[].provider` 指向 `action.quiz` / `export.target`。

功能目录会把这些能力标成不可直接调用，助手不会假装调用。

---

## 4. 贡献项参考

### 4.1 `contributes.tools`（助手能力）

```ts
{
  id: string                 // 必须带点号，如 lookup.ecdict
  displayName: string        // ≤ 40
  description: string        // ≤ 200
  module?: 'library' | 'shelf' | 'reader' | 'knowledge' | 'learning'
  scope?: 'book' | 'library' | 'global'   // 缺省 global
  cost?: 'instant' | 'fast' | 'slow'      // 缺省 fast
  sideEffects?: 'none' | 'write' | 'external'  // 缺省 none
  dataScopes?: string[]      // 必须是已声明权限的子集
  exposure?: 'assistant' | 'manual'        // 缺省 manual
  whenToUse: string[]        // 1–6 条，每条 ≤ 120 字
  whenNotToUse?: string[]    // 0–6 条
  inputSchema?: object       // ≤ 8KB
  provider?: { slot: SlotId; id: string }
}
```

规则：

- 工具 `id` 至少含一个 `.`，同一清单内唯一；跨插件重名时按插件 id 排序保留第一个；
- `whenToUse` / `whenNotToUse` 写具体场景，不要重复 `description`；
- `dataScopes` 不是额外授权，只是声明实际读写的权限子集；未在 `permissions` 里声明会判清单非法；
- `exposure` 缺省 `manual`，第三方能力默认不交给助手自动调用；
- 写工具（`sideEffects` 非 `none`）按写操作走审批，没有审批入口时不注册；
- 普通工具由宿主按需创建一个隐藏 iframe，加载 `ui.entry`，握手后发 `tool.call`；
- 超时按 `cost`：`instant` 10s / `fast` 30s / `slow` 120s；
- 入参上限 64KB；
- 模型函数名不允许点号，宿主会替换非法字符并补 6 位哈希后缀，例如 `hello.count-chars` → `hello_count_chars_<hash>`；声明 id 仍是审计与调用的唯一标识；
- 与内置工具重名时再补序号。

助手能「直接调用」需要同时满足四项：插件已启用、提供方可用、`exposure: "assistant"`、宿主注册了同 id 的执行器。缺任一项都会标成不可调用并写明原因。

#### 4.1.1 试运行

设置页「功能目录」里，**用户插件**且已启用的能力旁有 **试运行**：

- 入参按 `inputSchema.required` 生成 JSON 骨架（字符串空串、数字 0、布尔 false、数组空数组），只放必填键，可直接改；
- 执行路由与助手一致：带 `provider` 的能力走对应槽位，普通能力走隐藏 iframe 的 `tool.call`；超时按 `cost`（10s / 30s / 120s）；
- 由用户点击触发，等同手动调用，不再弹审批；`sideEffects` 非 `none` 的条目会标注「会修改数据」，试运行结果不写学习资产；
- 结果展示耗时与 JSON（截断 4000 字）或错误文案，失败保留入参便于重试；
- 内置条目、停用插件、清单里找不到占位工具时不显示入口。

试运行适合验证握手、权限、入参形状与返回值，不替代助手真实回合。

### 4.2 `contributes.skills`（技能）

```ts
{
  id: string
  displayName: string        // ≤ 40
  description: string        // ≤ 200
  module?: 'library' | 'shelf' | 'reader' | 'knowledge' | 'learning'
  exposure?: 'assistant' | 'manual'  // 缺省 manual
  whenToUse: string[]        // 1–6
  whenNotToUse?: string[]    // 0–6
  tools: string[]            // 1–8，必须引用同一清单里的工具 id
}
```

技能不携带代码、不新增授权，只把已声明的工具组合成一个工作流，进入能力目录与助手提示词。技能是否「可直接执行」由引用工具推导。

### 4.3 `contributes.commands`（命令面板）

```ts
{
  id: string
  title: string              // 1–40
  action: CommandAction      // 只能取下面的宿主动作
  hint?: string              // ≤ 24
  keywords?: string[]        // ≤ 8 条，每条 ≤ 24
}
```

`action` 白名单（16 个）：

```
reader.search        reader.notes         reader.bookmarks    reader.toc
reader.settings      reader.shortcuts     reader.dictionary   reader.assistant
reader.knowledge     reader.learning      reader.quiz         reader.feynman
reader.socratic      reader.nextPage      reader.prevPage     reader.library
```

插件不能自带执行代码，命令只是把用户带到宿主已有动作。命令会进入命令面板并标注来源插件；关闭对应资源只会从面板移出，不影响插件其他能力。

### 4.4 `contributes.themes`（主题）

```ts
{
  id: string
  name: string               // 1–40
  dark?: boolean
  palette: Record<string, string>
}
```

必需 token：

```
bg  surface  ink  inkMuted  line  accent
```

可选 token：

```
surface2  inkFaint  accentHover  accentSoft  warm
danger    dangerSoft  contentBg  contentInk  contentLink
```

规则：

- 颜色只接受 hex、`rgb()` / `rgba()`、`hsl()` / `hsla()` 与 `transparent`；
- 不接受 `url()` 等可加载外部资源的写法；
- 内置 id `light` / `sepia` / `green` / `sky` / `dark` / `black` 不可占用；
- 最多消费 24 个插件主题；
- `dark: true` 时未声明的 token 从宿主深色底补齐，否则从浅色底补齐；
- 主题进入阅读设置的主题选择器，选中后写入 `typography.theme`；停用或卸载后回落纸白。

纯主题包用 `execution: "data"`，参考 `extensions/plugins/hello-theme`。

### 4.5 `contributes.ui`（界面挂载）

第三方唯一可用的形态：

```json
{
  "slot": "settings.sections",
  "id": "mydict.panel",
  "title": "我的词典",
  "order": 900,
  "mount": "frame",
  "entry": "dist/frame.html"
}
```

- 只有 `settings.sections` 接受 `mount: "frame"`；
- `mount: "frame"` 时 `entry` 必填，且文件必须存在；
- `order` 可选，数字，用于排序；
- 其他 UI 槽位（`selection.toolbar`、`command.palette`、`home.modules`）目前只接受宿主内容；第三方声明 `mount: "frame"` 会被清单校验拒绝，声明 `mount: "host"` 虽能过校验，但宿主没有第三方组件渲染器，不会显示。
- 面板 frame 和隐藏工具宿主共用同一个 `ui.entry`，所以工具逻辑不要依赖面板已经显示；
- 面板高度通过 `ui.resize` 上报，宿主限制在 80–1200 px。

### 4.6 `contributes.agents`

校验层支持，但运行时未开放：

- 只有 `type: "agent"` 才允许声明；
- 至少一个 Agent 条目；
- 必须申请 `agent:run`；
- 有 `triggers` 时还必须申请 `agent:background` 和 `events:subscribe` 前缀权限；
- `action.ask` 提供方未桥接，第三方 Agent 不会被调用。

结论：**第三方插件不要把 Agent 当交付路径。**

---

## 5. iframe 运行时

### 5.1 安全边界

插件 frame 的属性是：

```html
<iframe sandbox="allow-scripts" src="glossa-plugin://localhost/<pluginId>/<version>/<entry>"></iframe>
```

由此得到：

- 不透明源，没有 `localStorage`、`indexedDB`、宿主 DOM；
- 没有 Tauri IPC；
- 不能 `fetch` / `XHR` / WebSocket：CSP `connect-src 'none'`；
- 不能内联 `<script>`、`eval`、内联事件属性；
- 可以写内联 `<style>`，可以用相对路径加载同包脚本、图片、字体；
- Windows 上资源协议地址是 `http://glossa-plugin.localhost/...`，macOS/Linux 是 `glossa-plugin://localhost/...`，用相对路径即可，不要硬编码。

CSP：

```
default-src 'none';
script-src 'self' glossa-plugin: http://glossa-plugin.localhost;
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob glossa-plugin: http://glossa-plugin.localhost;
connect-src 'none';
font-src 'self' glossa-plugin: http://glossa-plugin.localhost
```

### 5.2 握手

```
插件 iframe                     宿主
    | -- ready ------------------> |
    | <---------------- init ------ |  { nonce, pluginId, locale, dir, theme,
    |                              |    capabilities, tools, providers }
    | -- tool.result / provider.result / request --> |
    | <-- tool.call / provider.call / event / response -- |
```

- 插件先发 `{ channel: 'glossa.frame/v1', type: 'ready', features?: ["chunk"] }`；
- 宿主回 `init`，其中 `nonce` 是本次会话密钥；`init.features` 列出宿主支持的可选能力；
- 可见面板握手超时 8 秒，隐藏工具宿主 15 秒；
- 重复 `ready` 会被忽略，不会换 `nonce`；
- `init` 里只包含已声明且可桥接的工具/提供方；
- `capabilities` 只列出当前权限允许的能力。

`init` 字段：

| 字段 | 说明 |
|---|---|
| `nonce` | 后续所有消息必须携带 |
| `pluginId` | 插件 id |
| `locale` / `dir` | 界面语言与方向 |
| `localization` | 双方支持 `i18n.v1` 时的界面语言快照，见 5.9 |
| `theme` | 宿主主题 token：颜色 + 字体/字号/间距通道，见 5.8 |
| `capabilities` | 可用的能力名，如 `library.list` |
| `tools` | 已声明的工具 id |
| `providers` | 已声明的 `{ slot, id }`，仅可桥接槽位 |

### 5.3 消息信封

所有消息都是 JSON 对象，带 `channel: 'glossa.frame/v1'`。

宿主 → 插件：

| `type` | 字段 | 说明 |
|---|---|---|
| `init` | 见上 | 握手 |
| `tool.call` | `{ nonce, id, tool, input }` | 调用工具 |
| `provider.call` | `{ nonce, id, slot, provider, method, input }` | 调用提供方 |
| `event` | `{ nonce, event, payload, bookId?, at? }` | 主题变化（`theme.changed`）、语言变化（`locale.changed`）或订阅的内核事件 |
| `response` | `{ nonce, id, ok, result?, error? }` | 对插件 `request` 的应答 |
| `frame.chunk` | `{ transferId, index, total, chunk }` | 大消息分片，见下文 |

插件 → 宿主：

| `type` | 字段 | 说明 |
|---|---|---|
| `ready` | `{ features? }` | 开始握手；可声明 `["chunk"]` |
| `tool.result` | `{ nonce, id, ok, result?, error? }` | 工具结果 |
| `provider.result` | `{ nonce, id, ok, result?, error? }` | 提供方结果 |
| `request` | `{ nonce, id, method, params }` | 请求宿主能力/存储 |
| `frame.chunk` | `{ transferId, index, total, chunk }` | 大消息分片，见下文 |

`id` 是调用 id，必须原样带回。`nonce` 错误会累计非法消息；累计 5 条直接销毁 frame。

大于 256KB 的工具/提供方结果，在双方都声明 `chunk` 能力后按 60KB 切分：每片是 UTF-8 安全的 JSON 字符串片段，`transferId` 区分并发传输，`index` 从 0 开始，`total` 为总片数。接收方重组后再按原消息类型与 `nonce` 校验；缺片、重复、乱序越界、超过 8MB / 4096 片或 10 秒未完成都按非法消息计数并丢弃本次传输。未声明 `chunk` 的对端仍按 256KB 单条上限拒收；导出结果继续走放宽的单条上限，不走分片。

### 5.4 `request` 方法

| `method` | `params` | 结果 |
|---|---|---|
| `capability.call` | `{ id, cap, target?, payload? }` | 能力返回值 |
| `storage.get` | `{ key }` | 值或 `null` |
| `storage.set` | `{ key, value }` | `ok: true` |
| `storage.remove` | `{ key }` | 是否删除 |
| `storage.sql.info` | `{}` | 路径、schemaVersion、配额、大小、表名 |
| `storage.sql.exec` | `{ sql, params? }` | `{ changes, lastInsertRowid }` |
| `storage.sql.query` | `{ sql, params?, limit? }` | `{ columns, rows, truncated }` |
| `storage.sql.batch` | `{ statements: [{ sql, params? }] }` | 每条 exec 结果数组 |
| `ui.resize` | `{ height }` | `ok: true`，高度被夹到 80–1200 |
| `log` | `{ level, message }` | `ok: true`，宿主打到 `[plugin]` 前缀 |
| `events.subscribe` | `{ topics: string[] }` | `{ topics }`，返回实际生效的主题 |
| `action.invoke` | — | 恒为 `NOT_FOUND`，当前不可用 |

`capability.call` 的 `params.id` 是本次能力调用 id，应与信封 `id` 一样保持唯一。`target` 用于书籍级能力（`annotations.list`、`notes.list`、`wiki.list`、`wiki.get`、`entities.list`），传书 id；`mastery.list` 与 `review.list` 可省略 `target` 表示跨书。

插件请求超时 30 秒，最多 16 个并发；超过返回 `RATE_LIMITED`。

### 5.5 能力（capability）

当前开放 8 项只读数据能力（另含存储族）：

| 能力 | 需要权限 | 入参 | 返回值 |
|---|---|---|---|
| `library.list` | `data:read:library` | 无 | `[{ id, title, author, format }]` |
| `annotations.list` | `data:read:annotations` | `target` = 书 id | 标注数组（id、quote、note、cfi 等，正文截 2000 字） |
| `notes.list` | `data:read:notes` | `target` = 书 id；`{ limit?, offset? }` | 概念笔记数组（definition / example 截 2000 字，带 `truncated`） |
| `wiki.list` | `data:read:wiki` | `target` = 书 id；`{ limit?, offset? }` | 页面元数据 `{ id, path, title, stale, updatedAt }`，不含正文 |
| `wiki.get` | `data:read:wiki` | `target` = 书 id；`{ path }` | `{ path, title, stale, updatedAt, content, truncated }`，未找到返回 `null` |
| `entities.list` | `data:read:entities` | `target` = 书 id；`{ limit?, offset? }` | `[{ id, name, type }]` |
| `mastery.list` | `data:read:mastery` | `target` 可省略；`{ states?, limit?, offset? }` | 掌握度行数组（value / confidence / state / evidenceCount 等） |
| `review.list` | `data:read:review` | `target` 可省略；`{ includeFuture?, limit? }` | 复习队列行数组（dueAt / intervalDays / reps / lapses 等） |
| `storage.*` | `storage:plugin` 或 `fs:read/write:plugin-data` | 见上 | 见上 |
| `storage.sql.*` | `storage:sql` | 见上 | 见上 |

列表能力的 `limit` 范围 1–200，默认 50；`mastery.list.states` 只接受 `untested` / `weak` / `learning` / `solid` / `mastered`。`wiki.get` 正文按 8000 字截断。书籍级能力缺少 `target` 返回 `INVALID_INPUT`（空载荷按 `{}` 处理）。

**事件订阅（`events.subscribe`）**

```json
{ "channel": "glossa.frame/v1", "type": "request", "nonce": "…", "id": "ev-1",
  "method": "events.subscribe", "params": { "topics": ["reading.chapterFinished", "annotation.*"] } }
```

- `topics` 1–16 个，必须是已登记主题或 `<domain>.*`，重复项自动去重；任一项非法整批拒绝。
- 权限：`events:subscribe` 放行全部；也可写作用域权限 `events:subscribe:reading.chapterFinished` 或 `events:subscribe:annotation.*`。
- 成功后宿主推送 `{ type: "event", event: 主题, payload, bookId, at, nonce }`；`theme.changed` 走同一通道。
- 不做历史回放；帧销毁时订阅自动释放，重复订阅同一主题不会重复投递。

没有网络能力，也没有 `fs:*` 代理。`init.capabilities` 是最好的自检：没出现的能力就是当前不可用。

### 5.6 存储

KV 存储：

- 路径 `plugin-data/<id>/storage.json`；
- 总大小 256KB；
- 单值 64KB；
- 最多 200 个键；
- 跨版本保留，卸载默认保留。

SQLite：

- 路径 `plugin-data/<id>/data.sqlite3`；
- 默认配额 32MB，可在 `storage.sqlite.quotaMb` 声明 1–512；
- 单条 SQL 上限 64KB；
- 参数最多 256 个；
- 默认返回 200 行，最多 1000 行；
- 批处理最多 100 条语句；
- 单条语句超时 5 秒；
- 禁止 `ATTACH` / `DETACH` / `load_extension`；
- PRAGMA 只允许读 `user_version`、`table_info`、`table_xinfo`、`index_list`、`index_info`、`foreign_key_list`，只有 `user_version` 可写；
- `schemaVersion` 是只读展示字段，不会替插件建表。

### 5.7 限制与错误

| 项目 | 限制 |
|---|---|
| 普通帧消息 | 256KB（双方声明 `chunk` 后超限走分片） |
| 分片 | 60KB/片、重组上限 8MB、最多 4096 片、8 路并发、10 秒完成 |
| 导出结果消息 | base64(64MiB) + 128KB（不走分片） |
| 工具/提供方入参 | 64KB |
| 插件请求超时 | 30s |
| 工具超时 | 10s / 30s / 120s（按 `cost`） |
| 查词超时 | 15s |
| 出题超时 | 90s |
| 导出超时 | 120s |
| 并发请求 | 16 |
| 能力列表分页 | `limit` 1–200，默认 50 |
| 事件订阅 | 每次 1–16 个主题 |
| 非法消息 | 5 条后销毁 frame |
| 握手超时 | 可见 8s / 隐藏 15s |
| 错误信息截断 | 500 字 |

插件可返回的错误码：

```
PERMISSION_DENIED  INVALID_INPUT  NOT_FOUND   CONFLICT
TIMEOUT            CANCELLED      RATE_LIMITED  INTERNAL
```

未知错误码会被归为 `INTERNAL`。错误消息会截断到 500 字。

### 5.8 frame UI 视觉契约

frame 插件的界面必须消费宿主注入的主题 token，**禁止私拼字体栈、字号字面量与颜色字面量**。
宿主在 `init.theme` 与 `theme.changed` 事件里下发同一份 `FrameTheme`；把它写成 frame 内的
CSS 变量，所有样式规则只引用变量。这样宿主换主题、调字号档时，插件 UI 自动跟随。

`FrameTheme` 字段（`packages/plugin-api/src/protocol.ts`）：

| 字段 | 类型 | 建议映射的 CSS 变量 | 说明 |
|---|---|---|---|
| `surface` / `surface2` | `string` | `--surface` / `--surface-2` | 背景两级 |
| `ink` / `inkMuted` / `inkFaint` | `string` | `--ink` / `--ink-muted` / `--ink-faint` | 正文三级 |
| `accent` / `line` | `string` | `--accent` / `--line` | 强调色 / 分隔线 |
| `fontSans` | `string?` | `--sans` | 界面字体栈 |
| `fontSerif` | `string?` | `--serif` | 衬线字体栈 |
| `fontMono` | `string?` | `--mono` | 等宽字体栈 |
| `textSizes` | `object?` | `--text-xs` … `--text-3xl` | 七档字号：`xs` / `sm` / `base` / `lg` / `xl` / `2xl` / `3xl`，值为像素字符串（如 `"14px"`） |
| `spacing` | `number[]?` | `--space-1` … `--space-7` | 标准间距档 `[4, 8, 12, 16, 24, 32, 48]`（px） |

**兼容性**：字体/字号/间距是追加字段，七个颜色通道不变——只读颜色的旧 frame 插件不受影响。
反过来，旧版宿主可能不下发新字段（类型上是可选的），所以 frame 内要在 `:root` 给一套兜底
默认值；这是唯一允许出现字体/字号/颜色字面值的地方，且只能作为变量默认，不得写进具体规则。

最小示例（完整参照见 `extensions/plugins/hello-frame/dist/frame.html` / `frame.js`）：

```html
<style>
  /* 兜底默认：仅旧宿主缺省新字段时生效 */
  :root {
    --surface: #fbfaf7; --ink: #1f2328; --ink-muted: #5c6370;
    --accent: #2f6f4f; --line: #e2ded3;
    --sans: -apple-system, "PingFang SC", sans-serif;
    --mono: "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace;
    --text-sm: 13px; --text-base: 14px;
    --space-2: 8px; --space-3: 12px;
  }
  body {
    margin: 0; padding: var(--space-3);
    background: var(--surface); color: var(--ink);
    font-family: var(--sans); font-size: var(--text-sm);
  }
  code { font-family: var(--mono); font-size: var(--text-base); }
</style>
```

```js
const TEXT_SIZE_KEYS = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl']

const applyTheme = (theme) => {
  if (!theme) return
  const root = document.documentElement.style
  const set = (name, value) => {
    if (typeof value === 'string' && value) root.setProperty(name, value)
  }
  set('--surface', theme.surface)
  set('--surface-2', theme.surface2)
  set('--ink', theme.ink)
  set('--ink-muted', theme.inkMuted)
  set('--ink-faint', theme.inkFaint)
  set('--accent', theme.accent)
  set('--line', theme.line)
  set('--sans', theme.fontSans)
  set('--serif', theme.fontSerif)
  set('--mono', theme.fontMono)
  if (theme.textSizes && typeof theme.textSizes === 'object') {
    for (const key of TEXT_SIZE_KEYS) set(`--text-${key}`, theme.textSizes[key])
  }
  if (Array.isArray(theme.spacing)) {
    theme.spacing.forEach((value, index) => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        root.setProperty(`--space-${index + 1}`, `${value}px`)
      }
    })
  }
}

// init 与 theme.changed 走同一入口：
// if (data.type === 'init') applyTheme(data.theme)
// if (data.type === 'event' && data.event === 'theme.changed') applyTheme(data.payload)
```

frame 内 CSS 不在宿主仓库的设计检查器范围内，靠本契约与示例约束；请自觉对齐。

---

### 5.9 界面本地化协议 `i18n.v1`

插件把消息目录写入 `manifest.json` 的 `i18n.messages`。键使用稳定 ID，例如
`panel.ready`。每条消息都提供英文基础译文，其他语言可以逐条补齐。
语言标签使用规范的 BCP 47 写法，例如 `pt-BR`、`zh-Hant`。宿主按选定界面的区域标签、
同地区的默认文字系统、对应文字系统、兼容的基础语言和 `en` 逐条匹配。繁体中文缺译时按这套规则回退到英文。
界面语言和方向由宿主设置决定，数字格式跟随宿主提供的 `formattingLocale`。

清单中的展示字段保留英文字符串，便于旧宿主展示。英文目录里同 ID 的字符串必须与清单一致。
其他语言可为这些稳定字段提供译文。

| 展示字段 | 消息 ID |
| --- | --- |
| 插件 `name` | `plugin.name` |
| 面板、业务模块标题 | `ui.<id>.title`、`modules.<id>.title` |
| 命令标题、提示 | `commands.<id>.title`、`commands.<id>.hint` |
| 工具、技能名称和描述 | `tools.<id>.displayname`、`tools.<id>.description`，技能用 `skills` 前缀 |
| 助手角色名称 | `agents.<id>.displayname` |
| 阅读主题名称 | `themes.<id>.name` |
| 导出菜单名称 | `export.<id>.label` |

运行时消息支持 `{name}` 参数。复数消息可用
`{ "one": "{count} item", "other": "{count} items" }`，按**译文所属语言**的复数规则选分支，
数字按宿主地区格式显示。不同语言目录使用同一组参数，静态清单字段使用普通文本。
一个包最多声明 32 个语言目录和 1024 条英文基础消息，目录 JSON 上限为 128 KiB 字符。

- 使用 SDK 时，`createFrameClient` 自动声明 `i18n.v1`，通过 `onLocaleChange` 通知首轮
  语言和随后的更新。通过 `client.localization` 读取快照，通过 `client.t(id, params)`
  取文案。快照尚未到达或消息未知时，`t` 返回 `undefined`。
- 直接使用帧协议时，在 `ready.features` 声明 `i18n.v1`。双方支持时，宿主通过
  `init.localization` 和同一会话里的 `locale.changed` 事件提供
  `{ locale, formattingLocale, dir, messages }`。每条已解析消息带
  `{ locale, message }`。更新沿用原有 nonce 和上下文。面板应重绘文案并更新自身
  `<html lang dir>`，保留输入、在途调用和已展示的结果。
- 旧插件仍可加载。未声明实时语言能力的可见面板在语言变动后重新握手。
  宿主管理菜单、提示、无障碍标签和错误摘要。运行时错误可用结构化错误码选择界面消息，
  原始诊断、书籍内容、用户输入和 AI 输出由各自的业务流程处理。

发布前用英文系统启动，打开面板后切换到另一语言，检查宿主入口、表单标签、当前结果和
方向是否同步。再切换到插件缺译的语言，检查英文回退。真实 sandbox 页面和 SDK 样板见
[hello-frame](../extensions/plugins/hello-frame/README.md) 与
[sdk-sample](../examples/sdk-sample/README.md)。

## 6. 权限

### 6.1 权限全表

| 类别 | 权限 |
|---|---|
| 数据读取 | `data:read:library`、`data:read:content`、`data:read:annotations`、`data:read:notes`、`data:read:wiki`、`data:read:entities`、`data:read:mastery`、`data:read:review` |
| 数据写入 | `data:write:annotations`、`data:write:notes`、`data:write:wiki`、`data:write:entities`、`data:write:mastery`、`data:write:review`、`data:delete` |
| AI | `ai:complete`、`ai:embed` |
| Agent | `agent:run`、`agent:memory:read`、`agent:memory:write`、`agent:background` |
| UI | `ui:toolbar`、`ui:settings`、`ui:notification`、`ui:action`、`ui:home` |
| 事件 | `events:subscribe`、`events:emit` |
| 文件 | `fs:read:plugin-data`、`fs:write:plugin-data`、`fs:read:import-dir`、`fs:write:export-dir` |
| 网络 | `net:http`、`net:none` |
| 存储 | `storage:plugin`、`storage:sql` |

权限名允许带作用域后缀，例如 `events:subscribe:annotation.created`。

### 6.2 今天真正被执行的权限

**声明权限不等于获得能力。** 当前 iframe 运行时实际执行的只有：

| 权限 | 实际效果 |
|---|---|
| `storage:plugin` | 允许 KV `storage.get/set/remove` |
| `storage:sql` | 允许 `storage.sql.*` 代理 |
| `data:read:library` | 允许 `library.list` |
| `data:read:annotations` | 允许 `annotations.list` |
| `data:read:notes` | 允许 `notes.list` |
| `data:read:wiki` | 允许 `wiki.list` / `wiki.get` |
| `data:read:entities` | 允许 `entities.list` |
| `data:read:mastery` | 允许 `mastery.list` |
| `data:read:review` | 允许 `review.list` |
| `events:subscribe`（或带主题后缀） | 允许 `events.subscribe`，限定可订阅的主题 |
| 工具的 `dataScopes` | 调用工具前逐项检查；缺权限直接 `PERMISSION_DENIED` |

其他权限目前只参与清单校验、安装确认与审计展示，没有对应的代理实现。特别是：

- `net:http` 不会打开网络；CSP 始终 `connect-src 'none'`；
- `fs:*` 没有文件系统代理；
- `ai:*`、`ui:*`、`events:emit` 没有跨帧执行入口；`data:write:*` 也没有写入代理。

另外，运行时只按 `permissions.required` 授权；`permissions.optional` 目前不参与运行时判定。需要用的权限请写进 `required`，并让 `dataScopes` 也落在其中。

---

## 7. 打包与签名

### 7.1 打包

```sh
node scripts/plugin-pack.mjs <插件目录> \
  [--out <zip 路径>] \
  [--legacy-i18n] \
  [--key <私钥.pem>] \
  [--generate-key <私钥.pem>] \
  [--publisher <发布者名>]
```

行为：

- 要求目录根有 `manifest.json`，并先做清单校验；
- 按 UTF-8 路径字节排序，生成确定性 zip；
- 排除 `.DS_Store`、`node_modules`、`signature.json`；
- 默认输出 `<目录名>.glossa.zip`；
- 签名时把 `signature.json` 追加进包。

安装器限制：

| 项目 | 上限 |
|---|---|
| zip 大小 | 50MB |
| 解压后总大小 | 200MB |
| 条目数 | 5000 |
| 压缩比 | 100 |
| manifest 大小 | 1MB |
| 单个资源文件 | 32MB |

### 7.2 签名

生成密钥并签名：

```sh
node scripts/plugin-pack.mjs extensions/plugins/my-dict \
  --generate-key ~/.glossa/my-dict.pem \
  --publisher "Acme" \
  --out dist/my-dict.glossa.zip
```

之后的版本复用同一私钥：

```sh
node scripts/plugin-pack.mjs extensions/plugins/my-dict \
  --key ~/.glossa/my-dict.pem \
  --publisher "Acme" \
  --out dist/my-dict-0.2.0.glossa.zip
```

签名信封：

```json
{
  "formatVersion": 1,
  "algorithm": "ed25519",
  "publisher": "Acme",
  "keyId": "sha256:<公钥指纹>",
  "publicKey": "<base64url>",
  "signature": "<base64url>",
  "signedAt": "2026-11-10T00:00:00Z"
}
```

签名消息：

```
glossa-plugin-v1
<manifestSha256>
<contentDigest>
<id>@<version>
```

`contentDigest` 是对排序后每个文件的「路径 + 0 + 文件 sha256 + 0 + 字节数 + 换行」再做 sha256。打包脚本与 Rust 验签实现必须保持一致。

信任等级：

| 等级 | 条件 |
|---|---|
| `verified` | 包内有 `signature.json`，解压前验签通过，落盘前按暂存目录复算摘要一致 |
| `tofu` | 无签名；首次信任 |

升级时如果发布者公钥变化，安装会被阻止，提示先卸载旧版本。发布者固定后，后续版本必须用同一私钥。

### 7.3 包布局

```
my-dict.glossa.zip
├── manifest.json
├── signature.json        # 可选
├── package.json          # 可选
└── dist/
    ├── index.js
    ├── frame.html
    └── frame.js
```

zip 根目录必须直接是 `manifest.json`；`entry`、`ui.entry` 和 frame 贡献的 `entry` 指向的文件都必须在解压后存在。

---

## 8. 安装、升级、回滚与热重载

### 8.1 安装入口

桌面端：**设置 → 能力与插件 → 第三方插件 → 安装插件包…**，或 **从 Git 仓库安装…**（见 §8.8），或 **从本地目录安装…**（见 §8.9）。

按钮可见条件：

- debug 构建默认可见；
- release 构建需要 `GLOSSA_PLUGIN_DEV_INSTALL=1` 启动应用。

三个入口共用同一套确认面板、依赖检查、锁文件与热重载；区别只在包从哪来。

安装流程：

1. 读取 zip 与 manifest；
2. 校验清单、版本、平台、执行面；
3. 检查插件依赖、反向依赖、发布者公钥；
4. 有签名则解压前验签；
5. 展示确认面板（版本、权限新增、执行面/信任/签名变化、依赖变化、能力与技能差集）；
6. 解压到暂存目录，复算摘要，原子移动到 `plugins/<id>/<version>/`；
7. 写 `plugins.lock.json`；
8. 热重载全部用户插件。

### 8.2 版本与阻断规则

| 情况 | 行为 |
|---|---|
| 新装 | 允许 |
| 同版本重装 | 阻止：「同版本 x.y.z 已安装；如需重装请先卸载」 |
| 升级 | 允许，记录 `previous*` 字段 |
| 降级 | 允许，但确认面板提示 |
| 缺少依赖 | 阻止：「缺少依赖 id range」 |
| 依赖版本不满足 | 阻止 |
| 反向依赖不满足 | 阻止 |
| 发布者公钥变化 | 阻止，要求先卸载旧版 |
| `builtin` 执行面 | 阻止 |
| iOS / Android 可执行插件 | 阻止 |
| 平台不匹配 | 阻止：「插件未声明支持当前平台 x」 |
| iframe 缺 `ui.entry` | 阻止 |
| 信任等级下降 | 警告，不阻止 |
| 执行面变化 | 警告，不阻止 |
| 签名出现/消失 | 警告，不阻止 |

### 8.3 回滚

升级后插件激活失败时：

1. 自动回滚到 `previousVersion`；
2. 依赖、发布者、信任等级与 `previous*` 成对交换；
3. 再次热重载。

设置页每个插件行也有回滚入口（存在 `previousVersion` 时）。

### 8.4 热重载

安装、升级、回滚、卸载提交后都会：

- 注销全部用户插件注册与隐藏 iframe 宿主；
- 按依赖拓扑序重新激活；
- 恢复资源启停与槽位配置。

不需要重启应用。设置页还有 **重新加载插件** 按钮，以及每个插件行的 **重载**：后者只注销该插件的注册与隐藏 iframe 宿主，再重新读取清单并激活，其他插件不重新握手；依赖拓扑只在整包重载时重算。如果重载失败，插件行会显示失败原因；控制台日志带 `[plugin]`，设置页的 **运行记录** 里也能看到宿主侧记录（见 §8.10）。

### 8.5 卸载与数据

- 卸载前检查反向依赖，仍有插件依赖时阻止，并列出依赖方；
- 删除 `plugins/<id>/<version>/`（Git 来源则删除其快照引用，本地目录来源**只删锁条目与回滚记录，不删源码**）与锁文件条目；
- 清理不再被任何锁条目或回滚目标引用的 `plugin-sources/` 快照；
- 默认保留 `plugin-data/<id>/`；
- 设置页「已卸载插件的数据」可列出残留目录与占用，并逐项二次确认删除；
- 已安装插件的数据不能从该入口删除。

### 8.6 数据目录

macOS：

```
~/Library/Application Support/com.glossa.reader/
├── plugins/<id>/<version>/          # zip 来源
├── plugin-sources/<repo>/<commit>/  # Git 来源快照
├── plugins.lock.json
└── plugin-data/<id>/
```

Windows / Linux 使用 Tauri 的 app data 目录规则，identifier 为 `com.glossa.reader`。

不要直接改已安装目录里的文件：锁文件与摘要会与磁盘内容不一致，重新安装会覆盖。本地目录来源不复制源码，直接读原路径；改源码后点插件行 **重载** 即可，无需重新安装。

### 8.7 开发循环建议

1. 改 `dist/`；
2. 提升 `version`（patch 即可）；
3. `node scripts/plugin-pack.mjs <dir> --out /tmp/<name>.glossa.zip`；
4. 设置页安装并确认；
5. 看 `[plugin]` 日志与插件行状态；
6. 卸载时勾选删除数据（如果不想保留测试数据）。

用 Git 来源时不用打包：改完提交并推送，点插件行的 **检查更新** 再同步即可（见 §8.8）。用本地目录来源时连提交都不用：改完点插件行 **重载** 即生效（见 §8.9）。

### 8.8 从 Git 仓库安装（开发模式）

一种不打包的安装方式：应用调用**系统 `git`**（必须在 PATH 中，Windows 需安装 Git for Windows），浅克隆仓库后直接读取源码目录。

**扫描规则**

- 仓库根算一层，向下最多再找两层；目录里一旦有 `manifest.json` 就当作插件根，不再深入；
- 隐藏目录（`.git`、`.github` 等）跳过；
- 一个仓库可以有多个插件，候选列表逐个展示，可分别安装；
- 没有 `manifest.json` 的目录、清单校验失败或缺少 `entry` 文件的候选会列在「跳过」里并给出原因。

**输入与克隆**

- 填仓库地址，可选分支或标签；留空用默认分支；
- 支持 `https://`、`http://`、`ssh://`、`git://`、`file://`、本地绝对路径和 `git@host:path` 形式；
- 执行 `git clone --depth 1 --no-tags [--branch <ref>] <url> <staging>/repo`，取 `HEAD` 提交号后删除 `.git`；
- 凭据完全复用系统 git（SSH agent、credential helper）；应用不保存密码，也不提供凭据输入框；
- 不递归子模块：依赖子模块的文件需要在仓库里就位。

**快照与锁文件**

- 源码不打包，按提交快照到 `plugin-sources/<repoKey>/<commit>/<slug>/`；`slug` 是 `root` 或子目录路径把 `/` 换成 `__`；
- 锁条目多一个 `source` 字段：`{type:"git", url, ref, commit, subdir, repoKey, root}`；
- 信任等级固定为 `dev`，不参与发布者签名校验；设置页插件行标注 `Git · <url> @ <commit>`；
- 提交前会复算 manifest 摘要与整目录内容摘要，暂存被改动时拒绝提交。

**更新与回滚**

- 存在 Git 来源插件时，设置页有 **检查全部更新**：按 `(url, ref)` 分组，每组只浅克隆一次，组内插件按清单 `id` 匹配；结果分「可更新 / 已是最新 / 仓库中已移除」，每个可更新项单独打开确认面板，不提供批量同意；
- 已安装的 Git 插件行也有 **检查更新**：若本次设置页会话已缓存该仓库结果则直接复用，否则只读取所属分组一次；
- 同版本但提交不同 → 同步提交（`previousVersion` 保持当前版本，`previousSource` 记录旧快照），确认面板显示 `同步提交：<旧> → <新>`；
- 同提交 → 提示无需重复安装；
- 版本变化 → 按普通升级/降级流程处理；
- 回滚时 `source` 与 `previousSource` 交换，重新指向旧提交的快照；旧快照在卸载和启动恢复时按锁文件引用清理。

**与 zip 的差异**

| | zip | Git |
|---|---|---|
| 打包 | 需要 `plugin-pack.mjs` | 不需要，直接读源码 |
| 版本来源 | manifest `version` | manifest `version` + 提交号 |
| 更新 | 重新打包安装 | 检查更新后同步 |
| 签名 | 可选，`tofu`/`verified` | 不校验，固定 `dev` |
| 多插件 | 一包一个 | 一仓多个 |
| 适用 | 分发、正式安装 | 开发迭代 |

Git 来源同样受开发门控限制：仅 debug 构建或 `GLOSSA_PLUGIN_DEV_INSTALL=1` 时可用。

### 8.9 从本地目录安装（开发模式）

最快的迭代方式：直接绑定本机插件目录，不打包、不提交、不复制快照。

**入口与门控**

- **设置 → 能力与插件 → 第三方插件 → 从本地目录安装…**；
- 仅 debug 构建，或 release 构建以 `GLOSSA_PLUGIN_DEV_INSTALL=1` 启动时显示；
- 可以点「选择目录」用系统文件选择器，也可以直接粘贴绝对路径后扫描。

**扫描规则**

与 Git 来源一致：根目录算一层，向下最多再找两层；目录里有 `manifest.json` 即视为插件根，不再深入；隐藏目录跳过；一个目录可包含多个插件，候选与「跳过」项分别列出。

**安装与锁文件**

- 不复制源码、不生成快照、不校验签名；信任等级固定为 `dev`；
- 确认面板展示 manifest 摘要与内容摘要（各取前 8 位），提交时按当前目录复算，扫描后被外部改动会拒绝提交；
- 锁条目 `source: { type: "local", path, subdir }`；同版本同目录同内容会被阻止（提示无需重复安装），同版本换目录或改内容按同步处理；从 zip 转本地目录需先卸载，从 Git 转本地目录允许直接同步；
- 插件资源按 canonical 路径从本地根直接提供，目录外的路径会被拒绝。

**迭代与卸载**

- 改完源码点插件行 **重载**，或提升 `version` 后从同一目录重新扫描安装；
- 目录被改名、移动或删除时，插件行显示缺失原因，装载失败；
- 不参与「检查更新 / 检查全部更新」；
- 卸载只删锁条目与回滚记录，**不删除你的源码**。

**与 zip / Git 的差异**

| | zip | Git | 本地目录 |
|---|---|---|---|
| 打包 / 提交 | 需要打包 | 需要提交并推送 | 都不需要 |
| 版本来源 | manifest `version` | `version` + 提交号 | manifest `version` + 内容摘要 |
| 更新方式 | 重新打包安装 | 检查更新后同步 | 改源码后重载 |
| 签名 | 可选 | 不校验，`dev` | 不校验，`dev` |
| 快照 | 解压安装 | 按提交快照 | 不复制，直接读原路径 |
| 适用 | 分发 | 跨机开发 | 本机迭代 |

### 8.10 运行记录

设置页每个插件行的 **运行记录** 展示宿主侧内存诊断环（每插件最多 20 条，最新在前）：

| 类型 | 内容 |
|---|---|
| `就绪` | iframe 完成 `glossa.frame/v1` 握手 |
| `日志` | 插件经 `log` 上报的 info / warn / error |
| `调用` | `tool.call` / `provider.call` 超时或失败（带能力名与错误码） |
| `异常` | 握手超时、非法消息、连续协议错误导致的销毁 |

记录只在本进程有效，不落库、不进助手提示词；消息压平空白并截断到 500 字；卸载或重载不清空历史，按插件 `id` 隔离。面板里的「清空」只清当前插件。

---

## 9. 排错

| 现象 | 常见原因 | 处理 |
|---|---|---|
| 看不到「安装插件包…」 | release 构建且未开开关 | 用 `npm run dev`，或 `GLOSSA_PLUGIN_DEV_INSTALL=1` 启动 |
| 看不到「从本地目录安装…」 | 同上，本地目录入口也受开发门控 | 同上 |
| 本地插件行显示缺失 | 目录被改名、移动或删除 | 恢复目录后点重载，或从新路径重新安装 |
| 本地目录提交被拒绝 | 扫描后目录内容变了 | 重新扫描，按新摘要确认 |
| 工具 / 提供方结果超过 256KB 被拒 | 插件没在 `ready` 里声明 `chunk` | 发 `{type:'ready', features:['chunk']}`，或缩小结果 |
| 安装报 `同版本 x 已安装` | 同版本覆盖 | 提升 `version`，或先卸载 |
| 安装报 `缺少依赖` / `依赖 … 不满足` | `dependencies.plugins` 未满足 | 先装依赖，或调整版本范围 |
| 安装报 `已安装插件 … 依赖 …` | 反向依赖阻断 | 先升级/卸载依赖方 |
| 安装报 `发布者公钥已变更` | 换了签名密钥 | 卸载旧版后重装，或改回原密钥 |
| 安装报 `当前平台不允许运行该执行面` | `builtin` 或移动端可执行 | 改用 `iframe` / `data`，或只在桌面端发布 |
| 安装报 `插件未声明支持当前平台 x` | `platforms` 不含当前平台 | 补平台或去掉 `platforms` |
| 安装报 `iframe 插件缺少 ui.entry` | 没写 `ui.entry` | 补 `ui.entry` 并确保文件存在 |
| 面板一直「等待宿主握手…」 | 没外链脚本、脚本 404、`ready` 没发 | 检查 `<script src>`、文件路径、CSP |
| 面板报「插件界面握手超时」 | 8 秒内没收到 `ready` | 脚本执行报错或未加载；看控制台 |
| 工具不出现 | `exposure` 不是 `assistant`、插件未启用、`sideEffects` 是写且无审批入口 | 改 `exposure`、启用插件、去掉写副作用 |
| 工具调用报 `PERMISSION_DENIED` | `dataScopes` 未在 `required` 里 | 补权限 |
| 工具调用报 `插件未声明该能力` | `contributes.tools` 里没这条 id | 对齐声明 id |
| 工具调用报 `入参超过 64KB 上限` | 输入太大 | 缩小入参 |
| 工具调用超时 | 超过 `cost` 对应时限 | 改 `cost` 或优化逻辑 |
| 查词没有结果 | 返回条目缺 `headword` 或 `body`，字段被丢弃 | 保证两者非空 |
| 查词来源不出现 | `provides` 未声明、资源被关闭、语言不匹配 | 检查启用状态与 `languages` |
| 查词报 `对应插件功能已关闭` | 提供方资源被关 | 设置页「功能开关」打开 |
| 出题全部 `discarded` | 锚点不在 `validCfis`、四选一不是 4 个唯一选项、简答/总结 rubric 不是 2–4 条、题干重复 | 按第 3.2 节修 |
| 导出报 `导出插件没有返回文本内容` | 文本目标没回 `content` | 补 `content` |
| 导出报 base64 无法解码 | 二进制目标返回了非法 base64 | 用标准 base64 |
| 导出报超过 64 MiB | 返回内容过大 | 缩小导出范围 |
| 主题不出现 | 主题 id 占用了内置 id、颜色不是字面量、插件被停用 | 换 id、改颜色、启用插件 |
| 命令不出现 | `action` 不在白名单、命令资源被关、插件停用 | 对照第 4.3 节 |
| `capability.call` 返回 `NOT_FOUND` | 能力名不在 `init.capabilities` | 检查权限与能力名 |
| `action.invoke` 返回 `NOT_FOUND` | 当前未开放 | 不要使用 |
| 存储写入报配额 | KV 超过 256KB / 单值 64KB / 200 键 | 清理或改用 SQLite |
| SQL 报权限不足 | 没申请 `storage:sql` | 在 `required` 里声明 |
| SQL 被拒绝 | `ATTACH` / `DETACH` / 非白名单 PRAGMA | 改用允许的语句 |
| 重载失败 | 激活阶段抛错或槽位冲突 | 看插件行状态与 `[plugin]` 日志；升级失败会自动回滚 |
| 单插件重载后依赖方仍是旧版本 | 单插件重载只重建目标插件的注册与沙箱，不重算依赖拓扑 | 依赖有变化时用「重新加载插件」做全量重载 |
| 看不到「试运行」 | 内置能力、插件停用、或能力 id 在清单里找不到 | 只在已激活的用户插件能力行出现；启用插件后重看 |
| 试运行报「该能力没有可用的执行入口」 | 该能力既没有 `provider` 也没有可派发的工具方法 | 补 `provider` 引用或按第 4 章声明工具 |
| 试运行一直转圈到超时 | 插件脚本没响应 `tool.call` / `provider.call` | 用运行记录看是否有 `调用` 失败；检查消息监听 |
| 运行记录为空 | 插件尚未握手，或面板打开前没有任何事件 | 面板只显示本进程事件；重载插件后重看 |
| 运行记录里出现「异常」 | 握手超时、非法消息、连续协议错误导致销毁 | 对照本节前几行定位脚本错误 |
| 检查完全部更新后又变成「未检查」 | 安装、回滚、卸载、重载会清空仓库级更新缓存 | 重新点「检查全部更新」 |

---

## 10. 参考文件

| 文件 | 内容 |
|---|---|
| [`packages/plugin-api/src/index.ts`](../packages/plugin-api/src/index.ts) | 清单类型、校验、槽位、权限、命令动作、主题 token |
| [`apps/desktop/src/lib/plugin-frame.ts`](../apps/desktop/src/lib/plugin-frame.ts) | iframe 协议、握手、能力代理、存储代理、消息限制 |
| [`apps/desktop/src/lib/plugin-frame-limits.ts`](../apps/desktop/src/lib/plugin-frame-limits.ts) | 普通/导出消息上限 |
| [`apps/desktop/src/lib/plugin-provider-adapters.ts`](../apps/desktop/src/lib/plugin-provider-adapters.ts) | 跨帧 provider 白名单、超时、查词收敛 |
| [`apps/desktop/src/lib/plugin-quiz-adapter.ts`](../apps/desktop/src/lib/plugin-quiz-adapter.ts) | 出题派发与重试 |
| [`apps/desktop/src/lib/plugin-export-adapter.ts`](../apps/desktop/src/lib/plugin-export-adapter.ts) | 导出派发、文本/二进制收敛 |
| [`apps/desktop/src/lib/plugin-tool-host.ts`](../apps/desktop/src/lib/plugin-tool-host.ts) | 隐藏 iframe 工具宿主 |
| [`apps/desktop/src/lib/plugin-tool-executors.ts`](../apps/desktop/src/lib/plugin-tool-executors.ts) | 工具注册条件、超时、写工具 |
| [`apps/desktop/src/lib/plugin-provider-tools.ts`](../apps/desktop/src/lib/plugin-provider-tools.ts) | provider 工具的助手执行入口 |
| [`apps/desktop/src/lib/plugin-install-candidate.ts`](../apps/desktop/src/lib/plugin-install-candidate.ts) | 安装/升级/同步候选检查与提示文案 |
| [`apps/desktop/src/services/plugins/reload.ts`](../apps/desktop/src/services/plugins/reload.ts) | 热重载串行链、单插件重载入口 |
| [`apps/desktop/src/lib/plugin-diagnostics.ts`](../apps/desktop/src/lib/plugin-diagnostics.ts) | 插件运行记录内存环、订阅与清空 |
| [`apps/desktop/src/lib/plugin-trial.ts`](../apps/desktop/src/lib/plugin-trial.ts) | 能力试运行：入参骨架、路由与超时 |
| [`apps/desktop/src/lib/plugin-git-updates.ts`](../apps/desktop/src/lib/plugin-git-updates.ts) | 仓库级更新检查分组与状态汇总 |
| [`apps/desktop/src-tauri/src/plugins.rs`](../apps/desktop/src-tauri/src/plugins.rs) | zip 校验、Git 来源扫描/快照、安装、锁文件、卸载、CSP、包限制 |
| [`apps/desktop/src-tauri/src/plugin_store.rs`](../apps/desktop/src-tauri/src/plugin_store.rs) | SQLite/KV 配额、SQL 授权器 |
| [`apps/desktop/src-tauri/src/plugin_trust.rs`](../apps/desktop/src-tauri/src/plugin_trust.rs) | Ed25519 验签与摘要 |
| [`scripts/plugin-pack.mjs`](../scripts/plugin-pack.mjs) | 确定性打包与签名 |
| [`extensions/plugins/hello-frame`](../extensions/plugins/hello-frame/README.md) | iframe 全量示例：八项只读能力、事件订阅、查词、出题、导出、工具、技能、命令、设置面板 |
| [`extensions/plugins/hello-theme`](../extensions/plugins/hello-theme/README.md) | 纯数据主题示例 |

---

## 11. 版本与兼容

- `apiVersion`：当前 1；宿主接受 1 与 0（N / N-1）。
- 槽位契约：`contract` 当前都是 1；宿主接受 1 与 0。
- `engines.glossa`：声明插件支持的宿主版本范围，校验以[实际 `HOST_VERSION`](../packages/plugin-api/src/manifest.ts) 为准。
- 清单版本：严格 semver，不接受 `v` 前缀。
- 已安装插件必须显式写 `execution`。
- 新增字段通常向后兼容；删除或改名属于契约升级，会同时提升 `apiVersion` / `contract`，宿主保留 N-1 兼容窗口。

上线前的最小检查清单：

- [ ] `manifest.json` 在 zip 根目录；
- [ ] `execution` 为 `iframe` 或 `data`；
- [ ] iframe 包有 `ui.entry`，且 `entry` / `ui.entry` 文件都存在；
- [ ] 只声明 `action.lookup` / `action.quiz` / `export.target` 三个跨帧槽位；
- [ ] `permissions.required` 与实际能力匹配；
- [ ] 工具 `exposure`、`cost`、`sideEffects` 填写正确；
- [ ] 不需要网络、`localStorage`、宿主 DOM；
- [ ] 同版本不重装，每次发版提升 `version`；
- [ ] 签名包复用同一私钥；
- [ ] 在 debug 构建里走通安装 → 热重载 → 调用 → 卸载。
