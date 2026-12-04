# Glossa 架构审查与演进建议

- 审查日期：2026-11-17
- 代码基线：`glossa@02df0b7a9fd8ea6475af630f35950346a4eee9e5`，审查时 `glossa` 工作树无未提交改动。
- 数据库基线：`SCHEMA_VERSION = 96`。
- 文档性质：架构评估与改造建议，不是已批准的架构决议，也不代表相关改造已经实现。
- 目标：以书籍和多书学习项目为资料基础，由 AI 助手协同完成检索问答、学习训练、理解验证和知识材料整理；通过标准插件方案支持第三方独立扩展。
- 范围：工作区中的产品/技术文档、`glossa` 的核心契约、桌面组合根、插件宿主、助手、检索、知识与项目数据结构；未对参考项目逐一审计。

后续分域设计见 [学习与插件平台设计](platform-design/README.md)（2026-11-17，草案 v0.1）。本报告继续作为问题与历史证据索引；接口、状态机、数据演进和实施切片在专题设计中展开，不把以下建议视为已经实现。

## 1. 结论与判断依据

现有技术方向可以继续：Tauri + React + Rust、模块化单体、能力槽位、沙箱插件、助手工具、结构化知识记录，均适合当前产品。当前主要问题是平台契约还没有贯穿整个业务闭环，而不是框架选错。

代码已经支持插件声明、安装、启停、签名校验、注册回滚和多种执行面，但“插件可以装载”尚不等于“第三方可以独立完成学习业务”。与此同时，学习项目已存在，但助手、记忆、检索和插件数据范围仍主要围绕单书和全库组织。

建议把下一阶段的目标定义为：**让一个独立第三方插件，在指定项目范围内完成检索、AI 处理、产物保存与后续使用，并通过宿主统一的证据和执行约束。**

最先处理三个基础问题：

1. 让项目上下文贯穿助手、工具、检索、记忆和产物。
2. 在插件候选与可信证据之间建立宿主校验边界。
3. 统一工具调用的授权、审批、取消、超时、审计与提交语义。

### 1.1 应保留的设计

| 已有设计 | 价值 | 后续原则 |
|---|---|---|
| 插件包、provider、资源分层 | 同时支持整功能安装与局部替换 | 保留，不把每个函数都拆成独立插件 |
| 槽位与 UI 贡献显式声明 | 能枚举、启停、排序和解释能力来源 | 公布真实支持矩阵，避免声明与执行能力混淆 |
| 权限、审批、信任分轴 | 能分别表达授权、单次意图与隔离策略 | 在不同执行面中保持同一政策 |
| iframe/Worker 执行面 | 给第三方代码提供受控宿主边界 | 服务访问通过代理，扩展前验证平台行为 |
| 数据由宿主托管、卸载默认保留 | 学习资产不依赖插件一直存在 | 补齐迁移、读取、导出和可检索性 |
| ChapterRecord 与来源版本信息 | 已有结构化知识与增量更新基础 | 复用现有事实源，避免再建一套平行知识库 |
| 统一检索融合、可选重排、来源降级 | 有利于扩展候选生成方式 | 将证据核验、范围过滤放在排序之前 |
| 运行 trace、检查点与知识编译状态 | 已有诊断、恢复基础 | 补执行治理，不重写已有框架 |

### 1.2 证据等级与优先级

- **已复现**：本机直接调用当前实现，得到文中记录的结果；主要是函数级复现，不等于 GUI 或完整插件安装链已实测。
- **代码确认**：调用链、类型或数据库结构可以直接确认现状；未必已经触发用户可见故障。
- **设计风险**：根据边界和生命周期推导的后果，需要集成测试或运行验证进一步确认。
- **建议**：拟议契约与目标结构，不应被当作现有 API 使用。

优先级按本产品目标定义：P0 为正确性基础或平台闭环前置；P1 为下一阶段扩展与可维护性工作；P2 为规模化分发和治理工作。P0 不表示本次已经证明存在可远程利用的安全漏洞。

## 2. 当前架构与主要缺口

当前大体调用关系如下：

```text
React 页面 / 阅读器
  ├─ core：registry、catalog、broker、ToolPipeline
  ├─ desktop composition：phase2 / phase3
  │    ├─ assistant：模型、工具、技能、记忆、LangGraph、检查点
  │    ├─ knowledge：章节记录、编译、融合检索、领域综合
  │    └─ learning：出题、费曼、掌握度、复习
  ├─ 内置插件：宿主 realm 中的实现
  └─ 用户插件：iframe / Worker / data，通过适配器接入
         ↓
Tauri 命令 / Rust 业务与 IO / SQLite / 文件 / 本地模型
```

需要特别区分三个概念：

- **Provider**：替换宿主某个算法或能力实现，例如候选生成、出题、导出。
- **Tool**：向用户或助手暴露的可调用操作。
- **Skill**：组合已有操作的学习方法、步骤与使用条件。

三者不应互相替代。插件可以同时贡献三者，但必须共享上下文、授权与来源信息。

### 2.1 问题总表

