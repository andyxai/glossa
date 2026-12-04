# Glossa — Local-first EPUB and PDF reader with AI translation

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa is an ebook reader and study app for desktop and Android. Import your books, translate a passage while you read, and ask questions about the text. When an answer cites a passage, open it in the reader to check the source. Desktop readers can turn chapters into notes and practice material for spaced repetition.

> This branch is the Glossa 0.1.5 development source snapshot. The [project homepage](https://github.com/andyxai/glossa#readme) has the current download and AI setup links.

## What you can do

- **Read and annotate your own books.** Import EPUB, PDF, TXT, Markdown, HTML, DOCX, MOBI/AZW/AZW3, FB2/FBZ and CBZ. Scan folders to find books, save bookmarks and annotations, and keep your place. Layout options such as vertical text and right-to-left reading depend on the format.
- **Translate in the reader and check AI answers against the book.** Select a passage for translation, translate a chapter, or ask a question. The assistant can retrieve relevant passages and link back to the original.
- **Study on desktop.** Organize chapters into notes, wiki pages and an entity graph. Generate practice questions, explain ideas in your own words with Feynman-style exercises, and schedule spaced repetition with FSRS.
- **Keep reading offline and choose your AI provider.** Books, progress and annotations are stored on your device. Offline WordNet and CC-CEDICT lookup is available when the dictionary data is installed. Desktop supports online providers, local inference and CLI tools. Android supports online AI for translation and Q&A.

AI is optional. When you use an online provider, requests can include the selected text, your question, and context retrieved from the book or your notes. CLI tools on desktop follow their own data handling settings. See the [platform configuration](apps/desktop/platform-profiles.json) and [security policy](SECURITY.md).

## Try the browser demo

From the repository root, with **Node.js 24+** and **Python 3**:

```bash
npm ci
npm run demo
```

Open <http://127.0.0.1:4173>. The browser demo uses sample books and simulated backend responses. Try the table of contents, text selection and translation UI without an account or API key. Press Ctrl+C to stop the server.

## Install or build from source

Glossa is in the release-candidate stage. Check [GitHub Releases](https://github.com/andyxai/glossa/releases) for published downloads and the [release notes index](docs/releases/README.md) for the latest package and device verification.

Run `npm run dev` for the native desktop app, `npm run build` for a desktop bundle, or `npm run build:chrome` for the Chrome extension. The development guide covers prerequisites and packaging for macOS, Windows, Linux and Android. [Development guide (Simplified Chinese)](docs/DEVELOPMENT.md)

## Documentation and contributions

- [Documentation index (Chinese and English)](docs/README.md)
- [Contributing guide (English)](CONTRIBUTING.md) · [Internationalization guide (English)](docs/INTERNATIONALIZATION.md)
- [Architecture (Simplified Chinese)](docs/ARCHITECTURE.md) · [Plugin developer guide (Simplified Chinese)](docs/PLUGIN_DEVELOPER_GUIDE.md) · [Public SDK example](examples/sdk-sample/README.md)

The plugin SDK supports desktop extensions such as themes, lookup providers and settings panels. Executable third-party plugins run in sandboxed iframes with permissions checked by the host. [Plugin architecture (Simplified Chinese)](docs/PLUGIN_ARCHITECTURE.md)

Glossa is licensed under [AGPL-3.0-only](LICENSE). The public plugin API uses [MIT](packages/plugin-api/LICENSE). See the [plugin linking exception](LICENSE-EXCEPTION) and [third-party notices](NOTICE).
