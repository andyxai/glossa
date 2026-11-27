# Glossa（释读）

Glossa 是本地优先的阅读与学习应用。导入 EPUB、PDF 或文本后，可以阅读和标注、整理知识，并用带来源的问答和练习复习。应用基于 Tauri、React 和 Rust。桌面提供完整能力，Android 聚焦阅读、翻译和轻量问答。

**繁體中文** · Glossa 是以本機資料為主的閱讀與學習工具。匯入 EPUB、PDF 或文字檔後，可以閱讀、畫重點、整理筆記，並透過附有原文出處的問答和練習複習。Android 版著重閱讀、翻譯和簡易問答。

**English** · Glossa is a local-first app for reading and studying. Import EPUBs, PDFs, or plain text, highlight passages, organize notes, and review with exercises or answers that cite the source. The Android app focuses on reading, translation, and quick Q&A.

**日本語** · Glossa は、データを端末に保存する読書・学習アプリです。EPUB、PDF、テキストを取り込み、本文にマーカーを引いたり、ノートを整理したりできます。出典付きの回答や練習問題で復習でき、Android 版は読書・翻訳・手軽な質問に対応します。

**한국어** · Glossa는 기기에 데이터를 저장하는 독서·학습 앱입니다. EPUB, PDF, 텍스트 파일을 가져와 읽고, 중요한 부분을 표시하고, 노트를 정리할 수 있습니다. 출처가 표시된 답변과 연습 문제로 복습할 수 있으며, Android 버전은 읽기, 번역, 간단한 질의응답에 초점을 맞춥니다.

当前版本为 **0.1.0**。版本范围和验收记录见[版本基线](docs/releases/v0.1.0.md)，后续版本按[发版规范](docs/releases/README.md)交付。

## 五分钟上手

需要 Node.js 24 以上和 Python 3。

```bash
npm ci
npm run demo
```

打开 [本地浏览器演示](http://127.0.0.1:4173)。从书库点开一本样书，再试试目录、正文选区和阅读设置。演示使用测试书和模拟的 Tauri 调用，无需账户或模型密钥。按 Ctrl+C 停止服务。

验证真实导入、数据库、钥匙串或模型连接时，装好 Rust 与系统构建依赖后运行 `npm run dev`。Android 构建和桌面数据目录见[开发与验证指南](docs/DEVELOPMENT.md)。

## 从哪里改代码

| 任务 | 入口 |
|---|---|
| 改书库、阅读器、设置等界面 | `apps/desktop/src/components/` |
| 改应用流程、原生存储或系统能力 | `apps/desktop/src/services/`、`apps/desktop/src-tauri/` |
| 改阅读解析、知识、学习或助手算法 | `packages/` |
| 改内置插件或查看第三方插件样例 | `apps/plugins/`、`extensions/plugins/`、`examples/sdk-sample/` |

按[代码地图](docs/ARCHITECTURE.md)追踪入口和依赖。用 `npm run check` 跑仓库、格式、类型、单元和浏览器回归，用 `npm run test:rust` 跑原生测试。

## 文档与协作

从[文档索引](docs/README.md)按任务进入。新成员可以先读[协作与接手指南](docs/HANDOFF.md)，随后按需要查阅[产品与设计](docs/project/README.md)、[决策、迭代与复盘](docs/history/README.md)及[版本能力与验收](docs/releases/v0.1.0.md)。

## 仓外输入

日常开发和演示使用随仓测试夹具。真实书稿、模型权重、签名和密钥由使用者提供。变量、评测入口和产物位置见[开发指南](docs/DEVELOPMENT.md#仓外输入)。

## 许可

项目遵循 [AGPL-3.0-only](LICENSE)，另见[附加条款](LICENSE-EXCEPTION)与[第三方声明](NOTICE)。随仓上游库保留原许可和来源记录。