| 编号 | 问题 | 证据等级 | 优先级 |
|---|---|---|---|
| R01 | 项目上下文没有贯穿执行、检索和记忆 | 代码确认 | P0 |
| R02 | 第三方所需宿主服务与对外契约不足，执行面能力不对齐 | 代码确认 | P0 闭环 / P1 SDK |
| R03 | 插件候选可以进入书内证据链，词面检查不能保证支持关系 | 已复现 + 调用链确认 | P0 |
| R04 | 检索过滤顺序、重复计分和来源公平性存在缺口 | 已复现 / 设计风险 | P0 局部修复 |
| R05 | 工具治理分散，超时与取消不能可靠约束执行结果 | 已复现 + 代码确认 | P0 |
| R06 | 第三方技能与内置技能存在执行契约差异 | 代码确认 | P1 |
| R07 | 组合根承载业务过多，长任务生命周期依赖前端运行时 | 代码确认 / 设计风险 | P1 |
| R08 | 插件激活、升级回滚与数据 schema 缺少完整事务边界 | 代码确认 / 设计风险 | P1，开放写服务前收口 |
| R09 | 学习产物缺少跨插件、项目级公共管理契约 | 代码确认 / 设计建议 | P1 |
| R10 | 文档、支持矩阵和边界检查存在漂移 | 已复现 + 代码确认 | P1，门禁失败先修复 |

## 3. R01：把项目提升为一等执行上下文

### 3.1 现状与证据

项目相关对象已经分成三套：

| 对象 | 当前职责 | 数据/代码依据 |
|---|---|---|
| 阅读项目 | 导入目录、文件树、书籍组织 | `projects`、`project_nodes`、`books.project_id`；[reading-projects.ts](../../../apps/desktop/src/lib/reading-projects.ts) |
| 学习项目 | 学习目标、书单、核心书/参考书、进度聚合 | `learning_projects`、`learning_project_books`；[project-api.ts](../../../apps/desktop/src/lib/project-api.ts)、[db.rs](../../../apps/desktop/src-tauri/src/db.rs) |
| 知识域 | 跨书概念、主题和知识综合 | `domains`、`domain_books`；[domain-run.ts](../../../packages/knowledge/src/domain-run.ts) |

这些对象有不同职责，不能简单判定为重复表。但目前缺少贯穿它们的运行上下文：

- `AssistantRunScope` 只有 `paragraph/chapter/book/library`，没有 `project`。
- `AssistantAskInput` 要求 `bookId: string`；`projectId` 主要来自 `pageContext`，用于提示和项目工具默认参数。
- 助手持久化、记忆调度大量使用 `scope === 'library' ? 'library' : 'book'`。
- `KnowledgeRetrievalRequest` 支持单个 `bookId`，没有项目解析后的资料集合。
- 插件能力范围、数据集范围为 `book/library/global`，也没有项目范围。

依据：[events.ts](../../../packages/assistant/src/events.ts)、[phase2.ts](../../../apps/desktop/src/composition/phase2.ts)、[retrieval-service.ts](../../../packages/knowledge/src/retrieval-service.ts)、[plugin-api](../../../packages/plugin-api/src/index.ts)。

### 3.2 对用户的影响

用户请求“比较项目中三本书对某主题的解释，并记住本项目的学习目标”时，项目书单、召回范围、会话记忆和生成材料归属尚没有同一套结构化约束。项目特有结论可能进入过宽的记忆范围，项目外资料也缺少统一的执行层过滤入口。

这是能力模型缺口，不意味着已经证明所有项目对话都会串书或共享同一会话。

### 3.3 建议

明确对象边界：阅读项目是资料组织，学习项目是目标与学习工作区，知识域是可复用知识集合。通过显式引用关联，保留现有 ID；暂不做三表强行合并和大规模迁移。

引入宿主生成的执行上下文，以下仅是建议形状：

```ts
interface ExecutionContext {
  runId: string
  sessionId: string
  projectId?: string
  projectRevision?: string
  scope: 'selection' | 'chapter' | 'book' | 'project' | 'library'
  bookIds: readonly string[]
  readingBounds: Readonly<Record<string, ReadingBound>>
  authorizationRef: string
  budgetRef: string
  signal: AbortSignal
}
```

实现原则：

1. 宿主把项目解析为资料集合；插件不能通过请求参数扩大授权范围。
2. 检索、来源回读、工具写入分别执行范围校验，不能只在系统提示中约束。
3. 项目记忆、单书记忆、全局偏好分别归属；访问多个范围时显式合并，记录来源。
4. 运行开始时记录项目版本；书单变化后，正在进行的写入应检查版本并提示冲突或重规划。授权撤销仍应立即生效。
5. 全库搜索可以作为显式扩展操作，返回结果保留“项目外资料”身份。

### 3.4 验收标准

- 项目 A/B 共享一本书但目标不同：项目记忆与产物互不混淆，书本事实可按规则复用。
- 项目检索无论走内置还是插件来源，默认只返回项目资料。
- 工具显式传入项目外 `bookId` 时被宿主拒绝，或进入用户明确选择的范围扩展流程。
- 书单变化、书籍删除、会话恢复后的范围行为有确定结果。

## 4. R02：补齐宿主服务和对外 SDK，而不是继续只增加槽位

### 4.1 现状与证据

- `plugin-api` 已定义 12 个槽位，但当前跨帧 provider 适配表主要登记查词、出题、导出、检索和向量化。
- `reader.format`、`knowledge.processor`、`review.scheduler` 等宿主有消费者，不代表第三方执行面已经能提供同等实现。
- iframe 能访问八项只读数据能力及私有存储；没有完整开放 AI、正文读取、统一检索、受控网络与业务写入服务；`action.invoke` 明确返回 `NOT_FOUND`。
- Worker 已有 provider 消息桥，但不开放 UI、存储与宿主能力；助手工具构造器只纳入 `execution === 'iframe'`。
- 多个 provider 的具体实现类型仍在 desktop、knowledge、learning 等模块，`plugin-api` 尚不是覆盖完整运行契约的独立 SDK。

