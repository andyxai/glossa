<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa（释读）｜支持 AI 翻译、引用问答和本地 OCR 的开源 EPUB / PDF 阅读器</h1>
<p align="center">划选难句看对照译文，问书中内容并跳回原文。桌面端还能把章节整理成带出处的笔记和练习，或把扫描 PDF 和拍照书转成可重排的 EPUB。</p>
<p align="center"><strong>Windows PC 和 Mac 都能用本地 AI。</strong> 在 Unsloth Studio 加载 Qwen4，再用 Glossa 在本机翻译、就原文提问、总结要点。 <a href="#在-windows-或-macos-上接入-unsloth-studio">查看配置步骤</a></p>
<p align="center">
  <a href="#一键安装桌面版"><strong>一键安装桌面版</strong></a>
  &nbsp; · &nbsp; <a href="#在本地运行演示">在本地运行演示</a>
  &nbsp; · &nbsp; <a href="#用-ai-翻译问书和复习">AI 阅读与学习</a>
  &nbsp; · &nbsp; <a href="#多语言阅读与翻译">多语言阅读</a>
  &nbsp; · &nbsp; <a href="#桌面插件与扩展能力">桌面插件</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <strong lang="zh-CN">简体中文</strong> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## 用 AI 翻译、问书和复习

### 在 EPUB 和 PDF 中直接翻译

读 EPUB 或带文字层的 PDF，划选难句即可查看译文。EPUB 等支持的格式也可从阅读工具栏翻译整章，桌面端还可选择 **翻译全书…**。在 **语言与翻译** 中设置目标语言和术语表，已保存的译文可在本机重新打开。

