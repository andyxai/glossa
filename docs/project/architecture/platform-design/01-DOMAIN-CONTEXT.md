# 01 项目、资料与运行上下文

状态：设计草案 v0.1，2026-11-17。关联 R01、R09；上位入口：[设计总览](README.md)。

## 1. 领域边界

| 领域对象 | 语义与约束 | 现有映射 |
|---|---|---|
| Book | 一份可阅读资料；阅读进度与导入记录归属它 | `books` |
| ReadingCollection | 导入来源和目录组织；不表达学习目标 | 当前 `projects/project_nodes`，暂不改物理表名 |
| LearningProject | 用户的学习目标与选定资料；同一书可进入多个项目 | `learning_projects/learning_project_books` |
| KnowledgeDomain | 跨书知识组织与概念归并，可被多个项目引用 | `domains/domain_books` |
| SourceRevision | 一份资料在某个解析/内容版本下的身份 | 复用现有 hash/version，新增统一映射 |
| Artifact | 学习过程形成的可保存材料 | [06](06-SKILLS-ARTIFACTS.md) 定义 |

阅读目录删除不应自动删除学习项目；项目移除一本书不删除 Book；项目关联知识域不自动把该域所有书纳入运行范围。知识域可提供导航，但范围仍由用户所选项目决定。

一期仍以书为项目书单单位。单章/选段是运行内的进一步收窄，不立即引入任意资料 DAG。将来扩展网页、PDF 附件或笔记时通过 SourceRef 演进。

## 2. ID 与版本

所有持久 ID 都是宿主签发的不可解释字符串；第三方不能依赖 ID 的前缀或拼接规则。API 显式传资源类别，避免把现有两套 projectId 混为同一对象。

```ts
type ResourceRef =
  | { kind: 'book'; id: string }
  | { kind: 'learning-project'; id: string }
  | { kind: 'reading-collection'; id: string }
  | { kind: 'knowledge-domain'; id: string }

interface SourceRef {
  sourceId: string
  revision: string
}
```

项目 `revision` 在目标、书单、角色或关联领域等会影响任务语义的修改后递增。纯展示排序可单独记录版本，是否影响执行必须在字段定义中声明；首批保守地统一递增，简化冲突判断。

来源 revision 覆盖实际正文和规范化版本。重新解析导致位置映射变化，即使原始文件相同也生成新 revision。索引版本与来源版本分别记录，不能以新索引 ID 冒充新内容。

## 3. 范围解析

```ts
type ScopeRequest =
  | { kind: 'selection'; bookId: string; selectionRef: string }
  | { kind: 'chapter'; bookId: string; chapterId: string }
  | { kind: 'book'; bookId: string }
  | { kind: 'project'; projectId: string; bookIds?: string[] }
  | { kind: 'library' }

interface ResolvedScope {
  snapshotId: string
  kind: ScopeRequest['kind']
  project?: { id: string; revision: string }
  sources: ReadonlyArray<{ bookId: string; source: SourceRef }>
  readingPolicyRef: string
  digest: string
}
```

`ProjectContextService.resolve(request, actor)` 执行以下步骤：

1. 验证对象存在、未删除并可访问；归档项目可读取，写入按归档政策拒绝。
2. 项目解析出书单；请求指定 `bookIds` 时只允许取子集，包含越界 ID 整次拒绝，不静默忽略。
3. 与本次授权和平台可用服务求交集；缺权限返回错误，不假装资料不存在。
4. 解析每书来源 revision、阅读政策和局部范围。
5. 落运行快照并返回摘要；后续服务按快照查询，不信任插件再次提交的 bookIds。

空书单、缺失资料和未完成导入分别返回 `SCOPE_EMPTY`、`SOURCE_MISSING`、`SOURCE_NOT_READY`。不自动退回全库搜索。

全库范围在运行开始时取快照，运行中新导入的书不自动加入；大书库可在宿主侧分页保存成员，不把整个书单塞给插件或模型。

## 4. 私有上下文与插件视图

```ts
interface HostExecutionContext {
  contextId: string
  runId: string
  sessionId: string
  scopeSnapshotId: string
  principalRef: string
  authorizationRef: string
  budgetRef: string
  cancellationRef: string
  expiresAt: number
}

interface PluginContextView {
  contextId: string
  runId: string
  scopeKind: ScopeRequest['kind']
  project?: { id: string; title: string; revision: string }
  capabilities: string[]
  expiresAt: number
}
```

HostExecutionContext 不跨沙箱原样传输。`AbortSignal`、权限集合和预算账本是进程内对象，线协议只传引用，由宿主维护。

`contextId` 不是跨插件通用 bearer token。它绑定已握手的 plugin instance、版本、运行和会话；从其他 frame/Worker 复制过来仍无效。UI 页面切换不能修改已有运行的 scope。