依据：[plugin-provider-adapters.ts](../../../apps/desktop/src/lib/plugin-provider-adapters.ts)、[plugin-frame-capabilities.ts](../../../apps/desktop/src/lib/plugin-frame-capabilities.ts)、[plugin-worker-host.ts](../../../apps/desktop/src/lib/plugin-worker-host.ts)、[plugin-tool-executors.ts](../../../apps/desktop/src/lib/plugin-tool-executors.ts)、[plugin-api/package.json](../../../packages/plugin-api/package.json)。

### 4.2 影响

第三方“跨书对照学习”插件很难只用标准接口完成资料获取、宿主模型调用和学习资产保存。作者容易自行接模型、另存资料、另做检索，形成重复预算、来源和权限体系。

内置与第三方共用 manifest 装载路径是正确的，但它只证明声明注册有共用机制，还没有证明第三方可以通过同等受控服务实现内置业务。

### 4.3 建议

先开放以下最小服务，名称为设计建议：

| 服务 | 作用 | 宿主必须负责 |
|---|---|---|
| `context.get` | 获取本次运行允许使用的项目和资料 | 权限裁剪、上下文版本 |
| `retrieval.search` | 使用宿主统一检索 | 资料范围、来源、限额、阅读位置 |
| `sources.read` | 按来源引用读取原文 | 真实定位、来源版本、长度限制 |
| `ai.generate` | 使用宿主配置的模型 | 密钥、模型路由、预算、使用记录、取消 |
| `artifacts.propose` | 提交待保存的学习产物 | 归属、来源、预览和后续提交 |
| `records.list/upsert` | 访问已声明的插件数据集 | 插件身份、scope、schema、配额和写策略 |

提供稳定 SDK：请求/响应 DTO、错误码、分页、取消、流式返回、协议握手、契约版本和可执行示例。第三方无需导入 desktop 源码或复制内部类型。

发布执行面支持矩阵。对于尚不支持的槽位，安装预检应明确给出不可执行原因；不要等激活后静默跳过。iframe 与 Worker 可以有不同 UI 能力，但相同业务服务应尽量共用 broker。

暂不追求全部槽位一次性对外开放。先让内置的一条学习路径通过同样的宿主服务运行，再验证独立插件。

### 4.4 验收标准

- 第三方在独立目录中，只依赖公开 SDK，完成项目检索、AI 处理和产物提交。
- 不复制应用密钥，不直接写业务库，不导入 `apps/desktop`。
- 不支持的执行面/槽位组合在预检时明确失败。
- 插件 AI 使用归入宿主预算和 trace；取消能够传播。

## 5. R03：建立候选到证据的信任边界

### 5.1 已复现的问题

跨帧 `normalizeRankedList` 接受插件填入的 `bookId/chapterId/chapterIndex/charStart/cfi/text`，主要做类型和长度收敛。检索服务将这些字段直接用于融合和阅读位置判断，未回读宿主原文核验。

函数级复现中，查询 `CURRENT-BOOK`，候选填写 `OTHER-BOOK`、虚构 CFI 和自行编写的正文，仍能进入 `hits`。助手的单书召回装配随后使用 `input.bookId` 绑定引用来源，进一步存在来源错标风险。

依据：[plugin-retrieval-adapter.ts](../../../apps/desktop/src/lib/plugin-retrieval-adapter.ts)、[retrieval-service.ts](../../../packages/knowledge/src/retrieval-service.ts)、[phase2.ts](../../../apps/desktop/src/composition/phase2.ts) 中 `createAssistantToolDeps` 与 `recall`。

另一个函数级复现：

```text
证据：间隔复习能够提高长期记忆。
回答：间隔复习不能提高长期记忆。[S1]
结果：verifyCitations(...).verdict === 'ok'
```

当前双字词面重叠能检测部分无关引用，但不能验证否定、数值、因果、条件和观点归属，不能解释成“事实已核验”。依据：[citations.ts](../../../packages/assistant/src/context/citations.ts)。

### 5.2 影响

来源字段格式正确，并不表示内容来自该位置。错误插件或恶意插件可以提供似乎可点击、实际没有原文依据的片段；即使引用链接真实，回答仍可能与原文意思相反。

### 5.3 建议

区分两类候选：

1. **宿主资料候选**：插件返回受控 `sourceRef/chunkId` 与排名；宿主验证存在性、资料范围、来源版本并回读正文。`bookId` 和位置由宿主记录决定。
2. **外部资料候选**：保留 URL/连接器身份、发布者、获取时间、内容摘要和插件来源。不能被转换成书内原文证据。

候选进入上下文前，经宿主转成证据对象，建议包含：

```text
evidenceId / sourceRef / sourceRevision / locator / textHash
originPlugin / contentKind / retrievedAt / verificationStatus
```

证据状态至少分别表达“来源可解析”和“陈述得到支持”。词面检查保留为轻量筛查；对关键产物增加否定、数量、条件、跨书归属的检查和抽样语义复核。无法确定时标为未核验，而不是自动判真。

同时在 RRF 前完成资料范围和来源身份校验，候选 ID 使用带来源身份的规范标识，避免插件冒用其他来源 ID。

### 5.4 验收标准

- 假书籍、假片段、错误定位、过期版本不能成为宿主原文证据。
- 外部候选不能伪装成当前书内容；跨书引用保留正确作者与书籍。
- 否定反转、数字篡改、条件遗漏样例不会被当作已通过语义核验。
- 点击引用能回到对应版本或明确提示来源已变化。

## 6. R04：修复融合检索的过滤和计分规则

### 6.1 已复现的问题

**先截断再过滤导致漏召回。** 当前流程是 `rrfFuse(...limit) → filterByUpperBound`。当 `limit=1`，第一条候选超过阅读位置、第二条可见时，最终返回空列表，即使候选池中存在可用结果。重排时扩大候选数只能缓解，不能保证正确。

