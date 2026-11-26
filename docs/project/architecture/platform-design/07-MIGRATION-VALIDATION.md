# 07 迁移、实施切片与验收

状态：设计草案 v0.1，2026-11-17。本文件负责把 [设计总览](README.md) 转为可逐步交付的改造，不代表已经排定工期或实施。

## 1. 实施原则

先修明确缺陷，再建立纵向闭环；服务提取和协议升级分开交付；每个切片都能单独回归和回滚。旧系统继续工作，不把全部资料、插件和会话一次性搬家。

首个切片不等待所有高级设计完成：外部网络、复杂 workflow、持久事件回放、Worker 对等服务和无中断升级可以后置。范围隔离、来源核验、提交一致性不能通过 feature flag 跳过。

## 2. 代码改造地图

以下为建议落点，新增目录不表示已存在：

| 区域 | 当前依据 | 首要改动 |
|---|---|---|
| plugin-api | `packages/plugin-api/src/index.ts` | 将 public DTO/schema 从巨大入口分域导出，保持旧入口兼容 |
| core execution | `packages/core/src/tools.ts`、`broker.ts` | 提取共享执行政策，先修超时与取消，不合并成巨型类 |
| retrieval | `packages/knowledge/src/retrieval*.ts` | 范围/来源核验端口、前置过滤、去重与有界来源 |
| desktop adapters | `lib/plugin-*.ts` | SDK 服务代理、实例身份、context binding、支持矩阵 |
| desktop services | `composition/phase2.ts/phase3.ts` | 逐次提取 ProjectContext/Retrieval/Artifact 服务与端口 |
| Rust persistence | `db.rs`、`lib.rs`、`projects.rs`、`learning_records.rs` | 按领域拆 repository，新增原子提交/上下文/任务命令 |
| learning | `packages/learning`、工作台 | 复用纯内核，学习证据入口与通用模块消费者 |
| assistant | 图、工具、技能、memory host | 同一 descriptor 投影；项目记忆；沿用图编排 |
| examples | `extensions/plugins` | 独立样板插件和旧契约兼容夹具 |

目录拆分本身不算完成，以调用关系、可测试端口和用户行为为验收依据。

## 3. 交付切片

### S0：基线和可复现缺陷

- 将审查报告五个探针变成适当层级的回归用例：不响应取消、候选来源、过滤顺序、重复计分、否定引用。
- 修复先截断后过滤、重复计分和工具等待上界；引用结果拆分来源状态与支持关系。
- 边界检查失败先判定职责再修复，不能批量加白名单。
- 固定当前函数、协议和 UI 基线；重跑与改动相关的测试和类型检查。

退出：已复现的数值/控制流反例消除；语义无法可靠判断时返回 uncertain/not-checked，而非假称准确率已达标。

### S1：项目上下文和来源身份

- 增加项目 revision、scope snapshot、source revision 映射和 context binding。
- 助手入口支持 project scope，单书入口保留；检索与写服务通过 context 验证范围。
- 项目记忆新增 owner，旧 book/library 记录保持原归属。
- 原文候选必须可回读，旧插件字段经兼容适配，不可核验则明确拒绝。

退出：跨项目隔离、知识域不扩范围、撤权、资料变化和阅读限制测试通过。

### S2：公开 SDK 和只读服务

- 发布 manifest/protocol/contracts/client 的构建产物与类型。
- iframe 开放 context、sources、retrieval 和宿主模型服务。
- 新增通用学习模块发现/选择/挂载入口，不只登记 slot。
- SDK 独立样板可构建、打包、安装，无内部源码引用。

退出：样板完成受限范围检索与 AI 生成；预算和取消归宿主；所有缺失能力可发现。

### S3：产物保存闭环

- 建立 Artifact envelope/index、draft/proposal、发布回执和来源依赖。
- 使用统一 descriptor/调用 ID，写入附幂等键、expectedRevision 与宿主确认。
- 样板插件生成跨书对照和自测材料，保存后助手可再次发现和引用。
- 卸载后 fallback 可读，用户编辑后重新生成不覆盖原文。

退出：一次发布、响应丢失恢复、版本冲突、卸载导出和原始来源追踪均通过。

### S4：持久任务与插件事务

- 激活 batch 不可见准备、原子数据集登记、失败清理。
- TaskService 接入现有 checkpoint，新增 lease/fencing 和恢复策略。
- 重载处理 in-flight 调用和依赖闭包；migration journal 检查 schema 兼容。
- 从 app-scoped WebView 执行开始，Worker 迁移需单独过环境门。

