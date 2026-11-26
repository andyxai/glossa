# 04 工具执行、授权与写入一致性

状态：设计草案 v0.1，2026-11-17。关联 R05、R08；共享执行语义的定义文档。

## 1. 一个声明，多种投影

持久能力 ID、模型函数名、协议方法名分离。持久 ID 不随模型命名限制变化；模型看到的 name 由宿主生成映射，不用于审计或幂等身份。

```ts
interface ActionDescriptor {
  id: string
  contract: number
  inputSchema: JsonSchema
  outputSchema: JsonSchema
  scopeKinds: string[]
  requiredPermissions: string[]
  effect: 'read' | 'draft' | 'write' | 'external'
  approvalPolicy: 'gesture-or-confirm' | 'confirm' | 'none'
  timeoutPolicyRef: string
  idempotency: 'required' | 'optional' | 'not-applicable'
  usagePolicyRef?: string
  whenToUse: string[]
  whenNotToUse: string[]
}
```

descriptor 是治理声明，不含执行函数；执行器按 action ID 注册。core ToolDefinition、助手 ToolExecutor 和插件 ManifestTool 逐步转成它的适配/投影，不维护三份同义字段。

插件声明不能降低宿主服务本身的副作用等级。例如插件工具自称 read，实际调用 records.upsert 时，宿主仍按 write 治理。一个用户已明确触发并审阅的保存手势可以构成该操作授权，不强制重复弹窗。

## 2. 身份与授权

调用主体包含用户/插件 ID、插件版本、instance generation、触发方式（用户手势/助手/任务恢复）。这些由宿主绑定，不从请求参数中采信。

授权依次校验：实例启用 → manifest/user grant → 平台能力 → context scope → action policy → 当前撤权状态。验证目标对象属于上下文，不能仅检查权限字符串存在。

手势授权是宿主签发的短期 intentRef，绑定 action、输入摘要、目标对象和版本。插件不能把一次保存确认用于另一个对象、不同正文或后续批量动作。

## 3. 调用状态机

```text
received → validating → awaiting_approval → executing
              │                │               ├→ succeeded（读/草稿）
              │                │               └→ prepared → committing → committed
              └→ rejected      └→ rejected/cancelled

任一尚未提交阶段 → failed / cancelled / timed_out
提交结果暂时无法确认 → reconciliation_required → committed / failed
```

`committing` 之后不直接按客户端断开标为 cancelled。读调用的 succeeded 与业务写入的 committed 不混为一个状态。终态一旦持久化，不允许迟到响应覆写。

调用 API 返回 callId 和当前结果。客户端等待超时可以收到 `TIMEOUT`，但必须同时提供可查询 callId 和已知 commitState：`not-started/none/committed/unknown`。恢复查询经过同一身份和范围授权。

## 4. 执行顺序

1. 生成 callId，持久调用身份与最小元数据；坏协议可在进入执行前直接拒绝。
2. 校验启用、权限、上下文、输入 schema 和大小。
3. 规范化输入并解析目标 revision，检查幂等记录。
4. 需要时生成变更预览，进入宿主审批；拒绝记录终态。
5. 根据模型/网络服务进行预算预留，不在审批等待期间长时间占用昂贵执行资源。
6. 创建子 signal 与 deadline，调执行器。
7. 校验输出，准备变更；写入前再次校验权限、取消与预期版本。
8. 在事务内提交业务变更、幂等回执和关键审计/事件记录。
9. 完成使用账本，返回结果；发布实时通知。

普通 read 不经过 prepared/commit；draft 可以写宿主草稿区但不发布正式资产，按宿主预授权草稿政策治理。

## 5. 审批与 LangGraph

审批由 LangGraph interrupt/恢复承载已有交互，执行服务提供可持久 approval request。不得另写第二套等待循环。

审批记录绑定 actor、action version、inputHash、scopeSnapshot、targetRevision、createdAt 和决策。恢复时若任何目标发生变化，原批准不可直接重用，应重新生成预览。

决策为闭合枚举 `allowed-once/rejected/cancelled/unavailable`，未知值拒绝。一次批量保存可作为一次结构化批准，但必须列出影响范围；不能用“允许本插件”替代所有后续业务确认。

插件自身 UI 不提供系统审批真相。插件只能发起请求；最终批准来自宿主可信 UI 或已绑定的真实用户手势。

## 6. 超时与取消

为每次调用创建独立 AbortController，联动父运行取消和 deadline。用外层竞速保证有界等待，并处理内部 promise 的迟到 resolve/reject，避免未处理异常。外层 settle 后清理 timer/listener，不再把结果发给已关闭请求。

signal 只表达协作取消。沙箱调用不响应时可终止实例；模型远端无法确认停止则记录停止等待与费用未知，不能把账单改成 0。

写提交采用短事务，事务开始前检查授权与取消；事务边界内确认预期版本并发布。取消与提交竞争通过宿主原子状态/数据库条件更新确定胜者，不能依靠两个先后不受控的 JS if。

若取消先完成，提交 CAS 失败；若提交已进入不可撤销事务并成功，取消返回已提交及回执。外部副作用无可靠回执时进入 reconciliation_required，不自动重放。

## 7. 幂等与并发

写调用的 key 由上游用户意图/任务步骤稳定派生，重试和 checkpoint 恢复复用；用户主动再次创建则使用新 key。

幂等记录的逻辑唯一键为 `(principalNamespace, actionId, idempotencyKey)`，保存 contract/inputHash/scope digest、状态和回执。相同 key 不同输入/范围返回 `IDEMPOTENCY_CONFLICT`。插件升级不得靠不同 instance 自动绕过原命名空间。