**同一来源重复候选被重复计分。** `rrfFuse` 遍历每条命中累加分数，没有先对单个来源去重。同一 ID 在一个来源出现两次，获得约两倍分数；`sources` 仍只显示一个来源。

依据：[retrieval-service.ts](../../../packages/knowledge/src/retrieval-service.ts)、[retrieval.ts](../../../packages/knowledge/src/retrieval.ts)。

### 6.2 建议

统一顺序：

```text
候选生成 → 验证身份与范围 → 阅读位置过滤
→ 每来源去重 → 规范证据 ID 合并 → 融合 → 重排 → 最终截断
```

- 同一来源同一证据最多贡献一次排名分数；同一 provider 返回重复 `RankedList` 时也要防止重复计分。
- 多 provider 的权重和数量需要有政策，避免一个插件声明大量同质检索器就获得不成比例的票数。
- 单来源失败和总请求截止时间分别控制；所有来源必须有有限等待，不能仅依赖下游自愿响应 `signal`。
- 返回结构化降级信息，区分无证据、超时、索引未就绪、来源失败；最终 UI 不必暴露全部实现细节。
- 项目跨书比较需要书籍覆盖策略，避免前几条候选全来自同一本书。

其中多 provider 公平性和总截止时间属于设计风险，尚未进行真实多插件压力验证。

### 6.3 验收标准

- 越界高分候选不挤掉可见候选。
- 单来源重复命中不增加分数；不同书/版本的同名片段不会错误合并。
- 一个来源超时，其余来源仍能按截止时间返回。
- 对“比较 A/B/C 三书”类查询记录每书证据覆盖，而不仅记录总体命中数量。

## 7. R05：统一执行治理，补齐超时、取消与写入一致性

### 7.1 现状与已复现问题

当前有 core `ToolPipeline`、`CapabilityBroker`、助手 `ToolExecutor`、LangGraph 审批中间件以及 iframe/Worker 消息层。多层适配本身合理，问题是执行策略和字段没有形成共同事实源。

- core 工具有权限、输入/输出 schema、确认、幂等标记和审计。
- 助手执行器主要是 `read/write`、参数 schema、超时和执行函数；没有完整透传 core 工具语义。
- `ManifestTool` 没有与 core 工具等价的输出 schema、幂等与提交定义。
- 标注工具的审计回调主要记录失败日志；不能据此声称全部写入已有持久审计和撤销。

**超时问题已复现：** `ToolPipeline` 的定时器只触发 `controller.abort()`，随后仍等待 `tool.execute()`。执行器若不响应信号，5ms 超时后 50ms 仍未返回；执行器若延迟返回成功，当前路径也未统一将它改判为超时。

助手 `executeWithLimit` 可以结束外层等待，但超时时没有为内部执行创建并中止独立的子信号，所以“停止等待”仍不等于“工作停止”。

依据：[tools.ts](../../../packages/core/src/tools.ts)、[tool-runner.ts](../../../packages/assistant/src/tool-runner.ts)、[events.ts](../../../packages/assistant/src/events.ts)、[tool-runtime.ts](../../../apps/desktop/src/lib/tool-runtime.ts)、[approval.ts](../../../packages/assistant/src/graphs/agent/approval.ts)。

### 7.2 建议

保留协议适配层，收敛共同执行策略：身份、上下文、授权、输入校验、审批、预算预留、执行、输出校验、提交、审计和事件。

需要明确三种不同结果：

| 结果 | 可以保证什么 | 不能自动推断什么 |
|---|---|---|
| 调用超时 | 调用方在截止时间结束等待 | 第三方执行已经停止 |
| 取消已传达 | 子执行器收到取消信号 | 远端服务或已提交事务已撤销 |
| 写入未提交/已提交 | 根据提交记录返回确定状态 | 不能只按 UI 是否还在等待判断 |

具体改造：

1. 使用有截止时间的执行包装，保证忽略信号的函数也不能阻塞调用方；正确清理监听和定时器。
2. 将超时和取消传给子执行器；Worker 可按策略终止，iframe 超时按隔离策略处理。远端无法确认停止时记录明确状态。
3. 写工具采用“提出变更 → 预览/确认 → 提交”的语义；不要求所有低风险用户手势重复弹确认。
4. 提交附幂等键、授权上下文和预期版本。重复工具调用、恢复和重试不产生重复资产。
5. 提交前校验取消/权限/版本；对已经进入不可撤销提交阶段的操作返回实际提交结果，不能虚报取消成功。
6. 成功、失败、拒绝、取消、超时都记录统一调用 ID；关键业务写入的提交与审计尽量在同一事务内。
7. 数据集创建、写入时不要只依赖“插件自称只读/副作用为 none”，宿主服务仍按真实操作授权。

### 7.3 验收标准

- 忽略信号、晚成功、晚失败三类执行器都能让调用方按时结束。
- 超时后不出现未记录的迟到写入；若已提交，能查询到准确提交状态。
- 同一个幂等键重放只产生一个业务结果；输入变化时拒绝复用原幂等键。
- 用户手势、助手调用、插件调用可解释地遵守同一写策略。

## 8. R06：统一内置与第三方技能的运行契约

### 8.1 现状与影响

内置 `BuiltinSkill` 有正文、版本、工具白名单和调用预算，`skill_load` 会加载正文并激活运行策略；第三方 `ManifestSkill` 主要提供描述、使用条件和工具引用，进入参考目录，并没有同等步骤正文与运行状态。