退出：故障注入不留下半激活；旧 generation 不能迟到提交；进程恢复不重复发布。

### S5：扩大学习与生态能力

- 第三方 Skill 版本化加载与白名单；教学证据提案单独验证后开放。
- Worker 服务对等、更多异步槽位、外部资料连接器按真实需求扩展。
- 生成支持矩阵、旧包兼容夹具和开发指南；再考虑市场/自动更新。

退出：扩展不需要在组合根增加专属业务分支，依赖和平台差异有确定行为。

## 4. 数据演进计划

不在本文分配具体迁移号，实施前读取最新 schema 并登记，禁止改历史迁移或补用已跳过的空号。

| 数据变化 | 迁移方式 | 旧数据政策 |
|---|---|---|
| 项目 revision | additive column 或独立元数据表 | 现有行从初始版本开始 |
| scope/context | 新表，运行引用 | 旧运行用 legacy adapter，不伪造项目历史快照 |
| source revision | 依据现存内容/hash 建映射 | 无法还原旧版本明确 unavailable |
| memory owner | 新字段/表 + 读适配 | 不把 library 事实批量复制给项目 |
| invocation/receipt | 增量表或扩展已有审计 | 旧审计只读，缺字段显示 legacy |
| Artifact index/revisions | 新建索引，旧对象只注册引用 | 不复制 wiki/record/report 正文 |
| dataset project scope | 新 contract 和约束升级 | v1 book/library/global 继续可读 |
| task/lifecycle journal | 新元数据与关联现有 checkpoint | 旧任务显式恢复或标 legacy interrupted |
| 预算账本 | 新表按 principal/skill/period 原子预留与结算 | 旧计数记录只读，缺账本不回填 |
| scope snapshot 保留 | 快照表加保留期与清理任务（决策 O11） | 旧运行缺快照标 legacy，不伪造历史范围 |

迁移前使用已有数据库快照机制；迁移事务和恢复验证复用现有设施。全库备份可用于整个应用版本回滚，但插件降级不能用它覆盖其他用户/插件的新数据。

大批索引回填使用可续跑 batch，完成前兼容读旧路径。新旧并行期间只允许一个写入事实源：索引可双读，业务内容不能无协调双写。

## 5. 接口与版本迁移

manifest API 主版本、槽位 contract 和服务 contract 分开升级。新增 project scope、改变证据返回语义、同步变异步都要明确是否破坏旧契约；不能只因 JSON 字段可忽略就判兼容。

- 旧入口保留适配，读取旧声明生成新 descriptor，并给出缺失元数据的保守政策。
- 旧插件无 project 能力时只能在显式单书范围使用，不把 project 无条件映射为 library。
- 旧检索器无法核验来源时不作为原文证据；可提示作者升级新 contract。
- 新错误码通过版本协商映射为旧错误族，仍失败关闭，不把拒绝映射为 empty/success。
- API N/N-1 兼容必须跑真实旧插件包，而非只测试 validateManifest 接受数字。

待观测新版运行质量与兼容情况后再移除旧适配；移除条件是文档化窗口与使用证据，不以“新代码已合并”作为唯一依据。

## 6. 测试分层

| 层级 | 验证内容 | 不应替代什么 |
|---|---|---|
| 纯函数 | 去重、融合、范围、状态转换、输入规范化 | 不代表沙箱/DB 真实事务成立 |
| 服务契约 | schema、授权、context、错误、预算 | 不代表 GUI 入口可达 |
| 持久化集成 | 幂等竞争、提交/回执、迁移/恢复、fencing | 不代表模型内容质量 |
| 沙箱集成 | 真实 frame/Worker、nonce、握手、消息上限、重载 | 不用 mock 宣告跨平台支持 |
| UI E2E | 项目选范围、模块入口、预览保存、恢复和导出 | 不用截图证明内容语义正确 |
| 质量评测 | 书籍归属、证据覆盖、否定/数值、题目有效性 | 不替代系统授权和事务测试 |
| 性能/资源 | 召回尾延迟、任务积压、内存、模型并发 | 未测前不修改数据库架构 |

避免为文档拆分本身写实现镜像测试。实施每个切片时，只增加能证明跨层不变量或具体风险的测试。

## 7. 验收追踪矩阵

