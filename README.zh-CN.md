<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>向书提问，一键回到原文。</strong></p>
<p align="center">离线读自己的 EPUB 和 PDF。难句当场翻译，回答回书里核对，读完还能练习和复习。</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ 下载 Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#爱丽丝为什么跟着白兔跑">看看 Glossa 怎么用</a>
  &nbsp; · &nbsp; <a href="#功能架构">架构</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <strong lang="zh-CN">简体中文</strong> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## 爱丽丝为什么跟着白兔跑？

[![Glossa 桌面端展示《爱丽丝梦游仙境》的开篇、示例回答和可点击的原文引用](assets/demo-reader.webp)](assets/demo-reader.webp)

答案和原文同屏。点桌面端助手里的引用，就能回到第一章写到白兔怀表的那段。图中是示例回答。

- **难句就在原地读懂。** 划选生词或一段话，查词或翻译，留在当前页接着读。
- **有答案，也能查出处。** 针对段落或章节提问，点开引用，看看作者在原文里是怎么写的。
- **读完一章，试试还能记得多少。** 在桌面端把章节整理成笔记，做一道练习，再用间隔复习安排下一次回顾。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 扩展的日文 EPUB 竖排阅读界面，保留注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 扩展书架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 扩展中的日文竖排与注音，以及三种语言的样书书架。

**演示书目** · [爱丽丝梦游仙境](https://www.gutenberg.org/ebooks/11) · [银河铁道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [堂吉诃德](https://www.gutenberg.org/ebooks/2000) · [约翰·坦尼尔绘制的白兔插图](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 下载与安装

在 [GitHub Releases](https://github.com/andyxai/glossa/releases) 选择对应系统和架构的安装包。每次发版会注明已验证的平台，文件旁有 SHA-256 校验值。预发布版用于测试，签名和升级可能有限制。

| 平台 | 安装方法 |
| --- | --- |
| macOS | 打开 Apple Silicon 或 Intel 对应的 DMG，把 Glossa 拖到「应用程序」。 |
| Windows | 如有对应架构的 MSI 或 EXE，下载并运行。 |
| Linux | 选择发行版和架构对应的 DEB、RPM 或 AppImage。 |
| Android | 下载对应的 APK。系统可能要求允许当前应用安装 APK。 |
| 桌面 Chrome | 解压 ZIP，在 `chrome://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，然后从扩展菜单打开 Glossa。 |

## 各平台功能

| 功能 | 桌面应用 | Android 应用 | Chrome 扩展 |
| --- | --- | --- | --- |
| 导入与离线阅读 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支持的电子书和漫画格式 | EPUB、PDF 及其他支持的本地格式 | EPUB、PDF |
| 阅读工具 | 扫描目录、书签、高亮、笔记和进度 | 扫描目录、书签、高亮、笔记和进度 | 目录、书签和进度 |
| 离线词典 | 标准包内置 WordNet 和 CC-CEDICT | 标准包内置 WordNet 和 CC-CEDICT | — |
| 翻译与书籍问答 | 已配置的在线服务、受支持的本地模型或命令行工具 | 已配置的在线服务 | — |
| 学习工具 | 章节笔记、知识页、概念图、练习、费曼式回忆和 FSRS 复习 | — | — |

界面内置八种语言，默认跟随设备或浏览器，不支持的语言回退英语，也可手动选择。书籍、笔记和进度保存在本地，Chrome 使用当前浏览器配置存储。AI 可以按需启用。向在线服务提问时，选段、问题和检索到的相关摘录可能发送给所选服务。桌面命令行工具遵循各自的数据处理设置。

## 与同类项目的差异

| 项目 | 侧重的场景 |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | 管理书藏和元数据、转换格式，以及把电子书传到阅读设备。 |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | 墨水屏上的多格式阅读，支持固定版面和流式排版调整。 |
| [Readest](https://readest.com/docs) | 跨设备阅读、双书对读、朗读、翻译、查词和同步。 |
| **Glossa** | 阅读时定位和核对来源，桌面端把章节转成笔记、练习和复习内容。 |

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

- **阅读内核**选择格式处理器并建立原文定位，供书签、高亮和引用使用。EPUB 和 PDF 渲染基于 Foliate JS 和 PDF.js。
- **原生应用**用 React 构建界面，用 Tauri 和 Rust 访问系统。SQLite 保存书库、标注和学习记录。
- **知识与 AI**在指定范围检索原文，通过网关调用所选服务。桌面学习功能使用章节记录和原文定位生成练习及复习内容。
- **桌面插件**通过声明文件和宿主接口接入功能。能执行代码的第三方插件面板在沙箱 iframe 中运行，并由宿主检查权限。
- **Chrome 扩展**使用 Manifest V3、共享阅读内核和 IndexedDB，在浏览器内保存书籍、书签与进度。

## 许可证

Glossa 使用 AGPL-3.0-only。发版说明会注明对应源码的获取方式，第三方组件保留各自的声明。