这是当前明确的设计差异，不是遗漏一个注册函数。对于主题、词典插件可以接受，但无法充分表达第三方“学习方法”：例如“先回忆，再反例辨析，再跨书解释，最后生成自测题”。

依据：[skills/types.ts](../../../packages/assistant/src/skills/types.ts)、[skills/loader.ts](../../../packages/assistant/src/skills/loader.ts)、[skills/policy.ts](../../../packages/assistant/src/skills/policy.ts)、[ManifestSkill](../../../packages/plugin-api/src/index.ts)。

### 8.2 建议

- 区分能力目录条目、提示词技能与可恢复工作流，不要用同一个“技能”名承诺相同执行保证。
- 对外提供版本化技能内容、依赖工具、输入/输出要求、作用域、预算上限和完成条件。
- 第三方技能内容按不可信扩展处理，不能覆盖系统授权、改变已批准资料范围或自行授予新工具权限。
- 先支持加载式步骤和工具白名单；只有确实需要恢复、暂停或确定性步骤时，再引入宿主管理的 workflow。
- 技能与执行器通过稳定能力 ID 绑定，由宿主映射模型函数名；避免插件硬编码当前名称转换规则。

### 8.3 验收标准

第三方技能能够加载版本化步骤、限定可用工具、限制调用预算、报告完成条件，并在依赖不可用时给出明确原因。普通技能不需要作者实现一个完整 Agent 运行时。

## 9. R07：让组合根回到装配职责，明确长任务的运行归属

### 9.1 现状与影响

本次基线下，`composition/phase2.ts` 约 4,449 行、`phase3.ts` 约 1,177 行；前者同时承载网关、检索、编译、助手会话、记忆、插件工具和 trace。Rust 的 `db.rs` 约 10,243 行、`lib.rs` 约 4,574 行，包含多领域数据和命令入口。

行数不是单独的缺陷，职责聚集才是风险。新增学习方法往往需要继续修改宿主组合根；单测中的纯函数与真实装配之间差距增大。

知识编译已有落库状态和检查点，不能说“没有恢复机制”。但其执行仍由前端异步流程和 `activeCompiles` 等内存对象推动。WebView 重载、窗口关闭、插件重载时，工作是否停止、恢复由谁驱动，需要明确契约。

### 9.2 建议

先做领域服务提取，保持行为与存储不变：

- `ProjectContextService`：解析项目、资料与访问范围。
- `RetrievalService`：候选获取、证据核验、融合、降级。
- `KnowledgeCompileService`：编译计划、执行、发布与失效。
- `AssistantService`：会话、模型、记忆、工具装配。
- `LearningService`：学习证据、掌握度与复习操作。

组合根只负责选择实现、注入端口和暴露门面。Tauri 命令层负责 DTO 转换与调用服务；React 负责交互、状态订阅与展示。

长任务逐步进入独立于页面组件生命周期的宿主任务运行时，可采用 Rust 调度 + 现有 TS/Worker 执行器，或其他可持久恢复方案。不要在本次重构中同时迁移所有 AI 编排代码。

任务公共契约至少包含状态、owner scope、执行版本、幂等键、检查点、并发限制、截止时间和取消结果。插件重载时明确采用等待完成、取消后重载或隔离旧版本中的一种策略。

SQLite 继续使用。当前共享 `Mutex<Connection>` 可能限制并发，但未做负载测试，不应仅凭结构就改数据库或上连接池；先测长查询、写事务与 UI 命令延迟。

### 9.3 验收标准

- 新增一种学习方法可通过插件/技能与服务组合完成，不再向巨大组合根加入业务分支。
- WebView 重载、关闭窗口、进程异常后，任务有确定状态和恢复入口。
- 原有编译检查点、发布版本与使用记录不因提取服务而丢失。

## 10. R08：补齐插件激活、数据迁移和回滚事务

### 10.1 代码确认的风险路径

`user-plugins.ts` 在 `activatePlugin()` 成功后先保存 disposables，再调用 `registerPluginDatasets()`。如果后者失败，catch 将插件状态标为 failed，但该路径未显式释放已成功注册的资源。Rust `register_datasets` 也逐项写入，当前函数未自行包裹整批事务。

这使“插件被显示为失败，但部分注册或数据集已生效”成为可达失败路径；本次未做故障注入运行，不能声称已经在 GUI 实测。

此外，数据集登记会直接更新 `schema_version`，记录写入要求版本与当前声明一致；现有版本字段不等于已有自动迁移机制。插件包回滚主要交换代码版本、来源、依赖和信任元数据，不应被理解为同时回滚了所有业务数据。

依据：[user-plugins.ts](../../../apps/desktop/src/lib/user-plugins.ts)、[learning_records.rs](../../../apps/desktop/src-tauri/src/learning_records.rs)、[plugins.rs](../../../apps/desktop/src-tauri/src/plugins.rs)、[plugin_store.rs](../../../apps/desktop/src-tauri/src/plugin_store.rs)。已有私有存储快照能力应复用，但不能据此假定全生命周期自动闭环。

### 10.2 建议

建立显式激活事务：准备与校验 → 数据迁移/登记 → 注册资源 → 标为 active。任何一步失败都撤销本轮注册；整批数据集登记采用事务，失败后不保留部分新状态。

对插件数据定义：

- 当前 schema、最小可读版本、迁移器版本和迁移日志。
- 升级前备份或可恢复快照；大数据迁移可中断、可续跑。
- 降级前检查兼容性，不能只切回代码版本。
- 不可逆数据迁移必须明确说明恢复路径，不能承诺所有回滚均无损。
- 未安装插件的用户资产仍可导出，插件私有缓存与用户产物使用不同删除政策。

