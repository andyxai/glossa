<p align="center">
  <img src="assets/glossa.png" width="56" height="56" alt="">
</p>

# Glossa · Open-source EPUB and PDF reader with AI translation

Translate EPUB and PDF in the reader, ask your books questions with clickable citations, and turn chapters into practice. Glossa keeps your library on your device. The desktop app can also convert scans with OCR and supports plugins.

**Run AI locally on a Windows PC or Mac.** Load a model such as Qwen4-35B-A3B in Unsloth Studio and use it in Glossa for in-book translation, questions, and summaries.

[**Install Glossa**](#install-glossa) · [See AI in action](#ai-in-action) · [Run Qwen4 locally](#run-qwen4-locally-with-unsloth-studio) · [Try the browser demo locally](#try-glossa-locally) · [Multilingual reading](#multilingual-reading) · [Plugin design](#plugin-first-design)

<p align="center" dir="ltr">
  <strong lang="en">English</strong> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## AI in action

### Translate EPUB and PDF while you read

Select a phrase or paragraph in an EPUB or a PDF with selectable text. For formats such as EPUB, translate a whole chapter from the reader toolbar and see the translation under each source paragraph. Desktop also offers full-book translation for supported formats. Set a target language per book and use a glossary for recurring names or technical terms. You can reopen saved translations on your device.

[![English text from Alice’s Adventures in Wonderland with Thai translation beneath each paragraph in the Glossa desktop reader](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

Chapter translation in Glossa’s browser demo, with simulated English-to-Thai translations.

### Ask a book and jump to the source

Try “Why does Alice follow the White Rabbit? Show me the passage.” Glossa retrieves relevant text, and the citation in the answer opens that passage in the book. On desktop, you can also ask across indexed books, highlights, notes, and knowledge pages. Narrow the scope to a passage or chapter for a closer reading.

[![Glossa desktop reader showing Alice’s Adventures in Wonderland beside a sample AI answer with a Go to source link](assets/demo-reader.webp)](assets/demo-reader.webp)

In this sample answer, **Go to source** reopens the cited passage in *Alice’s Adventures in Wonderland*.

### Extract key points and practice what you read

On desktop, select a passage to summarize its key points, or compile a chapter into knowledge pages and a concept graph with links to the source. Generate practice questions from the reading, or explain an idea in your own words and get feedback in a Feynman exercise. Add material to review and Glossa schedules spaced repetition using FSRS.

[![Glossa desktop chapter quiz with a submitted answer, explanation, and link to the source in the Simplified Chinese interface](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

A sample chapter quiz in the Simplified Chinese interface. Once you submit an answer, you can read the explanation and open the source passage.

## Install Glossa

Paste this single command into a terminal to install Glossa directly. On Windows, use Git Bash.

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

If you already have a clone, run `bash ./install.sh` from its root instead.

The script downloads the matching installer from the pinned public release `v0.2.0-rc.1`, verifies its SHA-256 checksum, and installs it without Node.js or Rust.

| System | Installation |
| --- | --- |
| macOS (Apple Silicon or Intel) | `~/Applications/Glossa.app` |
| Windows x64 | NSIS installs for the current user |
| Debian or Ubuntu (x64 or ARM64) | `apt` installs the package and may prompt for `sudo` access |

This release candidate has unnotarized macOS packages and an unsigned Windows installer. Its Android APK and Chrome ZIP are available for manual download. [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [GitHub Releases](https://github.com/andyxai/glossa/releases)

## Try Glossa locally

Run the browser demo with **Node.js 24+** and **Python 3**.

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

Open <http://127.0.0.1:4173>. Browse the sample books, select a passage, and explore the translation and assistant controls. This local preview uses a simulated backend and needs no account or API key.

### Build from source

To build and install the desktop app from your current checkout, run `bash ./install.sh --source`. This requires Node.js 24+, stable Rust, and the Tauri prerequisites for your platform.

- **macOS, Windows, or Linux.** Install the Tauri prerequisites for your OS, then run `npm run dev` in the same checkout.
- **Android.** Set up the Android toolchain and build the app using the development guide.
- **Chrome.** Run `npm run build:chrome` after `npm ci`. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select `apps/chrome/dist`.

[Desktop and Android build guide (Simplified Chinese)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)

## Set up AI on desktop or Android

### Run Qwen4 locally with Unsloth Studio

On a Windows x64 PC or an Apple Silicon Mac, pick a Qwen4-35B-A3B quantization that fits your hardware.

1. In Unsloth Studio, search for `unsloth/Qwen4-35B-A3B-GGUF` in the model hub. Download and load the model, then create a local API key under **Settings → API**. [Unsloth’s Qwen4 setup guide](https://unsloth.ai/docs/models/qwen4) · [Unsloth’s local API guide](https://unsloth.ai/docs/basics/api)
2. In Glossa, open **Settings → AI & models → Local models → Configure Unsloth**. Enter the model ID reported by Unsloth’s `/v1/models` endpoint. Glossa prefills `http://127.0.0.1:8888/v1`. Use the port shown in Studio if it differs, then click **Add**.
3. In the new provider card, paste the Studio API key and click **Save key**. Choose **Set as default**, then **Save AI settings**. If you already set a source for a specific task, select Unsloth in **Default sources by task**. Open an EPUB and translate a passage or ask a question. To restrict Glossa’s AI requests to local models, enable **Disable online AI calls**.

Glossa can also connect to Ollama under **Local models**. For online AI on desktop or Android, add a provider such as Anthropic, Gemini, or an OpenAI-compatible endpoint under **Settings → AI & models**.

On desktop, you can set different sources for book Q&A, passage translation, and key-point extraction. For example, use an online model for cited Q&A, local Ollama for passage translation, and Codex for key points. Supported CLI tools include Codex, Claude Code, Qwen Code, and Qoder. For a CLI question about selected text, Glossa shows the excerpt and question for approval before sending. Keep the default AI service selected for desktop Q&A across a book or library. [AI setup guide](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md#5-set-up-ai)

[![Glossa desktop AI settings showing task defaults and a detected Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

Books, reading progress, and annotations are stored on your device. AI is optional. Online providers may receive your question, selected text, or retrieved excerpts. CLI tools use their own provider and account settings.

## Multilingual reading

- **Keep your menus, AI answers, and book translations in the languages you choose.** The app includes English, Simplified and Traditional Chinese, Japanese, Korean, Arabic, Spanish, and Brazilian Portuguese. Follow the device language or choose one in Settings. Set the AI answer language and each book’s translation target independently. Translation targets also include Thai, French, and Russian.
- **Read the original in its own layout.** Glossa can preserve Japanese vertical text and furigana when they are present in the EPUB. Arabic menus use a right-to-left layout. The reader and translation view can display right-to-left text alongside left-to-right text. Available page layouts depend on the book format.
- **Use a model that knows the language you’re reading.** Keep the menus in English, for example, and select Thai as an English book’s translation target. You can also select text in a Thai book and translate it into English. Coverage and quality depend on the selected model. The offline dictionaries cover English (WordNet) and Chinese–English (CC-CEDICT) when installed. Desktop lookup plugins can add sources for other languages.

The screenshots show a Japanese EPUB with vertical text and furigana, and English, Japanese, and Spanish books in Glossa for Chrome.

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Japanese EPUB with vertical text and furigana in Glossa for Chrome"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa for Chrome library showing three EPUBs in English, Japanese, and Spanish"></a>
</p>

**Sample books** · [Alice’s Adventures in Wonderland](https://www.gutenberg.org/ebooks/11) · [Night on the Galactic Railroad](https://www.aozora.gr.jp/cards/000081/card456.html) · [Don Quijote](https://www.gutenberg.org/ebooks/2000) · [White Rabbit illustration by John Tenniel](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## Plugin-first design

Glossa connects reading and study features to the host through versioned plugin interfaces. Built-in plugins supply reading formats, text layouts, local OCR, and review scheduling. Each plugin declares its capabilities in a manifest, and the host resolves providers and attaches their contributions.

The desktop SDK lets you add a dictionary lookup for a language you read, a quiz generator, an export format for annotations, a theme, or a settings panel. Plugins can also contribute tools for the assistant. Executable third-party plugins run inside a sandboxed iframe. The host validates the manifest and checks permissions for calls through its API. [Plugin architecture](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_ARCHITECTURE.md) · [Plugin developer guide](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md) · [Runnable plugin example](https://github.com/andyxai/glossa/blob/main/extensions/plugins/hello-frame/README.md)

## Convert a scanned PDF to EPUB with local OCR

On desktop, open **Convert and save as…** in the library and choose the OCR workflow for a scanned PDF or a folder of book photos. Review recognized text against the original pages, then export a reflowable EPUB, Markdown, or reflowed PDF. The first run may download models and runtime dependencies. Reflowed PDF export requires Calibre. For batch conversion and page ranges, use the `glossa-convert` CLI. [Conversion and CLI guide (Simplified Chinese)](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#%E6%89%AB%E6%8F%8F%E4%B9%A6%E5%91%BD%E4%BB%A4%E8%A1%8C)

## Platforms and reading formats

| | Desktop app | Android app | Chrome extension |
| --- | --- | --- | --- |
| Read offline | EPUB, PDF, TXT, Markdown, HTML, DOCX, and other supported ebooks and comics | EPUB, PDF, and other supported local formats | EPUB and PDF |
| Reading tools | Bookmarks, highlights, notes, and offline dictionaries when installed | Bookmarks, highlights, notes, and offline dictionaries when installed | Table of contents, bookmarks, and reading progress |
| AI sources | Local models via Unsloth Studio or Ollama, online providers, and supported CLI tools | Online providers | — |
| Translation and cited Q&A | Passage, chapter, and full-book translation, plus cited Q&A | Passage and chapter translation, plus cited Q&A with an online provider | — |
| OCR, study, and third-party plugins | Local OCR with page review, chapter practice, FSRS review, and desktop plugins | — | — |

Chrome stores its library in the current browser profile.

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
