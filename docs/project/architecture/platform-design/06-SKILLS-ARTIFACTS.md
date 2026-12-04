# 06 学习方法、学习证据与知识产物

状态：设计草案 v0.1，2026-11-17。关联 R06、R09；依赖 [03](03-RETRIEVAL-EVIDENCE.md)、[04](04-EXECUTION-GOVERNANCE.md)、[05](05-RUNTIME-LIFECYCLE.md)。

## 1. 产品闭环

学习效率的提升不能只用“生成了多少内容”衡量。目标闭环是：获取资料 → 建立解释 → 主动回忆/应用 → 获得反馈 → 修正理解 → 保存可复用材料 → 按需复习。

架构需要区分三类对象：

- Skill/Workflow：采用什么学习方法。
- LearningEvidence：学习者实际完成了什么、结果怎样。
- Artifact：保存下来的知识或学习材料。

AI 自动生成一份总结，只产生 Artifact，不自动证明学习者掌握该主题。

## 2. Skill 与 Workflow

```ts
interface SkillDefinition {
  id: string
  version: string
  contract: number
  title: string
  whenToUse: string[]
  scopeKinds: string[]
  tools: Array<{ actionId: string; contract: number }>
  bodyRef: string
  limits: { maxToolCalls: number; maxModelCalls: number }
  completionSchemaRef: string
  outputKinds: string[]
}
```

现有 `BuiltinSkill` 是内建技能的最小描述，映射到 `SkillDefinition` 时按下表补齐，不另立第三套技能结构：

| BuiltinSkill 字段 | SkillDefinition 字段 | 映射规则 |
|---|---|---|
| `id` | `id` | 保持不变，内建技能使用 `builtin.` 前缀 |
| `version: number` | `version: string` | 转成十进制字符串；`contract` 首次迁移时取当前助手契约号 |
| `title` | `title` | 原样 |
| `trigger` | `whenToUse` | 包成单元素数组 |
| `whenNotToUse` | `whenToUse` 的否定条目，或正文说明 | 首批保留为正文段落，不新增字段 |
| `tools` | `tools` | 名称映射到 `actionId`，契约号取宿主登记版本 |
| `maxToolCalls` | `limits.maxToolCalls` | 原样；`maxModelCalls` 取默认预算 |
| `body` | `bodyRef` | 内建正文转成包内只读资源引用 |
| — | `scopeKinds`、`completionSchemaRef`、`outputKinds` | 按技能声明补齐，缺失即不满足契约 |

`Skill` 是可加载说明和运行约束，步骤由助手遵循；不承诺每一步确定执行。Workflow 是需要确定性步骤与恢复的宿主受限图，节点只能调用登记 action、等待用户输入、条件分支和检查结果，不开放任意 JS/eval。

先支持 Skill。已有 deterministic 费曼/苏格拉底状态机继续复用 learning 纯内核，助手和工作台是两种交互投影，不新建竞争状态机。

### 加载与执行

1. 能力发现按当前范围、授权、平台、工具版本过滤可用技能。
2. `skill_load` 加载版本化正文与依赖，经宿主校验后激活白名单和预算。
3. 第三方正文以扩展内容/工具结果传入，不能获得系统授权效力。
4. 每次工具调用仍由 04 治理，技能不能批准自身写入。
5. 返回结构化 completion result：完成/部分完成/需用户输入、已使用证据、产物引用和未满足条件。

“学习方法切换”是显式运行状态变更，保留旧方法的产物和学习证据。依赖工具不可用时解释原因，不让模型猜测缺失工具。

## 3. 学习证据与掌握度

```ts
interface LearningEvidenceProposal {
  learnerRef: string
  projectId?: string
  conceptRefs: string[]
  taskDefinition: { id: string; version: string }
  responseRef: string
  evaluation: {
    kind: 'objective' | 'rubric' | 'self-report'
    rubricVersion?: string
    score?: number
    confidence?: number
    evaluatorRef: string
  }
  evidenceRefs: string[]
}
```

宿主对提案校验来源、用户真实响应、rubric、题目有效性、重复提交和评估类别，再产生正式 learning evidence。插件不能直接设置 mastery=mastered，也不能用自报 confidence 绕过宿主可信度政策。