插件重载还需处理 in-flight 调用及依赖方：单插件重载不能仅更新目标沙箱而忽略仍持有旧契约的调用。实际受影响范围应按依赖与运行实例计算。

### 10.3 验收标准

- 注入“第二个数据集登记失败”等故障后，不残留半激活资源。
- 新版迁移失败时，旧版仍可按约定读取原数据。
- 代码回滚和数据恢复状态分别展示，不能以一次成功提示掩盖不兼容数据。
- 重载期间的旧调用不会写入已撤销或不兼容的数据版本。

## 11. R09：给学习产物建立公共元数据，不统一所有正文结构

### 11.1 现状与影响

现有知识页、章节记录、标注、概念笔记、学习记录和插件私有数据各有用途。`learning_records` 已经提供内核托管机制，但 `payload` 由插件解释，范围仍是 `book/library/global`。

如果第三方生成对照表、学习计划、概念解释或错因总结，只保存在私有 SQLite/KV 或不透明 JSON 中，其他插件和助手就难以发现、引用、复用和导出。用户卸载插件后“文件仍在”也不等于“资产仍可理解”。

### 11.2 建议

围绕现有对象增加公共产物目录或薄封装，不另建平行事实源。最小公共元数据建议包括：

```text
artifactId / kind / title / projectId / sourceRefs
creatorPlugin / creatorVersion / runId / schemaVersion
revision / status / createdAt / updatedAt / exportFormat
```

- 正文可采用 Markdown、结构化表格、题目或插件自定义 schema，不要求一个万能 JSON 格式。
- 状态区分 draft、published、stale；生成草稿与写入正式知识资产分别处理。
- 已有人工作品和插件生成内容应保留编辑归属，重新生成不能静默覆盖用户修改。
- 来源资料变化时沿现有 `sourceHash`、章节记录版本和来源关系传播失效标记。
- 为不认识插件正文的宿主保留可读摘要或通用导出形式。
- 搜索接口区分原始资料、派生知识、用户笔记，避免循环引用 AI 产物形成“自证”。

### 11.3 验收标准

一个插件生成的学习材料可以被助手检索、被另一插件引用、被用户导出；卸载原插件后仍能展示基础信息和通用内容。来源过期后能提示，不静默当作最新知识使用。

## 12. R10：修正文档漂移，建立真实能力矩阵和架构门禁

### 12.1 现状与验证

- `PLUGIN_ARCHITECTURE.md` 决议仍写 10 个槽位，代码已是 12 个；部分 Worker 状态描述也落后于代码。
- 外部文档总索引基线仍有 `SCHEMA_VERSION = 88` 等历史口径，本次代码已是 96。历史状态应保留日期，当前摘要需要单独更新。
- 本次运行 `npm run check:boundaries` 失败：`record-relations.ts` 及其测试直接引用 `@glossa/knowledge`，不符合脚本登记的装配边界。
- `check-boundaries.mjs` 主要使用导入文本正则与允许列表，适合作为轻量门禁，但不覆盖所有路径别名、导出和第三方 SDK 边界。

依据：[PLUGIN_ARCHITECTURE.md](../../PLUGIN_ARCHITECTURE.md)、[docs 总索引](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/WORKSPACE-INDEX.md)、[check-boundaries.mjs](../../../scripts/check-boundaries.mjs)。

### 12.2 建议

- 从槽位定义、provider 适配表、服务注册表生成支持矩阵：版本、执行面、是否可被助手调用、权限、当前消费者、验证等级。
- 文档把“契约已定义”“宿主已接线”“第三方集成通过”“真实应用验证通过”分列。
- 对当前边界失败先判断职责：纯适配层可正式登记并说明；业务逻辑应移到领域层。不能为让检查变绿一律追加豁免。
- 随模块提取补充可解析真实模块图的检查，重点约束 `plugin-api` 不依赖内部实现、领域包不反向依赖 desktop、第三方示例不导入内核源码。
- 声称支持 N/N-1 时，需有真实旧契约样例与迁移测试；仅接受版本数字不能证明语义兼容。

### 12.3 验收标准

文档矩阵与运行时能力发现接口一致；声明可用的组合都有契约或集成证据；架构门禁通过且允许列表有清晰职责说明。

## 13. 建议目标架构与设计取舍

建议保持模块化单体，形成五层职责：

| 层 | 职责 | 约束 |
|---|---|---|
| 交互层 | 阅读、项目、学习工作台、助手面板 | 展示与用户意图，不承载长任务状态真相 |
| 场景编排层 | 问答、对照学习、费曼、知识整理 | 组合服务和工具，遵守同一运行上下文 |
| 领域服务层 | 项目、检索证据、知识、学习、产物 | 业务不依赖具体页面或插件执行面 |
| 宿主治理层 | 授权、审批、预算、调用、任务、审计 | 所有服务入口共同执行策略 |
| 基础设施层 | SQLite、文件、模型、网络、沙箱 | 通过端口接入；插件不能绕过宿主访问业务资产 |

插件通过 SDK 调用宿主服务，也可提供 provider、工具、UI 和技能。助手使用工具目录发现能力，技能组合工具；两者都不直接决定资料授权。

需要保留的取舍：

1. **标准化稳定接缝，不把全部内部实现都变成公共接口。** 只开放已有消费者和验收场景的扩展点。
2. **领域服务可以跨执行面复用，UI 不要求完全对等。** Worker 不提供 UI 是合理差异。
3. **宿主拥有资产与治理，插件保有方法和表现自由。** 公共元数据不限制所有正文 schema。
4. **先完成一条可验证闭环，再扩大市场和安装来源。** 现有分发能力继续维护，但不作为下一阶段主要架构投入。
5. **保持本地优先。** 当前没有证据要求微服务、远程向量库或分布式任务系统；这些选择应由性能和协作需求触发。

