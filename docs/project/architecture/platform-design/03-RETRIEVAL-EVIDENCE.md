# 03 检索、证据与引用

状态：设计草案 v0.1，2026-11-17。关联 R03、R04；依赖 [01](01-DOMAIN-CONTEXT.md)，产物依赖管理见 [06](06-SKILLS-ARTIFACTS.md)。

## 1. 目标与边界

检索器负责找候选，宿主负责判断候选身份、范围与可用性，引用验证负责判断回答如何使用证据。三者独立，不能用排名高、可点击或词面相似替代“陈述得到支持”。

统一服务支持单书、项目和全库；来源包含原始资料、作者显式总结、章节结构记录、用户笔记、AI 派生材料和外部资料。检索结果必须保留类别，不能把所有内容压成无来源文本。

## 2. 契约

```ts
interface RetrievalQuery {
  contextId: string
  query: string
  intent: 'lookup' | 'explain' | 'compare' | 'synthesize'
  limit: number
  contentKinds?: ContentKind[]
  sourceSubset?: SourceRef[]
}

type CandidateRef =
  | { kind: 'local'; source: SourceRef; chunkId: string }
  | { kind: 'external'; externalRef: string; contentDigest: string }

interface RetrievalCandidate {
  ref: CandidateRef
  rank: number
  matchHints?: string[]
}

interface EvidenceRecord {
  id: string
  source: SourceRef
  locator: Locator
  text: string
  textHash: string
  contentKind: ContentKind
  origin: { providerId: string; pluginId?: string }
  verification: 'local-resolved' | 'external-captured'
  dependencyRefs: string[]
  freshness: 'current' | 'stale' | 'version-unavailable'
}
```

类型为目标示意；ContentKind 是宿主登记枚举。`verification` 描述来源核验，不代表文本断言真实。服务响应返回证据条目、EvidenceRef、降级原因与 coverage；插件不能自设 verification。

Locator 为 EPUB CFI、文本区间或 PDF 区域等区分联合。其具体语法由格式 provider 的宿主适配层解释；不继续用一个叫 cfi 的字段承载所有格式并让消费者猜含义。

## 3. 规范身份与来源核验

### 3.1 本地资料

本地候选只能引用宿主可解析的 source revision 与 chunkId。宿主核验：

1. ref 属于本次范围，资料仍获授权。
2. revision 可用、chunk 属于该 revision。
3. locator 来自该 chunk 的宿主记录，可解析或有明确失效状态。
4. 正文由宿主回读，按边界裁剪并计算 textHash。
5. canonical key 由 sourceId+revision+chunkId 决定。

插件传入的书籍名、页码、正文只能作为提示或展示建议，不作为来源事实。宿主回读失败则拒绝原文候选，不能降级成“来自本书的未核验正文”。

现有插件 v1 返回 text/cfi 的兼容策略：若可用已有 ID 回读则转规范引用；否则返回 `UNVERIFIED_CANDIDATE` 并从宿主原文证据中排除。允许调试查看原始候选，但不进入正式回答上下文。该语义收紧需版本说明与旧插件夹具，不暗中改变已发布契约。

### 3.2 外部资料

外部连接器先通过宿主登记 capture：canonical URL/连接器对象 ID、获取时间、内容 hash、可读快照位置、发布者声明和访问凭据来源。候选引用 capture ID。

“已捕获”只表示内容与某次获取对应，不证明作者身份或事实准确。来源 URL 的网络获取遵守 02 的受控网络政策；插件上传的离线文本标为 plugin-supplied，不能伪装成宿主已联网核验。

外部接入不属于首个插件切片；提前定义身份边界，避免未来把 URL 填进本地 bookId 字段。

## 4. 检索流水线

```text
解析上下文和意图
→ 选择已授权 retriever
→ 并发获取候选（每来源截止时间）
→ 校验来源引用、scope 和 revision
→ 阅读边界过滤 / 必要时裁剪
→ 每来源去重与规范身份合并
→ 加权 RRF
→ 可选重排
→ 项目/书籍覆盖约束
→ 最终截断与证据回读
→ 返回 evidence、coverage、degradation
```

候选可先取轻量宿主元数据完成范围过滤，最终入选后回读正文；不能为了性能推迟身份/范围过滤到最终截断之后。重排需要正文时只回读其有界候选池。

RRF 使用宿主根据返回顺序重新计算 rank；重复 candidate 在同一 provider 内仅保留最前一条，位置压缩后再计分。不同 provider 的得分可累加，但同插件的同质 provider 归入宿主登记的 voting group，组总权重封顶，避免多声明即多投票。

首批使用等权来源和单 provider 去重；voting group 的具体配置在真实多插件评测后启用。不得把未验证的复杂权重设为首批硬依赖。

## 5. 阅读边界与项目覆盖

每书独立校验章节序与章内区间。跨边界 chunk 需要裁剪到可见正文并重新计算摘录 hash；无法安全裁剪则排除。只有 charStart 不足以证明整个片段可见，需有结束位置或可裁剪映射。

