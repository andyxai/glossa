# 02 插件契约、SDK 与宿主服务

状态：设计草案 v0.1，2026-11-17。关联 R02、R06、R10；依赖 [01 上下文](01-DOMAIN-CONTEXT.md)、[04 执行治理](04-EXECUTION-GOVERNANCE.md)。

## 1. 扩展模型

| 扩展 | 提供什么 | 不能负责什么 |
|---|---|---|
| Provider | 宿主某个槽位的算法或候选生成实现 | 自行授予数据权限、宣布原文真实 |
| Tool | 用户/助手可调用的动作 | 绕过宿主写入与预算策略 |
| Skill | 使用条件、步骤、工具依赖和预算 | 修改权限、任意执行代码 |
| Workflow | 需要检查点和恢复的受限步骤图 | 私建通用 Agent 循环或数据库事务 |
| UI module | 在通用工作台呈现学习交互 | 持有宿主 DOM/React/数据库对象 |
| Dataset | 插件结构化业务数据声明 | 自动获得业务表写权限 |
| Theme/data pack | 主题、模板、词典等数据资源 | 借模板执行任意 JS |

一个插件包可以贡献多种扩展，仍保留包/provider/资源三级启停。对外契约只包含可序列化 DTO；内部 provider 可有函数对象，但不能要求第三方实现同步跨沙箱调用。

## 2. 执行面与真实支持矩阵

以下是目标，不是当前全部已实现：

| 能力 | builtin | iframe | Worker | data |
|---|---|---|---|---|
| UI | 宿主组件 | frame 工作台 | 不支持 | 宿主解释模板/主题 |
| JSON 异步 provider | 支持 | 适配表开放项 | 适配表开放项 | 不执行 |
| 同步 provider | 可内部使用 | 不支持，需异步版本 | 不支持，需异步版本 | 不执行 |
| 宿主服务 | 同一政策入口 | broker | broker，分阶段实现 | 不执行 |
| 助手 tool | 注册 descriptor | 注册 descriptor | 对等，后续切片 | 声明模板由宿主解释 |
| 任意网络/文件 | 受内部实现政策约束 | 不直接开放 | 不直接开放 | 不开放 |

当前代码并不满足整张目标表：Worker 主要支持 provider 调用，助手工具只纳入 iframe；多个槽位没有跨帧适配；当前费曼 `LearningWorkbench` 消费方仍查找固定内置模块。新增 UI slot 声明还需要通用模块列表、选择和挂载消费者，不能只登记 manifest。

平台范围：桌面三平台先做全量执行面；移动端只保留阅读与轻问答，不执行插件代码、不承载 Worker/iframe，能力发现必须把插件相关能力报告为 `unavailable`，不得静默注册空值后宣称可用。移动端与桌面共用核心协议，平台差异通过能力发现暴露。

## 3. 契约分层与依赖

建议在已有 `plugin-api` 下增加明确子入口，不立即新建多个 npm 包：

```text
@glossa/plugin-api/manifest    清单、槽位、权限词表
@glossa/plugin-api/protocol    请求/响应、错误、握手
@glossa/plugin-api/contracts   service 与 provider DTO/schema
@glossa/plugin-api/client      frame/Worker 客户端和取消包装
@glossa/plugin-api/testing     协议夹具和第三方契约验证工具
```

这些为拟议 exports。发布 JS 与 `.d.ts`，不要要求插件开发者的构建器理解仓库内部 TS 路径。公共 schema 与类型由同一来源生成或相互验证；插件包构建期可依赖第三方库，运行时仍自包含。

当前实装（2026-11-17 工作树，未提交）：五个子入口已写入 `packages/plugin-api/package.json` 的 `exports` 并实际拆分为 `src/manifest.ts`、`src/contracts.ts`、`src/protocol.ts`、`src/client.ts`、`src/testing.ts`；`src/index.ts` 只做聚合再导出，旧单一入口保持兼容。`protocol` 持有 `glossa.frame/v1` 信封类型、错误码、握手/请求计时与分片特性常量，宿主 `plugin-frame.ts` 已改为引用同一份，不再各自维护副本。`client` 提供插件侧握手、`request/capability.call`、本地超时与取消、`onEvent`、`onToolCall`/`onProviderCall` 回包；它不做分片重组，也不声明 `chunk` 特性。`testing` 提供信封夹具、`assertFrameMessage`、`verifyManifest` 与可注册方法处理器的 mock 宿主。独立样板位于仓库 `examples/sdk-sample/`（iframe，`manifest.json` + `index.html` + 只依赖公开子入口的 `src/main.ts`），契约测试会用 esbuild 打包并断言产物只含样板与 `@glossa/plugin-api` 源码。尚未发布 npm 包与 `.d.ts` 构建产物；样板也尚未在真实宿主页面里走查（需真实书与用户 AI 凭据）。

