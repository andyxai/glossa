<p align="center">
  <img src="assets/glossa.png" width="72" height="72" alt="">
</p>
<h1 align="center">Glossa — オープンソースの EPUB・PDF リーダー</h1>
<p align="center">洋書を読みながら段落や章を AI で翻訳し、本について質問したら回答の引用から原文に戻れます。デスクトップ版では、スキャンした PDF や本の写真をローカル OCR で文字認識し、リフロー型 EPUB に変換できます。</p>
<p align="center"><strong>Windows PC と macOS（Apple Silicon）でローカル AI。</strong> Unsloth Studio で Qwen4-35B-A3B などの対応モデルを読み込み、Glossa の翻訳や本についての質問に使えます。<a href="#unsloth-studio-でローカルモデルを使う">設定手順</a></p>
<p align="center">
  <a href="#glossa-をインストールする"><strong>1 行でインストール</strong></a>
  &nbsp; · &nbsp; <a href="#ローカルデモを試す">ローカルデモを試す</a>
  &nbsp; · &nbsp; <a href="#読書の流れで使える-ai">読書で使える AI</a>
  &nbsp; · &nbsp; <a href="#プラットフォーム別の機能">対応プラットフォーム</a>
  &nbsp; · &nbsp; <a href="https://github.com/andyxai/glossa/tree/source/0.2.1">ソースコード</a>
</p>
<p align="center" dir="ltr">
  <a href="README.md" lang="en">English</a> · <a href="README.zh-CN.md" lang="zh-CN">简体中文</a> · <a href="README.zh-TW.md" lang="zh-TW">繁體中文</a> · <strong lang="ja">日本語</strong> · <a href="README.ko.md" lang="ko">한국어</a> · <a href="README.ar.md" lang="ar" dir="rtl">العربية</a> · <a href="README.es.md" lang="es">Español</a> · <a href="README.pt-BR.md" lang="pt-BR">Português do Brasil</a>
</p>

[![デスクトップ版の『不思議の国のアリス』の冒頭と、原文に戻れるサンプル回答](assets/demo-reader.webp)](assets/demo-reader.webp)

「アリスはなぜ白ウサギを追いかけたのか？」へのサンプル回答。デスクトップ版で引用をクリックすると、第1章の該当箇所が開きます。

## 読書の流れで使える AI

- **ページを離れずに翻訳する。** 選んだ一節や章全体を、その場で翻訳できます。保存した訳文は端末で開き直せます。デスクトップ版では本一冊を章ごとに順に翻訳することもできます。
- **本に質問し、引用から原文を読む。** 「著者はどこでこの考えを説明していますか」と聞くと、関連する箇所を探します。引用をクリックすると本文に戻れます。デスクトップ版では、複数の本やハイライト、メモを横断して質問することもできます。
- **読んだ章を復習する。** デスクトップ版では、一節の要点をまとめたり、章から出典付きのノート、概念図や練習問題を作ったりできます。自分の言葉で説明してフィードバックを受け、FSRS で間隔を空けて復習できます。

[![デスクトップの読書画面で『不思議の国のアリス』の英語の各段落の下にタイ語訳を表示](assets/demo-ai-translation.webp)](assets/demo-ai-translation.webp)

『不思議の国のアリス』の章をタイ語に訳し、英語の各段落の下に訳文を並べたデモです。訳文にはデモ用の応答を使っています。

[![Glossa デスクトップ版の章末クイズ。回答後に解説と出典へのリンクを表示](assets/demo-ai-quiz.webp)](assets/demo-ai-quiz.webp)

章末クイズの例（簡体字中国語の画面）。回答を送信すると、解説を読み、元の一節を開けます。

## スキャンした PDF を EPUB に変換

デスクトップ版では、スキャンした PDF や本の写真をローカル OCR で文字認識し、原稿と照らし合わせて修正してから EPUB、Markdown、リフロー型 PDF に書き出せます。初回は OCR モデルなどのダウンロードが必要になる場合があります。リフロー型 PDF の出力には Calibre を使います。

## Glossa をインストールする

リポジトリをクローンせずにインストールできます。macOS と Linux ではターミナル、Windows では Git Bash で次の 1 行を実行してください。

```bash
glossa_install=$(curl -fsSL https://raw.githubusercontent.com/andyxai/glossa/main/install.sh) && bash -c "$glossa_install"
```

スクリプトは固定バージョン `v0.2.0-rc.1` の対応するインストーラーをダウンロードし、SHA-256 を検証してからインストールします。Node.js と Rust は不要です。対応環境は、Apple Silicon または Intel の macOS（`~/Applications/Glossa.app` に配置）、Windows x64（NSIS で現在のユーザーにインストール）、Debian または Ubuntu の x64 と ARM64（APT を使用し、`sudo` が必要な場合があります）です。