客观题规则评分、模型 rubric 评分和用户自评分别记录。自评可用于校准，不与客观正确率等同。低质量题、答案泄漏、未完成响应不进入正式掌握度更新；纯阅读和生成内容不计为测验完成。

掌握度聚合继续由 learning 内核拥有，复习调度由 review.scheduler 提供，输入必须是规范学习证据。学习项目只聚合其资料/概念范围，不能把“项目目标不同”错误地转成两套独立用户能力事实；项目特有技能则显式建独立 concept/task 身份。

跨书同名概念不按名称直接等同。复用已有实体/领域映射并保留来源语境；未完成归并的概念显示相关关系，不自动共享掌握度。

首个插件切片仅生成自测问题与产物，不开放第三方直接更新学习证据；证据提案服务在独立验收后开放。

## 4. 产物身份与内容

```ts
type OwnerRef =
  | ResourceRef
  | { kind: 'tombstone'; original: ResourceRef; since: number }

interface ArtifactEnvelope {
  id: string
  kind: string
  owner: OwnerRef
  revision: string
  contentSchema: { id: string; version: number }
  contentRef: string
  fallback: { mediaType: 'text/markdown' | 'text/plain'; contentRef: string }
  provenance: {
    pluginId: string
    pluginVersion: string
    skillRef?: string
    runId: string
    evidenceRefs: string[]
  }
  publication: 'draft' | 'published' | 'archived'
  freshness: 'current' | 'stale' | 'unknown'
  createdAt: number
  updatedAt: number
}
```

状态分成发布状态与新鲜度两个轴，已发布材料可以过期而仍可阅读。来源核验状态由证据提供，不重复塞进一个“可信/不可信”总开关。

kind 首批包含对照表、学习提纲、自测题集和通用 Markdown。自定义 kind 使用命名空间，宿主至少支持标题、摘要、来源和 fallback 展示；复杂交互依赖插件时也能导出通用内容。

现有 wiki、ChapterRecord、notes 和 reports 不马上复制到新表。通过 artifact index/adapter 指向现有对象和版本；新插件材料使用新 envelope。一个对象只能有一个内容事实源，索引不是第二份可编辑正文。

## 5. 草稿、确认、发布和用户编辑

```text
proposed → draft → previewed → commit_requested → published
              └→ discarded               └→ conflict / rejected
published → new draft revision → published（新版本）
published/current → published/stale（来源变化）
```

`artifacts.propose` 在宿主草稿区保存有配额的临时内容，验证 schema、来源、owner 和 fallback；不自动进入正式知识检索。模型生成草稿属于用户已授权学习任务内可执行的准备动作。

保存由宿主展示标题、归属、内容和来源摘要，并使用绑定 inputHash/expectedRevision 的确认；用户主动点击保存可直接构成确认。

重新生成始终创建新草稿。若用户已编辑原版本，显示差异并要求选择合并/新版本/另存，不能静默覆盖。人工编辑形成新 revision，保留生成者与编辑者链。

发布文件采用 staging → hash 核验 → 发布日志 → 内容寻址文件就位 → 单事务切换活动 revision 与审计。崩溃恢复扫描日志：孤立 staging 可回收，已就位未引用内容可延后 GC，数据库不能指向尚不存在的文件。

当前实装（2026-11-18）：`artifacts.propose/submit` 与宿主设置页「插件产物」确认入口已接入，草稿入库带 20 条/插件配额与内容哈希，确认后同事务写 envelope；已发布物为宿主资产，插件卸载或清数据后 fallback 仍可读，并可在设置页导出为 md/txt，文件头保留类型、插件、版本、归属与过期状态，不经过插件代码。`stale` 传播已落地：章节替换按书级标记；切分重建按发布时写入 `provenance.evidenceSnapshot` 的块正文哈希逐条比对，只标引用块已变/缺失的产物，无快照的旧产物保守标记，首次建索引不触发；同内容重报不误判、不跨归属。设置页显示过期提示。审计日志已落地：发布、丢弃与过期标记各追加一条 `artifact_events`（与对应写入同一事务），记录产物/草稿 id、事件、原因（章节替换/切分重建/来源替换）与时间，设置页产物卡片可展开「变更记录」；重复提交与重复丢弃不重复记账。人工编辑已落地：设置页可改已发布产物的 fallback 文本，宿主按 expectedRevision 生成新 revision 并把旧行归档（列表、导出与助手发现只看新版本），内容 schema、来源快照与新鲜度沿用，来源已变时编辑不会把 stale 洗回 current，并记 `revised` 日志（原因 `user_edit`，provenance 带 `editedBy/editedFrom/editedAt`）。尚未覆盖内容寻址文件、staging 崩溃恢复、插件新草稿与人工编辑之间的差异合并选择。助手发现：`search_artifacts` 工具按关键词（无关键词时按最近保存）列出当前书与全库的已发布产物，返回标题、类型、版本、新鲜度与摘录，结果标记 `untrusted` 且不生成原文引用种子；宿主只扫最近 200 条，尚无独立产物索引与产物引用解析。