| Case | 场景 | 预期 | 不变量 |
|---|---|---|---|
| C01 | A/B 项目共享同书 | 各自目标/记忆/产物分离 | INV-01/05 |
| C02 | 插件请求项目外书 | 拒绝，不自动全库兜底 | INV-01 |
| C03 | 插件伪造正文/CFI | 无法进入原文证据链 | INV-02 |
| C04 | 越界高分候选在前 | 可见候选不被截断丢失 | INV-07 |
| C05 | 重复命中与多 provider | 单 provider 内同 id 只计一次名次；多 provider 同 id 等权累加 | INV-02 |
| C06 | 否定/数字/作者反转 | 不错误标 supported | INV-02 |
| C07 | 永不响应的执行器 | 等待有限且取消已传达 | INV-03 |
| C08 | 超时后迟到写入 | 回执/审计与实际提交一致 | INV-03/10 |
| C09 | 同 key 并发、恢复重放 | 只发布一次，同输入返回原回执 | INV-04 |
| C10 | 第二个 dataset 登记失败 | 不残留可调用注册或部分登记 | INV-06 |
| C11 | 重载后旧实例继续响应 | 旧 generation 无提交资格 | INV-04/06 |
| C12 | 资料更新/范围撤销 | 缓存不越权、来源不串版本 | INV-01/02/07 |
| C13 | 插件卸载后读取产物 | fallback、来源和导出仍可用 | INV-05 |
| C14 | WebView 重载/进程中断 | 从现有 checkpoint 恢复，不重复提交 | INV-04/08 |
| C15 | 不兼容 schema 降级 | 阻止错误回滚，给出恢复路径 | INV-05/10 |
| C16 | 移动端不支持插件执行 | 能力发现与构建/入口一致 | INV-09 |
| C17 | 用户编辑后重新生成 | 新草稿，不静默覆盖 | INV-05/10 |
| C18 | 模型调用已收费但响应断开 | usage 已知/估算/unknown 如实记录 | INV-03 |
| C19 | 切换相同维度的不同 embedder | 不混向量空间，显式重建/降级 | INV-02 |
| C20 | 学习插件生成总结后自报掌握 | 不直接更新正式 mastery | INV-01 |

每条结果附 commit、平台、配置、夹具 revision 和证据路径。未运行记“未验证”，不能用类型检查替代。

当前自动化证据（2026-11-17，工作树未提交）：

| Case | 证据 |
|---|---|
| C03 | `packages/knowledge/src/retrieval-service.test.ts`「未受信来源必须回读，宿主记录替换自报正文与定位」「回读缺失的候选按未核验丢弃并计数」「没有核验器时未受信来源一律不放行」；宿主侧 `db::chunks_by_ids` 单测 |
| C02 | `project_scope::tests::subset_is_allowed_but_out_of_scope_book_is_denied`（宿主整次拒绝越界书）；`retrieval-service.test.ts`「请求书不在范围内整次拒绝，不静默换书」「项目范围只保留成员书候选并计数越界」 |
| C04 | 同文件「先过滤阅读边界再截断，越界高分不挤掉可见候选」 |
| C05 | `packages/knowledge/src/knowledge.test.ts` 单来源重复只计一次、跨来源等权累加 |
| C06 | `packages/assistant/src/context/citations.test.ts` 否定/数字反转与来源可解析性分离 |
| C07 | `packages/core/src/tools.test.ts` 有界等待与子信号中止；同文件「慢来源超时只降级该来源」「父运行取消直接抛出」 |

C01（记忆/产物按项目归属）、C08–C20 仍未验证；项目书单范围与越界拒绝已在宿主服务和检索内核验证，但尚无项目级会话入口。

补充证据（2026-11-17 同批）：

