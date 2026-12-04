# Glossa — EPUB and PDF reader for reading and study

> **[Download Glossa installers](https://github.com/andyxai/glossa/releases) · [下载安装包](https://github.com/andyxai/glossa/releases)**

[Features by platform](#features-by-platform) · [Architecture](#architecture) · [简体中文](#简体中文)

Glossa is a local-first EPUB and PDF reader with in-reader translation, book Q&A with links to cited passages, and desktop study tools. Import your own books, read offline, and collect highlights and notes. On desktop, use the same chapters and notes to build a study guide, generate practice questions, and schedule spaced repetition.

**Start with a book.** Import an EPUB or PDF. Select unfamiliar text to look it up or translate it. If you ask a question, follow its citation back to the passage and check the answer against the book. On desktop, you can organize what you learned into notes and review it later.

## Download and install

Open [GitHub Releases](https://github.com/andyxai/glossa/releases) and choose the installer for your platform. Each release lists the platforms and architectures actually tested, plus a SHA-256 file for verifying downloads. Pre-releases are for testing and may have upgrade or signing limitations.

| Platform | Installation |
| --- | --- |
| macOS | Open the matching DMG and drag Glossa to Applications. Choose Apple Silicon or Intel as indicated in the release notes. |
| Windows | Run the MSI or EXE for your architecture, when available. |
| Linux | Choose the DEB, RPM, or AppImage offered for your distribution and architecture. |
| Android | Download the APK matching your device. Android may ask you to allow installation from the app you used to open it. |
| Desktop Chrome | Extract the Chrome ZIP. Open `chrome://extensions`, enable Developer mode, and use **Load unpacked** on the extracted folder. Open Glossa from the extensions menu. |

## Features by platform

| Capability | Desktop app | Android app | Chrome extension |
| --- | --- | --- | --- |
| File import and offline reading | EPUB, PDF, TXT, Markdown, HTML, DOCX, and supported ebook and comic formats | EPUB, PDF, and other supported local formats | EPUB and PDF |
| Reading tools | Folder scan, bookmarks, highlights and notes, reading progress | Folder scan, bookmarks, highlights and notes, reading progress | Contents, bookmarks, reading progress |
| Offline dictionary | WordNet and CC-CEDICT in standard builds | WordNet and CC-CEDICT in standard builds | — |
| Translation and book Q&A | Configured online providers, supported local models or CLI tools | Configured online providers | — |
| Desktop study workspace | Chapter notes, wiki pages, concept graph, practice questions, Feynman-style recall, and FSRS review | — | — |

The interface includes English, 简体中文, 繁體中文, 日本語, 한국어, العربية, Español, and Português (Brasil). It follows the device or browser language by default, with English as the fallback and a manual override.

Books, notes, and reading progress are stored locally. Chrome stores its own library in the current browser profile. AI is optional. Requests to an online provider can include the selected text, question, and relevant excerpts retrieved from the book or notes. Desktop CLI tools follow their own data-handling settings.

## How Glossa compares

| Project | What it emphasizes |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | Ebook collection management, metadata, format conversion, and transfer to reading devices. |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | Multi-format document reading on E Ink devices, including layout controls for fixed-page and reflowable formats. |
| [Readest](https://readest.com/docs) | Cross-platform reading with parallel reading, text-to-speech, translation and lookup, and library and reading-progress sync. |
| **Glossa** | A workflow from reading and annotating a passage to checking a cited answer, organizing chapter knowledge, and practicing recall on desktop. |

For example, when reading a textbook, you can highlight a definition, ask how it relates to an earlier chapter, open the cited passages, and return to the same material later in a desktop review session.

## Architecture

```mermaid
flowchart LR
    A["Import a book or document"] --> B["Reader: render, navigate, anchor selections"]
    B --> C["Local library: highlights, notes, and progress"]
    B --> D["Native apps: dictionary, translation, and cited Q&A"]
    C --> E["Desktop: chapter knowledge, practice, and review"]
    D --> B
    E --> B
```

- **Reading engine.** The shared reader selects a format handler and gives bookmarks, highlights, and citations locators back into the originating document. EPUB and PDF rendering build on Foliate JS and PDF.js.
- **Native apps.** React renders the reader, library, and study tools. Tauri and Rust handle system access and persistence, with SQLite for library records, annotations, and study data.
- **Knowledge and AI.** A retrieval layer finds passages within the selected scope. The AI gateway routes translation and questions to the configured provider. The desktop knowledge and review layers use chapter records and source locations to organize study material.
- **Desktop extensions.** Manifest-defined plugins attach to host capabilities. Executable third-party panels run in a sandboxed iframe with host permission checks.
- **Browser extension.** The Manifest V3 extension bundles the EPUB and PDF reader and uses IndexedDB for files, bookmarks, and progress in Chrome.

## License

Glossa is licensed under AGPL-3.0. Each distributed build's release notes identify where to obtain its corresponding source. Third-party components retain their own notices.

## 简体中文

Glossa 是一款本地优先的 **EPUB、PDF 电子书阅读器**，支持在阅读时划词翻译、向书籍提问并跳回引用原文。桌面端还支持把章节和笔记整理成知识页与练习题，用 FSRS 做间隔复习。

### 下载与使用

在 [GitHub Releases](https://github.com/andyxai/glossa/releases) 按系统和架构选择安装包。实际验证的平台、安装方式和 SHA-256 以当期发行说明为准。

- **桌面端**支持导入书籍、扫描目录、书签、高亮和笔记。配置 AI 后可划词翻译、追问原文，整理章节知识、概念图和复习内容。
- **Android 端**侧重手机阅读，支持目录扫描、离线查词、书签和高亮，可配置在线翻译与书籍问答。
- **Chrome 扩展**在浏览器内离线阅读 EPUB 和 PDF，保存目录定位、书签和阅读进度。解压 ZIP 后在 `chrome://extensions` 开启开发者模式并加载文件夹。

应用内置八种界面语言，默认跟随系统或浏览器，不支持的语言回退英语，也可以手动切换。书籍和阅读记录保存在本地。选择在线 AI 时，选段、问题和检索到的相关原文可能会发送给所选服务。

### 与同类项目的差异

| 项目 | 主要使用场景 |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | 管理电子书藏、整理元数据、转换格式并传到阅读设备。 |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | 在墨水屏阅读设备上阅读多种文档，并调整固定版面和流式排版。 |
| [Readest](https://readest.com/docs) | 跨平台阅读、双书对读、朗读、翻译、查词和阅读同步。 |
| **Glossa** | 从阅读和标注出发，核对引用原文，再在桌面端把章节整理成笔记、练习和间隔复习。 |

例如，读教材时可以划出一个定义，询问它和前一章的概念有什么联系，打开引用核对原文，再把相关内容带到后续复习中。

### 功能架构

1. **阅读内核**按文件格式渲染，给目录、书签、标注和引用提供原文定位。
2. **原生应用**用 React 构建界面，用 Tauri 和 Rust 访问文件与系统服务，书库、标注和学习记录写入本机 SQLite。
3. **知识与 AI 层**从选定的书籍或章节检索原文，由网关调用所选 AI 服务，并提供回到引用原文的入口。桌面学习功能在此基础上整理知识、生成练习和安排复习。
4. **插件与浏览器扩展**有独立运行边界。桌面插件通过宿主接口和权限运行，Chrome 扩展复用 EPUB、PDF 阅读内核，并通过 IndexedDB 保存浏览器内的书籍和记录。