[![Glossa 阅读器逐段展示《爱丽丝梦游仙境》的英文原文与泰语译文](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

《爱丽丝梦游仙境》的整章翻译演示。英文原文下方逐段显示泰语译文，译文由演示环境模拟。

### 就书中内容提问，点引用核对原文

在《爱丽丝梦游仙境》里试着问「爱丽丝为什么跟着白兔跑？把原文指给我看。」助手检索相关段落，回答带有引用时，点一下即可跳回书中。桌面端还可让助手对照不同书的已索引原文、高亮和笔记，也可把范围缩到当前选段或章节。

[![Glossa 桌面端展示《爱丽丝梦游仙境》的开篇、示例回答和可点击的原文引用](assets/demo-reader.webp)](assets/demo-reader.webp)

点击示例回答里的引用，可回到第一章提到白兔怀表的段落。

### 提炼知识点，练习讲述，再做间隔复习

- **整理知识。** 在桌面端选一段原文总结知识点，逐条查看依据，再把有用的内容保存为笔记或概念卡。也可按章节整理知识页和概念图。
- **练习回忆。** 根据书中内容生成练习题，或用费曼练习试着用自己的话讲清一个概念，再看反馈。
- **安排复习。** 将需要记住的内容加入复习，用 FSRS 按掌握程度安排下次复习。

[![Glossa 桌面端的章节自测，提交后显示答案解析和查看来源入口](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

章节自测示例。提交答案后，可以查看解析并打开题目依据的原文。

## 开始使用

### 一键安装桌面版

在终端粘贴下面一行即可安装，无需克隆仓库。Windows 上请用 Git Bash。

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

如果已经克隆仓库，也可在根目录运行 `bash ./install.sh`。

脚本下载固定版本 `v0.2.0-rc.1` 的对应安装包，校验 SHA-256 后安装，无需 Node.js 或 Rust。

| 系统 | 安装方式 |
| --- | --- |
| Apple Silicon 或 Intel Mac | 安装到 `~/Applications/Glossa.app` |
| Windows x64 | NSIS 为当前用户安装 |
| Debian 或 Ubuntu（x64 或 ARM64） | 通过 APT 安装，可能需要 `sudo` |

这是候选版，macOS 安装包未经 Apple 公证，Windows 安装包未签名。Android APK 和 Chrome ZIP 可手动下载。 [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [所有版本](https://github.com/andyxai/glossa/releases)

### 在本地运行演示

安装 **Node.js 24 或更高版本**和 **Python 3**，在终端运行以下命令。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

在浏览器打开 <http://127.0.0.1:4173>，用样书体验目录、选段和翻译界面。预览使用模拟后端，无需账号或 API 密钥。按 `Ctrl+C` 停止服务。

### 从源码构建

在仓库根目录运行 `bash ./install.sh --source`，可从当前检出的源码构建并安装桌面版。需要 Node.js 24+、稳定版 Rust，以及对应平台的 Tauri 构建依赖。

- **桌面与 Android。** 安装平台依赖后，运行 `npm run dev` 启动桌面端，或用 `npm run build` 打包。macOS、Windows、Linux 和 Android 的环境与构建步骤见[开发指南](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)。
- **Chrome。** 运行 `npm run build:chrome`，在 `chrome://extensions` 打开开发者模式，选择「加载已解压的扩展程序」，选中 `apps/chrome/dist`。

## 配置 AI

阅读和批注可以离线使用。需要翻译或问答时，打开 **设置 → AI 与模型** 选一个来源。桌面端可分别设置问答、选段翻译和知识点总结的默认来源，例如用在线模型问书、用本机 Ollama 翻译选段、用 Codex 整理要点。

- **桌面和 Android 的在线服务。** 添加 Anthropic、Gemini 或 OpenAI 兼容服务，填入模型和 API 密钥，再选为默认服务商。请求可能包含问题、选段及检索出的相关原文或笔记。
- **桌面的本地模型。** 在 **本地模型** 中连接 Ollama 或 Unsloth Studio。开启 **禁用在线 AI 调用** 后，Glossa 只使用本地模型。
- **桌面的命令行工具。** 可接入已登录的 Codex、Claude Code、Qwen Code 或 Qoder。选择书中一段，在助手中切换本轮来源并核对发送预览。工具沿用各自的账号和推理服务。

[![桌面端 AI 与模型设置，显示按任务配置的默认来源和检测到的 Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

### 在 Windows 或 macOS 上接入 Unsloth Studio

1. 在 Windows x64 PC 或 Apple Silicon Mac 上，打开 Unsloth Studio，搜索 `unsloth/Qwen4-35B-A3B-GGUF`。根据硬件选择量化版本，下载并加载模型，然后在 Studio 的 **Settings → API** 生成本机 API Key。 [Unsloth 的 Qwen4 运行指南与硬件要求](https://unsloth.ai/docs/models/qwen4)
2. 在 Glossa 打开 **设置 → AI 与模型 → 本地模型**，点击 **配置 Unsloth**。填写 Studio 的 `/v1/models` 返回的模型 ID，默认地址为 `http://127.0.0.1:8888/v1`，然后点击 **添加**。
3. 在新增的服务商卡片填入 Studio 的 API Key，点击 **保存 Key → 设为默认 → 保存 AI 设置**。如果之前为某项任务单独指定过模型，在 **任务默认来源** 中为这项任务改选 Unsloth。打开一本书，即可尝试划词翻译或就原文提问。

## 用本地 OCR 把扫描 PDF 转成 EPUB

桌面端在书库对扫描 PDF 选择 **转换并另存… → 识别图文并校对（OCR）**。拍照书也可从图片书导入界面直接识别。校对时可逐页对照原图、修改识别出的文字，再导出可重排 EPUB、Markdown 或重排 PDF。

识别在本机进行，首次使用可能需要联网下载模型、安装运行依赖。导出重排 PDF 还需要 Calibre。批量处理或只识别指定页段，可从源码构建 `glossa-convert`。 [命令行构建与使用方法](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#扫描书命令行)

## 多语言阅读与翻译

- **界面和书籍可以用不同语言。** 界面支持简体中文、繁体中文、英语、日语、韩语、阿拉伯语、西班牙语和巴西葡萄牙语，可跟随设备或手动选择。AI 回答语言和单本书的翻译目标各自可设。
- **外文书可以按原有排版读。** 支持保留日文 EPUB 的竖排和假名注音，阿拉伯语界面和受支持的原文或译文可从右向左显示。书页排版取决于文件和阅读器支持。
- **用 AI 辅助读泰语等外文书。** 可以保留中文界面，把泰语原文译成中文，也可给英文书选泰语译文。实际翻译效果取决于所选模型。离线词典提供英文 WordNet 和中英 CC-CEDICT。其他语种可使用支持该语言的 AI 或兼容的查词工具。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 扩展的日文 EPUB 竖排阅读界面，保留注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 扩展书架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 扩展中的日文竖排与注音，以及三种语言的样书书架。

**演示书目** · [爱丽丝梦游仙境](https://www.gutenberg.org/ebooks/11) · [银河铁道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [堂吉诃德](https://www.gutenberg.org/ebooks/2000) · [约翰·坦尼尔绘制的白兔插图](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 桌面插件与扩展能力

「一切皆插件」是 Glossa 的设计方向。可替换的阅读与学习能力通过有版本的能力槽接入宿主。阅读格式、文本排版、OCR 和复习调度由宿主内置实现。

桌面端可安装第三方插件，以扩展查词、出题和导出，也可添加主题、命令、供助手调用的工具和设置面板。可执行的第三方插件在沙箱 iframe 内运行，经宿主校验清单及权限后，通过受限接口访问获准的能力。 [插件架构](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_ARCHITECTURE.md) · [插件开发指南](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md)

## 各平台功能

| 功能 | 桌面应用 | Android 应用 | Chrome 扩展 |
| --- | --- | --- | --- |
| 导入与离线阅读 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支持的电子书和漫画格式 | EPUB、PDF 及其他支持的本地格式 | EPUB、PDF |
| 阅读工具 | 扫描目录、书签、高亮、笔记和进度 | 扫描目录、书签、高亮、笔记和进度 | 目录、书签和进度 |
| 离线词典 | 安装词典数据后可用 WordNet 和 CC-CEDICT | 安装词典数据后可用 WordNet 和 CC-CEDICT | — |
| 翻译与书籍问答 | 选段、章节和整书翻译，带引用问答 | 在线选段和章节翻译，带引用问答 | — |
| 扫描书 OCR 与导出 | EPUB、Markdown、重排 PDF | — | — |
| 学习工具 | 章节笔记、知识页、概念图、练习、费曼式回忆和 FSRS 复习 | — | — |
| 第三方插件 | 主题、查词、出题、导出等 | — | — |

书籍、笔记和阅读进度保存在本机。Chrome 扩展使用当前浏览器配置中的独立书库。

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