SDK 不依赖 core、desktop、LangGraph、Tauri 或 Rust 类型。宿主适配器实现 public port；learning/knowledge 的纯内核继续位于现有包，不能为了统一 SDK 将业务实现移入许可与权限边界。

## 4. 消息协议

首批保留已有 `glossa.frame/v1` 握手与消息封装，通过 feature negotiation 新增服务请求。下述为逻辑信封，旧协议的映射由兼容适配器负责；不立即改所有线上消息字段。

```ts
interface ServiceRequest {
  protocol: 1
  requestId: string
  contextId: string
  service: string
  contract: number
  input: unknown
  idempotencyKey?: string
}
type ServiceResponse =
  | { requestId: string; ok: true; data: unknown; meta: ResponseMeta }
  | { requestId: string; ok: false; error: PlatformError }
```

主体身份来自创建通道时的插件实例绑定，不接收消息自报的 pluginId。`requestId` 只关联消息，不能充当幂等键。宿主按 instance+requestId 拒绝未完成请求重号。

握手顺序：宿主创建实例与 nonce → 插件 ready 声明支持协议/feature → 宿主选择交集并下发 init → 插件确认 → 才允许业务请求。frame 校验 `event.source` 和 nonce，不透明 origin 不能作为唯一身份；Worker 校验具体 Worker 对象和实例代次。

上下文过期、实例重载和握手前调用分别返回 `CONTEXT_EXPIRED`、`INSTANCE_REPLACED`、`NOT_READY`。协议错误达到阈值销毁实例，阈值复用现有保护策略并纳入支持矩阵。

## 5. 宿主服务目录

| 服务族 | 首批方法 | 结果与约束 |
|---|---|---|
| context | `get`、`listSources` | 脱敏上下文，书籍分页，禁止暴露私有路径 |
| retrieval | `search` | 返回 EvidenceRef、摘录、降级原因；不能只返回未经核验文本 |
| sources | `read` | 按 SourceRef/locator 读取允许范围，支持截断和续页 |
| ai | `generate`、后续 `stream` | 宿主选模型、校验输入限制、预算预留；不给密钥 |
| artifacts | `propose`、`getProposal`、`requestCommit` | 生成草稿；提交由宿主接管用户确认 |
| records | `list/get/upsert/delete` | 仅声明数据集，授权、schema、owner 和提交政策仍有效 |
| tasks | `get/cancel` | 仅自身授权任务，不接受伪造 runId |
| diagnostics | `log` | 脱敏、长度限制、速率限制 |

`ai.generate` 不能接收任意 URL、密钥、网络头或自选计费身份。支持语义 role、messages、已登记输出 schema、最大输出限额；宿主将 role 映射为用户配置。插件可以构造方法提示，但不能更改宿主执行政策。

原文向云模型发送是独立的数据使用行为。用户选择的模型服务及数据发送授权必须覆盖本次资料，不能因为插件获准读书就默认允许向任意远端发送。

受控网络不列为首批必须项。后续 `net.request` 需域名声明、重定向逐跳校验、响应大小和超时限制，不从插件获得任意系统凭据，不把本机私有网络当作默认允许目标。

### 5.1 当前实装（2026-11-17 工作树，未提交）