派生知识材料使用证据依赖闭包校验。整书总结缺依赖详情时，在防剧透模式排除，而不是仅因页面属于当前书就返回。

比较意图默认采用两段式召回：按选定书籍生成有限候选池，再全局重排和合成。每本被要求比较的书至少尝试召回；找不到依据时 coverage 标为无结果/未就绪/失败，回答明确该书证据缺失，不补造观点。

落地状态（2026-11-17，工作树未提交）：宿主 `project_scope_create/get/assert_current` 把项目书单固化为 `project_scope_snapshots/members`，记录 `source_revision=file_hash`；请求书越界整次拒绝，检索内核按 `scopeBookIds` 丢弃越界候选并计数；项目 revision 变化后读取可用、发布返回 `SCOPE_CHANGED`。项目级会话入口与跨书 coverage 汇总仍未实现。

来源数量大时分批检索，不能让 limit 决定“只有第一本书被搜索”。项目覆盖是输出质量约束，不等于为凑齐书数保留无关候选。

## 6. 超时、降级与取消

- 总 deadline 由调用治理给出，每来源截止时间不超过剩余总时间。
- 用可结束等待的包装管理来源，signal 传递到 provider；对不响应取消的插件实例按 05 处理。
- 单来源失败记录结构化原因；达到总 deadline 返回已有结果，标记 `partial`。
- 无命中 `empty` 与不可检索 `unavailable` 分开；取消不伪装成 empty。
- 重排失败保留融合顺序，核验失败的候选不能通过降级重新放行。
- scope 或权限失效是整次拒绝，不能作为普通来源失败后继续输出受限内容。

`RetrievalResult` 至少含 `status: complete|partial|empty|unavailable`、evidence、coverage、sourceErrors。已完成调用取消后不抹去计费和诊断信息。

落地状态（2026-11-17，工作树未提交）：`packages/knowledge/src/retrieval-service.ts` 已实现每来源/总 deadline、取消传播与四态 `status`，未受信来源经 `KnowledgeSourceVerifier` 回读，回读缺失计入 `dropped.unverified`；桌面侧核验器接 Rust `chunks_by_ids`。项目/全库 scope 与 voting group 仍未实现，内置来源暂按 `trustedSources: ['fts','vector']` 放行。

## 7. 向量空间与索引版本

可替换 embedder 必须显式标识 vector space：模型身份、模型版本、维度、归一化策略、文本切分/前处理版本。维度相同也不代表可混用。

索引 manifest 引用 source revision 和 vectorSpaceId。查询向量与索引不兼容时返回 `INDEX_INCOMPATIBLE` 并降级关键词检索，不把旧向量直接交给新模型。切换 provider 后安排重建任务，旧索引可在兼容时继续读，发布新索引用活动版本切换。

输出向量验证条数、有限数值、非空、维度一致与上限；不接受空向量作为成功。插件声明 modelId 不能代替宿主记录的实际版本。

## 8. 回答引用与陈述支持

分离两类状态：

| 维度 | 状态示例 | 含义 |
|---|---|---|
| 来源可解析性 | resolved/stale/missing | 引用是否对应可访问资料和版本 |
| 陈述支持关系 | not-checked/supported/unsupported/uncertain | 某条陈述是否被所引用证据支持 |

句内 `[S1]` 仅是本轮标签，持久化时转换为 evidence ID。重开会话后不能用新一次召回的 S1 解释旧回答。

验证顺序：标签合法 → 证据存在 → 主张与引用绑定 → 词面异常筛查 → 数量/否定/条件/作者归属专项检查 → 必要的语义复核。词面通过只代表未发现词面异常，不直接产生 supported。

语义复核可能仍有误判，需记录 verifier 版本与结果原因。普通即时问答可以显示来源已关联、内容未经全面核验；高价值产物按 06 的发布政策要求关键主张有依据或标明不确定。不能用一个 verdict=ok 同时表示上述所有维度。

对照材料的每一行使用 author/source 归属，不把多书证据混成同一作者观点。AI 综合推论明确标识 synthesis，并保留其依赖证据。

## 9. 缓存、失效与隐私

缓存 key 覆盖规范 query、scope digest、reading policy、source/index revision、retriever/reranker contract 和 limit/intent。授权每次读缓存仍要复核；撤权不能靠等缓存过期。

原文、模型输出不默认写入运行 trace。记录候选数量、去重数、拒绝原因、版本、coverage 与耗时；质量评测需要原文时使用独立受控夹具与保存政策。

## 10. 验收集

必须覆盖：跨书伪造、假 locator、来源版本丢失、派生内容越界、chunk 跨边界、同来源重复、同插件多 provider、截断前过滤、慢来源、重排失败、模型向量空间切换、否定反转、数字修改、作者张冠李戴、缓存后撤权。

质量指标包括检索相关性、证据覆盖、引用可解析率、关键主张支持率、错误归属率及失败降级占比。阈值按真实基线建立，不能在尚未测量时写“达到 95%”等承诺。