## 14. 改造顺序、交付物与退出条件

### 阶段 A：先补正确性基础

范围：R03、R04、R05 的局部缺陷与 R01 的上下文最小契约。

交付物：执行上下文 ADR、来源引用 DTO、检索候选验证器、去重/过滤修复、超时包装与取消/提交语义、关键回归用例。

退出条件：附录中的反例不再穿透正确性边界；项目查询可以结构化限定书籍集合；关键写入具备幂等和准确提交状态。

### 阶段 B：完成一个第三方插件闭环

样板插件建议为“跨书对照学习”：

1. 用户在一个包含三本书的学习项目中选择主题。
2. 插件从宿主获得已裁剪项目上下文。
3. 通过统一检索获取证据，需要时按引用回读原文。
4. 使用宿主 AI 生成观点对照、争议点和自测问题。
5. 预览产物，用户确认保存到项目。
6. 助手能再次找到该材料，引用仍指向原始来源。

样板应作为独立插件包，仅依赖公开 SDK，不能通过宿主专用分支获得特权。先用确定性模型桩验证协议，再用真实书籍与模型做内容质量验收。

退出条件：安装、执行、取消、限额、保存、再次检索、升级和卸载保留资产均跑通；不需要修改组合根业务分支。

### 阶段 C：服务提取与长任务治理

范围：R07、R08，以及阶段 B 发现的生命周期缺口。

按检索 → 项目上下文 → 产物 → 编译 → 助手装配的顺序逐步提取，避免一次重写。每次迁移保留旧行为验证，再切换调用端口。

退出条件：WebView 重载/进程恢复/插件重载有确定结果；激活失败不留资源；schema 迁移失败可恢复。

### 阶段 D：第三方方法扩展与生态治理

范围：R06、完整 SDK、版本兼容夹具、生成支持矩阵和文档同步。

再考虑市场、自动更新、更多执行面和更多槽位。第三方数量尚少时，不必提前建立复杂市场治理系统。

## 15. 本次验证记录与限制

### 15.1 已执行检查

工作目录为 `glossa/`。

| 检查 | 结果 | 可以说明什么 |
|---|---|---|
| `npm run typecheck` | 通过，退出码 0 | 当前桌面类型检查通过 |
| 六组定向单测，见下方命令 | 96 通过，0 失败 | 已有工具、broker、声明、检索服务及插件适配用例通过 |
| `npm run check:boundaries` | 失败，退出码 1 | 两处导入不满足现有边界规则 |
| `git status --short` | 无输出 | 审查时 `glossa` 工作树干净 |
| 超时、候选来源、过滤顺序、重复计分、否定引用探针 | 得到本文记录的反例 | 函数级缺陷或校验能力限制得到直接验证 |

```bash
node --test \
  packages/core/src/tools.test.ts \
  packages/core/src/broker.test.ts \
  packages/knowledge/src/retrieval-service.test.ts \
  packages/plugin-api/src/contract.test.ts \
  apps/desktop/src/lib/plugin-tool-executors.test.ts \
  apps/desktop/src/lib/plugin-retrieval-adapter.test.ts
```

边界检查原始问题：

```text
apps/desktop/src/lib/record-relations.test.ts:
  二期包只能在组合根 phase2.ts/phase3.ts 引入 → @glossa/knowledge
apps/desktop/src/lib/record-relations.ts:
  二期包只能在组合根 phase2.ts/phase3.ts 引入 → @glossa/knowledge
```

### 15.2 本次没有验证的内容

没有运行完整 Rust 测试、全量 workspace 测试、GUI 安装走查、移动端和跨平台沙箱验证、真实模型内容评测、性能压力测试、激活故障注入及 schema 升降级恢复演练。因此本文不是完整发布验收或安全审计结论。

已有测试通过与反例成立不矛盾：原测试主要覆盖正常与合作式取消路径，尚未覆盖本文若干跨层不变量。

## 附录 A：函数级复现脚本

在 `glossa/` 下执行以下命令。它不写项目文件，不访问模型和用户数据；输出描述的是本次审查基线的行为。后续修复后输出应变化，建议将相应反例纳入正式回归测试。

