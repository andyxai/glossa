# 05 运行时、任务与插件生命周期

状态：设计草案 v0.1，2026-11-17。关联 R07、R08；依赖 [04](04-EXECUTION-GOVERNANCE.md)。

## 1. 运行所有权

| 状态/行为 | 唯一所有者 | 其他层怎样使用 |
|---|---|---|
| Agent 循环、步骤分支、interrupt | LangGraph/现有图运行时 | UI 订阅，Task 记录 checkpoint 引用 |
| 长任务接受、排队、租约、恢复资格 | TaskService | 图报告进度；不另建一个 Agent loop |
| 业务写入和幂等回执 | 领域提交服务/SQLite | 图以稳定步骤 key 调用 |
| 插件注册和 active generation | PluginManager | registry 与实例持同一 generation |
| 会话消息和用户可见回答 | AssistantSessionService | checkpoint 保存编排内部状态 |
| 框架 trace 树 | 已有框架 callback 适配 | 产品调用用 ID 关联，不另建 span 引擎 |

Task 表不是 LangGraph checkpoint 的复制品。它保存 owner、状态摘要、执行版本、检查点引用、恢复政策和最终业务结果；不能从 UI 进度条反推任务是否提交。

## 2. 进程与平台策略

保持 WebView 可运行、无 Node/sidecar 前置依赖。采用“持久任务控制面 + 可替换执行适配器”：

- Rust 提供数据库、短事务、文件发布、任务 claim 和生命周期命令。
- TS 的学习/知识纯内核和 LangGraph 继续复用。
- 初期执行器仍在现有 WebView 中，但从页面组件提取为 app-scoped 服务；页面卸载不销毁持久任务。
- 后续桌面可用 Worker 承载适合的 headless 执行，须验证 LangGraph、消息/流式和端口在目标环境可用；不能仅因为浏览器 Worker 存在就宣告迁移成功。
- 原生长 IO 通过 Rust 调度，避免持 DB 锁发网络或运行模型。

应用进程退出后任务停止。下次启动基于检查点恢复，不承诺后台 daemon。仅关闭某页面可继续，关闭主窗口后的执行取决于应用是否仍驻留；产品显示实际政策。移动端暂停/杀进程按中断恢复处理，不承诺 OS 允许持续运行。

## 3. 任务契约

```ts
interface TaskSpec {
  taskId: string
  kind: string
  contract: number
  owner: ResourceRef
  scopeSnapshotId: string
  definitionRef: { id: string; version: string; digest: string }
  inputRef: string
  idempotencyKey: string
  resumePolicy: 'checkpoint' | 'restart-safe' | 'manual'
}
```

实例状态示意：

```text
accepted → queued → running → succeeded
                    ├→ waiting_approval → queued/running
                    ├→ paused → queued
                    ├→ failed
                    └→ cancelling → cancelled
进程丢失/租约失效 → interrupted → queued / blocked
```

`succeeded` 意味着所要求业务结果已获得回执；`cancelled` 不等于撤销过去已经提交的步骤。blocked 表示需要权限、插件版本或用户处理，不用于把任何普通错误永久挂起。

暂停发生在安全检查点；不支持暂停的远端请求只支持取消等待。UI 根据 task type 的 capabilities 展示按钮，不给所有任务统一显示无法兑现的“暂停”。

## 4. claim、租约与恢复

1. 新任务用唯一键注册，重复接受返回已有 taskId。
2. 执行器通过条件更新 claim，获得 generation/fencing token 和 lease。
3. 执行阶段定期续租；所有业务提交携带当前 token，宿主拒绝旧执行器迟到提交。
4. 安全步骤完成后记录已有 checkpoint 引用和业务回执，再报告进度。
5. 启动时扫描失效租约，标 interrupted；根据 resumePolicy、定义版本和授权决定恢复或阻塞。

租约时间与心跳频率由运行实测决定，作为配置与指标登记；短暂停顿不应立刻触发第二执行器。桌面单实例仍使用 fencing，防止重载后旧 JS promise 迟到写入。

恢复不得自动重做外部副作用不确定的步骤。先查询 04 的 invocation 回执；有 committed 则使用原结果，无提交且幂等可重试才执行。框架 checkpoint 反序列化失败时进入明确的兼容错误，不把全部图从头重跑。

## 5. 并发与资源

初期采用可配置队列：本地模型资源、云端模型并发、磁盘导入、单书编译、插件实例分别限额。单书编译在持久任务 claim/发布锁中约束，不能只用前端 Map。

按 owner 和插件做公平调度，用户交互请求优先于后台重建，但防止后台永远饥饿。重试采用有上限的退避，取消或权限失败不进入无限重试。

