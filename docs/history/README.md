# 决策、迭代与复盘

## 按问题回查

| 问题 | 阅读入口 |
|---|---|
| 哪些做法反复出问题，后来怎么改的 | [迭代史与踩坑复盘](ITERATION-RETROSPECTIVE.md) |
| 当初为什么选这种渲染、AI 编排和能力层 | [图谱渲染 ADR](../project/adr/0001-concept-graph-renderer.md) · [AI 编排 ADR](../project/adr/0002-ai-runtime-langgraph.md) · [AI 能力层 ADR](../project/adr/0003-ai-capability-layer-and-langchain-providers.md) |
| 如何复用阶段验收、质量门和评测思路 | [迭代索引](iterations/README.md) · [统一测试计划](iterations/TEST-PLAN.md) |
| 回查原 Glossa 仓库的提交和里程碑 | [提交台账](COMMIT-HISTORY.md) |
| 了解原工作区的文档制度和更早时点 | [旧文档制度](DOC-SYSTEM.md) · [工作区索引](WORKSPACE-INDEX.md) · [11 月 16 日快照](BASELINE-2026-11-16.md) |

阅读时先确认文档的日期、源码基线和验证范围。迭代验收表记的是当时的签收状态，ADR 标记当时的决议或草案，现行行为可在[架构与代码地图](../ARCHITECTURE.md)和[版本基线](../releases/v0.1.3.md)查到。

## 旧证据路径与复现入口

下表路径相对于原工作区 `/Users/zhangxuan/root/dev/study-reader`。旧产品或分期文档通常从原工作区根引用 `runs/`，原 Glossa 仓内文档通常从 `glossa/` 引用 `runs/`。路径以原正文和批次为准，旧代码提交可在原 `glossa/` 的 Git 中回查。

| 历史结论 | 原始记录 | 在新仓复查 |
|---|---|---|
| 默认 SVG + 可选 3D，兼顾键盘和密图可读性 | `runs/phase3-graph-bakeoff/2026-11-06/report.md` 与同目录的 harness | 按 [渲染 ADR](../project/adr/0001-concept-graph-renderer.md) 的 100、500、2000 节点夹具和指标复测。比较默认视图与 3D，并单独记录真实 WebView 上的操作表现 |
| 知识编译保留确定性骨架，模型处理语义生成 | `runs/ai-runtime-m2-compile-eval-20261107/`、`glossa/runs/knowledge-layer/` | 按[开发指南中的知识评测入口](../DEVELOPMENT.md#仓外输入)复查抽取，用 `bash scripts/acceptance-knowledge.sh` 检查仓内行为。对比时固定模型、提示、语料版本和样本，保留失败例 |
| 助手引用需回读来源，规则校验仍有语义局限 | `runs/ai-runtime-m1-eval-20261107/`、`glossa/runs/assistant-skill-memory-eval-20261117/` | 先跑 `npm test` 的助手包测试，再按[技能与记忆验证](../assistant-skill-memory-v2.md)用 `npm run eval:skills` 对照会话和证据 |
| 学习质量分开评估生成、评分与复习行为 | `runs/learning-quality/`、`runs/phase4-baseline/20261109/exit-signoff.md` | 用 `bash scripts/acceptance-learning.sh` 验证确定性门，再按[学习评测说明](../../tools/eval/learning/README.md)配置模型 |
| 视觉回归必须有具体断言，打包需分平台验收 | `glossa/runs/e2e-governance-20261124/report.md`、`glossa/runs/ui-checks/20261124-103856/`、`runs/mobile-reading/2026-11-20-final-acceptance/` | 用 `npm run test:ui` 复核 Chromium，按[移动阅读记录](iterations/mobile-reading-experience/README.md)在 Android 真机复查系统交互 |

旧报告对应当轮源码、数据及环境。新仓命令可复查行为与门槛，重跑旧数值还需要原始输入和当轮工具链。更多线索见[迭代史的证据索引](ITERATION-RETROSPECTIVE.md#八证据索引)。
