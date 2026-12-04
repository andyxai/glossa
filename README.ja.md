<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa</h1>
<p align="center"><strong>本に問いかけ、答えの根拠を原文で読む。</strong></p>
<p align="center">手元の EPUB や PDF をオフラインで読めます。難しい箇所はその場で翻訳し、AI の回答は原文で確認。読んだ内容は練習と復習に活かせます。</p>
<p align="center">
  <a href="https://github.com/andyxai/glossa/releases"><kbd><strong>↓ Glossa をダウンロード</strong></kbd></a>
  &nbsp; · &nbsp; <a href="#アリスはなぜ白ウサギを追いかけたのか">Glossa の使い方</a>
  &nbsp; · &nbsp; <a href="#構成">構成</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <strong lang="ja">日本語</strong> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

## アリスはなぜ白ウサギを追いかけたのか？

[![デスクトップ版の『不思議の国のアリス』の冒頭と、原文に戻れるサンプル回答](assets/demo-reader.webp)](assets/demo-reader.webp)

本と回答が同じ画面に並びます。デスクトップ版で引用を開くと、第1章の白ウサギと懐中時計のくだりに戻れます。画面はサンプル回答です。

- **難しい一文もその場で読み解く。** 単語や一節を選択して辞書で調べたり翻訳したりし、そのページで読み続けられます。
- **回答の根拠を原文で確かめる。** 段落や章について質問し、引用を開いて著者の言葉を確かめられます。
- **読み終えた章を思い出す。** デスクトップ版では、章をノートにまとめ、練習問題を解き、間隔を空けて復習できます。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa の Chrome 拡張機能で表示した、ルビ付き縦書きの日本語 EPUB"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="英語、日本語、スペイン語の EPUB が並ぶ Glossa の Chrome 拡張機能の本棚"></a>
</p>

Chrome 拡張機能で表示した、ルビ付きの縦書き日本語と、3言語のサンプルを並べた本棚。

**サンプル書籍** · [不思議の国のアリス](https://www.gutenberg.org/ebooks/11) · [銀河鉄道の夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [ドン・キホーテ](https://www.gutenberg.org/ebooks/2000) · [ジョン・テニエルによる白ウサギの挿絵](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## ダウンロードとインストール

[GitHub Releases](https://github.com/andyxai/glossa/releases) から、OS とアーキテクチャに合ったファイルを選んでください。各リリースには検証済みのプラットフォームが記載され、ファイルごとに SHA-256 が表示されます。プレリリースは検証用のため、署名やアップグレードに制限がある場合があります。

| プラットフォーム | インストール方法 |
| --- | --- |
| macOS | Apple Silicon または Intel に対応する DMG を開き、Glossa を「アプリケーション」にドラッグします。 |
| Windows | 対応する MSI または EXE がある場合は、ダウンロードして実行します。 |
| Linux | ディストリビューションとアーキテクチャに合った DEB、RPM、AppImage のいずれかを選びます。 |
| Android | 端末に合った APK をダウンロードします。APK を開いたアプリにインストール許可が求められる場合があります。 |
| デスクトップ版 Chrome | ZIP を展開し、`chrome://extensions` でデベロッパー モードを有効にします。「パッケージ化されていない拡張機能を読み込む」で展開したフォルダーを選び、拡張機能メニューから Glossa を開きます。 |

## プラットフォーム別の機能

| 機能 | デスクトップ版 | Android 版 | Chrome 拡張機能 |
| --- | --- | --- | --- |
| 取り込みとオフライン読書 | EPUB、PDF、TXT、Markdown、HTML、DOCX、対応する電子書籍・コミック形式 | EPUB、PDF、その他の対応するローカル形式 | EPUB、PDF |
| 読書ツール | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | 目次、しおり、読書の進捗 |
| オフライン辞書 | 標準パッケージに WordNet と CC-CEDICT を同梱 | 標準パッケージに WordNet と CC-CEDICT を同梱 | — |
| 翻訳と本についての質問 | 設定したオンラインサービス、対応するローカルモデルや CLI | 設定したオンラインサービス | — |
| 学習ツール | 章のメモ、知識ページ、概念グラフ、練習問題、ファインマン式の振り返り、FSRS による復習 | — | — |

画面は 8 言語に対応しています。既定では端末やブラウザの言語に従い、未対応の場合は英語を使います。手動で変更することもできます。本、メモ、読書の進捗は端末に保存され、Chrome 版は現在のブラウザプロファイルを使います。オンライン AI を使う場合、選択した文章、質問、検索された関連箇所が選択したサービスに送られることがあります。デスクトップの CLI は各ツールのデータ処理設定に従います。

## 類似プロジェクトとの違い

| プロジェクト | 主な用途 |
| --- | --- |
| [calibre](https://www.calibre-ebook.com/about) | 蔵書やメタデータの管理、電子書籍の形式変換、読書端末への転送。 |
| [KOReader](https://koreader.rocks/doc/topics/README.md.html) | 電子ペーパー端末での多形式読書と、固定レイアウトやリフローの調整。 |
| [Readest](https://readest.com/docs) | 複数端末での読書、2 冊の見比べ、読み上げ、翻訳、辞書、同期。 |
| **Glossa** | 読書中に引用から根拠を確認し、デスクトップで章をノート、練習問題、復習資料にまとめる。 |

## 構成

```mermaid
flowchart LR
    A["本や文書を取り込む"] --> B["リーダー：描画、移動、原文の位置"]
    B --> C["端末の書庫：ハイライト、メモ、進捗"]
    B --> D["ネイティブ版：辞書、翻訳、引用付き回答"]
    C --> E["デスクトップ版：章の知識、練習、復習"]
    D --> B
    E --> B
```

- **読書エンジン**は形式に応じた処理を選び、しおり、ハイライト、引用から原文に戻る位置を記録します。EPUB と PDF の描画には Foliate JS と PDF.js を使用します。
- **ネイティブアプリ**の画面は React で構成し、Tauri と Rust がシステムへのアクセスを担当します。書庫、注釈、学習記録は SQLite に保存します。
- **知識と AI**の機能は選んだ範囲から原文を探し、ゲートウェイを通じて選択したサービスを呼び出します。デスクトップの学習機能は章の記録と原文の位置を使います。
- **デスクトップのプラグイン**はマニフェストとホスト API を通じて機能を利用します。外部プラグインのパネルはサンドボックス化した iframe で動き、ホストが権限を確認します。
- **Chrome 拡張機能**は Manifest V3 と共通の読書エンジンを使い、IndexedDB に本、しおり、進捗を保存します。

## ライセンス

Glossa は AGPL-3.0-only で提供されます。配布版に対応するソースコードの入手先はリリースノートに記載され、第三者のコンポーネントにはそれぞれの通知が付属します。