总预算、候选数量、上下文长度、任务时长和输出大小分别受控；“本地模型免费”不能意味着无限并发。容量参数通过基线实测确定，设计不预先承诺吞吐指标。

## 6. 插件激活事务

跨 registry、沙箱和数据库无法天然使用同一事务，采用**不可见准备 + 可恢复提交**：

```text
discovered → validated → prepared → starting → active
                         └──────────────→ failed
active → draining → stopped
active → faulted → stopped/restart-pending
```

准备阶段建立独立 registration batch，资源不进入公共 registry；校验依赖、执行面、合同、数据集兼容和入口。数据集登记在一批数据库事务中完成，必要迁移先落可恢复状态。

沙箱握手和 provider 自检成功后，宿主提交 active generation 元数据并原子切换 registry batch，再对外标 active。切换与落库间崩溃由 activation journal 修复：启动时只重建持久记录认可的 generation，未完成 generation 一律不接请求。

准备/启动失败释放本轮 disposer、沙箱、临时上下文和订阅；数据集登记若尚未对外发布则回滚准备态。不能在 catch 中只改状态而保留已公开资源。

副作用允许列表明确：activate 不允许发布用户产物、发模型调用或写业务资产。真正业务工作在激活成功后以独立受治理调用执行，避免“激活回滚”试图撤销任意外部副作用。

## 7. 重载和升级

每次实例有 generation。入口包括包升级、单插件重载、依赖变化和权限撤销，策略分别处理：

| 事件 | 新调用 | 已在执行调用 | 恢复 |
|---|---|---|---|
| 普通同契约重载 | 先 draining，短暂不可用 | 只读可限时排空；未提交写取消 | 新 generation 成功后切换 |
| 依赖 contract 变化 | 暂停受影响依赖方 | 安全点暂停或取消 | 按拓扑重建受影响闭包 |
| 用户撤权/卸载 | 立即拒绝 | 取消；提交状态按回执查询 | 不自动恢复 |
| 沙箱异常 | 熔断该实例 | 标确定失败或未知提交 | 有界重启，只恢复安全任务 |

升级不能无条件销毁所有插件，优先计算实际依赖闭包；首批可以保留全量重载，但必须取消/排空旧调用并使用 generation fencing。

activation 成功前保持旧版可用需并行隔离两版沙箱与未公开注册；暂不具备时采用明确的短暂停用窗口，不假称零中断热更新。

## 8. 数据迁移与回滚

包回滚、schema 回滚、用户业务撤销是三件事：

- 包回滚只切换代码/元数据，先检查旧版最低可读 schema。
- 数据迁移失败恢复本轮 namespace 快照或通过兼容 schema 继续读取。
- 升级后已经产生的用户数据不允许通过全库旧快照静默抹去；不兼容时阻止降级并提供导出/迁移路径。

优先使用向前兼容的 additive schema、版本化 payload 和并存 reader。不可逆迁移在升级前展示影响；备份范围包含插件数据集与私有存储，但不能顺手回滚其他插件或并发用户编辑。

迁移器通过宿主受限 migration API 运行，按 namespace、版本、事务批次和可恢复进度约束；不让三方提交任意主库 SQL。

## 9. 事件、订阅和故障隔离

实时事件仅用于刷新和提示。需要恢复的订阅使用持久 eventId/cursor 和有界历史；首批第三方仍可只支持实时订阅，SDK 明示不保证回放。

队列溢出返回 resync-required，消费者重新读取当前状态；不无限缓存正文。重载释放所有资源，后台隐藏 frame 与 UI frame 共享插件级配额和授权，不能成为两个独立权限主体。

对握手失败、协议错误、连续超时设置实例熔断；一次插件失败不拖垮宿主其他任务。具体终止策略在各平台沙箱实测，签名 verified 也不获得免限额待遇。

## 10. 模块提取落点

优先复用现有包：knowledge 持纯检索/编译算法，learning 持学习状态和评分，assistant 持图和模型适配，core 持中立政策/注册基础，desktop 持 Tauri 端口适配与组合根。

不要把所有新服务搬入 core。Project/Artifact 等有业务语义的服务可先在 desktop application/services 下提取端口与实现，稳定后再决定包边界；数据库层按领域 repository 拆分而非按任意行数切文件。

## 11. 验收

进程/页面中断、旧 generation 迟到响应、双 claim、租约过期、依赖升级、部分激活失败、UI 与隐藏 frame 同时调用、迁移中断、schema 降级不兼容、消息订阅泄漏都需故障注入。先验证能确定恢复与写入状态，再追求无感热替换。