このリリース候補の macOS パッケージは Apple の公証を受けておらず、Windows インストーラーは未署名です。Android 用 APK と Chrome 用 ZIP は手動でダウンロードできます。 [Glossa v0.2.0-rc.1](https://github.com/andyxai/glossa/releases/tag/v0.2.0-rc.1) · [リリース一覧](https://github.com/andyxai/glossa/releases)

すでにリポジトリをクローンしている場合は、そのルートで `bash ./install.sh` を実行して同じリリースをインストールできます。現在のチェックアウトからデスクトップ版をビルドしてインストールするには、`bash ./install.sh --source` を実行します。ソースからのビルドには Node.js 24 以上、安定版の Rust、各 OS 向けの Tauri ビルド環境が必要です。

## ローカルデモを試す

Node.js 24 以上と Python 3 を用意して、ターミナルで次のコマンドを実行します。

```bash
git clone https://github.com/andyxai/glossa.git
cd glossa
npm ci
npm run demo
```

ブラウザで <http://127.0.0.1:4173> を開くと、サンプル書籍で文字選択や翻訳・アシスタントの操作画面を試せます。プレビューは模擬バックエンドを使用し、アカウントや API キーは不要です。

Chrome 拡張機能は `npm run build:chrome` でビルドし、`chrome://extensions` のデベロッパー モードで `apps/chrome/dist` を読み込みます。デスクトップ版と Android 版のビルド手順は[開発ガイド（簡体字中国語）](https://github.com/andyxai/glossa/blob/main/docs/DEVELOPMENT.md)を参照してください。

## AI を設定

**設定 → AI とモデル** を開きます。アシスタントの入力欄横の **AI とモデル** からも開けます。デスクトップ版では質問、翻訳、要点整理ごとに、使うモデルや CLI を設定できます。Android 版では設定したオンラインモデルで翻訳や質問ができます。

1. **オンライン LLM API · デスクトップ版と Android。** プロバイダー追加欄で Anthropic や Gemini のプリセットを選ぶか、OpenAI 互換サービスの API 種別と Base URL を指定します。モデル ID と API キーを入力して追加し、アシスタントのデフォルトプロバイダーに選んで AI 設定を保存します。
2. **ローカルモデル · デスクトップ版。** Ollama でモデルをダウンロードするか、インストール済みのモデルに接続します。[Unsloth Studio の設定手順](#unsloth-studio-でローカルモデルを使う)も参照できます。オンライン AI 呼び出しを無効にすると Glossa はローカルモデルに限定されます。
3. **CLI · デスクトップ版。** ターミナルで Codex、Claude Code、Qwen Code、Qoder のいずれかをインストールしてログインします。CLI 設定で再検出するか、実行ファイルを選びます。本で一節を選択し、アシスタントで今回使う CLI を指定して、送信プレビューを確認します。Glossa が質問と送信を承認した一節を渡し、CLI は自身のアカウントとオンラインサービスで推論します。

[![タスクごとの既定の AI ソースと検出済みの Codex CLI を表示するデスクトップ版の設定](assets/demo-ai-setup.webp)](assets/demo-ai-setup.webp)

**本を開いて試す。** アシスタントで質問し、本文を選択して翻訳や要点整理を行い、閲覧ツールバーから章を翻訳できます。デスクトップ版で本全体や蔵書を検索する場合、アシスタントでは既定の AI サービスを使います。特定のオンラインモデルや CLI で一節を扱う場合は、本文を選んでその回のソースを切り替えます。既定のサービスで蔵書に質問し、Ollama で翻訳し、Codex で要点をまとめるよう、タスク別に設定できます。

### Unsloth Studio でローカルモデルを使う

1. Windows PC または Apple Silicon 搭載の Mac で Unsloth Studio を起動し、モデルをダウンロードして読み込みます。たとえば Qwen4-35B-A3B では、端末のメモリや GPU に合う量子化版を選びます。 [Unsloth の Qwen4 ガイド](https://unsloth.ai/docs/models/qwen4)
2. Glossa の **設定 → AI とモデル → ローカルモデル → Unsloth Studio** で **Unsloth を設定** を開きます。Studio が公開するモデル ID を **モデル** 欄に入力し、**追加** を押します。
3. 追加したサービスの欄に Studio で作成した API キーを貼り付けて **Key を保存** を押します。次に **既定に設定** を押し、**AI 設定を保存** を選びます。 [Studio の API キー設定](https://unsloth.ai/docs/basics/api)

## 多言語の本を元の組み方で読む

- **本の文字方向とレイアウト。** 縦書きとルビを指定した日本語 EPUB では、その組み方で本文を読めます。アラビア語など右から左に読む本では、対応する形式や書籍の指定に応じて文字やページの進む向きが変わります。
- **画面の言語と翻訳先。** 日本語、韓国語、アラビア語、スペイン語、ブラジルポルトガル語、英語、中国語（簡体字・繁体字）の 8 言語を画面表示に選べます。アラビア語の画面は右から左に並びます。本ごとに翻訳先を指定でき、タイ語なども候補に含まれます。実際に翻訳できる言語と訳文の品質は設定したモデルによって異なります。
- **オフライン辞書と翻訳用の用語集。** デスクトップ版と Android 版の標準パッケージには英語の WordNet と中国語・英語の CC-CEDICT を同梱しています。デスクトップ版では対象言語に対応する辞書プラグインを追加できます。訳語を統一するには、翻訳用の用語集に人名や専門用語を登録できます。

<p align="center" dir="ltr">
  <a href="assets/demo-japanese.webp"><img src="assets/demo-japanese.webp" width="49%" alt="Glossa の Chrome 拡張機能で表示した、ルビ付き縦書きの日本語 EPUB"></a>
  <a href="assets/demo-library.webp"><img src="assets/demo-library.webp" width="49%" alt="英語、日本語、スペイン語の EPUB が並ぶ Glossa の Chrome 拡張機能の本棚"></a>
</p>

Chrome 拡張機能で表示した、ルビ付きの縦書き日本語と、3言語のサンプルを並べた本棚。

**サンプル書籍** · [不思議の国のアリス](https://www.gutenberg.org/ebooks/11) · [銀河鉄道の夜](https://www.aozora.gr.jp/cards/000081/card456.html) · [ドン・キホーテ](https://www.gutenberg.org/ebooks/2000) · [ジョン・テニエルによる白ウサギの挿絵](https://commons.wikimedia.org/wiki/File:Alice-white-rabbit.jpg)

## プラグインを軸にしたデスクトップ版

読み込み、ファイル形式、組版、学習、エクスポートなどの機能は、マニフェストで登録したプロバイダーをホストが機能ごとに呼び出す設計です。形式ごとの読書エンジン（`reader.format`）とローカル OCR（`document.ocr`）には内蔵プロバイダーを使います。

公開 Plugin SDK では、辞書検索（`action.lookup`）、問題生成（`action.quiz`）、エクスポート先（`export.target`）に外部プロバイダーを追加できます。読書用の配色テーマや設定パネルも追加できます。外部の実行コードは隔離された iframe で動き、ホストが権限を確認します。 [プラグイン開発ガイド（簡体字中国語）](https://github.com/andyxai/glossa/blob/main/docs/PLUGIN_DEVELOPER_GUIDE.md) · [SDK のサンプル](https://github.com/andyxai/glossa/blob/main/examples/sdk-sample/README.md)

## プラットフォーム別の機能

| 機能 | デスクトップ版 | Android 版 | Chrome 拡張機能 |
| --- | --- | --- | --- |
| 取り込みとオフライン読書 | EPUB、PDF、TXT、Markdown、HTML、DOCX、対応する電子書籍・コミック形式 | EPUB、PDF、その他の対応するローカル形式 | EPUB、PDF |
| 読書ツール | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | フォルダー検索、しおり、ハイライト、メモ、読書の進捗 | 目次、しおり、読書の進捗 |
| オフライン辞書 | 標準パッケージに WordNet と CC-CEDICT を同梱 | 標準パッケージに WordNet と CC-CEDICT を同梱 | — |
| 翻訳と本についての質問 | 設定したオンラインサービス、対応するローカルモデルや CLI | 設定したオンラインサービス | — |
| スキャンした本の変換 | ローカル OCR、原文との照合と修正、EPUB・Markdown・リフロー型 PDF の出力 | — | — |
| 学習ツール | 章のメモ、知識ページ、概念グラフ、練習問題、ファインマン式の振り返り、FSRS による復習 | — | — |

本、メモ、読書の進捗は端末に保存され、Chrome 版は現在のブラウザプロファイルを使います。読書や標準の辞書検索に AI の設定は不要です。オンライン AI を使う場合、選択した文章、質問、検索された関連箇所が選択したサービスに送られることがあります。デスクトップの CLI は各ツールのデータ処理設定に従います。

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
- **Chrome 拡張機能**は Manifest V3 と共通の読書エンジンを使い、IndexedDB に本、しおり、進捗を保存します。

## ドキュメント

- [ドキュメント一覧（中国語・英語）](https://github.com/andyxai/glossa/blob/main/docs/README.md) · [貢献ガイド（英語）](https://github.com/andyxai/glossa/blob/main/CONTRIBUTING.md)
- [AI アシスタント向けの概要](https://github.com/andyxai/glossa/blob/main/llms.txt) · [AI アシスタント向けの設定とトラブルシューティング](https://github.com/andyxai/glossa/blob/main/docs/AI_ASSISTANT_GUIDE.md)

## ライセンス

Glossa は AGPL-3.0-only で提供されます。配布版に対応するソースコードの入手先はリリースノートに記載され、第三者のコンポーネントにはそれぞれの通知が付属します。