- 握手：`init` 新增 `context` 视图（`contextId`、`scopeKind`、`capabilities`、`expiresAt`），`contextId` 由宿主为每个 frame 实例签发，能力调用时由宿主注入并校验；实例销毁立即撤销，插件无法自选或跨 frame 复用。
- `sources.read`：入参为 chunk id 列表（≤16，可 offset/limit 续页），宿主按 id 回读后只放行与 `target` 同书的片段，其余计入 `dropped.unverified` / `dropped.outOfScope`；单段正文截断 4000 字符。
- `retrieval.search`：当前为关键词（FTS）模式，结果必须经宿主回读核验并按 chunk 去重，返回 `status ∈ complete|partial|empty|unavailable` 与丢弃计数；索引不可用时降级为 `unavailable` 并带错误来源，不返回未核验文本。
- `ai.generate`：有界非流式生成。入参只有 `messages`（≤32 条、每条 ≤8000 字符、合计 ≤24000）、`maxOutputTokens`（1–4000，缺省 1024）与 `json` 开关；不接受 URL、密钥、网络头、模型名或计费身份，宿主按用户已配置的服务商与预算预留执行，记账与 trace 归属插件 id。限速 10 次/分钟（按插件+能力），宿主与 broker 的超时同为 180 秒；输出超过 20000 字符截断并带 `truncated`。云发送仍以用户已配置的模型服务为界，按插件粒度的独立数据发送授权尚未实现。
- `context.get`：返回插件实例身份、作用域（当前 `scopeKind=library`）、已授予权限与当前可用能力清单；不返回私有路径或宿主内部 id。
- `context.sources`（对应设计的 `listSources`）：按 `limit/offset` 分页列出当前作用域内书籍，只含 id/标题/作者/格式，需要 `data:read:library`；宿主尚无书目级 scope snapshot，越界拒绝依赖 01 的范围计算，当前按整库列出。
- `records.list/get/upsert/delete`：仅限清单 `datasets` 声明的数据集；`book` 作用域要求 `target` 并把 owner 固定为该书，`library/global` 的 owner 为空；插件自报的 `pluginId/scope/ownerId/schemaVersion` 由入参 schema 直接拒绝，payload ≤256KB；list 分页（offset 本地切片、单次最多取 1000 行），get/delete 对跨书记录按不存在处理；权限分别为 `data:read:learning`、`data:write:learning`、`data:delete`。
- `artifacts.propose` / `artifacts.getProposal` / `artifacts.requestCommit`：能力名受 broker 小写点分约束，实际登记为 `artifacts.propose`、`artifacts.proposal`、`artifacts.submit`。插件只提交内容，`pluginId/pluginVersion` 由宿主实例绑定补齐且在入参 schema 中禁止自报；`book` 归属缺省取当前 `target` 且必须与之相同（跨书按 `PERMISSION_DENIED`），`library` 不带 id，`project` 归属尚未开放给插件。kind 为小写命名空间（如 `example.compare-table`），必须带 `contentSchema` 与 `text/markdown|text/plain` fallback；内容 ≤256KB、fallback ≤64k 字符、来源引用 ≤32 条；每个插件未处理草稿上限 20 条。草稿落库时宿主计算绑定内容与 revision 的 `inputHash`。`artifacts.submit` 只把草稿标记为 `commit_requested`（版本不符返回 `CONFLICT`），保存仍由宿主设置页的「插件产物」入口点击确认；确认时再次校验 revision+inputHash，同一事务写 artifacts envelope 并回填 `artifactId`，插件可轮询 `artifacts.proposal` 拿到产物引用。权限分别为 `data:write:artifacts`、`data:read:artifacts`。
- SDK 分域导出已落地（见 §3 当前实装段）：`manifest/protocol/contracts/client/testing`，宿主与 SDK 共用同一份协议常数与计时表；样板在 `examples/sdk-sample/`。
- `tasks` 尚未开放；`artifacts` 已开放草稿与用户确认发布。发布物可由助手只读发现：`search_artifacts` 工具列出当前书与全库的已保存产物（标题/类型/版本/新鲜度/摘录），按关键词本地匹配最近 200 条，结果标记为 `untrusted` 且不产生原文引用种子；助手还没有产物引用解析与独立产物索引；发布、丢弃与过期标记已追加审计日志（`artifact_events`，宿主命令 `artifact_events` 可按产物过滤），内容寻址文件尚未实现。来源变更传播：`replace_chapters` / `replace_chunks` 命令在替换前后各取一次签名（章节为 id+正文哈希，切分为 id+切分版本+模型版本+偏移长度），只有签名确实变化才传播。章节替换按书级标记该书 published/current 产物 `stale`；切分重建按证据快照逐条判定——发布时把能解析到切分块的 sourceRef 正文哈希写入 `provenance.evidenceSnapshot`，重切后只把引用块已改/缺失的产物标记过期，无快照的旧产物按保守策略标记，首次建索引不触发。内容未变的重报不误判，其他归属不受影响，设置页「插件产物」显示过期提示。预算共享预留账本已落地（[04 §9](04-EXECUTION-GOVERNANCE.md)），`ai.generate` 已接服务层与 `ai:complete` 权限。

