# Glossa（釋讀）｜本機優先的 EPUB / PDF 閱讀器，支援 AI 翻譯

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa 是適用於桌面與 Android 的開放原始碼電子書閱讀與學習應用程式。匯入自己的書，在閱讀時選取文字翻譯，或針對原文提問。回答附有引文時，可以跳回書中核對。桌面版也能把章節整理成筆記和練習，用於間隔複習。

## 可以做什麼

- **匯入、閱讀與註記。** 支援 EPUB、PDF、TXT、Markdown、HTML、DOCX、MOBI/AZW/AZW3、FB2/FBZ 和 CBZ。可掃描資料夾找書，儲存書籤、註記與閱讀進度。直排與從右至左閱讀等版面選項依格式而異。
- **在書內翻譯，對照原文核對回答。** 你可以翻譯選取的段落或章節，也能針對書中內容提問。助理可搜尋相關段落，並在回答裡附上可跳回原文的引文。
- **在桌面版把閱讀變成複習。** 按章節整理筆記、知識頁與實體關係圖，產生練習題，透過費曼練習用自己的話解釋概念，再用 FSRS 安排間隔複習。
- **離線閱讀，自選 AI 來源。** 書籍、進度與註記都儲存在裝置上。裝妥字典資料後，可使用 WordNet 和 CC-CEDICT 離線查詞。桌面版支援線上服務、本機推論及 CLI 工具。Android 的翻譯與問答使用線上 AI。

AI 功能可依需要啟用。使用線上服務時，請求可能包含選取的文字、問題，以及從書籍或筆記取出的上下文。桌面版的 CLI 工具各自有資料處理設定。詳見[平台設定](apps/desktop/platform-profiles.json)與[安全政策（英文）](SECURITY.md)。

## 試用瀏覽器示範

準備好 **Node.js 24+** 和 **Python 3**，在儲存庫根目錄執行：

```bash
npm ci
npm run demo
```

開啟 <http://127.0.0.1:4173>。瀏覽器示範使用範例書籍與模擬的後端回應，無需帳號或 API 金鑰即可試用目錄、文字選取與翻譯介面。按 Ctrl+C 停止伺服器。

## 安裝或從原始碼建置

Glossa 目前處於候選版本階段。已公開的安裝檔見 [GitHub Releases](https://github.com/andyxai/glossa/releases)，最新的套件與實機驗證結果見[版本說明索引（簡體中文）](docs/releases/README.md)。

執行 `npm run dev` 啟動原生桌面程式，或用 `npm run build` 建置桌面安裝套件。macOS、Windows、Linux 與 Android 的環境需求與打包方式見[開發指南（簡體中文）](docs/DEVELOPMENT.md)。

## 文件與貢獻

- [文件索引（中文與英文）](docs/README.md)
- [貢獻指南（英文）](CONTRIBUTING.md) · [國際化指南（英文）](docs/INTERNATIONALIZATION.md)
- [架構與程式碼導覽（簡體中文）](docs/ARCHITECTURE.md) · [外掛開發指南（簡體中文）](docs/PLUGIN_DEVELOPER_GUIDE.md) · [公開 SDK 範例](examples/sdk-sample/README.md)

桌面版外掛 SDK 支援佈景主題、查詞服務和設定面板等擴充。可執行的第三方外掛在 iframe 沙箱中運作，由宿主程式檢查權限。詳見[外掛架構（簡體中文）](docs/PLUGIN_ARCHITECTURE.md)。

Glossa 採用 [AGPL-3.0-only](LICENSE)，公開外掛 API 採用 [MIT](packages/plugin-api/LICENSE)。另見[外掛連結例外條款](LICENSE-EXCEPTION)與[第三方聲明](NOTICE)。
