<p align="center">
  <img src="assets/glossa.png" width="56" height="56" alt="">
</p>

# Glossa · Open-source EPUB and PDF reader with AI translation

Translate a paragraph while you read. Ask a question about the book and jump from a citation to the original passage. On desktop, use Ollama for local AI, turn a scanned PDF into a reflowable EPUB, or review a chapter with spaced repetition.

[**Try the browser demo locally**](#try-glossa-locally) · [Build from source](#build-from-source)

<p align="center" dir="ltr">
  <strong lang="en">English</strong> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![Glossa desktop ebook reader showing Alice’s Adventures in Wonderland beside a sample AI answer with a Go to source link](assets/demo-reader.webp)](assets/demo-reader.webp)

In this sample answer, **Go to source** reopens the cited passage in *Alice’s Adventures in Wonderland*.

## Try Glossa locally

Run the browser demo with **Node.js 24+** and **Python 3**.

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

Open <http://127.0.0.1:4173>. Browse the sample books, select a passage, and try the translation and assistant interfaces. The demo uses simulated AI responses and runs without an account or API key.

### Build from source

- **macOS, Windows, or Linux.** Install the Tauri prerequisites for your OS, then run `npm run dev` in the same checkout.
- **Android.** Set up the Android toolchain and build the app using the development guide.
- **Chrome.** Run `npm run build:chrome` after `npm ci`. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select `apps/chrome/dist`.

[Desktop and Android build guide (Simplified Chinese)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)

Installers will appear in [GitHub Releases](https://github.com/andyxai/glossa/releases) when published.

## What you can do with Glossa

### Translate EPUB and PDF while you read

Select text for a translation beside the original, or translate a chapter from the reader toolbar. Set your target language and add a glossary for names or technical terms. Saved translations can be reopened on your device. Desktop and Android support in-book translation with a configured AI provider.

### Ask questions about a book and check the cited passage

Try “Where does the author explain this?” Glossa retrieves relevant passages and can link each citation back to the book. In the desktop library, you can also ask across indexed books, highlights, notes, and knowledge pages.

### Convert a scanned PDF to EPUB with local OCR

On desktop, open **Convert and save as…** in the library and choose the OCR workflow for a scanned PDF or a folder of book photos. Review recognized text against the original pages, then export a reflowable EPUB, Markdown, or reflowed PDF. The first run may download models and runtime dependencies. Reflowed PDF export requires Calibre. For batch conversion and page ranges, use the `glossa-convert` CLI. [Conversion and CLI guide (Simplified Chinese)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#%E6%89%AB%E6%8F%8F%E4%B9%A6%E5%91%BD%E4%BB%A4%E8%A1%8C)

### Turn chapter notes into spaced repetition

On desktop, turn a chapter into linked notes, a concept graph, and practice questions. Explain an idea in your own words and review it on a spaced repetition schedule powered by FSRS.

## Set up AI on desktop or Android

Open **Settings → AI & models**. Choose an online provider such as Anthropic, Gemini, or an OpenAI-compatible endpoint. Enter the model ID and API key, then set your default provider. On desktop, you can also connect Ollama or a model already loaded in Unsloth Studio under **Local models**.

For a question about selected text, desktop can hand the approved excerpt and question to a configured CLI such as Codex, Claude Code, Qwen Code, or Qoder. Keep the default AI service selected for desktop Q&A across a book or library. [AI setup guide](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md#5-set-up-ai)

[![Glossa desktop AI settings showing task defaults and a detected Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

Books, reading progress, and annotations are stored on your device. AI is optional. Online providers may receive your question, selected text, or retrieved excerpts. CLI tools use their own provider and account settings.

## Platforms and reading formats

| | Desktop app | Android app | Chrome extension |
| --- | --- | --- | --- |
| Read offline | EPUB, PDF, TXT, Markdown, HTML, DOCX, and other supported ebooks and comics | EPUB, PDF, and other supported local formats | EPUB and PDF |
| Reading tools | Bookmarks, highlights, notes, and offline dictionaries when installed | Bookmarks, highlights, notes, and offline dictionaries when installed | Table of contents, bookmarks, and reading progress |
| Translation and cited Q&A | Online providers and local models, with CLI tools for supported tasks | Online providers | — |
| OCR and spaced repetition | Local OCR with page review, chapter notes, and FSRS review | — | — |

Chrome stores its library in the current browser profile. Layout options depend on the book’s format. The screenshots show a Japanese EPUB with vertical text and furigana, and an EPUB library in Glossa for Chrome.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Japanese EPUB with vertical text and furigana in Glossa for Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa for Chrome library showing three EPUBs in English, Japanese, and Spanish"></a>
</p>

**Sample books** · [Alice’s Adventures in Wonderland](https://www.gutenberg.org/ebooks/11) · [Night on the Galactic Railroad](https://www.aozora.gr.jp/cards/000081/card456.html) · [Don Quijote](https://www.gutenberg.org/ebooks/2000) · [White Rabbit illustration by John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Documentation and source

[Documentation](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [Glossa 0.2.0 notes](https://github.com/andyxai/glossa/blob/main/docs/releases/v0.2.0.md) · [Contributing](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md) · [Versioned source](https://github.com/andyxai/glossa/tree/source/0.2.0) · [llms.txt](https://github.com/andyxai/glossa/blob/main/llms.txt)

```mermaid
flowchart LR
    A["Open an EPUB or PDF"] --> B["Reader: render, navigate, anchor selections"]
    B --> C["Local library: highlights, notes, and progress"]
    B --> D["Native apps: translation and cited Q&A"]
    C --> E["Desktop: chapter notes, practice, and review"]
    D --> B
```

Glossa is licensed under [AGPL-3.0-only](https://github.com/andyxai/glossa/blob/main/LICENSE). The plugin API is licensed under [MIT](https://github.com/andyxai/glossa/blob/main/packages/plugin-api/LICENSE). [Third-party notices](https://github.com/andyxai/glossa/blob/main/NOTICE)
