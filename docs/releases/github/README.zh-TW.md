<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa（釋讀）｜支援 AI 翻譯、引用問答與本機 OCR 的開源 EPUB / PDF 閱讀器</h1>
<p align="center">選取難句查看對照譯文，針對書中內容提問，再從引文跳回原文。桌面版也能把章節整理成附有出處的筆記與練習，或把掃描 PDF 和書頁照片轉成可重排的 EPUB。</p>
<p align="center"><strong>Windows PC 和 Mac 都能使用本機 AI。</strong> 在 Unsloth Studio 載入 Qwen4，再用 Glossa 在本機翻譯、針對原文提問或整理重點。 <a href="#在-windows-或-macos-上連接-unsloth-studio">查看設定步驟</a></p>
<p align="center">
  <a href="#一鍵安裝桌面版"><strong>一鍵安裝桌面版</strong></a>
  &nbsp; · &nbsp; <a href="#在本機執行示範">在本機執行示範</a>
  &nbsp; · &nbsp; <a href="#用-ai-翻譯提問與複習">AI 閱讀與學習</a>
  &nbsp; · &nbsp; <a href="#多語言閱讀與翻譯">多語言閱讀</a>
  &nbsp; · &nbsp; <a href="#桌面外掛程式與擴充功能">桌面外掛程式</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <strong lang="zh-TW">繁體中文</strong> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## 用 AI 翻譯、提問與複習

### 在 EPUB 和 PDF 中直接翻譯

遇到難句，可選取文字查看對照譯文，也能從閱讀工具列翻譯整章。桌面版還可選擇 **翻譯全書…**。在 **語言與翻譯** 設定目標語言和術語表，儲存的譯文可在本機重新開啟。

