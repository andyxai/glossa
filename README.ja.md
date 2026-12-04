# Glossa — AI 翻訳付きのローカルファースト EPUB・PDF リーダー

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [العربية](README.ar.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md)

Glossa はデスクトップと Android で使えるオープンソースの電子書籍リーダー兼学習アプリです。手持ちの本を取り込み、読みながら一節を翻訳したり、本文について質問したりできます。回答に引用がある場合は、リーダーで該当箇所を開いて確認できます。デスクトップ版では、章の内容をノートや練習問題にまとめ、間隔を空けて復習できます。

## Glossa でできること

- **本を取り込み、読んで、注釈を付ける。** EPUB、PDF、TXT、Markdown、HTML、DOCX、MOBI/AZW/AZW3、FB2/FBZ、CBZ に対応します。フォルダーから本を探し、しおり、注釈、読んだ位置を保存できます。縦書きや右から左への表示など、利用できるレイアウトは形式によって異なります。
- **リーダー内で翻訳し、AI の回答を原文で確かめる。** 選択した箇所や章を翻訳したり、本の内容について質問したりできます。アシスタントは関連箇所を検索し、回答から本文に戻れるリンクを提示できます。
- **デスクトップで学習する。** 章ごとのノート、Wiki ページ、エンティティの関係図を作成できます。練習問題を生成し、ファインマン・テクニックで概念を自分の言葉で説明し、FSRS で間隔反復の予定を立てられます。
- **オフラインで読み、AI の接続先を選ぶ。** 本、読書の進捗、注釈は端末に保存されます。辞書データを導入すれば、WordNet と CC-CEDICT をオフラインで使えます。デスクトップ版はオンラインサービス、ローカル推論、CLI ツールに対応します。Android 版の翻訳と質問応答にはオンライン AI を使用します。

AI の利用は任意です。オンラインサービスを利用すると、選択した本文、質問、本やノートから取得した関連情報がリクエストに含まれる場合があります。デスクトップ版の CLI ツールには、それぞれのデータ処理設定が適用されます。詳しくは[プラットフォーム設定](apps/desktop/platform-profiles.json)と[セキュリティポリシー（英語）](SECURITY.md)をご覧ください。

## ブラウザーデモを試す

**Node.js 24 以上**と **Python 3** を用意し、リポジトリのルートで実行します。

```bash
npm ci
npm run demo
```

<http://127.0.0.1:4173> を開きます。デモではサンプルの本と模擬バックエンドを使います。アカウントや API キーなしで目次、テキスト選択、翻訳画面を試せます。停止するには Ctrl+C を押します。

## インストールとソースからのビルド

Glossa はリリース候補の段階です。公開済みの配布ファイルは [GitHub Releases](https://github.com/andyxai/glossa/releases)、パッケージと実機の検証状況は[リリースノート一覧（簡体字中国語）](docs/releases/README.md)で確認できます。

`npm run dev` でネイティブのデスクトップアプリを起動し、`npm run build` でデスクトップ用パッケージを作成できます。macOS、Windows、Linux、Android の前提条件とパッケージ作成手順は[開発ガイド（簡体字中国語）](docs/DEVELOPMENT.md)をご覧ください。

## ドキュメントとコントリビューション

- [ドキュメント一覧（中国語・英語）](docs/README.md)
- [コントリビューションガイド（英語）](CONTRIBUTING.md) · [国際化ガイド（英語）](docs/INTERNATIONALIZATION.md)
- [アーキテクチャ（簡体字中国語）](docs/ARCHITECTURE.md) · [プラグイン開発ガイド（簡体字中国語）](docs/PLUGIN_DEVELOPER_GUIDE.md) · [公開 SDK のサンプル](examples/sdk-sample/README.md)

デスクトップ用プラグイン SDK でテーマ、辞書検索プロバイダー、設定パネルなどを追加できます。実行可能なサードパーティ製プラグインはサンドボックス化された iframe で動作し、ホストが権限を確認します。詳しくは[プラグインのアーキテクチャ（簡体字中国語）](docs/PLUGIN_ARCHITECTURE.md)をご覧ください。

Glossa は [AGPL-3.0-only](LICENSE)、公開プラグイン API は [MIT](packages/plugin-api/LICENSE) で提供されます。[プラグインのリンク例外](LICENSE-EXCEPTION)と[サードパーティの通知](NOTICE)もご覧ください。