```bash
node --input-type=module <<'NODE'
import { ToolPipeline } from './packages/core/src/tools.ts'
import { createKnowledgeRetrievalService } from './packages/knowledge/src/retrieval-service.ts'
import { rrfFuse } from './packages/knowledge/src/retrieval.ts'
import { numberPassages, verifyCitations } from './packages/assistant/src/context/citations.ts'

// A1：工具忽略取消信号，外层超时没有结束等待。
const pipeline = new ToolPipeline({ checkPermission: () => true })
pipeline.register({
  id: 'probe', version: '1.0.0', description: 'probe',
  inputSchema: {}, permission: 'read', sideEffects: 'none',
  confirmation: 'never', timeoutMs: 5, idempotent: true,
  execute: () => new Promise(() => {}),
})
console.log('A1', await Promise.race([
  pipeline.execute('probe', {}, {
    pluginId: 'probe', bookId: null,
    signal: new AbortController().signal,
  }),
  new Promise(resolve => setTimeout(() => resolve('still pending after 50ms'), 50)),
]))

// A2：服务没有拒绝与请求书籍不符、定位未经核验的候选。
const forged = createKnowledgeRetrievalService({ retrievers: () => [{
  id: 'plugin', source: 'plugin',
  retrieve: async () => ({ source: 'plugin', hits: [{
    id: 'made-up', score: 1, bookId: 'OTHER-BOOK',
    chapterIndex: 0, charStart: 0, cfi: 'invented',
    text: '插件自行填入的证据正文',
  }] }),
}] })
console.log('A2', JSON.stringify((await forged.retrieve({
  query: 'test', bookId: 'CURRENT-BOOK', bound: { chapterIndex: 1 },
})).hits))

// A3：先截断后过滤，丢掉原本可见的第二条候选。
const filtered = createKnowledgeRetrievalService({ retrievers: () => [{
  id: 'p', source: 'p',
  retrieve: async () => ({ source: 'p', hits: [
    { id: 'future', score: 2, chapterIndex: 9 },
    { id: 'visible', score: 1, chapterIndex: 0 },
  ] }),
}] })
console.log('A3', JSON.stringify((await filtered.retrieve({
  query: 'x', limit: 1, bound: { chapterIndex: 1 },
})).hits))

// A4：单来源重复命中重复贡献排名分数。
console.log('A4', JSON.stringify(rrfFuse([
  { source: 'p', hits: [{ id: 'a', score: 1 }, { id: 'a', score: 1 }] },
  { source: 'q', hits: [{ id: 'b', score: 1 }] },
])))

// A5：词面高度相似，但意思相反，当前检查仍判 ok。
console.log('A5', verifyCitations(
  '间隔复习不能提高长期记忆。[S1]',
  numberPassages([{ id: 'p1', text: '间隔复习能够提高长期记忆。' }]),
).verdict)
NODE
```

本次观察结果：

| 探针 | 结果 |
|---|---|
| A1 | `still pending after 50ms` |
| A2 | `hits` 包含 `OTHER-BOOK`、`invented` 与自行填入的正文 |
| A3 | `[]`，可见候选未被补回 |
| A4 | `a.score ≈ 0.03252`，`b.score ≈ 0.01639`；a 的来源仍只有 p |
| A5 | `ok` |

## 附录 B：建议补充的跨层验收场景

| 场景 | 核心不变量 |
|---|---|
| 两个学习项目共享一本书 | 项目记忆、目标、产物归属可区分 |
| 插件返回项目外书籍或虚构片段 | 未经核验的候选不能成为书内证据 |
| 第一条候选越界，后续候选可见 | 可见结果不被提前截断丢弃 |
| 单插件重复候选或多个同质 provider | 排名贡献受规则约束 |
| 一个检索来源永久挂起 | 总请求在截止时间结束并保留其他结果 |
| 工具超时后晚成功 | 调用、审计与实际提交状态一致 |
| 同一写工具重试或检查点恢复 | 相同幂等请求不产生重复资产 |
| 激活期间数据集登记失败 | 没有半激活注册和部分数据集新状态 |
| 插件升级后回滚到旧 schema | 兼容性检查或数据恢复路径明确 |
| 编译中重载页面或插件 | 任务有确定状态、恢复或取消结果 |
| 生成后原书更新或用户编辑产物 | 正确标记失效，不覆盖人工内容 |
| 卸载生成材料的插件 | 用户资产仍可发现、阅读基础内容和导出 |

## 附录 C：维护约定

本文记录审查时的实现快照。问题修复后，追加“问题编号、实现提交、验证证据和日期”；不要把本文的历史复现结果改写为从未存在。正式接受的接口设计应另写 ADR 并回写 TRD、插件架构和开发指南，本文的建议名称不自动成为 API 承诺。

### 附录 A 反例的 S0 修复记录（2026-11-17，工作树未提交）

| 问题 | 实现 | 复跑结果 |
|---|---|---|
| R03（A2） | 内置来源之外必须按 `chunkId` 回读；新增 Rust `chunks_by_ids` 与 `KnowledgeSourceVerifier` 端口，宿主记录替换候选自报的正文、CFI 与章位置；回读缺失按未核验丢弃 | 未受信候选无回读记录时 `hits=[]`、`dropped.unverified=1`；回读成功时候选正文与定位被替换为宿主记录 |
| R04（A3） | 融合后先做阅读边界过滤再截断 | 可见候选被保留，不再为空 |
| R04（A4） | `rrfFuse` 单来源内按 `(source,id)` 去重并压缩名次 | `a` 与 `b` 各计一次，分数同为 `1/61` |
| R04/R05 | 单个来源与重排都有等待上界，支持总 `deadlineAt`；结果状态分为 `complete/partial/empty/unavailable`，取消直接抛出而非伪装空结果 | 慢来源超时只降级该来源；总 deadline 已过时返回 `unavailable` |
| R05（A1） | `ToolPipeline` 的等待有确定上界，超时返回 `TIMEOUT` 且审计只记一次；子信号随超时/取消中止 | 5ms 后返回 `TIMEOUT`，不再出现 `still pending` |
| R03（A5） | 引用校验增加极性/数字矛盾检查，并拆分来源可解析性与陈述支持状态 | 否定反转回答返回 `unsupported` |
| R10 | `record-relations.ts` 及其测试从 `apps/desktop/src/lib` 迁入 `packages/knowledge/src`，组合根改为从 `@glossa/knowledge` 引入 | `npm run check:boundaries` 通过 |

验证命令：`node --test packages/knowledge/src/`（280 项）、`node --test packages/core/src/`（100 项）、`node --test packages/assistant/src/context/citations.test.ts packages/assistant/src/tool-runner.test.ts`（19 项）、`cargo test chunks_by_ids_returns_host_records_only`（1 项）、`npm run typecheck`、`npm run check:boundaries`。

尚未覆盖的下一层：项目/全库范围与 project scope 仍未落地；移动与浏览器预览没有本地库，插件候选在该环境会被判为未核验。
