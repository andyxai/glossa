<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>向書提問，一鍵回到原文。</strong></p>
<p align="center">離線讀自己的 EPUB 和 PDF。難句當場翻譯，回答回書裡核對，讀完還能練習與複習。</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ 下載 Glossa</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#愛麗絲為什麼跟著白兔跑">看看 Glossa 怎麼用</a>
  &nbsp; · &nbsp; <a href="#功能架構">架構</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <strong lang="zh-TW">繁體中文</strong> · <a href="README.ja.md" lang="ja">日本語</a> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## 愛麗絲為什麼跟著白兔跑？

[![Glossa 桌面版顯示《愛麗絲夢遊仙境》的開頭、示範回答與可點選的原文引文](assets/demo-reader.webp)](assets/demo-reader.webp)

答案和原文並列。點選桌面版助理的引文，就能回到第一章提到白兔懷錶的那一段。圖中是示範回答。

- **難句當場讀懂。** 選取生詞或一段文字，查字典或翻譯，留在原頁繼續讀。
- **有答案，也能查出處。** 針對段落或章節提問，打開引文，看看作者在原文中怎麼寫。
- **讀完一章，試試還記得多少。** 在桌面版把章節整理成筆記，做一道練習，再用間隔複習安排下次回顧。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa Chrome 擴充功能中的日文 EPUB 直排與注音"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="Glossa Chrome 擴充功能的書架，展示英文、日文和西班牙文 EPUB"></a>
</p>

Glossa Chrome 擴充功能中的日文直排與注音，以及三種語言的示範書架。

**示範書目** · [愛麗絲夢遊仙境](https://www.gutenberg.org/ebooks/11) · [銀河鐵道之夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [唐吉訶德](https://www.gutenberg.org/ebooks/2000) · [約翰・坦尼爾繪製的白兔插圖](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## 下載與安裝

在 [GitHub Releases](https://github.com/andyxai/glossa/releases) 選擇適用於系統及架構的安裝檔。每次發行會註明已驗證的平台，檔案旁有 SHA-256 校驗值。預發行版供測試，簽署和升級方式可能有限制。

| 平台 | 安裝方式 |
| --- | --- |
| macOS | 開啟 Apple Silicon 或 Intel 對應的 DMG，將 Glossa 拖入「應用程式」。 |
| Windows | 若有適用架構的 MSI 或 EXE，下載後執行。 |
| Linux | 選擇適用於發行版和架構的 DEB、RPM 或 AppImage。 |
| Android | 下載相符的 APK。系統可能要求允許目前的應用程式安裝 APK。 |
| 桌面版 Chrome | 解壓縮 ZIP，在 `chrome://extensions` 啟用開發人員模式，選擇「載入未封裝項目」，再從擴充功能選單開啟 Glossa。 |

## 各平台功能

| 功能 | 桌面版 | Android 版 | Chrome 擴充功能 |
| --- | --- | --- | --- |
| 匯入與離線閱讀 | EPUB、PDF、TXT、Markdown、HTML、DOCX 及支援的電子書和漫畫格式 | EPUB、PDF 及其他支援的本機格式 | EPUB、PDF |
| 閱讀工具 | 掃描資料夾、書籤、標記、筆記和進度 | 掃描資料夾、書籤、標記、筆記和進度 | 目錄、書籤和進度 |
| 離線詞典 | 標準套件內建 WordNet 和 CC-CEDICT | 標準套件內建 WordNet 和 CC-CEDICT | — |
| 翻譯與書籍問答 | 已設定的線上服務、受支援的本機模型或命令列工具 | 已設定的線上服務 | — |
| 學習工具 | 章節筆記、知識頁、概念圖、練習、費曼式回想和 FSRS 複習 | — | — |

介面內建八種語言，預設跟隨裝置或瀏覽器，未支援的語言會使用英語，也可手動切換。書籍、筆記和進度均儲存在本機，Chrome 使用目前的瀏覽器設定檔。AI 可按需啟用。使用線上服務時，選取的文字、問題及所檢索的相關摘錄可能送往所選服務。桌面命令列工具採用各自的資料處理設定。

## 與類似專案的差異

| 專案 | 常用場景 |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | 管理藏書與詮釋資料、轉換格式，以及將電子書傳到閱讀裝置。 |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | 在電子紙裝置上閱讀多種格式，調整固定版面或可重排文字。 |
| [Readest](https://readest.com/docs) | 跨平台閱讀、並排閱讀、朗讀、翻譯、查詞和同步。 |
| **Glossa** | 閱讀時核對引文，在桌面端把章節整理成筆記、練習和複習內容。 |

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

- **閱讀引擎**選擇格式處理器，提供書籤、標記和引文的原文定位。EPUB 和 PDF 基於 Foliate JS 與 PDF.js 呈現。
- **原生版**使用 React 建構介面，透過 Tauri 與 Rust 存取系統。SQLite 儲存書庫、標註和學習資料。
- **知識與 AI**從指定範圍檢索原文，透過閘道呼叫所選服務。桌面版使用章節資料和原文位置整理練習與複習內容。
- **桌面外掛程式**經由宣告檔與宿主介面接入功能。第三方面板在沙箱 iframe 中執行，宿主會驗證權限。
- **Chrome 擴充功能**採用 Manifest V3，沿用閱讀引擎，並透過 IndexedDB 儲存書籍、書籤和進度。

## 授權條款

Glossa 採用 AGPL-3.0-only。發行說明會標出對應原始碼的取得方式，各第三方元件保留其聲明。
