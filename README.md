# Glossa（释读）

Glossa 是面向多国用户的 AI 辅助阅读工具，帮助你用更少的时间读懂原文。导入 EPUB、PDF 或文本后，可以翻译选段、就正文提问，并从带出处的回答回到原文核对。书库、阅读进度和标注以本地存储为主。

**繁體中文** · Glossa 是面向各國讀者的 AI 輔助閱讀工具，幫助你更快讀懂原文。匯入 EPUB、PDF 或文字檔後，可以翻譯選取的段落、針對文章提問，並從附有出處的回答回到原文核對。書庫、閱讀進度與標註以本機儲存為主。

**English** · Glossa helps readers around the world understand what they read faster with AI. Import EPUBs, PDFs, or plain text, translate selected passages, and ask questions about the text. Answers cite the source so you can check the original. Your library, reading progress, and annotations are stored locally.

**日本語** · Glossa は、世界中の読者が AI を使って原文をより効率よく読み解くためのアプリです。EPUB、PDF、テキストを取り込み、選んだ箇所を翻訳したり、本文について質問したりできます。回答には出典が示され、原文を確認できます。書庫、読書の進捗、注釈は端末に保存されます。

**한국어** · Glossa는 전 세계 독자가 AI를 활용해 원문을 더 빠르게 이해하도록 돕는 독서 앱입니다. EPUB, PDF, 텍스트 파일을 가져와 선택한 문단을 번역하거나 본문에 대해 질문할 수 있습니다. 답변에 표시된 출처를 통해 원문을 확인할 수 있으며, 서재와 읽기 진행 상황, 주석은 기기에 저장됩니다.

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
