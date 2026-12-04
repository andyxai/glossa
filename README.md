<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>Ask your book a question. Go straight to the passage.</strong></p>
<p align="center">Read your EPUBs and PDFs offline. Translate in place, check AI answers against the book, and review what you learned.</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Download Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#why-does-alice-follow-the-white-rabbit">See Glossa in action</a>
  &nbsp; · &nbsp; <a href="#architecture">Architecture</a>
</p>
<p align="center" dir="ltr">
  <strong lang="en">English</strong> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## Why does Alice follow the White Rabbit?

[![Glossa desktop showing the opening of Alice’s Adventures in Wonderland and a sample answer with a clickable source](assets/demo-reader.webp)](assets/demo-reader.webp)

Glossa shows the answer beside the book. Click the source in the desktop app to open the passage in Chapter 1. The screenshot shows a sample answer.

- **Get past a difficult sentence.** Select a word or passage for a lookup or translation, then keep reading on the same page.
- **Check the answer in the book.** Ask about a passage or chapter. Open a cited excerpt to see what the author actually wrote.
- **See what you can recall.** On desktop, save chapter notes, try a practice question, and schedule another review with spaced repetition.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Japanese EPUB with vertical text and ruby annotations in Glossa for Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa for Chrome library showing three EPUBs in English, Japanese, and Spanish"></a>
</p>

Vertical Japanese text with pronunciation guides, alongside a multilingual library in Glossa for Chrome.

**Sample books** · [Alice’s Adventures in Wonderland](https://www.gutenberg.org/ebooks/11) · [Night on the Galactic Railroad](https://www.aozora.gr.jp/cards/000081/card456.html) · [Don Quijote](https://www.gutenberg.org/ebooks/2000) · [White Rabbit illustration by John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Download and install

Open [GitHub Releases](https://github.com/andyxai/glossa/releases) and choose the installer for your platform. Each release lists the platforms and architectures tested. GitHub displays a SHA-256 digest for each installer. Pre-releases are for testing and may have upgrade or signing limitations.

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

The interface includes English, Simplified Chinese, Traditional Chinese, Japanese, Korean, Arabic, Spanish, and Brazilian Portuguese. It follows the device or browser language by default, with English as the fallback and a manual override.

Books, notes, and reading progress are stored locally. Chrome stores its own library in the current browser profile. AI is optional. Requests to an online provider can include the selected text, question, and relevant excerpts retrieved from the book or notes. Desktop CLI tools follow their own data-handling settings.

## How Glossa compares

| Project | What it emphasizes |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | Ebook collection management, metadata, format conversion, and transfer to reading devices. |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | Multi-format document reading on E Ink devices, including layout controls for fixed-page and reflowable formats. |
| [Readest](https://readest.com/docs) | Cross-platform reading with parallel reading, text-to-speech, translation and lookup, and library and reading-progress sync. |
| **Glossa** | A workflow from reading and annotating a passage to checking a cited answer, organizing chapter knowledge, and practicing recall on desktop. |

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

Glossa is licensed under AGPL-3.0-only. Each distributed build's release notes identify where to obtain its corresponding source. Third-party components retain their own notices.