并发相同 key 通过唯一约束或事务 claim，只允许一个执行者；其余获得原 callId 与状态。记录保留时间必须覆盖任务恢复和用户可重试窗口；被清理的键不能再承诺历史 exactly-once。

目标对象使用 expectedRevision 乐观锁。允许重放原回执不代表继续拥有数据读取权：撤权后可返回最小提交状态，不能重放敏感正文。

对于同一数据库事务内的业务写入，可以保证一次发布；对外部模型调用或远端动作不承诺端到端 exactly-once。能使用远端幂等支持则传递相应 key，否则按重试政策处理不确定状态。

## 8. 提交、撤销与事件

同库提交包含业务更新、invocation 终态、幂等回执、审计和待投递领域事件。事件表可采用最小 outbox；实时总线只是通知，不承担状态真相。消费者按 eventId 去重，允许至少一次投递。

撤销是新的受治理写操作，引用原回执并检查当前版本；不是删除审计记录。已被用户继续编辑的产物不能无条件回滚，需冲突提示或生成补偿版本。

文件发布使用 staging、内容 hash 和活动版本切换，详见 06。跨文件/SQLite 不存在单个天然事务，需要可恢复发布记录，不伪称 rename 与 DB 更新永远同步。

## 9. 预算与使用记录

预算按共享账本原子预留，不在每个 run 中复制 requestsToday 后独立累加。预留关联 callId、模型/任务、估算限额和到期时间；审批后执行前申请。

成功按实际 usage 结算，失败仍记录已知消耗。服务未返回 usage 时采用明确估算/unknown 标记，不能免费释放已可能产生的费用；重放回执不再次计费，真实重发远端请求须记录新 attempt。

本地模型可以没有货币额度，但仍受并发、资源、最大输出和 deadline 控制。插件多实例共享同一预算归属，不按 frame 重置。

当前实装（2026-11-17 工作树，未提交，迁移 98）：

- `ai_budget_reservations` 按 `callId` 落预留，关联 owner/task/provider/model、估算次数与到期时间；owner 缺省为 `app`，插件多实例共享。
- `ai_budget_reserve` 在单事务内清理过期预留、统计当日占用（已结算账本条数 + 在途/过期预留）再写预留；同 id 重试不重复占用，超限返回 `BUDGET_EXCEEDED`。
- `ai_budget_settle` 结算时在同一事务写账本并标记 settled，重复结算只记一次；`ai_budget_release` 只释放尚未执行的预留，已结算/过期不回滚。
- 网关在真正发请求前申请预留：成功按实际 usage 结算；取消且没有任何输出才释放；服务未返回 usage 时写 `usage_known=0` 的一次请求，不虚构 token 与金额。
- 账本汇总把在途与过期预留计入请求数；金额只按已知 cost 累计。
- 插件 `ai.generate` 复用同一预留链路：宿主按插件预算归属申请预留，取消/卸载时通过帧请求的取消源中止子执行，未产生输出的调用才会释放预留；trace 与账本按插件 id 归属。
- 尚未实现：真实 attempt 计数与远端不确定态对账。

## 10. 错误契约

```ts
interface PlatformError {
  code: string
  message: string
  retryable: boolean
  callId?: string
  commitState?: 'none' | 'committed' | 'unknown'
  details?: Record<string, unknown>
}
```

| 类别 | 代码 | 自动重试 |
|---|---|---|
| 输入/版本 | INVALID_INPUT、UNSUPPORTED_CONTRACT | 否 |
| 授权/范围 | PERMISSION_DENIED、SCOPE_DENIED、SCOPE_EMPTY、CONTEXT_EXPIRED | 否，需新上下文或授权 |
| 来源 | SOURCE_MISSING、SOURCE_VERSION_UNAVAILABLE、SOURCE_NOT_READY、INDEX_INCOMPATIBLE、UNVERIFIED_CANDIDATE | 按状态，不扩范围 |
| 就绪 | NOT_READY | 否，待依赖就绪后由用户重试 |
| 竞争 | REVISION_CONFLICT、SCOPE_CHANGED、IDEMPOTENCY_CONFLICT | 否，需重新规划 |
| 限额 | RATE_LIMITED、BUDGET_EXCEEDED | 有 retryAfter 时才延后 |
| 运行 | CANCELLED、TIMEOUT、INSTANCE_REPLACED | 不默认重放写入 |
| 不确定 | COMMIT_STATUS_UNKNOWN、RECONCILIATION_REQUIRED | 查询状态，禁止盲重放 |
| 内部 | INTERNAL | 仅符合幂等/无副作用政策时 |

此表为拟议错误族；具体 service 专属代码归其契约登记。message 面向用户，不包含密钥、系统路径或原始 provider 错误载荷。

## 11. 审计与观测

审计至少记录 call/run/task、插件与版本、action/contract、scope digest、inputHash、批准来源、目标 revision、结果、commit receipt、attempt 和耗时。正文不默认入审计。

框架 trace 继续复用现有 LangChain callbacks；产品执行记录通过 callId/span link 关联，不重建一套框架 span 树。故障诊断区分“等待超时”“执行器已终止”“已提交”，避免一个 error 字段混写。

## 12. 验收

用可控故障执行器覆盖：不响应信号、晚成功/失败、审批后输入变化、撤权与提交竞争、两请求同 key、重启后重放、提交成功但响应丢失、外部副作用不确定、预算并发预留、文件发布中断和撤销冲突。测试需验证持久状态及真实写入数量，不只验证 Promise 抛错。
