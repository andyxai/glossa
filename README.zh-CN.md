# Glossa（释读）｜本地优先的 EPUB / PDF 阅读器，支持 AI 翻译

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa 是面向桌面和 Android 的开源电子书阅读与学习应用。导入自己的书，在阅读器里划词翻译、就原文提问。回答带有引用时，可以点回书中核对。桌面端还能把章节整理成笔记和练习，用于间隔复习。

## 它能做什么

- **导入、阅读和批注。** 支持 EPUB、PDF、TXT、Markdown、HTML、DOCX、MOBI/AZW/AZW3、FB2/FBZ 和 CBZ。可扫描文件夹找书，保存书签、批注和阅读进度。竖排、从右到左阅读等排版选项因格式而异。
- **在书内翻译，对照原文核实回答。** 可以翻译选段或章节，也可以就书中内容提问。助手能检索相关段落，并在回答中提供跳回原文的引用。
- **在桌面端把阅读变成复习。** 按章节整理笔记、知识页和实体关系图，生成练习题，用费曼练习试着用自己的话解释概念，再用 FSRS 安排间隔复习。
- **离线阅读，自选 AI 来源。** 书籍、进度和批注保存在本机。安装相应数据后，可用 WordNet 和 CC-CEDICT 离线查词。桌面端支持在线服务、本地推理和 CLI 工具。Android 的翻译与问答使用在线 AI。

AI 功能可按需启用。使用在线服务时，请求可能包含选段、问题，以及从书籍或笔记中检索到的上下文。桌面端的 CLI 工具遵循各自的数据处理设置。详见[平台配置](apps/desktop/platform-profiles.json)和[安全政策（英文）](SECURITY.md)。

## 试用浏览器演示

准备 **Node.js 24+** 和 **Python 3**，在仓库根目录运行：

```bash
npm ci
npm run demo
```

打开 <http://127.0.0.1:4173>。浏览器演示使用样书和模拟后端响应，无需账号或 API 密钥即可试用目录、选段和翻译界面。按 Ctrl+C 停止服务。

## 安装或从源码构建

Glossa 目前处于发布候选阶段。已公开的安装包见 [GitHub Releases](https://github.com/andyxai/glossa/releases)，最新的打包和实机验证情况见[版本说明索引](docs/releases/README.md)。

用 `npm run dev` 启动原生桌面应用，用 `npm run build` 构建桌面安装包。macOS、Windows、Linux 和 Android 的环境要求及打包方式见[开发指南](docs/DEVELOPMENT.md)。

## 文档与贡献

- [文档索引（中英双语）](docs/README.md)
- [贡献指南（英文）](CONTRIBUTING.md) · [国际化指南（英文）](docs/INTERNATIONALIZATION.md)
- [架构与代码地图](docs/ARCHITECTURE.md) · [插件开发指南](docs/PLUGIN_DEVELOPER_GUIDE.md) · [公开 SDK 示例](examples/sdk-sample/README.md)

桌面端插件 SDK 支持主题、查词提供方和设置面板等扩展。第三方可执行插件运行在 iframe 沙箱中，由宿主检查权限。详见[插件架构](docs/PLUGIN_ARCHITECTURE.md)。

Glossa 使用 [AGPL-3.0-only](LICENSE) 许可，公开插件 API 使用 [MIT](packages/plugin-api/LICENSE) 许可。另见[插件链接例外](LICENSE-EXCEPTION)和[第三方声明](NOTICE)。
