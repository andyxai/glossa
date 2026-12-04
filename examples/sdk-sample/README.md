# SDK 样板（iframe 插件）

只依赖 `@glossa/plugin-api` 的公开子入口，不引用仓库内部源码：

- `@glossa/plugin-api/client` 负责 `ready`/`init` 握手、`capability.call` 与回调；
- `@glossa/plugin-api/contracts` 提供 `ToolResult` 类型；
- 示例调用 `retrieval.search`、`ai.generate`、`artifacts.propose/submit/proposal`。

## 构建

从仓库根执行，复用根目录锁定的构建工具和 workspace 依赖：

```bash
npm ci
npm --prefix examples/sdk-sample run build   # 产出 examples/sdk-sample/dist/main.js
```

本目录不属于 npm workspace。当前 `@glossa/plugin-api` 仍是仓内私有包，尚未发布 npm 构建与类型产物；直接复制到仓外后执行 `npm install` 不能假设公共 registry 存在同名版本。样板验证的是公开 SDK 接口和自包含打包边界。

宿主加载 `manifest.json` 与 `index.html`；页面会在 `init` 后显示已授予的能力清单，
并在 `body[data-book-id]` 存在时把目标书籍带给单书能力。英文和简体中文文案放在
`manifest.i18n.messages`。SDK 的 `onLocaleChange` 和 `client.t()` 更新已打开面板，
保留输入和最近一次调用结果。

## 发布前自检

- `manifest.json` 通过宿主 `validateManifest`；
- 打包产物只含本目录与 `@glossa/plugin-api` 源码；
- 在真实宿主里完成一次 检索 → 生成 → 草稿提交，保存仍需用户在宿主设置页确认。
