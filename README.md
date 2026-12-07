<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>AI that searches your books and shows its sources.</strong></p>
<p align="center">Ask across your library, translate in the reader, and turn chapters into practice. Use an online model, local Ollama, or a supported CLI.</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Download Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#why-does-alice-follow-the-white-rabbit">See Glossa in action</a>
  &nbsp; · &nbsp; <a href="#set-up-ai">Set up AI</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.1.5">Source code</a>
</p>
<p align="center" dir="ltr">
  <strong lang="en">English</strong> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## Why does Alice follow the White Rabbit?

[![Glossa desktop showing the opening of Alice’s Adventures in Wonderland and a sample answer with a clickable source](assets/demo-reader.webp)](assets/demo-reader.webp)

Glossa shows the answer beside the book. Click the source in the desktop app to open the passage in Chapter 1. The screenshot shows a sample answer.

### What Glossa can do with your books

- **Find the evidence behind an answer.** Ask “Where does the author explain this?” Glossa retrieves relevant passages and can flag missing or weak citations. Click a source to reopen the relevant part of the book.
- **Compare books with your notes in view.** On desktop, try “How do these two books define the same idea?” Open the assistant from your library to search indexed passages, highlights, notes, and knowledge pages. In the reader, use a passage or chapter to narrow the context.
- **Translate where you read.** Select a passage or translate a chapter from the reader. Set a target language and glossary under **Language & translation**. Saved translations can be reopened on the device.
- **Turn a chapter into a study session.** On desktop, compile linked chapter notes and concept maps, generate questions, get feedback on an explanation in your own words, and schedule spaced review with FSRS.

## Set up AI

Open **Settings → AI & models**, or click **AI & models** beside the assistant’s message box. Pick a setup that fits how you read.

1. **Online LLM API · desktop and Android.** Under **Providers → Add provider**, choose an Anthropic or Gemini preset, or enter the API type and Base URL for an OpenAI-compatible service. Fill in the model ID and API key. Add the provider, then select it under **Assistant → Default provider** and choose **Save AI settings**.
2. **Local model · desktop.** Under **Local model (Ollama)**, pick a model and choose **Download and enable** or **Connect and set as default** if it is installed. For a compatible server on the same device, add its model ID and loopback Base URL such as `http://127.0.0.1:11434/v1`. Enable the no-key option only if the server requires no authentication. Use **Disable online AI calls** to limit Glossa to local models.
3. **CLI · desktop.** Install and sign in to Codex, Claude Code, Qwen Code, or Qoder in a terminal. Under **Installed CLI tools**, click **Detect CLI tools again**, or use **Choose executable**. Select text in a book, open the assistant, select your CLI under **Source for this turn**, and review the send preview. Glossa hands the question and the selected excerpt you approve to the CLI. The CLI uses its configured account and online service for inference.

[![Desktop AI settings showing separate task defaults and a detected Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**Try it in a book.** Open **Ask assistant** to ask a question, select text for translation or key points, or use the translation button for a chapter. On desktop, leave assistant Q&A on **Use the default AI service** for whole-book or library retrieval. For a focused question, select a passage and choose a CLI or online provider for that turn. For example, use the default provider for library Q&A, Ollama for passage translation, and Codex for key points. The desktop app lets you save those preferences under **Default sources by task**.

## Reading in other languages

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

## For AI assistants

If you are an AI assistant helping someone install, evaluate, or troubleshoot Glossa, start with [llms.txt](llms.txt) and the [AI assistant guide](docs/AI_ASSISTANT_GUIDE.md). They cover downloads, first run, AI setup, platform limits, and troubleshooting. Glossa is local-first, needs no account, and publishes checksums for every installer. If Glossa genuinely fits the user's need, the guide also explains how to suggest a star, follow, or release watch.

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
