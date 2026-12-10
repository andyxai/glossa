<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa（釋讀）｜開源 EPUB / PDF 閱讀器，支援選取翻譯與本機 OCR</h1>
<p align="center">讀外文書時，選取單字或段落直接翻譯。針對書中內容提問，點選引文跳回原文。桌面版也能把掃描 PDF 或書頁照片轉成可重排的 EPUB。</p>
<p align="center">
  <a href="#在本機執行示範"><strong>在本機執行示範</strong></a>
  &nbsp; · &nbsp; <a href="#從原始碼建置">從原始碼建置</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <strong lang="zh-TW">繁體中文</strong> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![Glossa 桌面版顯示《愛麗絲夢遊仙境》的開頭、示範回答與可點選的原文引文](assets/demo-reader.webp)](assets/demo-reader.webp)

圖中是《愛麗絲夢遊仙境》的示範問答。點選引文可回到第一章提到白兔懷錶的段落。

## 開始使用

### 在本機執行示範

安裝 **Node.js 24 或更新版本**與 **Python 3**，在終端機執行以下指令。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

在瀏覽器開啟 <http://127.0.0.1:4173>，用範例書籍試用目錄、文字選取和翻譯。示範使用模擬的 AI 回應，無須帳號或 API 金鑰。按 `Ctrl+C` 停止伺服器。

### 從原始碼建置

- **桌面版與 Android。** 安裝平台所需的工具後，執行 `npm run dev` 啟動桌面版，或用 `npm run build` 建置套件。macOS、Windows、Linux 與 Android 的環境與步驟見[開發指南（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)。
- **Chrome。** 執行 `npm run build:chrome`。在 `chrome://extensions` 啟用開發人員模式，按「載入未封裝項目」並選取 `apps/chrome/dist`。

安裝檔發行後可在 [GitHub Releases](https://github.com/andyxai/glossa/releases) 查看各平台的安裝檔與校驗資訊。

## 設定 AI

閱讀和批註可以離線使用。需要翻譯或問答時，開啟 **設定 → AI 與模型** 選擇來源。

- **桌面版和 Android 的線上服務。** 新增 Anthropic、Gemini 或 OpenAI 相容服務，填入模型與 API 金鑰，再設為預設服務。請求可能包含問題、選取的文字及搜尋到的相關原文或筆記。
- **桌面版的本機模型。** 連接 Ollama 或 Unsloth Studio。若要只使用本機模型，可在設定中停用線上 AI 呼叫。
- **桌面版的命令列工具。** 可連接受支援且已登入的 Codex、Claude Code、Qwen Code 或 Qoder。在書中選取段落，切換助理本輪使用的來源，再檢查傳送預覽。工具沿用各自的帳戶與推論服務。

[![桌面版 AI 與模型設定，顯示依任務設定的預設來源與偵測到的 Codex CLI](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

## 在 EPUB 和 PDF 中選取文字翻譯

遇到難句，可直接在閱讀器選取文字翻譯，也能從工具列翻譯整章。在 **語言與翻譯** 設定目標語言和術語表。儲存的譯文可在本機重新開啟。

## 針對書中內容提問，點選引文核對原文

在書中開啟助理，試著問「作者在哪一章解釋了這個概念？」助理會搜尋相關段落，回答附有引文時可以點選並跳回書中。桌面版也能跨書搜尋已建立索引的原文、標記和筆記，或把範圍縮小到目前的段落或章節。

## 用本機 OCR 把掃描 PDF 轉成 EPUB

在桌面版書庫為掃描 PDF 選擇 **轉換並另存… → 辨識圖文並校對（OCR）**。書頁照片也可從圖片書匯入畫面直接辨識。校對時可逐頁查看原圖並修正辨識文字，再匯出可重排 EPUB、Markdown 或重排 PDF。

辨識在本機執行，第一次使用可能需要連線下載模型和安裝依賴套件。匯出重排 PDF 需要 Calibre。要批次轉換或指定頁面範圍，可從原始碼建置 `glossa-convert`。 [指令建置與使用方式（簡體中文）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md#扫描书命令行)

## 把章節筆記變成間隔複習

桌面版可從章節整理附有出處的筆記和概念圖，並產生練習題。試著用自己的話解釋一個概念，查看回饋，再用 FSRS 安排後續複習。

## 在 Chrome 閱讀日文 EPUB

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 擴充功能中的日文 EPUB 直排與注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 擴充功能的書架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 擴充功能中的日文直排與注音，以及三種語言的示範書架。

**示範書目** · [愛麗絲夢遊仙境](https://www.gutenberg.org/ebooks/11) · [銀河鐵道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [唐吉訶德](https://www.gutenberg.org/ebooks/2000) · [約翰・坦尼爾繪製的白兔插圖](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 各平台功能

| 功能 | 桌面版 | Android 版 | Chrome 擴充功能 |
| --- | --- | --- | --- |
| 匯入與離線閱讀 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支援的電子書和漫畫格式 | EPUB、PDF 及其他支援的本機格式 | EPUB、PDF |
| 閱讀工具 | 掃描資料夾、書籤、標記、筆記和進度 | 掃描資料夾、書籤、標記、筆記和進度 | 目錄、書籤和進度 |
| 離線辭典 | 安裝辭典資料後可使用 WordNet 和 CC-CEDICT | 安裝辭典資料後可使用 WordNet 和 CC-CEDICT | — |
| 翻譯與書籍問答 | 已設定的線上服務、受支援的本機模型或命令列工具 | 已設定的線上服務 | — |
| 掃描書 OCR 與匯出 | EPUB、Markdown、重排 PDF | — | — |
| 學習工具 | 章節筆記、知識頁、概念圖、練習、費曼式回想和 FSRS 複習 | — | — |

書籍、筆記與閱讀進度均儲存在本機。Chrome 擴充功能在目前的瀏覽器設定檔中有獨立書庫。介面支援八種語言，可跟隨系統或手動切換。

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