[![Glossa 閱讀器逐段顯示《愛麗絲夢遊仙境》的英文原文與泰語譯文](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

《愛麗絲夢遊仙境》的整章翻譯示範。英文原文下方逐段顯示泰語譯文，譯文由示範環境模擬。

### 針對書中內容提問，點選引文核對原文

在《愛麗絲夢遊仙境》裡試著問「愛麗絲為什麼跟著白兔跑？請指出原文。」助理會搜尋相關段落，回答附有引文時可以點選並跳回書中。桌面版也能對照多本書中已建立索引的原文、標記和筆記，或把範圍縮小到目前的段落或章節。

[![Glossa 桌面版顯示《愛麗絲夢遊仙境》的開頭、示範回答與可點選的原文引文](assets/demo-reader.webp)](assets/demo-reader.webp)

點選示範回答的引文，可回到第一章提到白兔懷錶的段落。

### 整理重點、練習解說，再做間隔複習

- **整理重點。** 在桌面版選取一段原文並整理重點，逐一查看依據，再把有用的內容儲存成筆記或概念卡。也可以依章節整理知識頁與概念圖。
- **練習回想。** 根據書中內容產生練習題，或透過費曼練習，試著用自己的話說明一個概念，再查看回饋。
- **安排複習。** 把想記住的內容加入複習，由 FSRS 依熟悉程度安排下次複習。

[![Glossa 桌面版章節自我測驗，作答後顯示解析和原文連結](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

章節自我測驗範例。作答後可查看解析，並開啟題目所依據的原文。畫面為簡體中文介面。

## 開始使用

### 一鍵安裝桌面版

在終端機貼上下方這一行即可安裝，無須複製儲存庫。Windows 請使用 Git Bash。

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

如果已複製儲存庫，也可在根目錄執行 `bash ./install.sh`。

指令碼會下載固定版本 `v0.2.0-rc.1` 的對應安裝檔，驗證 SHA-256 後安裝，無須 Node.js 或 Rust。

| 系統 | 安裝方式 |
| --- | --- |
| Apple Silicon 或 Intel Mac | 安裝至 `~/Applications/Glossa.app` |
| Windows x64 | 由 NSIS 為目前使用者安裝 |
| Debian 或 Ubuntu（x64 或 ARM64） | 透過 APT 安裝，可能需要 `sudo` |

這是候選版本，macOS 安裝檔未經 Apple 公證，Windows 安裝檔未簽署。Android APK 和 Chrome ZIP 可手動下載。 [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [所有版本](https://github.com/andyxai/glossa/releases)

### 在本機執行示範

安裝 **Node.js 24 或更新版本**與 **Python 3**，在終端機執行以下指令。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

在瀏覽器開啟 <http://127.0.0.1:4173>，用範例書籍體驗目錄、選取文字和翻譯介面。預覽使用模擬後端，無須帳號或 API 金鑰。按 `Ctrl+C` 停止伺服器。

### 從原始碼建置

在儲存庫根目錄執行 `bash ./install.sh --source`，可從目前簽出的原始碼建置並安裝桌面版。需要 Node.js 24+、穩定版 Rust，以及所用平台的 Tauri 建置相依套件。

- **桌面版與 Android。** 安裝平台所需的工具後，執行 `npm run dev` 啟動桌面版，或用 `npm run build` 建置套件。macOS、Windows、Linux 與 Android 的環境與步驟見[開發指南（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)。
- **Chrome。** 執行 `npm run build:chrome`。在 `chrome://extensions` 啟用開發人員模式，按「載入未封裝項目」並選取 `apps/chrome/dist`。

## 設定 AI

閱讀和批註可以離線使用。需要翻譯或問答時，開啟 **設定 → AI 與模型** 選擇來源。桌面版可分別設定問答、段落翻譯和重點整理的預設來源，例如用線上模型問答、用本機 Ollama 翻譯段落、用 Codex 整理重點。

- **桌面版和 Android 的線上服務。** 新增 Anthropic、Gemini 或 OpenAI 相容服務，填入模型與 API 金鑰，再設為預設服務。請求可能包含問題、選取的文字及搜尋到的相關原文或筆記。
- **桌面版的本機模型。** 連接 Ollama 或 Unsloth Studio。若要只使用本機模型，可在設定中停用線上 AI 呼叫。
- **桌面版的命令列工具。** 可連接受支援且已登入的 Codex、Claude Code、Qwen Code 或 Qoder。在書中選取段落，切換助理本輪使用的來源，再檢查傳送預覽。工具沿用各自的帳戶與推論服務。

[![桌面版 AI 與模型設定，顯示依任務設定的預設來源與偵測到的 Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

### 在 Windows 或 macOS 上連接 Unsloth Studio

1. 在 Windows x64 PC 或搭載 Apple Silicon 的 Mac 上開啟 Unsloth Studio，搜尋 `unsloth/Qwen4-35B-A3B-GGUF`。選擇適合硬體的量化版本，下載並載入模型，再到 Studio 的 **Settings → API** 建立本機 API 金鑰。 [Unsloth 的 Qwen4 執行指南與硬體需求](https://unsloth.ai/docs/models/qwen4)
2. 在 Glossa 開啟 **設定 → AI 與模型 → 本機模型**，點選 **設定 Unsloth**。填入 Studio 的 `/v1/models` 傳回的模型 ID，預設位址為 `http://127.0.0.1:8888/v1`，再點選 **加入**。
3. 在新增的服務商卡片填入 Studio 的 API 金鑰，點選 **儲存 Key → 設為預設 → 儲存 AI 設定**。若曾為個別任務指定來源，到 **任務預設來源** 將該任務改用 Unsloth。開啟一本書，就能選取文字翻譯或針對原文提問。

## 用本機 OCR 把掃描 PDF 轉成 EPUB

在桌面版書庫為掃描 PDF 選擇 **轉換並另存… → 辨識圖文並校對（OCR）**。書頁照片也可從圖片書匯入畫面直接辨識。校對時可逐頁查看原圖並修正辨識文字，再匯出可重排 EPUB、Markdown 或重排 PDF。

辨識在本機執行，第一次使用可能需要連線下載模型和安裝依賴套件。匯出重排 PDF 需要 Calibre。要批次轉換或指定頁面範圍，可從原始碼建置 `glossa-convert`。 [指令建置與使用方式（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#扫描书命令行)

## 多語言閱讀與翻譯

- **介面和書籍可以使用不同語言。** 介面支援繁體中文、簡體中文、英語、日語、韓語、阿拉伯語、西班牙語和巴西葡萄牙語，可以跟隨裝置或手動選擇。AI 回答語言和個別書籍的翻譯目標可分別設定。
- **依原有版面閱讀外文書。** 可保留日文 EPUB 的直排與假名注音，阿拉伯語介面和受支援的原文或譯文可由右至左顯示。書頁排版依檔案與閱讀器的支援情形而定。
- **用 AI 輔助閱讀泰語等外文書。** 可以保留繁體中文介面，把泰語原文譯成中文，也可以為英文書選擇泰語譯文。實際翻譯效果取決於所選模型。離線辭典提供英文 WordNet 和中英 CC-CEDICT。其他語言可使用支援該語言的 AI 或相容的查詞工具。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 擴充功能中的日文 EPUB 直排與注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 擴充功能的書架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 擴充功能中的日文直排與注音，以及三種語言的示範書架。

**示範書目** · [愛麗絲夢遊仙境](https://www.gutenberg.org/ebooks/11) · [銀河鐵道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [唐吉訶德](https://www.gutenberg.org/ebooks/2000) · [約翰・坦尼爾繪製的白兔插圖](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 桌面外掛程式與擴充功能

「一切皆可透過外掛組合」是 Glossa 的設計方向。可替換的閱讀與學習功能透過具版本的擴充介面接入主程式。閱讀格式、文字排版、OCR 和複習排程由主程式內建。

桌面版可安裝第三方外掛，擴充查詞、出題和匯出，也可加入佈景主題、命令、供助理呼叫的工具及設定面板。可執行的第三方外掛在沙箱 iframe 中執行，主程式會核對外掛宣告與權限，並透過受限介面提供已授權的功能。 [外掛架構（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_ARCHITECTURE.md) · [外掛開發指南（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md)

## 各平台功能

| 功能 | 桌面版 | Android 版 | Chrome 擴充功能 |
| --- | --- | --- | --- |
| 匯入與離線閱讀 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支援的電子書和漫畫格式 | EPUB、PDF 及其他支援的本機格式 | EPUB、PDF |
| 閱讀工具 | 掃描資料夾、書籤、標記、筆記和進度 | 掃描資料夾、書籤、標記、筆記和進度 | 目錄、書籤和進度 |
| 離線辭典 | 安裝辭典資料後可使用 WordNet 和 CC-CEDICT | 安裝辭典資料後可使用 WordNet 和 CC-CEDICT | — |
| 翻譯與書籍問答 | 段落、章節與全書翻譯，附引文的問答 | 線上段落與章節翻譯，附引文的問答 | — |
| 掃描書 OCR 與匯出 | EPUB、Markdown、重排 PDF | — | — |
| 學習工具 | 章節筆記、知識頁、概念圖、練習、費曼式回想和 FSRS 複習 | — | — |
| 第三方外掛程式 | 佈景主題、查詞、出題、匯出等 | — | — |

書籍、筆記與閱讀進度均儲存在本機。Chrome 擴充功能在目前的瀏覽器設定檔中有獨立書庫。

## 功能架構

```mermaid
flowchart LR
    A["匯入書籍或文件"] --> B["閱讀引擎：呈現、導覽、定位原文"]
    B --> C["本機書庫：標記、筆記和進度"]
    B --> D["原生版：查詞、翻譯和引用問答"]
    C --> E["桌面版：章節知識、練習與複習"]
    D --> B
    E --> B
```

EPUB 與 PDF 分別使用 Foliate JS 和 PDF.js 呈現。原生應用程式透過 Tauri 和 Rust 存取系統，並以 SQLite 儲存書庫、批註和學習資料。Chrome 擴充功能沿用閱讀引擎，以 IndexedDB 儲存資料。 [架構與程式碼導覽（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/ARCHITECTURE.md)

## 文件與授權條款

- 查找開發、貢獻與疑難排解資料。 [文件索引](https://github.com/andyxai/glossa/blob/main/docs/README.md)
- 供 AI 助理查詢安裝方式、AI 設定與平台差異。 [llms.txt](https://github.com/andyxai/glossa/blob/main/llms.txt) · [AI 助理指南](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)
- Glossa 採用 AGPL-3.0-only，第三方元件保留各自的授權。 [授權條款](https://github.com/andyxai/glossa/blob/main/LICENSE) · [第三方聲明](https://github.com/andyxai/glossa/blob/main/NOTICE)