外部文件写入/导出是单独 action。发布到宿主资产库不自动授权写任意磁盘目录。

## 6. 来源依赖和失效传播

产物记录直接 EvidenceRef，依赖图引用 source revision。某来源更新时，根据实际依赖标 stale；内容没有重新核验前不直接修改旧 evidence 指向。

派生材料再引用派生材料时保留链路并限制深度，拒绝环。回答优先追到原始证据；仅能追到模型总结时明确 derived，不伪装成作者原话。

阅读政策检查整个依赖集合。对无法确认依赖的旧材料 freshness=unknown，防剧透模式默认不召回；用户主动打开仍遵守产品警示和范围选择。

过期不等于必须删除。用户可继续阅读旧版本、重新生成新草稿或锁定历史版本；锁定不改变其过期事实。

## 7. 数据集与私有存储

| 数据 | 存放与访问 | 生命周期 |
|---|---|---|
| 缓存、临时 UI 状态 | plugin KV/SQLite | 可随插件清理，不进入公共知识检索 |
| 插件业务记录 | namespace dataset | schema 版本化，支持 owner、导出和迁移 |
| 用户学习产物 | Artifact envelope + 内容 | 默认保留、可通用展示与导出 |
| 正式学习证据 | 宿主 learning 域 | append/补偿语义，不被插件任意覆写 |

dataset 新增 project owner，owner 由宿主校验并使用 ResourceRef，避免一个 free-form ownerId 同时代表书和项目。payload 在声明 schema/version 下校验，不能只有 schemaVersion 整数而无结构或迁移语义。

私有 SQLite 继续隔离并限制 SQL。跨插件数据访问通过公共产物或授权服务，不给插件彼此数据库路径。导出包包含 schema、通用摘要、来源 manifest 和内容；默认不打包未经授权的整本原文。

## 8. 卸载、删除和保留

卸载禁用执行代码、订阅和主动任务；保留资产、迁移元数据与通用 reader。私有缓存可按用户选择删除。删除用户资产必须列出影响，不把“清理插件缓存”扩展为删除正式产物和学习证据。

项目删除后材料可保留 `OwnerRef` 的 tombstone 形态（`{ kind: 'tombstone', original, since }`）并迁移归属；用户显式清除时处理反向引用，留下最小缺失标识，不让仍存在的回答链接指向另一对象。保留期限和自动清理政策是待定产品项，不在本草案拍定天数。

## 9. 样板插件协议路径

`example.compare-study` 按 context 获取资料列表；调用 retrieval.search(intent=compare)；按 evidence 生成固定 schema 的表格和问题；校验每行来源；propose 草稿；用户保存后获得 ArtifactRef；后续助手搜索产物但将原文引用绑定原始 EvidenceRef。

失败降级：某书无证据则该列标不足；模型无结构化输出则有界修复一次或返回草稿失败；用户取消不自动保存；发布冲突保留草稿供选择；插件卸载后 fallback 仍可阅读。

## 10. 验收与效果衡量

协议验收：技能依赖缺失、工具越权、预算超限、重复学习证据、篡改 rubric、产物引用环、source 过期、人工修改后重生成、发布中断、卸载后阅读/导出。

内容验收：跨书观点归属正确、证据足够、问题可回答、无答案泄漏、反馈能指出错因。学习效果单独以真实回忆/迁移任务和延迟复测评估，不用生成字数、点击次数或 AI 自评分代替理解提升。具体实验样本、时长和阈值在基线建立后登记。