## 6. 权限与数据范围

有效权限为：manifest 声明 ∩ 用户授权 ∩ 当前平台 ∩ 实例状态 ∩ 运行上下文。安装签名只证明包身份与完整性，不能替代上述授权。

优先复用现有 `data:read:*`、`ai:*`、storage 权限；需要的新权限词条必须在公共清单校验中显式新增，未知权限继续拒绝。不得仅凭本设计的服务名推导当前已存在同名权限。

每个服务登记所需权限、范围计算器、输入输出 schema、副作用政策、限流、预算政策。必需权限可在安装时授予，可选权限在使用时由宿主申请；拒绝可选权限后返回可理解的能力缺失原因。

book/project/library 只是适用范围，实际可访问集合来自 01。读取能力不得允许插件通过 `target` 绕过 scope snapshot。

## 7. 并发、流式和限额

初期延续已有消息大小与并发保护，不随便放宽。新增服务的边界值统一登记并向 SDK 暴露，文档不再分别维护多个常数副本。

- 普通响应优先分页；二进制产物通过宿主 blob handle，避免大段 base64 挤入模型上下文。
- 取消消息关联调用 ID，宿主对子执行创建 signal；客户端超时后仍可查询提交状态。
- 流式响应有 sequence、终态和按需读取/ack；慢消费者触发有界缓冲和流关闭，不能无限堆积。
- 费用和限额按 principal/插件/运行核算，插件开更多 iframe 或 Worker 不能重置额度。
- 客户端断连后，读任务取消；已进入提交阶段的调用保留回执；持久任务按 05 恢复。

首个切片可只用有界的非流式 `ai.generate`，不要让流式协议成为保存产物闭环的前置阻塞。

## 8. UI 插件工作台

新增通用模块发现与挂载消费者：

1. 项目/书籍页从 registry 获取已启用模块并按范围过滤。
2. 选择模块后，宿主创建运行上下文并挂载其 frame。
3. 模块获得最小 context view，按服务查询详情。
4. 保存草稿、确认和任务状态使用宿主组件或明确宿主通道，插件不能伪造系统确认。
5. 离开工作台不等于删除产物；临时任务取消与持久任务继续分开处理。

现有内置费曼组件继续作为 host mount；逐步接入通用消费者，不要求为实现“平等”把内置 React 组件重写为 iframe。

当前实装（2026-11-18）：阅读器工作台已改为通用消费者——从 `learning.workbench` 读取已启用项，按值的形状区分 host（`kind:'host'` + 可调用 `render`）与 frame（`kind:'frame'` 插件贡献），坏形状与其他 kind 跳过；多于一个模块时在浮层上方渲染切换条，当前选择在运行中新注册模块时保持不变，缺省优先内置费曼。frame 模块经 `PluginFrame` 以 `scope:{kind:'book', target: 当前书}` 挂载：`scopeKind` 写入 `init.context`，能力调用省略 `target` 时按挂载书补齐，插件显式传值仍以自身为准；帧区带宿主标题与关闭按钮。设置页等无书入口保持缺省 `library`。仓库内仍只有内置费曼一个模块，切换条与第三方 frame 工作台未在真机走查。

## 9. 注册、版本与兼容

槽位 contract、服务 contract、包版本和 API 主版本分开记录。兼容窗口 N/N-1 必须有旧包集成夹具；适配失败明确 `UNSUPPORTED_CONTRACT`。

开放原同步槽位时提供异步 contract，不用伪同步 RPC。新 contract 需要消费者同时适配，不能只把 manifest 可接受数字改大。

包升级扩大权限、改变执行面或数据用途时重新授权；包名/插件 ID/发布者固定关系继续复用现有安装校验。服务的字段新增必须有默认语义，不能静默改变旧插件范围。

## 10. 契约与开发者体验验收

提供独立样板、类型声明、SDK mock host、坏消息夹具和安装演练。样板从干净目录打包，在没有仓库内部路径的环境中构建并安装。

首批必须证明：未知服务、越界范围、未授权模型、重号消息、错误 schema、过期上下文、插件卸载后消息、超大结果都得到确定错误；合法插件完成检索→AI→草稿→保存。每条已开放契约有真实消费入口，能力发现与文档一致。