- INV-01 运行上下文：`packages/core/src/context-bindings.test.ts` 覆盖绑定/实例不符/撤销/过期/未知与 broker 拒绝路径；`apps/desktop/src/lib/plugin-frame-host.test.ts` 断言 `init.context` 与能力调用（contextId 由宿主注入，缺失即被拒）。
- INV-02 插件只读服务：`apps/desktop/src/lib/plugin-frame-capabilities.test.ts`「sources.read 只放行宿主回读且同书的片段」「retrieval.search 回读核验、按 chunk 去重并统计丢弃」「检索失败按不可用降级」；越界、未授权与未声明字段均拒绝。
- 工作台模块挂载（02 §8）：`apps/desktop/src/lib/workbench-modules.test.ts` 覆盖 `learning.workbench` 槽位只收可挂载的 host/frame 值（坏形状与其他 kind 跳过）、host 缺标题回退注册 id、host 判定要求 render 可调用，以及选择保留当前模块/优先内置/回退首个；`plugin-frame-host.test.ts`「工作台挂载把书籍写入 init 上下文并作为能力调用缺省 target」断言 `scope.kind` 进入 `init.context`，插件省略 target 时按挂载书执行 `notes.list`。阅读器工作台在多模块时渲染切换条，frame 模块经 `PluginFrame` 以 book scope 挂载并带宿主关闭按钮；仓库内仍只有内置费曼一个模块，切换条与 frame 模块挂载未做真机走查。
- `ai.generate`（受限生成）：同文件覆盖「只把消息与限额交给宿主并带上插件身份」「未授予 ai:complete 时拒绝」「入参越界被 schema 拒绝（自选模型/URL、空消息、非法 role、输出上限）」「输入总长超限拒绝」「输出超 20000 字符截断」「宿主未登记 AI 服务时 INTERNAL」；`plugin-frame-host.test.ts` 断言 `ai.generate` 进入能力清单、无服务装配时快速失败，以及慢能力计时放宽到 180 秒而普通请求保持 30 秒。
- `context.get` / `context.sources`：同文件覆盖实例身份与作用域返回、能力清单只列已授予项、书单分页且只含脱敏字段、未授权拒绝；`plugin-frame-host.test.ts` 断言两项能力进入 `init.capabilities` 清单。
- `records.*`：`plugin-frame-capabilities.test.ts` 覆盖宿主决定 scope/owner/schemaVersion、book 数据集缺 target 拒绝、global 不要求 target、未声明数据集拒绝、伪字段（pluginId/ownerId/scope/schemaVersion）schema 拒绝、payload 超 256KB 拒绝、list 按书过滤并分页、跨书记录 get/delete 视为不存在、按权限拒绝；Rust `learning_records.rs` 单测 `get_record_reads_only_own_plugin_rows` 覆盖落库读取与跨插件隔离。
- `artifacts.*`：同文件覆盖宿主补齐 `pluginId/pluginVersion`、`book` 归属只能落在当前 target、`library` 带 id 拒绝、伪造 pluginId/坏 kind/`project` 归属/超 256KB 内容被拒、`artifacts.getProposal` 跨插件返回 null、`artifacts.submit` 版本不符按 `CONFLICT`、按权限拒绝；Rust `artifacts.rs` 单测覆盖每插件草稿配额、owner 存在性校验、revision+inputHash 确认绑定与重复提交幂等、跨插件隔离与丢弃，以及 `published_artifact_survives_plugin_data_cleanup`（插件数据清理后已发布 fallback 仍可读，C13 持久化前项）。宿主确认入口在设置页「功能目录」下的「插件产物」块。产物导出由 `apps/desktop/src/lib/artifact-export.test.ts` 覆盖：导出文本带类型/插件/版本/归属/保存时间文件头、过期产物附加提示、扩展名跟随 fallback 媒体类型；导出只读写宿主数据与写盘命令，不调用插件代码。
- 产物过期传播：`artifacts.rs` 的 `source_replace_marks_only_that_owners_published_artifacts_stale` 覆盖章节/切分签名变化才标记、同内容/替换前无来源不标记、只影响该归属（其他书与 library 保持 current）、已 stale 幂等、非法归属拒绝；`chunk_reindex_marks_only_artifacts_whose_evidence_changed` 覆盖发布时写证据快照、重切后只标引用块变过的产物、未变引用保持 current、无可解析快照的旧产物保守标记；`db.rs` 的 `signatures_change_only_when_indexed_content_changes` 断言章节签名忽略仅版本号变化、正文变化后不同，切分签名随切分版本变化。宿主命令 `replace_chapters` 按书级传播、`replace_chunks` 按证据快照传播且首次建索引不触发，设置页对 stale 产物显示「来源已更新，内容可能过期」。真实书重索引走查尚未做。
- 产物审计日志：`artifacts.rs` 的 `audit_log_records_commit_discard_and_stale_marks` 覆盖发布写入带产物/草稿 id 的 `committed`、章节替换写入 `marked_stale`+`chapter_replace`、已 stale 不重复记账、丢弃写 `discarded`、重复丢弃不追加；`chunk_reindex_marks_only_artifacts_whose_evidence_changed` 追加断言重切标记原因为 `chunk_reindex`。日志与对应写入在同一事务，宿主命令 `artifact_events` 可按产物过滤或取最近记录；设置页产物卡片可展开「变更记录」。迁移 100 建表；日志保留期未定（对应 O03 尚待产品策略）。
- 人工编辑产物（C17 前项）：`artifacts.rs` 的 `host_edit_creates_new_revision_and_archives_previous` 覆盖 revision 冲突拒绝、空内容拒绝、新行 revision 递增且保留归属/插件/内容/证据快照、旧行归档后不再出现在列表、归档行不可再编辑、`revised` 日志原因 `user_edit`；`host_edit_keeps_stale_freshness_after_source_change` 断言来源已变时编辑不把 stale 洗回 current。迁移 101 为日志增加 `revised` 事件（重建表并搬移旧行），设置页产物卡片可「编辑」并「保存修改」。插件新草稿与人工编辑之间的差异合并仍未实现。
- 助手发现产物：`packages/assistant/src/tools.test.ts` 覆盖 `search_artifacts` 透传关键词与条数、摘录截断、返回空 `sources` 并标记 `untrusted`，以及宿主未注入产物存储时不注册该工具。桌面侧按「本书归属 + library 归属」过滤，其他书产物不可见；关键词匹配为宿主本地打分，不走模型。
- 数据集登记原子性（C10 前项）：`learning_records.rs` 的 `register_datasets_is_all_or_nothing` 覆盖同批出现非法声明时前面合法项也不落库；用户插件激活在数据集登记失败时撤回已登记的槽位/贡献并删除该插件注册，标记 `failed`，不保留半激活状态。进程中断后的恢复与 generation fencing（S4）仍未做。
- 预算（C18 前项）：`db.rs` 单测 `budget_reservations_share_daily_limit`（并发占额、同 id 不重复、超限拒绝、取消释放、重放结算不重复）、`expired_budget_reservation_counts_as_unknown_usage`、`budget_settle_without_usage_marks_unknown`；`packages/assistant/src/gateway.test.ts` 覆盖预留成功结算、申请失败不发请求、取消且无产出才释放、无 usage 按 unknown 记账。C18 的端到端断开场景仍未验证。
- SDK 分域导出（S2）：`packages/plugin-api/src/sdk.test.ts` 覆盖五个子入口各自可导入、协议计时表（`ai.generate` 180 秒 vs 默认 30 秒）、握手前 `NOT_READY`、`init` 上下文/能力清单、`capability.call` 的 nonce 与调用 id、宿主错误码映射、本地超时与取消、nonce 不符响应被忽略、握手超时、`dispose` 结束在途调用并移除监听、`onToolCall`/`onProviderCall` 回包与 `NOT_FOUND`、事件分发；`sdk-sample.test.ts` 校验样板 manifest 并通过 esbuild metafile 断言打包产物只含 `examples/sdk-sample` 与 `packages/plugin-api`（无 `apps/*`、`packages/core`）。宿主侧的 30 秒/180 秒计时继续由 `plugin-frame-host.test.ts` 的 `capabilityRequestTimeoutMs` 断言。样板尚未在真实宿主页面走查，npm 包与 `.d.ts` 构建产物未发布。

