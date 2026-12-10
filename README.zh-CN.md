<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa（释读）｜开源 EPUB / PDF 阅读器，支持划词翻译和本地 OCR</h1>
<p align="center">读外文书时，划选单词或段落直接翻译。就书中内容提问，点引用回到原文。桌面端还能把扫描 PDF 或拍照书转成可重排的 EPUB。</p>
<p align="center">
  <a href="#在本地运行演示"><strong>在本地运行演示</strong></a>
  &nbsp; · &nbsp; <a href="#从源码构建">从源码构建</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <strong lang="zh-CN">简体中文</strong> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![Glossa 桌面端展示《爱丽丝梦游仙境》的开篇、示例回答和可点击的原文引用](assets/demo-reader.webp)](assets/demo-reader.webp)

图中是《爱丽丝梦游仙境》的示例问答。点击引用，可回到第一章提到白兔怀表的段落。

## 开始使用

### 在本地运行演示

安装 **Node.js 24 或更高版本**和 **Python 3**，在终端运行以下命令。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

在浏览器打开 <http://127.0.0.1:4173>，用样书试试目录、选段和翻译。演示采用模拟 AI 响应，无需账号或 API 密钥。按 `Ctrl+C` 停止服务。

### 从源码构建

- **桌面与 Android。** 安装平台依赖后，运行 `npm run dev` 启动桌面端，或用 `npm run build` 打包。macOS、Windows、Linux 和 Android 的环境与构建步骤见[开发指南](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)。
- **Chrome。** 运行 `npm run build:chrome`，在 `chrome://extensions` 打开开发者模式，选择「加载已解压的扩展程序」，选中 `apps/chrome/dist`。

安装包发布后可在 [GitHub Releases](https://github.com/andyxai/glossa/releases) 查看各平台的安装包和校验信息。

## 配置 AI

阅读和批注可以离线使用。需要翻译或问答时，打开 **设置 → AI 与模型** 选一个来源。

- **桌面和 Android 的在线服务。** 添加 Anthropic、Gemini 或 OpenAI 兼容服务，填入模型和 API 密钥，再选为默认服务商。请求可能包含问题、选段及检索出的相关原文或笔记。
- **桌面的本地模型。** 在 **本地模型** 中连接 Ollama 或 Unsloth Studio。开启 **禁用在线 AI 调用** 后，Glossa 只使用本地模型。
- **桌面的命令行工具。** 可接入已登录的 Codex、Claude Code、Qwen Code 或 Qoder。选择书中一段，在助手中切换本轮来源并核对发送预览。工具沿用各自的账号和推理服务。

[![桌面端 AI 与模型设置，显示按任务配置的默认来源和检测到的 Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

## 在 EPUB 和 PDF 中划词翻译

遇到难句，直接在阅读器划选文字翻译，也可从工具栏翻译整章。在 **语言与翻译** 中设置目标语言和术语表。保存的译文可以在本机重新打开。

## 就书中内容提问，点引用核对原文

在书里打开助手，试试问「作者在哪一章解释了这个概念？」助手会搜索相关段落，回答带有引用时可以点击回到书中。桌面端还可以跨书检索已索引的原文、高亮和笔记，或者把范围缩到当前选段或章节。

## 用本地 OCR 把扫描 PDF 转成 EPUB

桌面端在书库对扫描 PDF 选择 **转换并另存… → 识别图文并校对（OCR）**。拍照书也可从图片书导入界面直接识别。校对时可逐页对照原图、修改识别出的文字，再导出可重排 EPUB、Markdown 或重排 PDF。

识别在本机进行，首次使用可能需要联网下载模型、安装运行依赖。导出重排 PDF 还需要 Calibre。批量处理或只识别指定页段，可从源码构建 `glossa-convert`。 [命令行构建与使用方法](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#扫描书命令行)

## 把章节笔记变成间隔复习

桌面端可以从章节整理带出处的笔记和概念图、生成练习题。试着用自己的话解释一个概念，查看反馈，再用 FSRS 安排后续复习。

## 在 Chrome 阅读日文 EPUB

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 扩展的日文 EPUB 竖排阅读界面，保留注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 扩展书架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 扩展中的日文竖排与注音，以及三种语言的样书书架。

**演示书目** · [爱丽丝梦游仙境](https://www.gutenberg.org/ebooks/11) · [银河铁道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [堂吉诃德](https://www.gutenberg.org/ebooks/2000) · [约翰·坦尼尔绘制的白兔插图](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 各平台功能

| 功能 | 桌面应用 | Android 应用 | Chrome 扩展 |
| --- | --- | --- | --- |
| 导入与离线阅读 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支持的电子书和漫画格式 | EPUB、PDF 及其他支持的本地格式 | EPUB、PDF |
| 阅读工具 | 扫描目录、书签、高亮、笔记和进度 | 扫描目录、书签、高亮、笔记和进度 | 目录、书签和进度 |
| 离线词典 | 安装词典数据后可用 WordNet 和 CC-CEDICT | 安装词典数据后可用 WordNet 和 CC-CEDICT | — |
| 翻译与书籍问答 | 已配置的在线服务、受支持的本地模型或命令行工具 | 已配置的在线服务 | — |
| 扫描书 OCR 与导出 | EPUB、Markdown、重排 PDF | — | — |
| 学习工具 | 章节笔记、知识页、概念图、练习、费曼式回忆和 FSRS 复习 | — | — |

书籍、笔记和阅读进度保存在本机。Chrome 扩展使用当前浏览器配置中的独立书库。界面支持八种语言，可跟随系统或手动切换。

## 功能架构

```mermaid
flowchart LR
    A["导入书籍或文档"] --> B["阅读内核：渲染、导航、原文定位"]
    B --> C["本地书库：高亮、笔记、进度"]
    B --> D["原生端：查词、翻译、带引用问答"]
    C --> E["桌面端：章节知识、练习、复习"]
    D --> B
    E --> B
```

EPUB 和 PDF 分别基于 Foliate JS 和 PDF.js。原生应用通过 Tauri 和 Rust 访问系统，并使用 SQLite 存储书库、批注及学习记录。Chrome 扩展复用阅读内核，使用 IndexedDB 存储数据。 [架构与代码地图](https://github.com/andyxai/glossa/blob/main/docs/ARCHITECTURE.md)

## 文档与许可证

- 查找开发、贡献和排错资料。 [文档索引](https://github.com/andyxai/glossa/blob/main/docs/README.md)
- 安装、AI 配置和平台差异的机器可读入口。 [llms.txt](https://github.com/andyxai/glossa/blob/main/llms.txt) · [AI 助手指南](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)
- Glossa 使用 AGPL-3.0-only，第三方组件保留各自的许可。 [许可证](https://github.com/andyxai/glossa/blob/main/LICENSE) · [第三方声明](https://github.com/andyxai/glossa/blob/main/NOTICE)