权限撤销即时生效。来源或书单变化则区分读取和提交：继续读取快照仅在版本可用且授权仍有效时允许；发布到当前项目必须检查 revision，冲突返回 `SCOPE_CHANGED`，提供重规划/另存草稿选项。

## 5. 阅读政策与防剧透

每本书独立维护阅读边界，不能用 A 书的章节序号过滤 B 书。范围快照包含“是否启用阅读限制”及边界 revision。

原文片段用章节和位置核验；派生材料依据来源依赖过滤：只有其依赖证据均可见，才能作为受限模式的上下文。整书综合页没有细粒度依赖时按不可见处理，不因内容短或标签为 wiki 就放行。

用户可主动选择“允许使用整书”，形成新的政策版本；插件不能把 `bound: null` 当作关闭限制的权限。

## 6. 会话与记忆

| 数据 | Owner | 可复用范围 |
|---|---|---|
| 消息与 episode 摘要 | session | 当前会话，记录覆盖边界 |
| 项目目标、项目偏好 | learning-project | 同项目会话 |
| 用户认可的书内结论 | book + source revision/证据 | 同书，更新时核验有效性 |
| 全局学习偏好 | user/global | 用户明确认可的跨项目偏好 |
| 插件内部缓存 | plugin | 不自动进入助手记忆 |
| 助手记忆（`assistant_memories`，scope∈book\|library，book_id） | book / library | 阅读域内的记忆 owner 映射见下表 |

注入顺序为全局偏好 → 项目目标 → 当前书事实 → 会话摘要；遇到矛盾不靠后者静默覆盖事实，保留 owner 和来源。任务局部指令只影响本次运行，不自动升级为长期偏好。

新增项目 scope 时保留旧 book/library 记录，不自动将全库事实复制到项目。历史无法确定 owner 的记忆保留 legacy 标记，在全库范围内使用；用户可选择迁入项目。

项目归档停止主动任务和默认写入，但允许读取/导出。删除项目采用逻辑删除与保留期建议，具体期限见决策 O03；关联产物保留 owner tombstone 并可迁移归属，不级联清除用户资产。

## 7. 建议持久化增量

不在设计阶段抢占迁移号。实施前回查最新 SCHEMA_VERSION 并登记：

| 增量 | 最小字段 | 索引/约束 |
|---|---|---|
| 项目 revision | project_id、revision | 项目更新时原子递增 |
| scope snapshots | id、kind、project_id、project_revision、digest、created_at | 按 run 引用；终态后按保留政策清理 |
| scope members | snapshot_id、book_id、source_revision | 复合唯一，不能跨快照拼接 |
| context bindings | context_id、principal_instance、run_id、expiry、revoked_at | 实例与运行双绑定 |
| source revisions | source_id、revision、content_hash、parser_version、locator_version | 复合唯一，保留/删除状态显式 |
| memory owner | owner_kind、owner_id、source_ref | 与现有记忆逐步兼容 |

2026-11-17 工作树落地（schema 97，未提交）：`learning_projects.revision`（TEXT，更新书单或项目字段时 `+1`）；`project_scope_snapshots` 与 `project_scope_members` 已建，`source_revision` 暂用 `books.file_hash`。context binding 已有进程内注册表（绑定 frame 实例、过期与撤销，能力调用前校验）并接入 frame 握手，但没有持久化表，进程重启后旧 contextId 全部失效；独立 source revisions 表与 memory owner 列仍未建。

现有 `assistant_memories` 只有 `scope∈book|library` 和 `book_id`，没有独立 owner 表。映射到 owner 时：`scope=book` 记为 `owner_kind='book'`、`owner_id=book_id`；`scope=library` 记为 `owner_kind='library'`、`owner_id` 为空，读取时按全库范围解释。新增 project scope 后同表写入新 owner，旧行不批量改写。

只保存摘要不足以恢复运行，scope 成员和政策须有可持久引用。历史版本内容未保留时返回 `SOURCE_VERSION_UNAVAILABLE`，不偷偷替换成最新版本。

## 8. 失败与竞争

| 事件 | 读取 | 写入 |
|---|---|---|
| 运行中项目移除一本书 | 快照版本仍授权则可读，标注范围过期 | 检查 revision，拒绝发布并重规划 |
| 用户撤销插件权限 | 立即拒绝新读取，取消未完成服务 | 未提交操作拒绝，已提交提供回执 |
| 原文重新解析 | 读取旧版本或明确不可用 | 不将旧 locator 绑定新版本 |
| 项目被删除 | 保留运行诊断，停止扩展读取 | 停止向已删项目发布，草稿可另存 |
| 同书加入多个项目 | 原文可共享 | 不共享项目目标和项目产物归属 |

## 9. 验收

覆盖 INV-01/07：项目 A/B 共享一本书；越界 bookId；知识域包含项目外书籍；全库运行中新增书；资料版本丢失；用户撤权；项目删除后恢复；派生综合材料含越界来源。测试要求在宿主服务边界断言，不只断言 prompt 文本。
