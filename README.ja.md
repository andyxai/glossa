<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa — オープンソースの EPUB・PDF リーダー</h1>
<p align="center">洋書を読みながら段落や章を AI で翻訳し、本について質問したら回答の引用から原文に戻れます。デスクトップ版では、スキャンした PDF や本の写真をローカル OCR で文字認識し、リフロー型 EPUB に変換できます。</p>
<p align="center">
  <a href="#ローカルデモを試す"><strong>ローカルデモを試す</strong></a>
  &nbsp; · &nbsp; <a href="#プラットフォーム別の機能">対応プラットフォーム</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.2.0">ソースコード</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <strong lang="ja">日本語</strong> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![デスクトップ版の『不思議の国のアリス』の冒頭と、原文に戻れるサンプル回答](assets/demo-reader.webp)](assets/demo-reader.webp)

「アリスはなぜ白ウサギを追いかけたのか？」へのサンプル回答。デスクトップ版で引用をクリックすると、第1章の該当箇所が開きます。

## EPUB・PDF を読みながらできること

- **ページを離れずに翻訳する。** 一節を選択するか、閲覧ツールバーから章を翻訳できます。**言語と翻訳**で翻訳先と用語集を設定でき、保存した訳文は端末で開き直せます。
- **答えの根拠を確かめる。** 「著者はどこでこの考えを説明していますか」と質問すると、関連箇所を探します。引用をクリックすると本文に戻れます。デスクトップ版では、蔵書やハイライト、メモを横断して質問することもできます。
- **スキャンした PDF を EPUB に変換する。** デスクトップ版では、スキャンした PDF や本の写真を端末上で文字認識し、原稿と照らし合わせて修正してから EPUB、Markdown、またはリフロー型 PDF に書き出せます。初回は OCR モデルなどのダウンロードが必要になる場合があります。リフロー型 PDF の出力には Calibre を使います。
- **章の内容を復習につなげる。** デスクトップ版では、出典付きの章ノートや概念図を整理し、本をもとに練習問題を作れます。自分の言葉で説明してフィードバックを受け、FSRS で間隔を空けて復習できます。

## ローカルデモを試す

Node.js 24 以上と Python 3 を用意して、ターミナルで次のコマンドを実行します。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

ブラウザで <http://127.0.0.1:4173> を開くと、サンプル書籍で文字選択や翻訳、原文の引用をたどる操作を試せます。AI の応答はデモ用で、アカウントや API キーは不要です。

Chrome 拡張機能は `npm run build:chrome` でビルドし、`chrome://extensions` のデベロッパー モードで `apps/chrome/dist` を読み込みます。デスクトップ版と Android 版のビルド手順は[開発ガイド（簡体字中国語）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)を参照してください。インストーラーは公開後に [GitHub Releases](https://github.com/andyxai/glossa/releases) から入手できます。

## AI を設定

**設定 → AI とモデル** を開きます。アシスタントの入力欄横の **AI とモデル** からも開けます。

1. **オンライン LLM API · デスクトップ版と Android。** プロバイダー追加欄で Anthropic や Gemini のプリセットを選ぶか、OpenAI 互換サービスの API 種別と Base URL を指定します。モデル ID と API キーを入力して追加し、アシスタントのデフォルトプロバイダーに選んで AI 設定を保存します。
2. **ローカルモデル · デスクトップ版。** Ollama でモデルをダウンロードするか、インストール済みのモデルに接続します。Unsloth Studio を使う場合は Studio でモデルを読み込み、モデル名と API キーを Glossa に入力します。オンライン AI 呼び出しを無効にすると Glossa はローカルモデルに限定されます。
3. **CLI · デスクトップ版。** ターミナルで Codex、Claude Code、Qwen Code、Qoder のいずれかをインストールしてログインします。CLI 設定で再検出するか、実行ファイルを選びます。本で一節を選択し、アシスタントで今回使う CLI を指定して、送信プレビューを確認します。Glossa が質問と送信を承認した一節を渡し、CLI は自身のアカウントとオンラインサービスで推論します。

[![タスクごとの既定の AI ソースと検出済みの Codex CLI を表示するデスクトップ版の設定](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**本を開いて試す。** アシスタントで質問し、本文を選択して翻訳や要点整理を行い、閲覧ツールバーから章を翻訳できます。デスクトップ版で本全体や蔵書を検索する場合、アシスタントでは既定の AI サービスを使います。特定のオンラインモデルや CLI で一節を扱う場合は、本文を選んでその回のソースを切り替えます。既定のサービスで蔵書に質問し、Ollama で翻訳し、Codex で要点をまとめるよう、タスク別に設定できます。

## ほかの言語の読書画面

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa の Chrome 拡張機能で表示した、ルビ付き縦書きの日本語 EPUB"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="英語、日本語、スペイン語の EPUB が並ぶ Glossa の Chrome 拡張機能の本棚"></a>
</p>

Chrome 拡張機能で表示した、ルビ付きの縦書き日本語と、3言語のサンプルを並べた本棚。

**サンプル書籍** · [不思議の国のアリス](https://www.gutenberg.org/ebooks/11) · [銀河鉄道の夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [ドン・キホーテ](https://www.gutenberg.org/ebooks/2000) · [ジョン・テニエルによる白ウサギの挿絵](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## プラットフォーム別の機能

| 機能 | デスクトップ版 | Android 版 | Chrome 拡張機能 |
| --- | --- | --- | --- |
| 取り込みとオフライン読書 | EPUB、PDF、TXT、Markdown、HTML、DOCX、対応する電子書籍・コミック形式 | EPUB、PDF、その他の対応するローカル形式 | EPUB、PDF |
| 読書ツール | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | 目次、しおり、読書の進捗 |
| オフライン辞書 | 標準パッケージに WordNet と CC-CEDICT を同梱 | 標準パッケージに WordNet と CC-CEDICT を同梱 | — |
| 翻訳と本についての質問 | 設定したオンラインサービス、対応するローカルモデルや CLI | 設定したオンラインサービス | — |
| スキャンした本の変換 | ローカル OCR、原文との照合と修正、EPUB・Markdown・リフロー型 PDF の出力 | — | — |
| 学習ツール | 章のメモ、知識ページ、概念グラフ、練習問題、ファインマン式の振り返り、FSRS による復習 | — | — |

画面は 8 言語に対応しています。既定では端末やブラウザの言語に従い、未対応の場合は英語を使います。手動で変更することもできます。本、メモ、読書の進捗は端末に保存され、Chrome 版は現在のブラウザプロファイルを使います。オンライン AI を使う場合、選択した文章、質問、検索された関連箇所が選択したサービスに送られることがあります。デスクトップの CLI は各ツールのデータ処理設定に従います。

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

## ドキュメント

- [ドキュメント一覧（中国語・英語）](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [貢献ガイド（英語）](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md)
- [AI アシスタント向けの概要](https://github.com/andyxai/glossa/blob/main/llms.txt) · [AI アシスタント向けの設定とトラブルシューティング](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)

## ライセンス

Glossa は AGPL-3.0-only で提供されます。配布版に対応するソースコードの入手先はリリースノートに記載され、第三者のコンポーネントにはそれぞれの通知が付属します。