## 8. 质量与性能基线

固定书籍 revision、项目书单、query 集和模型/提示版本。分别记录单书解释、跨书比较、材料整理和学习训练，不能只看一个平均分。

质量指标：证据覆盖、作者归属、来源可解析率、关键主张支持、题目可回答性、重复题、用户纠正率。效率指标：检索耗时、首个可用结果、模型次数/token、取消延迟、任务恢复成本。学习效果采用延迟复测与迁移题，需单独产品实验。

数据集拆开发样本、回归样本和保留评测样本；小样本给计数和个案，不声称统计显著提升。性能阈值由当前真实基线和产品预算设定，禁止先填理想数字再据此宣布通过。

## 9. 发布与回退

按 context、证据 contract、Artifact 发布和 Task 执行路径分别配置迁移开关；安全校验不能关闭。配置开关用于逐步切流，不形成长期两套真相。

推荐回退：停用新插件/工作台入口 → 排空或暂停新任务 → 保留已发布资产和回执 → 切回兼容读取路径。若旧应用无法读取新 schema，则停止降级并使用兼容导出，不粗暴恢复旧全库覆盖用户新增内容。

正式开放前必须通过：授权/证据不变量、幂等竞争、迁移恢复、独立样板、真实 UI 入口、目标平台协议验证。内容质量未过可限制为草稿预览，不自动发布为已核验知识。

## 10. 维护与交付定义

每个切片包含契约/实现/相关测试/支持矩阵/开发指南更新与可复现证据。只新增接口类型、只加 slot、只写新文档、只跑 mock 都不算平台能力交付。

本组设计更新版本和决策状态；审查报告保留历史结果。实施计划和运行证据进入既有 iterations/runs 体系，不在设计文档里不断堆日常进度。
