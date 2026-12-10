# Glossa v0.2.0-rc.1

## English

Glossa 0.2.0 release candidate 1. All installers contain app version 0.2.0.

The macOS DMGs use the existing ad hoc signatures and are unnotarized. The Windows installer is unsigned. The Android ARM64 APK uses a debug certificate. Android can update an existing install only when the certificates match. Back up your library before changing builds. The Chrome ZIP can be loaded unpacked from `chrome://extensions` in Developer mode.

Compare downloads against `SHA256SUMS`.

- **Convert scans and book photos on desktop.** Run OCR locally, review recognized pages against the original, and export a reflowable EPUB, Markdown, or PDF. PDF export uses Calibre. The first OCR run can download models and install runtime dependencies.
- **Convert from the terminal.** Build `glossa-convert` from source for batch conversion, page-range selection, and resumable review. [Build and usage guide](https://github.com/andyxai/glossa/blob/6c2b96df1c91d28e147ba49a71b99db09e174db1/docs/DEVELOPMENT.md#扫描书命令行)
- **Connect Unsloth Studio.** Choose it as a local AI source on desktop. The AI settings and in-reader translation setup have been reorganized.
- **Read in Chrome.** Load the unpacked extension to read EPUB and PDF in the browser. The Chrome library, bookmarks, and reading position use local browser storage.

Back up your library before replacing a test build. The database schema remains at 104. Plugins that declare a `0.1.x`-only host range require a compatible update for Glossa 0.2.0.

## 简体中文

这是 Glossa 0.2.0 的第一个公开测试版，各平台应用内版本为 0.2.0。

macOS DMG 沿用临时签名，未经 Apple 公证。Windows 安装包未签名。Android ARM64 APK 沿用调试证书，只有签名一致时才能覆盖安装。切换安装包前请备份书库。Chrome ZIP 解压后，可在 `chrome://extensions` 的开发者模式中加载。

请用 `SHA256SUMS` 校验下载文件。

- **在桌面端识别扫描件和拍照书。** 本机识别后可对照原文逐页校对，并导出可重排 EPUB、Markdown 或 PDF。重排 PDF 需要 Calibre，首次运行 OCR 时可下载模型并安装依赖。
- **从终端批量转换。** 从源码构建 `glossa-convert`，可以选择处理页段、继续上次的识别任务，并导出校对后的内容。 [构建与使用方法](https://github.com/andyxai/glossa/blob/6c2b96df1c91d28e147ba49a71b99db09e174db1/docs/DEVELOPMENT.md#扫描书命令行)
- **接入 Unsloth Studio。** 桌面端可以选用 Studio 中已加载的本地模型，同时更新了 AI 设置和阅读器里的翻译配置入口。
- **在 Chrome 阅读。** 解压并加载扩展，即可打开 EPUB 和 PDF。书库、书签及阅读进度存储在当前浏览器配置中。

覆盖安装测试包前请备份书库。数据库 schema 保持为 104。宿主版本范围仅支持 `0.1.x` 的插件需要更新后才能用于 Glossa 0.2.0。

[Corresponding source / 对应源码](https://github.com/andyxai/glossa/tree/6c2b96df1c91d28e147ba49a71b99db09e174db1)
