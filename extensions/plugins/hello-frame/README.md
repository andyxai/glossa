# 你好，沙箱（iframe 示例）

演示第三方 iframe 插件的最小闭环：`glossa.frame/v1` 握手、主题注入、`ui.resize`、
`storage.*`、`capability.call`，以及助手能力 `tool.call` / `tool.result`、查词提供方
`provider.call` / `provider.result`。插件运行在 `sandbox="allow-scripts"` 的不透明源里，
拿不到 `localStorage`、宿主 DOM 或 Tauri IPC。

插件清单的 `i18n.version: 1` 提供英文、简体中文和阿拉伯语目录。设置导航、插件标题、
命令、能力名称和面板共用这些资源。切换应用语言时，面板通过 `locale.changed` 重绘
文字、方向与数字，保留当前结果和订阅。未覆盖的语言按字段回退英文。

主题注入遵循「frame UI 视觉契约」（开发指南 §5.8）：`init.theme` 与 `theme.changed`
事件除七个颜色通道外，还携带宿主的字体栈（`fontSans` / `fontSerif` / `fontMono`）、
七档字号（`textSizes.xs` … `textSizes['3xl']`，像素值字符串）与间距档
（`spacing`，`[4, 8, 12, 16, 24, 32, 48]`）。`frame.js` 的 `applyTheme` 把它们写成
frame 内的 CSS 变量（`--sans` / `--serif` / `--mono` / `--text-*` / `--space-1…7`），
`frame.html` 的所有样式只消费这些变量，不私拼字体、字号与颜色；`:root` 里的字面值
只是旧宿主缺省新字段时的兜底默认。面板底部的「字体通道」一行与等宽输出区
（`#output`）演示三个字体栈与字号档的实际消费。

`contributes.tools` 声明了 `hello.count-chars`（`exposure: assistant`），助手在需要
统计字数时可以直接调用。宿主会为没有打开面板的插件另起一个隐藏 iframe，握手后按
`{ type: 'tool.call', id, tool, input }` 下发请求，插件用 `tool.result` 应答。插件的
`ui.entry` 同时充当无界面工具入口，所以工具处理逻辑不要依赖面板已经显示。

`provides` 声明了 `action.lookup` 提供方 `hello.dictionary`，宿主把它注册成查词来源，
查词面板与助手都能用；`hello.lookup` 这条工具通过 `provider` 字段引用同一份能力，
助手调用时宿主直接走提供方，不再经过 `tool.call`。

`provides` 还声明了 `action.quiz` 提供方 `hello.quiz`：插件只返回原始题干、rubric 与
来源 CFI，锚点解析、schema、去重与章末总结题校验仍由宿主执行。宿主在「设置 → 能力与插件 →
功能开关」或槽位配置里可以把它的顺序调到内置出题之前，测验就会改用这个来源。

`contributes.commands` 声明了 `hello.open-dictionary`：命令面板里会出现「打开本地词典」，
来源标为「你好，沙箱」。插件不能自带执行代码，`action` 只能取系统声明的宿主动作
（`reader.dictionary` 等）；停用该命令只影响命令面板，插件其余能力不变。

`provides` 还声明了 `export.target` 提供方 `hello.markdown`，`exportTarget` 给出菜单名、
扩展名与二进制标记。导出时宿主只传 `bookId`，插件经 `annotations.list` 能力
（`target` 为书 id，需 `data:read:annotations`）读取标注并返回 Markdown；整库导出先走
`library.list` 枚举书籍。插件不接触文件系统，写盘、条数统计与 64 MiB 上限都由宿主做。

面板第二、三排按钮演示八项只读能力里的其余六项：`annotations.list`、`notes.list`、
`wiki.list`、`entities.list` 都要把 `target` 设为书 id（先用 `library.list` 取第一本），
`mastery.list`、`review.list` 允许不给 `target`，按跨书口径查询。长文本会被宿主截断：
标注正文 2000 字符、概念笔记正文 2000 字符、`wiki.get` 正文 8000 字符，并带 `truncated`
标记；`wiki.list` 只返回页面元数据，不返回正文。这些能力分别要求 `data:read:*` 中对应的
权限，manifest 已在 `permissions.required` 里声明。

「订阅阅读事件」按钮调用 `events.subscribe`，登记 `reading.opened`、
`reading.chapterFinished`、`annotation.created`、`wiki.updated` 四个主题（需
`events:subscribe` 权限）。成功后宿主把事件按 `{ type: 'event', event, payload, bookId, at }`
推进帧里，面板直接显示最近一条。订阅是整批生效的：有一个主题不合规或越权就整批失败；
重复登记相同主题不会重复投递，也没有历史回放，面板重开后需要重新订阅。

在仓库根目录用打包脚本产出 zip（确定性文件顺序，排除签名与临时文件）：

```sh
node scripts/plugin-pack.mjs extensions/plugins/hello-frame \
  --out extensions/plugins/hello-frame.glossa.zip
```

需要签名时追加 `--key <pem>`；密钥可用 `--generate-key <pem>` 生成。


安装后自动热重载，不需要重启应用；这个插件会以「沙箱演示」分区出现在简体中文设置页。
安装入口在「设置 → 能力与插件 → 第三方插件 → 安装插件包…」，开发构建默认允许手动安装。
插件产物只依赖 `dist/frame.html` 与 `dist/frame.js`；`dist/index.js` 仅用于满足 iframe
包的 `entry` 契约。完整的开发、打包与排错说明见
[第三方插件开发指南](../../../docs/PLUGIN_DEVELOPER_GUIDE.md)。
