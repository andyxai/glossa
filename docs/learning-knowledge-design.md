# Glossa 学习域与知识域设计

2026-11-24 · 第一棒设计 · 面向 macOS、Windows、Linux 桌面壳

## 1. 能力盘点

应用使用 Tauri v2、React 19、TypeScript、手写 CSS 和主题变量。新增界面文案用 `t()`。点击学习顶栏默认进入学习总览，进入项目后是项目工作台，从知识页按领域复习时直接打开领域范围的 `LearningView`。知识顶栏默认打开概念图。移动壳保留知识浏览、领域包导入、检索、导图等入口，学习、知识编译、概念图及领域编辑按能力收起。浏览器预览仍可显示桌面入口，执行 IPC 时遵循现有壳守卫。[package.json](../apps/desktop/package.json) · [App.tsx](../apps/desktop/src/App.tsx#L920) · [LearningHubView.tsx](../apps/desktop/src/components/learning/LearningHubView.tsx#L26) · [capabilities.ts](../apps/desktop/src/lib/capabilities.ts) · [DomainsView.tsx](../apps/desktop/src/components/domain/DomainsView.tsx#L58)

### 学习域

| 功能 | 入口与实现锚点 | 对用户的价值 | 当前不足 |
| --- | --- | --- | --- |
| 学习总览与项目 | [LearningOverview.tsx](../apps/desktop/src/components/learning/LearningOverview.tsx#L92)、[ProjectWorkspace.tsx](../apps/desktop/src/components/learning/ProjectWorkspace.tsx#L225)、[ProjectDialog.tsx](../apps/desktop/src/components/learning/ProjectDialog.tsx) | 围绕目标组织一本或多本书，查看阅读进度、待检验章节和下一步。 | 「开始今日学习」只选一个项目并打开项目概览。项目下一步优先待检验章节，待做讲述没有进入流程。 |
| 今日回顾 | [LearningView.tsx `startReview`/`rate`](../apps/desktop/src/components/learning/LearningView.tsx#L443)、[review.ts](../apps/desktop/src/services/learning/review.ts)、[queue.ts](../packages/learning/src/review/queue.ts) | 到期后先回想，再翻参考答案、预测把握度和自评，系统据此安排下次复习。 | 队列截断沿用后端顺序，没有交错呈现。参考文本来自概念卡定义和要点，缺卡只能自评。评分后重新读取队列却继续递增索引，队列缩短时有跳卡风险。 |
| 变式复测 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1010)、[learning.rs `retest_question_locked`](../apps/desktop/src-tauri/src/learning.rs#L4317) | 答错且题目关联实体时，两天后再做一次。连续答对两次结项。 | 优先取已批准的关联变式，取不到就回用批准的原题。也可能没有可用题。当前列表会标出选择题答案，然后由用户点「答对／答错」。全局每天最多两项，超过到期日七天的项排除。复测写证据，普通卡排期走独立路径。 |
| 错因 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1082)、[learning-api.ts `setAnswerAttribution`](../apps/desktop/src/lib/learning-api.ts#L699) | 给最近错题标记混淆、忘细节、审题偏差等原因，可加备注。 | 点错因即保存当时的备注。单改备注还需再提交。错因没有直接变成下一次练习的建议。 |
| 掌握度与证据 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1138)、[learning-api.ts](../apps/desktop/src/lib/learning-api.ts#L273) | 按状态浏览概念，查看分值、置信度、来源和证据，必要时注明理由手动修正。 | 薄弱概念标签只设置列表筛选，缺少直达单一概念的行动。「未检验」应继续与低分区分。领域范围下现有清单并未按领域实体过滤。 |
| 学习统计与待检验章节 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1159)、[Reader.tsx `reading.chapterFinished`](../apps/desktop/src/components/Reader.tsx#L691) | 看近 30 天的复习留存、变弱项、题目质量和读完待检验的章节，回书继续。 | 统计和行动分散。学习页的「去检验」通过章节定位打开阅读器，现有目标没有直接启动测验的字段。章末事件适用于 EPUB/TXT，PDF 页码不触发。 |
| 把握度校准 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1218)、[QuizPanel.tsx `submitChoice`](../apps/desktop/src/components/quiz/QuizPanel.tsx#L105)、[learning.rs `calibration_locked`](../apps/desktop/src-tauri/src/learning.rs#L4762) | 对照答前预估和实际表现，发现哪些判断偏高或偏低。 | 当前预测入口在选择题与翻答案前的回顾。简答和章末总结是自评。校准页显示汇总、每档满五条才展示正确率，复习的「有点模糊」不进现有聚合。单题后缺少「这次判断如何调整」的反馈。 |
| 测验与章末检验 | [Reader.tsx](../apps/desktop/src/components/Reader.tsx#L2745)、[ChapterCheckCard.tsx](../apps/desktop/src/components/quiz/ChapterCheckCard.tsx)、[QuizPanel.tsx](../apps/desktop/src/components/quiz/QuizPanel.tsx#L58)、[quiz/session.ts](../packages/learning/src/quiz/session.ts#L190) | 用四选一、简答或章末检验验证理解，查看解析和原文。简答给命中、遗漏、多余三栏。 | 章末关卡目标为一句话总结和两道选择题。总结在前，提交或跳过后才放行选择题，缺总结题会提示。找不到有锚点的材料时生成失败。简答 AI 评分依赖联网，低置信评分只留记录。 |
| 费曼讲述 | [LearningWorkbench.tsx `FeynmanWorkbench`](../apps/desktop/src/components/feynman/LearningWorkbench.tsx#L107)、[learning-modules.tsx](../apps/desktop/src/composition/learning-modules.tsx)、[assessment.ts](../apps/desktop/src/services/learning/assessment.ts#L84) | 用自己的话讲一个概念，检查定义、机制、边界、反例、关联，可追问、保存草稿、对照上次报告。 | 阅读划词或助手练习入口需要匹配概念。没有全库未完成会话列表。`learning.workbench` 既可挂内置宿主模块，也可挂第三方 iframe。 |
| 苏格拉底引导 | [LearningWorkbench.tsx `socraticAsk`](../apps/desktop/src/components/feynman/LearningWorkbench.tsx#L383)、[machine.ts](../packages/learning/src/socratic/machine.ts) | 用短轮次推理弄清一个问题，卡住可求提示，也可直接看答案并决定是否记录推理。 | 内置默认最多三轮，读取和恢复依赖工作台上下文。掌握度只在确认且有合格推理时写入。 |
| 学习产出与理解地图 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L674)、[artifacts.ts](../apps/desktop/src/services/learning/artifacts.ts#L47)、[graph.ts](../apps/desktop/src/services/learning/graph.ts) | 生成讲稿、文章大纲、观点对照表、读书会提纲，或导出理解地图留作复盘。 | 四种 AI 产出写 Markdown 报告并登记。默认书在现有代码里取 `books[0]`，卡片缓存主要由复习队列预载，材料显示与当前项目书不总是一致。生成后没有显式回填知识页的入口。 |
| 学习概念图 | [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1563)、[ConceptGraph.tsx](../apps/desktop/src/components/learning/ConceptGraph.tsx#L328) | 把概念关系、掌握度和出处放在一起，点节点回原文或概念知识页。 | 与知识顶栏共用概念图。颜色已表示掌握度，筛选目前主要看书、视图范围和邻域，缺少按掌握状态筛选。 |

### 知识域

| 功能 | 入口与实现锚点 | 对用户的价值 | 当前不足 |
| --- | --- | --- | --- |
| 全库／领域概念图 | [DomainsView.tsx](../apps/desktop/src/components/domain/DomainsView.tsx#L235)、[ConceptGraph.tsx](../apps/desktop/src/components/learning/ConceptGraph.tsx#L648)、[services/learning/graph.ts](../apps/desktop/src/services/learning/graph.ts#L74) | 看跨书概念、关系和掌握度，支持 2D 结构、2D 力导向、3D、节点详情与出处。 | 领域图按成员书过滤，领域复习按未排除的实体 ID 过滤，两者范围可不同。图谱只在加载范围变化时取数，当前组件没有订阅 `mastery.changed`。3D 的键盘入口提示用户切回 2D。 |
| 阅读侧书籍结构图 | [KnowledgePanel.tsx `renderGraph`](../apps/desktop/src/components/KnowledgePanel.tsx#L1590)、[GraphView.tsx](../apps/desktop/src/components/knowledge/GraphView.tsx#L36) | 不依赖编译即可按书、章节、标注、笔记等类型和邻接距离看阅读结构，跳回出处。 | 这是阅读侧的结构图。颜色、形状、类型筛选描述结构。掌握度由同一面板中的另一视图 `ConceptGraph` 展示。 |
| 领域管理与编译 | [DomainsPanel.tsx `DomainDetail`](../apps/desktop/src/components/domain/DomainsPanel.tsx#L608)、[DomainTabs.tsx](../apps/desktop/src/components/domain/DomainTabs.tsx)、[services/knowledge/domain.ts](../apps/desktop/src/services/knowledge/domain.ts#L75) | 按领域组织成员书、取舍概念、编译概览和主题页，也可导出或导入领域包。 | 详情有概览、书单、概念、页面、掌握度，取舍表单要求手填实体 ID。空书单处有加入两本书的引导，实际编译按钮在有一本成员书时即可放行。 |
| 领域掌握度与复习 | [DomainTabs.tsx `DomainMasteryTab`](../apps/desktop/src/components/domain/DomainTabs.tsx#L642)、[DomainsPanel.tsx](../apps/desktop/src/components/domain/DomainsPanel.tsx#L689)、[App.tsx](../apps/desktop/src/App.tsx#L1029) | 看领域内证据与到期项，可从概念图底部或详情掌握度转入学习页。 | `learningScope.entityIds` 在 `LearningView` 只过滤普通复习队列。错因、复测、校准和掌握度列表没有同等实体过滤。排期未按领域复制。 |
| 知识检索 | [KnowledgeSearchPanel.tsx](../apps/desktop/src/components/knowledge/KnowledgeSearchPanel.tsx#L60)、[DomainsView.tsx](../apps/desktop/src/components/domain/DomainsView.tsx#L372) | 从书、领域或全库知识页找关键词，识别待更新或索引未就绪的结果。 | 知识顶栏注入首个活跃领域 ID，未注入当前书 ID。点击结果的宿主回调只处理有 owner 的书级结果，领域结果在这里没有跳转落点。 |
| 知识冲突 | [ConflictsPanel.tsx](../apps/desktop/src/components/knowledge/ConflictsPanel.tsx#L88)、[KnowledgePanel.tsx](../apps/desktop/src/components/KnowledgePanel.tsx#L551) | 对照两侧说法并记录处理方式。阅读侧还可处理手改知识页和重编版本的冲突。 | 知识顶栏处理库级冲突。书级手改冲突在阅读侧的编译区域。两种处理入口的范围需靠说明辨认。 |
| 领域导图 | [DomainsView.tsx](../apps/desktop/src/components/domain/DomainsView.tsx#L152)、[DomainMindmapPanel.tsx](../apps/desktop/src/components/knowledge/DomainMindmapPanel.tsx#L53) | 将领域主题、实体和来源书整理为可复制、可下载的 Markdown。 | 页内是 Markdown 预览。从图谱点「看导图」只切 tab，导图初始领域仍取首个活跃领域。 |
| 书级知识库与编译 | [Reader.tsx](../apps/desktop/src/components/Reader.tsx#L1460)、[KnowledgePanel.tsx](../apps/desktop/src/components/KnowledgePanel.tsx#L658)、[compile/records.ts](../apps/desktop/src/services/compile/records.ts#L277)、[compile/publication.ts](../apps/desktop/src/services/compile/publication.ts#L47) | 在阅读侧编译整书或选定章节，得到有出处、可回看历史版本的章节页和概念页。 | 章节记录可投影出章节页，编译发布写出知识页和概念卡。阅读侧的知识页、概念卡和练习入口分处，当前知识页和概念卡没有掌握度与复习状态。 |
| 阅读划词与摘录 | [Reader.tsx](../apps/desktop/src/components/Reader.tsx#L3375)、[AnnotationToolbar.tsx](../apps/desktop/src/components/AnnotationToolbar.tsx#L269)、[ui-slots.ts](../apps/desktop/src/lib/ui-slots.ts#L67)、[quiz-material.ts](../apps/desktop/src/services/learning/quiz-material.ts#L158) | 选中文本即可考我、讲一遍或存为摘录。 | 离线时阅读器不传出题、讲述回调，动作直接消失。讲述还可能因匹配不到概念而退出。划词动作回调只检查联网，未在该处显式用 `platform.learning` 过滤。摘录与复习入队是不同动作，划词栏没有「记住」入队按钮。 |

提示现状是各处自带 `title`、`aria-label` 和局部行内说明。阅读器已有章末检验提醒，AI 首启引导可从设置再次打开。上述入口尚无共享的功能提示组件和统一开关。复测、错因、部分校准文字仍是硬编码中文，挂接时应一并使用 `t()`。[AppHeader.tsx](../apps/desktop/src/components/AppHeader.tsx) · [AiOnboarding.tsx](../apps/desktop/src/components/onboarding/AiOnboarding.tsx) · [settings/ai.tsx](../apps/desktop/src/components/settings/ai.tsx#L266) · [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L1010)

## 2. 用户旅程与断点

| 步骤 | 当前怎么走 | 断点与接续 |
| --- | --- | --- |
| 1. 导入 | `App.tsx` 从书库入口处理文件、文件夹等导入，随后可打开书或从学习总览建项目。 | 导入、新建项目、打开书是各自的入口。初学者先回到阅读，项目仍由用户按目标决定。保留空学习页的建项目入口，同时让有书无项目的人可以开始当天已有的复习。 [App.tsx](../apps/desktop/src/App.tsx#L681) · [LearningOverview.tsx](../apps/desktop/src/components/learning/LearningOverview.tsx#L187) |
| 2. 阅读 | 支持划线、批注、摘录、考我与讲述。EPUB/TXT 读完一章可接章末检验。 | 划词只在线时呈现练习，讲述匹配失败才提示先编译。在待检验列表跳回章节还要找练习入口。提示说明前置条件，后续按提案接按钮和章末入口。 [Reader.tsx](../apps/desktop/src/components/Reader.tsx#L688) · [Reader.tsx](../apps/desktop/src/components/Reader.tsx#L2745) |
| 3. 知识生成 | 打开阅读侧知识库，预览并编译，查看章节页、概念卡、概念图。跨书主题另从知识页领域编译。 | 空知识页有文字说明，缺直接接到编译、读后回忆或自测的动作。对章节总结、概念和练习之间的来源关系，界面缺少联排。领域检索命中没有打开领域页的宿主接线。 [KnowledgePanel.tsx](../apps/desktop/src/components/KnowledgePanel.tsx#L1296) · [DomainsView.tsx](../apps/desktop/src/components/domain/DomainsView.tsx#L365) |
| 4. 学习 | 默认进总览与项目，或由领域进 `LearningView`，在今日回顾、错因、变式、清单间切换。讲述恢复在工作台内。 | 打开项目后仍要找该做哪件事。薄弱清单和未完成讲述没有排进今日步骤。图谱范围与复习实体范围也容易混淆。 [LearningHubView.tsx](../apps/desktop/src/components/learning/LearningHubView.tsx#L38) · [LearningWorkbench.tsx](../apps/desktop/src/components/feynman/LearningWorkbench.tsx#L162) |
| 5. 产出 | 项目「产出」或领域工作台生成并预览报告，可生成读后理解地图。 | 待行动的薄弱概念没有预填给产出，生成前的材料书和来源需要明示，生成后缺回到同一概念的下一步。 [ProjectWorkspace.tsx](../apps/desktop/src/components/learning/ProjectWorkspace.tsx#L845) · [LearningView.tsx](../apps/desktop/src/components/learning/LearningView.tsx#L717) |
| 6. 反哺知识 | 绑定实体的作答、有效讲述与复习等产生掌握度证据。重取概念图数据后反映为颜色。 | 挂载中的图谱颜色、知识页状态没有同步接上。报告只保存文件及记录，暂未形成「核对来源 → 回知识页 → 用户确认补注」的路径。 [learning-api.ts](../apps/desktop/src/lib/learning-api.ts#L81) · [ConceptGraph.tsx](../apps/desktop/src/components/learning/ConceptGraph.tsx#L354) · [artifacts.ts](../apps/desktop/src/services/learning/artifacts.ts#L47) |

## 3. 更好的方式方法

### 3.1 学习科学与现状对照

研究说明练习设计的方向。Glossa 的具体排序、覆盖阈值和界面呈现属于由研究启发的产品假设，可用第 5 节的行为验收检验实现。

| 方法 | 已有且够用 | 已有可强化 | 缺失 |
| --- | --- | --- | --- |
| 主动回忆 | 翻答案前回想、章末先做一句话总结（01）。 | 复测先答后看、选区直达练习（05、10）。 | 读完章节知识页后直接开始回忆（06）。 [Roediger 与 Karpicke，2006](https://pubmed.ncbi.nlm.nih.gov/16507066/) |
| 间隔重复 | 到期复习、每日上限、暂停、自评排期（02）。 | 今天按顺序做，到期和薄弱项各有动作（03）。 | 知识页回显活跃卡何时可复习（07）。 [Cepeda 等，2008](https://laplab.ucsd.edu/articles/Cepeda%20et%20al%202008_psychsci.pdf) |
| 交错练习 | — | 复测已认识变式关联，缺少稳定供给（05）。 | 到期卡交替呈现、以后再扩到相近概念的对比题（04）。实验结论来自类别归纳等任务，跨书轮换只是一项可验证的初步呈现策略。 [Kornell 与 Bjork，2008](https://journals.sagepub.com/doi/10.1111/j.1467-9280.2008.02127.x) |
| 精细提问 | 工作台有五维追问与有限轮次引导。 | 用「为什么」「什么情况下例子不成立」把低分维度转成下一次讲述（12）。 | 在概念阅读时展开一句解释或类比（11）。 [Chi 等，1994](https://doi.org/10.1207/s15516709cog1803_3) |
| 双重编码 | 概念颜色配图例，详情有文字状态和来源。 | 用状态筛选、关系上下文和文字提示帮助读图（08）。 | —。图文互补的研究支持明确对应关系，图更复杂本身不能代表学得更好。 [Mayer 与 Anderson，1991](https://doi.org/10.1037/0022-0663.83.4.484) |
| 生成效应 | 用户可自己写总结、费曼讲述（01）。 | 先自己写再核对，产出带着依据回知识（06、13）。 | —。生成效应指学习者生成内容，自动写稿只适合作为核对材料。 [Slamecka 与 Graf，1978](https://doi.org/10.1037/0278-7393.4.6.592) |
| 元认知校准 | 选择题和回顾有答前预测及聚合统计。 | 逐题回显差异，给下一步，再用聚合看长期趋势（09）。 | —。 [Butler、Karpicke 与 Roediger，2008](https://pubmed.ncbi.nlm.nih.gov/18605878/) |

### 3.2 提案及依赖

工作量 S 为单一组件或纯函数级，M 为多组件、既有接口及数种状态，L 为接口契约、模型或持久化链路。P0 为当天流程的首要断点，P1 为常用路径改进，P2 为后续扩展。依赖列依次列出新表、迁移、AI 提示词、Rust。01–02 是保留项，同样纳入提案总数。

| 编号与分档 | 用户问题 | 实施落点 | 工作量／优先级 | 新表／迁移／AI 提示词／Rust |
| --- | --- | --- | --- | --- |
| 01 已有且够用 · 保留先答后看 | 看过答案会误以为自己已经会了。 | 保留 `QuizPanel` 章末总结门禁、简答三栏、只能回源的来源按钮和 `LearningView` 翻面前的回想区，沿用 `learning_quiz_answer`、`quiz_answers`。章末在总结提交或跳过前可看出处说明，但不能借进度点跳到选择题。 | S／P0 保真 | 否／否／否／否 |
| 02 已有且够用 · 保留按期复习 | 想记住的概念多，每天只想做适量。 | 保留 `loadLearningSettings` 的上限和暂停、`dailyQueue` 门槛、`applyReviewRating` 与证据事务。`review_items`、`review_logs` 和 FSRS 参数是既有状态。交错只改当次显示顺序。 | S／P0 保真 | 否／否／否／否 |
| 03 已有可强化 · 今天做什么 | 打开学习只想知道现在该点哪一个。 | 在 `LearningOverview` 复用今日条，`LearningHubView`／`ProjectWorkspace` 直接进入复习分区，`LearningView` 顶部加入 `TodayLearningPlan`。按到期复习、一个最薄弱概念、一份未完成的讲述排序，`getSession(id)` 读取本机已有指针，复用 `LearningWorkbench` 的 `initialSessionId`。详见 §5。 | M／P0，入选 | 否／否／否／否 |
| 04 缺失 · 交错队列 | 连做同一本书时，前一题会暗示后一题在问什么。 | 在 `LearningView` 的 `dailyQueue` 结果上做稳定的跨书交错，生成固定会话队列，按卡 ID 推进。保留单书原序。选入资格及上限由现有队列控制。详见 §5。 | M／P1，入选 | 否／否／否／否 |
| 05 已有可强化 · 真正覆盖变式 | 复测先看到答案，或背得出原题却认不出换一种问法。 | `LearningView` 抽 `RetestPracticeCard`，选择题选完才揭示解析。非选择题先回想、再揭示参考、自报对错。无题时给普通回顾入口。`question.id === sourceQuestionId` 标成「原题回顾」。后续在 `services/learning/quiz.ts` 接通现有 `VariantRequest`，给原题请求机制／边界／应用等未覆盖问法，并避开题干哈希。更新 `learning-api.ts` 的存取形状和 Rust `learning_quiz_save`／`save_quiz_locked` 支持 `form`、`variant_of`，这两列已存在。现有 `applyRetest({ itemId, correct })` 继续负责两天节奏，题源加载失败时不写答题结果。 [题型契约](../packages/learning/src/quiz/contracts.ts#L397) · [题目写入](../apps/desktop/src-tauri/src/learning.rs#L1428) · [既有迁移](../apps/desktop/src-tauri/src/db/schema.rs#L956) | L／P2 | 否／否／是，接已有模板／是 |
| 06 已有可强化 · 章节总结 → 概念卡 → 自测 | 看完章节知识页，不知道哪些概念值得练，也找不到直接出题的按钮。 | 现有 `compile/records.ts` 从 `chapter_records` 投影章节页，`compile/publication.ts` 写 `concept_cards` 和 wiki。`quiz-material.ts` 已将记录版本和关键点与原文、概念一起传到 `startQuizRun`，`quiz.ts` 只在来源锚点相交时接受关键点关联。后续在 `KnowledgePanel.renderWiki` 用章节页真实路径与 `listChapterRecords(bookId)` 对齐，列 `record.entities` 中有同书卡的概念，给「先用一句话回忆」「看本章概念」「自测本章」三个顺序入口。经 `Reader` 新增 `onPracticeChapter(chapterId)`，用 `listChapters` 解析 `idx` 后复用 `buildChapterQuizMaterial`、`startQuizRun` 与原章末结果收尾。无记录时仍允许以有出处的原文／标注出题，无出处则给原文或编译入口。 | M／P2 | 否／否／否／否 |
| 07 缺失 · 知识页回显状态 | 读到一个概念时想知道自己练过没有、何时再练。 | `KnowledgePanel` 以实体 ID 联查 `listMastery`、`listReviewQueue({ includeFuture: true })` 的同书数据，在概念卡及可解析的实体 wiki 上显示文字状态和到期信息。详见 §5。 | M／P1，入选 | 否／否／否／否 |
| 08 已有可强化 · 从图谱找薄弱概念 | 图再丰富也看不出今天该看哪几个点。 | 在 `ConceptGraph.tsx` 增加掌握状态筛选及来源文字，复用同一数据给结构、力导向和 3D。`mastery.changed` 触发合并刷新。`GraphView.tsx` 继续使用原结构关系。详见 §5。 | M／P1，入选 | 否／否／否／否 |
| 09 已有可强化 · 把握度反馈闭环 | 觉得自己会、结果却答错，数天后只剩一张比例表。 | `QuizPanel` 在已持久化的选择题解析旁按 `predicted` 与结果显示反馈。高估时引导看依据再说一遍，低估时引导检查自己答对的理由，其他结果简短回显。回顾在 `rate` 成功后按最终自评给同类反馈，「有点模糊」单独表述。`LearningView` 用 `getCalibration` 保留每档五条阈值，提供查看有来源的最近错题或重练入口。简答自评继续按原口径，预测不改变掌握度或排期。 | S／P1 | 否／否／否／否 |
| 10 已有可强化 · 划词练习入口 | 想练或记住这段文字，按钮有时消失，点「摘录」后也不知道会不会复习。 | `ui-slots.ts`、`AnnotationToolbar`、`Reader` 保留选区与原文锚点，桌面文本选区并排显示「考我／讲一遍／记住」。联网、模型、概念缺失原因在原位说明。「记住」只对可确认同书实体调用已有 `enqueueReview`，成功提示已纳入回顾。重排或恢复已有卡前明确告知。现有入队校验拒绝证据不足时，引导先做检验或存摘录。无实体不伪造一张卡。 | M／P2 | 否／否／否／否 |
| 11 缺失 · 轻量解释与类比 | 定义读得懂字面意思，还是想看一个更好理解的说法。 | `KnowledgePanel` 的概念详情提供「一句话解释」「看个类比」，先展示可用原定义和原文。本机无缓存且用户主动请求时，调用带 AI 门控的 `streamText` 小模板，输入只有概念定义、要点和出处，输出一句解释或一个类比加一句适用边界。结果在当前面板暂存、标注来源。失败保留原定义，无掌握度写入。 | M／P2 | 否／否／是，小模板／否 |
| 12 已有可强化 · 针对一个漏洞追问 | 看了五维分数，还是不知道该补讲哪一句。 | `LearningWorkbench` 评分结果按最低覆盖维度选一个可执行问题，以现有五维和 `coverage` 决定问「为什么成立」「什么条件下不成立」等。可用现有「把这个追问补进讲述」交互填入下一稿，复用 `updateSession`。离线可用内置模板。联网追问沿用现有请求。 | S／P2 | 否／否／否／否 |
| 13 已有可强化 · 产出回到依据 | 写完讲稿，想把遗漏或新理解留回原来的概念。 | `LearningView.generateArtifact` 明确使用已选书或项目内第一本书，从 `listConceptCards(target.id)` 和 `listAnnotations(target.id)` 独立取材。按 `entityId` 预填主题，显示来源列表。生成后提供「回概念知识页」「回原文补注」调用现有 `onOpenWiki`／`onOpenAt`。用户主动保存注释后，经现有增量编译消费。报告目录和 `saveReport` 沿用。 | M／P2 | 否／否／否／否 |

### 3.3 不建议做的事

- 把学习页面继续扩成一组互相独立的新统计卡。优先让一个主按钮接到正在做的练习，细项仍在原位置可查。
- 把到期卡、错题复测和人工练习混入同一排期写入口。它们对记忆与成绩的含义不同，合并会破坏现在的上限、暂停和排期语义。
- 阅读、悬停或打开概念卡就自动出题、自动入队。会增加请求和复习债，且用户没有主动回忆，也没有确认概念归属。
- 以图谱布局、立体特效或节点数量作为本轮成果。先保证状态、出处和下一步可在普通 2D 操作中读懂。
- 把 AI 草稿自动覆盖 wiki、把点击「已读」计为掌握、或用预测偏差即时上调分值。三种动作都有误判或污染证据的风险。
- 为今日计划新建任务表、同步待办或推送提醒。当前价值是快速开练，派生于已有记录即可，跨设备规划留到有明确需求时再设计。

## 4. 功能使用提示系统

提示系统是第二棒的独立必做项。覆盖表中的 T 表示在现有控件上挂 Tooltip，I 表示标题右边的 ⓘ 按钮挂 Tooltip，V 表示标题下首屏常驻一行。每条编号算一个覆盖点，循环列表逐实例挂同一条。斜线合列表示同功能不同状态或同一句适用的多个实例，均须挂接。标「新增」的控件随第 5 节入选项一并实现。表中其余是已有入口。

### 4.1 组件与交互

- **组件与接线。** 新建 `apps/desktop/src/components/FeatureHint.tsx`、`feature-hint.css`。`FeatureHintsProvider` 在 `main.tsx` 置于 `I18nProvider` 内、`App` 外，整个 React 树（含 Portal）共享一个开关和一个可见 Tooltip。`FeatureHint` 复用原生触发元素的 ref、事件、键盘顺序和 `aria-*`，可提供绑定属性给 SVG 或特殊控件。`FeatureHintInfo` 用现有 `InfoIcon` 和原生 `<button type="button">`，可访问名称用 `t('关于{feature}', { feature })`。`FeatureHintLine` 渲染 V 型说明。普通控件无需加外包装。禁用控件可用就地 wrapper 接收鼠标，但不额外进入 Tab 顺序。禁用原因挂原有的可见说明或错误旁，开关关闭后仍能理解原因。
- **显示。** 鼠标指针进入触发点后 500 ms 显示，同一触发点上的移动不重计时。离开后取消尚未执行的计时。键盘 Tab 或方向键将焦点移到触发点时立即显示，后到的有效触发替换旧提示。触摸和笔输入不排队、不长按、不拦按钮点击。触摸产生的焦点不触发提示。触屏设备接外部键盘时仍有键盘提示。混合输入设备以本次实际输入为准。纯触屏的 ⓘ 无操作收益时隐藏，V 型说明仍可读。
- **关闭。** 鼠标离开触发点和提示区域后关闭。两者之间给 100 ms 移动容差，指针进入提示可保持阅读，提示内无交互控件。焦点移出触发点、点击触发点、锚点卸载、窗口失焦、开关关闭时立即清除及取消计时。Esc 优先关闭当前可见提示，捕获阶段消费本次事件，保留触发点焦点。同一轮 hover/focus 被抑制，等离开再进入才能重开。第二次 Esc 交给阅读器、弹层或图谱已有逻辑。只有待显示的定时器时 Esc 取消计时并继续传播。
- **定位。** `document.body` 内单个 Portal，使用 `position: fixed` 和实际锚点／提示的 `getBoundingClientRect()`。默认上方居中，间距 8 px。上方空间不足翻到下方，两边都不足选可用空间更多的一侧并夹到视口内。左右和上下各留 8 px。最大宽 `min(280px, calc(100vw - 16px))`，支持自动换行与长词断行。监听视口变化和滚动容器的捕获阶段 scroll，合并到下一帧重定位，锚点不可见时关闭。若环境有 `visualViewport`，用其可见边界和变化事件。卸载清除监听、帧和计时。读图节点的动态名称保留在原有标签，画布只挂一个交互提示。
- **可访问性和主题。** 内容节点 `role="tooltip"`，每个触发点 ID 由 `useId()` 稳定生成。显示时在原 `aria-describedby` token 后追加自身 ID，隐藏只撤自身 token。触发点的可访问名称、角色、焦点与表单状态独立。内容无 `aria-live`，也不把 tooltip 文案复制进 `aria-label`。`FeatureHintLine` 保持普通段落。主题用 `styles.css` 现有 `--surface`、`--ink`、`--line`、阴影与圆角变量。覆盖现有面板与设置层可用 `calc(var(--z-dialog) + 1)`。取消所接控件重复的原生 `title`，保留快捷键信息的非提示呈现与其他未接控件原行为。跨 iframe 只挂宿主控件。
- **设置。** 在 `components/settings/appearance.tsx` 的「设置 → 外观」界面配色后加复选开关「显示功能提示」，说明「悬停或用键盘聚焦时，说明功能的用途。」全局键 `ui.featureHints`，布尔，默认 `true`。在 `lib/feature-hints.ts` 封装同名 `localStorage` 键，provider 懒初始化同步读取，只有 JSON `false` 表示关闭。异常或旧数据缺键默认开。设置页直接读写 provider，保存成功后立即生效，关闭时清除当前提示、隐藏 T/I/V，并清空计时。保存失败保留先前设置并行内提示「功能提示设置未能保存」。共享同一存储的 WebView 可通过 `storage` 事件更新。该偏好是本机界面状态，现有 `saveSetting` 会经 Rust 白名单校验并拒绝新键，第二棒保留这条纯前端存储路径。关闭时保持控件名称、可访问名称、操作步骤、离线原因、空态动作和错误提示。 [main.tsx](../apps/desktop/src/main.tsx) · [AppearanceSection](../apps/desktop/src/components/settings/appearance.tsx) · [settings.ts](../apps/desktop/src/lib/settings.ts#L625) · [db/settings.rs](../apps/desktop/src-tauri/src/db/settings.rs#L551) · [styles.css](../apps/desktop/src/styles.css)
- **文案与占位。** 一句话，含标点最多 40 字，说明「这是什么＋用了会怎样」。下面的中文直接作 `t()` 源字符串，英文补进 `lib/i18n/en.ts` 的现有字典，其他语言沿用版本内的回退。动态项按现有 i18n 方式传变量。禁用原因使用现有状态文案或表中对应条件句。文案禁用 FSRS、L0、changeset、IPC 等术语。V 型说明复用面板原有说明位置，重复的功能介绍合并为一行。必要的操作说明与状态另留在原位。 [catalog.ts](../apps/desktop/src/lib/i18n/catalog.ts) · [en.ts](../apps/desktop/src/lib/i18n/en.ts)

### 4.2 面板级说明

| 编号 | 文件／挂接位置 | 方式 | 中文文案 |
| --- | --- | --- | --- |
| P01 | `LearningOverview` 今日条 | V | 从今天最值得做的一项开始。 |
| P02 | `LearningOverview` 项目区 | I | 把一个学习目标和要读的书放在一起。 |
| P03 | `LearningOverview` 最近活动 | I | 回看近期阅读、练习和项目动态。 |
| P04 | `ProjectWorkspace` 概览「下一步」 | V | 从这里继续当前项目的阅读、练习或产出。 |
| P05 | `ProjectWorkspace` 书单／章节面板 | V | 查看每本书读到哪，打开章节继续读。 |
| P06 | `TodayLearningPlan` 项目／领域／全库任务区（新增） | V | 先做已到期的回顾，再处理薄弱概念和草稿。 |
| P07 | `LearningView` 今日回顾 | V | 先回想，再核对答案并安排下次回顾。 |
| P08 | `LearningView` 变式复测 | V | 过几天再练错过的考点，看看还能不能答对。 |
| P09 | `LearningView` 错因 | V | 记下出错的原因，回看时更容易找到问题。 |
| P10 | `LearningView` 掌握度概览 | I | 按学习表现浏览概念，找到下一步要练的内容。 |
| P11 | `LearningView` 学习统计 | I | 查看近期回顾、薄弱概念和题目表现。 |
| P12 | `LearningView` 把握度校准 | V | 对照答前的把握与实际结果，看看判断有多准。 |
| P13 | `LearningView` 待检验章节 | V | 回到读完的章节，检查自己记住了什么。 |
| P14 | `LearningView` 学习产出 | V | 用概念和标注整理一份可回看的材料。 |
| P15 | `LearningView` 概念掌握度清单 | I | 按掌握状态找概念，再查看判断依据。 |
| P16 | `LearningView` 掌握度证据 | V | 查看哪些练习、讲述或人工修正影响了这个判断。 |
| P17 | 共享 `ConceptGraph` 图例旁，含学习／知识／阅读三个宿主 | I | 颜色表示掌握状态，点节点查看详情和出处。 |
| P18 | `QuizPanel` 题目区 | V | 试着自己作答，完成后再核对解析和出处。 |
| P19 | `QuizPanel` 简答三栏 | I | 这里列出说对的、漏掉的和多说的内容。 |
| P20 | `QuizPanel` 本次小结 | V | 查看答题结果，并回到错题对应的原文。 |
| P21 | `ChapterCheckCard` 章末卡 | V | 先用一句话回忆本章，再做选择题检验。 |
| P22 | `LearningWorkbench` 费曼模式首屏 | V | 用自己的话讲清这个概念，再检查讲漏了哪里。 |
| P23 | `LearningWorkbench` 苏格拉底模式首屏 | V | 先写你的想法，再用最多三轮追问梳理推理。 |
| P24 | `LearningWorkbench` 五维覆盖标题 | I | 从五个角度找出讲清的部分和下次可补的内容。 |
| P25 | `LearningWorkbench` 追问／提示侧栏 | I | 找一个问题继续想，补上讲述或推理的漏洞。 |
| P26 | `DomainsView` 图谱页首屏 | V | 从全库或一个领域查看概念、掌握状态和出处。 |
| P27 | `DomainsPanel` 领域详情 | V | 用书单和概念组织主题，再查看领域页与学习进展。 |
| P28 | `DomainTabs` 领域掌握度 | V | 查看领域概念的学习表现和已到期的回顾。 |
| P29 | `KnowledgeSearchPanel` | V | 输入关键词，在指定范围内查找已有知识页。 |
| P30 | `ConflictsPanel` | V | 对照两条说法，选好处理方式后应用。 |
| P31 | `DomainMindmapPanel` | V | 将领域的主题、概念和来源书整理成可复制的导图。 |
| P32 | `KnowledgePanel` 书级编译卡 | V | 从本书内容整理章节知识页和概念卡。 |
| P33 | `KnowledgePanel` 知识页列表或详情标题 | I | 从整理后的知识回到原文，也可以查看旧版本。 |
| P34 | `KnowledgePanel` 概念区 | V | 查看概念定义、要点和原文出处。 |
| P35 | `KnowledgePanel` 手工修改冲突区 | V | 比较你的修改与新整理的版本，再决定如何保留。 |
| P36 | `KnowledgePanel` 增量编译区 | V | 先查看哪些知识页受新标注或正文变化影响。 |
| P37 | `GraphView` 阅读侧结构图 | I | 看章节、标注和笔记如何相连，并跳回书中。 |

### 4.3 控件覆盖与文案

#### 导航、学习页和阅读划词

| 编号 | 文件／控件 | 中文文案 |
| --- | --- | --- |
| L01 | `AppHeader` 书房 | 回到书房，继续最近的阅读。 |
| L02 | `AppHeader` 书库 | 打开书库，查找、整理或导入书。 |
| L03 | `AppHeader` 学习 | 查看今日回顾和你的学习项目。 |
| L04 | `AppHeader` 知识 | 浏览概念关系、领域和已有知识页。 |
| L05 | `AppHeader` 问助手 | 就当前书库或学习内容向助手提问。 |
| L06 | 学习／知识顶栏传给 `AppHeader` 的设置按钮 | 打开设置，调整外观和使用偏好。 |
| L07 | `LearningOverview` 开始今日学习 | 打开当天的练习流程，直接看到下一步。 |
| L08 | `LearningOverview` 新建项目各入口 | 选择要读的书，写下这个项目的学习目标。 |
| L09 | `LearningOverview` 进行中／全部 | 切换查看进行中的项目或全部项目。 |
| L10 | `LearningOverview` 项目卡打开 | 查看这个项目的书单、进度和下一步。 |
| L11 | `ProjectWorkspace` 继续学习／概览下一步按钮 | 继续这个项目当前最合适的一步。 |
| L12 | `ProjectWorkspace` 概览 | 查看项目进度、薄弱情况和下一步。 |
| L13 | `ProjectWorkspace` 书单／章节 | 查看本项目的书和章节阅读进度。 |
| L14 | `ProjectWorkspace` 复习 | 做本项目书单内的回顾与检验。 |
| L15 | `ProjectWorkspace` 产出 | 用本项目的阅读材料整理一份报告。 |
| L16 | `ProjectWorkspace` 项目设置 | 修改项目的目标、书单或归档状态。 |
| L17 | `ProjectWorkspace`／全库今日流程返回学习总览 | 回到学习总览，查看其他项目或今天的安排。 |
| L18 | `LearningView` 按书下拉 | 把这里的学习内容缩小到选中的书。 |
| L19 | `LearningView` 清除领域筛选 | 退出本领域的复习范围，回到普通学习页。 |
| L20 | `TodayLearningPlan` 主按钮：开始／继续回顾（新增） | 从当前范围内已到期的概念开始回顾。 |
| L21 | `TodayLearningPlan` 主按钮：看薄弱概念（新增） | 查看一个薄弱概念的判断依据和原文。 |
| L22 | `TodayLearningPlan` 主按钮：继续讲述（新增） | 打开上次保存的讲述，从原稿继续。 |
| L23 | `TodayLearningPlan` 薄弱任务「下一步」（新增） | 看完这项后，继续今天的下一项。 |
| L24 | `LearningView` 开始回顾 | 逐张复习今天到期的概念。 |
| L25 | `LearningView` 暂停复习 | 暂停今日回顾，之后可再恢复。 |
| L26 | `LearningView` 恢复复习 | 恢复查看并练习到期的概念。 |
| L27 | `LearningView` 判定 | 将你写的回忆和概念要点对照。 |
| L28 | `LearningView` 显示答案 | 翻开概念定义和要点，核对刚才的回想。 |
| L29 | `LearningView` 暂停这个概念 | 先停掉这一个概念的后续回顾。 |
| L30 | `LearningView` 稍后再复习 | 收起当前回顾，未评分的卡可稍后再做。 |
| L31 | `LearningView` 想起来了 | 用记得很清楚的自评安排下次回顾。 |
| L32 | `LearningView` 有点模糊 | 记录还不熟，通常会更早再回顾。 |
| L33 | `LearningView` 忘了 | 记录没想起来，让这个概念更早复习。 |
| L34 | `LearningView`／`QuizPanel` 预测：有把握 | 记录你答前认为自己很可能答对。 |
| L35 | `LearningView`／`QuizPanel` 预测：一般 | 记录你答前觉得会一点，但还拿不准。 |
| L36 | `LearningView`／`QuizPanel` 预测：在猜 | 记录你答前主要靠猜，之后可对照结果。 |
| L37 | `RetestPracticeCard` 回想题自评答对 | 记一次答对，连续两次答对就结束此项。 |
| L38 | `RetestPracticeCard` 回想题自评答错 | 记录这次没答对，两天后再练这个考点。 |
| L39 | `LearningView` 错因：概念混淆 | 记下这次把两个概念弄混了。 |
| L40 | `LearningView` 错因：细节遗忘 | 记下这次知道大意，但忘了关键细节。 |
| L41 | `LearningView` 错因：审题偏差 | 记下这次误读了题目要问的内容。 |
| L42 | `LearningView` 错因：猜的 | 记下这次主要靠猜测作答。 |
| L43 | `LearningView` 错因：说不清 | 记下这次还找不到具体出错原因。 |
| L44 | `LearningView` 错因备注 | 写一句补充，下次选择错因时一并保存。 |
| L45 | `LearningView` 概览／清单的已掌握 | 在清单里找已经掌握的概念。 |
| L46 | `LearningView` 概览／清单的有漏洞、变弱标签 | 在清单里找目前有理解漏洞的概念。 |
| L47 | `LearningView` 概览／清单的未检验 | 在清单里找还缺少检验证据的概念。 |
| L48 | `LearningView` 今日待复习统计按钮／全部清单筛选 | 将掌握度清单恢复为全部概念。 |
| L49 | `LearningView` 去检验 | 回到这本书第一个待检验的章节。 |
| L50 | `LearningView` 产出主题下拉 | 选择这份材料围绕哪个概念整理。 |
| L51 | `LearningView` 讲稿 | 整理成适合用几分钟讲给别人听的稿子。 |
| L52 | `LearningView` 文章大纲 | 整理论点、结构和证据，作为写作起点。 |
| L53 | `LearningView` 观点对照表 | 把不同观点并排放，找出共识与分歧。 |
| L54 | `LearningView` 读书会提纲 | 整理读书会的主题和可讨论的问题。 |
| L55 | `LearningView` 生成并保存 | 用所选材料生成一份报告并保存。 |
| L56 | `LearningView` 查看生成内容 | 展开报告，查看刚才保存的完整内容。 |
| L57 | `LearningView` 生成读后理解地图 | 保存一份关于本书理解和回顾情况的报告。 |
| L58 | `LearningView` 证据「为什么」 | 打开这个概念的掌握度判断依据。 |
| L59 | `LearningView` 证据回原文 | 跳到这条学习证据对应的书中位置。 |
| L60 | `LearningView` 手动修正原因 | 写出判断理由，方便以后核对这次修正。 |
| L61 | `LearningView` 我认为更扎实 | 追加一条带原因的正向判断。 |
| L62 | `LearningView` 我认为有漏洞 | 追加一条带原因的薄弱判断。 |
| L63 | `LearningView` 清除手动修正 | 移除这个概念的手动修正，保留练习记录。 |
| L64 | `LearningView` 关闭证据 | 收起依据详情，返回概念清单。 |
| L65 | `AnnotationToolbar` 考我 | 用选中原文出题，检查读懂了多少。 |
| L66 | `AnnotationToolbar` 讲一遍 | 用自己的话讲选区对应的概念，找出遗漏。 |
| L67 | `AnnotationToolbar` 存为摘录 | 保存选中的文字，方便你以后回看。 |

#### 测验和工作台

| 编号 | 文件／控件 | 中文文案 |
| --- | --- | --- |
| Q01 | `ChapterCheckCard` 开始检验 | 用一句总结和两道选择题检查本章理解。 |
| Q02 | `ChapterCheckCard` 稍后 | 收起提醒，之后可以回到待检验章节。 |
| Q03 | `ChapterCheckCard` 以后不再提示 | 关闭以后弹出的章末提醒，仍可从学习页查看。 |
| Q04 | `QuizPanel` 关闭 | 收起当前检验，已提交的答案会保留。 |
| Q05 | `QuizPanel` 题目进度点 | 完成或跳过章节总结后，可用进度点切换题目。 |
| Q06 | `QuizPanel` 选择题各选项 | 先选一个答案，提交后再看对错。 |
| Q07 | `QuizPanel` 提交答案 | 记录选择并揭示答案和解析。 |
| Q08 | `QuizPanel` 简答／章末总结输入 | 用自己的话写下回想的要点。 |
| Q09 | `QuizPanel` 自评：说清了 | 记录你认为自己已讲清要点。 |
| Q10 | `QuizPanel` 自评：有点模糊 | 记录你还有些要点讲不确定。 |
| Q11 | `QuizPanel` 自评：没讲清 | 记录你暂时还没讲清这些要点。 |
| Q12 | `QuizPanel` 评分 | 将简答与参考要点对照，找出缺漏。 |
| Q13 | `QuizPanel` 我认为这条也算 | 把这条遗漏移到命中，确认提交时保存。 |
| Q14 | `QuizPanel` 重新评分 | 清除当前评分，修改后可以再评。 |
| Q15 | `QuizPanel` 确认提交 | 保存当前答案及评分结果。 |
| Q16 | `QuizPanel` 提交总结 | 保存本章总结，完成后继续做选择题。 |
| Q17 | `QuizPanel` 跳过／跳过总结 | 跳过这一题，继续后面的检验。 |
| Q18 | `QuizPanel` 下一题 | 进入后面一题，继续检验。 |
| Q19 | `QuizPanel` 完成 | 提交本次检验，查看本次小结。 |
| Q20 | `QuizPanel` 结束 | 收起小结，回到阅读。 |
| Q21 | `QuizPanel` 查看来源 | 回到出这道题所依据的原文。 |
| Q22 | `QuizPanel` 错题／小结回原文看看 | 回到错题的出处，核对自己漏看了什么。 |
| Q23 | `QuizPanel` 这题出得不对 | 停用这道题，让它以后不再被复用。 |
| W01 | `LearningWorkbench` 宿主模块切换 | 切换当前概念使用的学习工具。 |
| W02 | `LearningWorkbench` 费曼讲述 | 讲给没读过的人听，检查哪里还讲不清。 |
| W03 | `LearningWorkbench` 苏格拉底 | 跟着短轮次追问，一步步说清你的推理。 |
| W04 | `LearningWorkbench` 开始讲述 | 开一份讲述稿，写下你自己的理解。 |
| W05 | `LearningWorkbench` 开始引导 | 开始记录你的推理，逐轮回答问题。 |
| W06 | `LearningWorkbench` 恢复 | 载入上次保存的内容，从原处继续。 |
| W07 | `LearningWorkbench` 重新开始 | 为当前概念新开一轮练习。 |
| W08 | `LearningWorkbench` 关闭，含第三方模块外框 | 收起工作台，之后还能继续已保存的练习。 |
| W09 | `LearningWorkbench` 讲述输入 | 当作在教一个陌生人，写下你会怎么讲。 |
| W10 | `LearningWorkbench` 让 AI 追问 | 针对讲得最不清楚的一点得到一个问题。 |
| W11 | `LearningWorkbench` 把这个追问补进讲述 | 把问题加到稿尾，方便你补上一段解释。 |
| W12 | `LearningWorkbench` 完成讲述并评分 | 按五个角度检查讲述，并保存报告。 |
| W13 | `LearningWorkbench` 和上次比 | 对照两次讲述，查看补上和新发现的漏洞。 |
| W14 | `LearningWorkbench` 定义，评分条与侧栏同项 | 看你有没有用自己的话说清它是什么。 |
| W15 | `LearningWorkbench` 机制，评分条与侧栏同项 | 看你有没有讲清它为什么或怎样起作用。 |
| W16 | `LearningWorkbench` 边界，评分条与侧栏同项 | 看你有没有讲清它在哪些条件下适用。 |
| W17 | `LearningWorkbench` 反例，评分条与侧栏同项 | 看你能不能指出一个这个解释不适用的例子。 |
| W18 | `LearningWorkbench` 关联，评分条与侧栏同项 | 看你有没有说明它与其他概念有什么联系。 |
| W19 | `LearningWorkbench` 本轮推理输入 | 写下你为什么这么想，下一轮会接着追问。 |
| W20 | `LearningWorkbench` 回答这一轮 | 发送本轮想法，得到下一步问题或结论。 |
| W21 | `LearningWorkbench` 卡住了 | 先拿一个提示，再继续自己推理。 |
| W22 | `LearningWorkbench` 直接告诉我 | 结束逐轮推理，直接查看解释。 |
| W23 | `LearningWorkbench` 记入掌握度 | 把这段有效推理作为掌握度依据保存。 |
| W24 | `LearningWorkbench` 不记 | 结束这轮对话，保留已有掌握度记录。 |

#### 知识页、图谱和书级知识库

| 编号 | 文件／控件 | 中文文案 |
| --- | --- | --- |
| K01 | `DomainsView` 图谱 tab | 看全库或一个领域的概念关系与掌握状态。 |
| K02 | `DomainsView` 领域 tab、管理领域 | 用多本书组织主题、概念和知识页。 |
| K03 | `DomainsView` 检索 tab、图谱页检索 | 输入关键词，查找已有知识页。 |
| K04 | `DomainsView` 冲突 tab | 对照有分歧的说法，决定怎么处理。 |
| K05 | `DomainsView` 导图 tab、看导图 | 按领域主题整理概念与来源书，方便导出。 |
| K06 | `DomainsView` 全部知识 | 显示全库的概念与关系。 |
| K07 | `DomainsView` 各领域筛选按钮 | 只看这个领域成员书的概念和关系。 |
| K08 | `DomainsView` 去绑定书 | 打开领域管理，为领域添加可用的书。 |
| K09 | `DomainsView` 建第一个领域／`DomainsPanel` 新建领域 | 创建一个跨书主题，开始挑选书和概念。 |
| K10 | `DomainsView` 按这个领域复习／`DomainTabs` 复习本领域 | 到学习页回顾这个领域已到期的概念。 |
| K11 | `DomainsPanel` 领域包导入 | 从文件导入一个领域副本。 |
| K12 | `DomainsPanel` 活跃／包含归档 | 切换是否在列表中显示归档的领域。 |
| K13 | `DomainsPanel` 领域列表项 | 打开领域详情，查看书单、主题和页面。 |
| K14 | `DomainsPanel` 导出领域包 | 把领域内容保存成可导入的文件。 |
| K15 | `DomainsPanel` 归档／恢复领域 | 切换领域是否出现在活跃列表中。 |
| K16 | `DomainsPanel` 删除领域 | 删除领域和它的页面，保留来源书。 |
| K17 | `DomainsPanel` 领域详情概览 tab | 查看领域规则、主题以及编译入口。 |
| K18 | `DomainsPanel` 领域详情书单 tab | 挑选参与领域的书，调整角色和权重。 |
| K19 | `DomainsPanel` 领域详情概念 tab | 指定哪些概念要保留、哪些要排除。 |
| K20 | `DomainsPanel` 领域详情页面 tab | 浏览已生成的领域知识页和更新状态。 |
| K21 | `DomainsPanel` 领域详情掌握度 tab | 查看本领域概念的掌握情况和到期回顾。 |
| K22 | `DomainTabs` 编译领域 | 根据书单和概念整理领域概览与主题页。 |
| K23 | `DomainTabs` 加入书单 | 将这本书加入领域，作为整理主题的来源。 |
| K24 | `DomainTabs` 设为核心／设为邻近 | 调整这本书在归纳领域主题时的角色。 |
| K25 | `DomainTabs` 保存权重 | 保存这本书在整理领域主题时的相对分量。 |
| K26 | `DomainTabs` 书单移除 | 将这本书移出领域，并标记相关页面待更新。 |
| K27 | `DomainTabs` 保存取舍／改为钉选／改为排除 | 保存这个概念是否应进入领域。 |
| K28 | `DomainTabs` 移除概念取舍 | 取消对该概念的手动取舍。 |
| K29 | `DomainTabs` 预览／收起／关闭预览 | 展开或收起领域页的原文预览。 |
| K30 | `DomainTabs` 掌握度刷新 | 重新读取本领域的学习表现与到期概念。 |
| K31 | `ConceptGraph` 2D | 平面查看概念，键盘也能选节点和回原文。 |
| K32 | `ConceptGraph` 3D | 从立体视角看概念群，可拖动旋转。 |
| K33 | `ConceptGraph` 结构 | 按主题排开概念，方便对照。 |
| K34 | `ConceptGraph` 力导向 | 用可拖动的节点查看关系和附近概念。 |
| K35 | `ConceptGraph` 聚焦选中 | 切换是否只看所选概念附近的关系。 |
| K36 | `ConceptGraph` 放大 | 放大当前视图，细看概念和连线。 |
| K37 | `ConceptGraph` 缩小 | 缩小当前视图，看到更大的范围。 |
| K38 | `ConceptGraph` 重置视图 | 将图谱缩放与位置恢复到初始状态。 |
| K39 | `ConceptGraph` 展开／按进度折叠 | 切换是否显示阅读进度之后的概念。 |
| K40 | `ConceptGraph` 2D 画布（结构与力导向） | 点击节点或用方向键切换，查看详情与来源。 |
| K41 | `ConceptGraph` 3D 画布容器，仅鼠标 | 拖动旋转、滚动缩放，点击节点看附近关系。 |
| K42 | `ConceptGraph` 回原文看看 | 跳到这个概念在书中的出处。 |
| K43 | `ConceptGraph` 打开知识页 | 打开这个概念的知识页，查看定义和要点。 |
| K44 | `ConceptGraph` 掌握状态筛选（新增） | 只显示所选状态的概念，便于定位薄弱处。 |
| K45 | `KnowledgeSearchPanel` 关键词输入 | 输入概念、主题或原文片段，查找知识页。 |
| K46 | `KnowledgeSearchPanel` 当前书 | 只检索当前书的知识页。 |
| K47 | `KnowledgeSearchPanel` 当前领域 | 只检索当前选定领域的知识页。 |
| K48 | `KnowledgeSearchPanel` 全库 | 在整个知识库中查找匹配项。 |
| K49 | `KnowledgeSearchPanel` 结果按钮 | 查看命中内容，结果可跳转时打开知识页。 |
| K50 | `ConflictsPanel` 刷新 | 重新读取还没处理的冲突。 |
| K51 | `ConflictsPanel` 解决方式下拉 | 选择如何记录这两条说法的处理结果。 |
| K52 | `ConflictsPanel` 应用 | 保存处理选择，并将该条从待处理列表移出。 |
| K53 | `DomainMindmapPanel` 领域下拉 | 选择要展开主题与概念的领域。 |
| K54 | `DomainMindmapPanel` 复制 Markdown | 复制导图文本，方便粘贴到支持的工具。 |
| K55 | `DomainMindmapPanel` 下载 .md | 将导图保存为 Markdown 文件。 |
| K56 | `KnowledgePanel` 概览 tab | 看生成进度、页面数量和待更新内容。 |
| K57 | `KnowledgePanel` 知识页 tab | 浏览本书的章节页、概念页和历史版本。 |
| K58 | `KnowledgePanel` 概念 tab | 看本书概念卡，也可对照其他书的解释。 |
| K59 | `KnowledgePanel` 图谱 tab | 切换查看书籍结构或概念关系。 |
| K60 | `KnowledgePanel` 问这本书 | 请助手整理本书要点与关键概念。 |
| K61 | `KnowledgePanel` 关闭知识库按钮 | 收起知识库，返回书中继续阅读。 |
| K62 | `KnowledgePanel` 编译范围：整本 | 按本书所有可见章节整理知识页。 |
| K63 | `KnowledgePanel` 编译范围：只编划线／笔记所在章节 | 只整理留下过划线或笔记的章节。 |
| K64 | `KnowledgePanel` 编译深度：快速／标准／深入 | 选择整理细致程度，越深入通常用时越长。 |
| K65 | `KnowledgePanel` 预检编译 | 先查看会处理的内容、预计用时与可用条件。 |
| K66 | `KnowledgePanel` 开始编译 | 按预览确认的范围生成知识页与概念卡。 |
| K67 | `KnowledgePanel` 取消编译 | 停止这次整理，之后可从已完成处继续。 |
| K68 | `KnowledgePanel` 续编／重试 | 从已经完成的步骤后继续整理。 |
| K69 | `KnowledgePanel` 预检／变更预览的取消 | 收起本次预览，暂时不提交整理任务。 |
| K70 | `KnowledgePanel` 在文件夹中查看 | 打开保存知识材料的应用数据文件夹。 |
| K71 | `KnowledgePanel` 检查变更 | 查看新标注或正文变化会影响哪些知识页。 |
| K72 | `KnowledgePanel` 执行增量编译 | 按变更预览更新受影响的知识页。 |
| K73 | `KnowledgePanel` 保留我的版本 | 保留你的修改，关掉这条冲突提醒。 |
| K74 | `KnowledgePanel` 查看并合并 | 并排看旧稿与新稿，编辑要保存的版本。 |
| K75 | `KnowledgePanel` 使用新编译版及其确认动作 | 用新整理的内容替换当前页面，旧稿可恢复。 |
| K76 | `KnowledgePanel` 保存合并结果 | 将编辑后的合并稿保存为当前知识页。 |
| K77 | `KnowledgePanel` 合并编辑取消 | 退出合并编辑，继续保留当前页面。 |
| K78 | `KnowledgePanel` 知识页列表项 | 打开这条知识页，查看整理结果和出处。 |
| K79 | `KnowledgePanel` 返回列表 | 回到本书的知识页列表。 |
| K80 | `KnowledgePanel` 历史版本／收起历史 | 展开或收起知识页之前保存的版本。 |
| K81 | `KnowledgePanel` 恢复版本及其确认动作 | 将这个旧版本恢复为当前知识页。 |
| K82 | `KnowledgePanel` 知识页／概念卡／待复核的来源按钮 | 跳到这条内容对应的原文位置。 |
| K83 | `KnowledgePanel` 结构图切换 | 看章节、标注和笔记在书中的位置。 |
| K84 | `KnowledgePanel` 概念图切换 | 看本书概念之间的联系和掌握状态。 |
| K85 | `GraphView` 展开 1 跳 | 多显示一层相邻内容。 |
| K86 | `GraphView` 收起 1 跳 | 少显示一层相邻内容，集中看近处。 |
| K87 | `GraphView` 回到当前章 | 将图的中心移回当前阅读章节。 |
| K88 | `GraphView` 各节点类型筛选 | 切换是否显示这类章节、笔记或概念。 |
| K89 | `GraphView` 画布与节点选择 | 选择一个节点，查看它的内容和相邻项。 |
| K90 | `GraphView` 以此为中心 | 以所选内容为中心重画附近节点。 |
| K91 | `GraphView` 跳回原文／跳到该章 | 打开所选节点对应的原文或章节。 |
| K92 | `GraphView` 问助手 | 以这个节点为线索向助手提问。 |
| K93 | `Reader` 顶栏知识库按钮 | 打开本书的知识页、概念卡和图谱。 |

#### 学习侧反馈闭环

| 编号 | 文件／控件                                      | 中文文案                                     |
| ---- | ----------------------------------------------- | -------------------------------------------- |
| N01  | `LearningView` 查看最近错题原文                 | 打开最近一道错题的出处，核对自己漏掉的依据。 |
| N02  | `LearningView` 去复测重练                       | 转到到期的错题复测，再练一次这些考点。       |
| N03  | `LearningWorkbench` 评分后把追问补进讲述        | 把最需要补讲的问题带进下一份讲述稿。         |
| N04  | `LearningView` 回概念知识页                     | 打开产出主题的概念知识页，核对整理的内容。   |
| N05  | `LearningView` 回原文补注                       | 跳回产出所用的原文，方便你补一条标注。       |
| N06  | `RetestPracticeCard` 复测选项                   | 选定这个选项，提交后会看到正确答案。         |
| N07  | `RetestPracticeCard` 提交复测答案               | 保存这次选择，随后揭示正确答案与解析。       |
| N08  | `RetestPracticeCard`／`LearningView` 去普通回顾 | 转到今日回顾，按原有安排练习到期概念。       |
| N09  | `RetestPracticeCard` 显示复测参考               | 翻开复测参考答案，核对后可以自评。           |

#### 章节自测与概念解释

| 编号 | 文件／控件                           | 中文文案                                 |
| ---- | ------------------------------------ | ---------------------------------------- |
| N10  | `ChapterWikiPractice` 先用一句话回忆 | 打开回忆区，用自己的话写下本章要点。     |
| N11  | `ChapterWikiPractice` 回忆输入       | 写一句本章要点，方便接着核对概念。       |
| N12  | `ChapterWikiPractice` 看本章概念     | 展开本章有概念卡的内容，核对定义和出处。 |
| N13  | `ChapterWikiPractice` 自测本章       | 用本章原文或标注出题，检验你的理解。     |
| N14  | `ChapterWikiPractice` 回本章原文     | 回到本章原文，可以划出要练的内容。       |
| N15  | `ChapterWikiPractice` 前往编译       | 前往编译设置，可以预览要整理的章节。     |
| N16  | `ConceptAid` 一句话解释              | 用一句通俗的话重述定义，帮你理解概念。   |
| N17  | `ConceptAid` 看个类比                | 用日常例子说明概念，并指出类比的边界。   |

覆盖总数为 261 条，其中面板说明 37 条、导航与学习控件 67 条、测验 23 条、工作台 24 条、知识控件 93 条、学习侧反馈闭环 9 条、章节自测与概念解释 8 条。禁用或条件性入口按原渲染条件挂接。图谱无法按概念状态筛选时保留缘由。检索结果的文案遵循现有跳转能力。领域没加载出实体时用原生禁用状态。移动壳的学习类提示额外沿用 `platformCapabilities().learning`，不扩大入口。原有图例、五维条、键盘绑定和进度点语义继续由各面板维护。

### 4.4 提示系统验收

- 定向 Vitest 以假计时器验证 499 ms 未出现、500 ms 出现、提前离开取消。键盘 focus 当次渲染显示，blur 和 Esc 清除。验证 Esc 优先于宿主，触发点焦点保留，第二次能走宿主逻辑。验证已有 `aria-describedby` 被保留、打开时追加有效 ID、关闭时只清除自身 ID。
- 模拟触摸 pointer 和之后的焦点，确认文本不出现、点击仍能执行。键盘切回时可以立即打开。置顶、靠右或窄窗口用受控矩形覆盖翻转和水平夹取。验证两个触发点切换、按键后无延时回开、卸载无挂起定时器，浅／深色样式均使用主题变量。
- 开关默认开。关闭时活跃 Tooltip、ⓘ、V 行均隐藏，鼠标定时器和 focus 不再创建提示，原控件与操作状态仍可用。重新打开后再次进入触发点可显示，重载仍沿用关闭值。覆盖无存储与坏值，验证切换失败仍显示旧设置与原因。
- 第二棒按 P、L、Q、W、K 编号逐条核对，对照真实功能与双语。对条件入口至少走查一次正常态和一次禁用／无数据态。测试放桌面 workspace 的现有 Vitest 流程，使用已有测试环境与依赖。

## 5. 本轮实施计划

第二棒完整实施第 4 节，再交付以下四个入选项。它们复用已有记录和 IPC，只改 React、TypeScript、CSS 和词条。先接 04 的复习会话，再接调用它的 03。07、08 可独立实现。第 3 节其余条目留作后续设计，01、02 用来约束本轮回归。

### 04 · 到期卡交错和会话推进 · M／P1

**改动位置。** `LearningView.tsx` 和同目录新文件 `review-session.ts`。加入纯函数交错及会话推进，原有 `packages/learning/src/review/queue.ts` 仍筛暂停、未到期卡及截断 `dailyCap`。

1. 点击开始时，用同一个 `now` 取当前范围的 `dailyQueue` 快照。第一张沿用输入首张。其后每步从剩余候选中取首个不同来源书的卡，找不到则取剩余首张。每本书内维持输入顺序。无书归属项按同一来源处理，单书保持原序。项目普通复习写入后的刷新复用同一范围过滤，单书下拉只列允许的项目成员书。首次进入、评分后和暂停后都遵守同一范围，避免使用写入后未经项目过滤的全库返回值。
2. 会话以 `ReviewItemRow.id` 保存有序快照和当前游标。只有 `applyReviewRating` 成功才记完成并前进。暂停当前卡成功后移除当前卡并前进到快照下一张，暂停不算已复习。评分、暂停失败保留当前卡并允许重试。写入成功后的统计或队列刷新失败单独显示，不回滚当前进度，不重复提交同一卡。上限控制本次入选卡数，已开启的会话不随着队列读取变化补位。
3. 关闭回顾、换书、换领域、全局暂停时结束当前会话，下次用新队列。切卡清空 `prediction`、回忆文本、判定和翻面状态，进入会话也执行相同重置。完成到期批次后显式给「下一步」的可用状态，由 03 接管当日任务。通告实际完成张数。

**验收。** 输入已选卡 A1、A2、B1、B2 顺序输出 A1、B1、A2、B2。上限 3 的输入 A1/A2/A3/B1 仅取前三张。单书序列不变。首张成功并刷新成较短队列后，第二张精确出现。暂停中间卡后仍可做末张。失败、重复点击、切换范围、无到期、全局暂停和单卡收尾都覆盖。断言每次写入只针对当前卡、排期仍走 `applyReviewRating`，没有额外写操作。

### 03 · 今天做什么 · M／P0

**改动位置。** `LearningOverview.tsx`、`LearningHubView.tsx`、`ProjectWorkspace.tsx`、`LearningView.tsx`／`learning-view.css`，新增 `TodayLearningPlan.tsx` 与纯任务派生 `today-learning-plan.ts`，另改 `LearningWorkbench.tsx`／新增 `lib/learning-draft-pointers.ts`。

1. 总览「开始今日学习」直接进入一个活跃项目的复习分区。优先首个有到期回顾的项目，其次首个有待检验的项目，最后首个活跃项目，沿用 `listProjects` 返回顺序。给 `LearningHubView` 的项目路由一个复习入口参数，`ProjectWorkspace` 消费该参数设置 `section='review'`。普通项目卡继续打开概览。无活跃项目且有书时，按钮进入全库的 `LearningView`，显式提供返回总览动作并保留新建项目入口。无书时沿用现有空态。已有领域入口直接复用同一任务组件，不改变 `App.tsx` 的领域导航逻辑。
2. 在 `LearningView` 回顾区前渲染有序的三步，只突出一个主按钮。项目取成员书，领域按 `domainScope.entityIds` 取候选，全库包括可用书。有选中的书时再求交集。加载中显示「正在读取今天的学习安排」。到期项和薄弱项独立失败时给可见状态，仍可做已加载的其他项。历史错题、复测、校准、章末待检验和原复习区照常可用，继续使用既有各自统计口径。

   | 顺序 | 何时可做 | 点击与完成条件 |
   | --- | --- | --- |
   | 1. 到期回顾 | `todayQueue` 有卡且 `paused=false`。全局暂停时当前项标为已暂停，原回顾区提供恢复。 | 开启现有回顾，把焦点移到当前卡标题。完成本次快照后显示下一项。提前退出不标已完成，仍可继续这个范围剩余的到期内容。 |
   | 2. 最薄弱概念 | 选当前范围一条 `state === 'weak'` 且有数值的记录，分值升序、同分按 `entityId`。与启用状态下的首步入选概念去重。首步结束后刷新仍视它们为已覆盖。 | 复用 `openEvidence(row)`，展示掌握度依据及可用的原文入口。用户点任务区「下一步」才标本次已查看，只改本次页面任务状态。 |
   | 3. 未完成讲述 | 本机指针能找到一份有效的费曼非完成会话。只推荐 `updatedAt` 最新的一份。 | 打开同页工作台并传 `initialMode='feynman'`、`initialSessionId`。关闭后查询同一会话。已完成才标完成，仍在写则保留继续入口。 |

3. 薄弱候选使用现有 `listMastery({ states: ['weak'], bookId, limit, offset })`，可复用同范围已完整加载的数据。项目逐书合并时按 `entityId` 去重，用查询书关联候选来源。`MasteryListRow.bookId` 是代表书，应避免据此排除跨书合并实体。领域先对实体 ID 求交，再排最弱。普通回顾复用学习页当前范围内可取的既有队列，IPC 单次结果上限由 Rust 决定。页面不声称领齐全库所有到期卡。若三步均不可做，显示对应简短状态，例如「今天没有到期的回顾」「暂无可看的薄弱概念」「没有可继续的讲述」。完成、查看与跳过仅属于当前挂载的范围流程，不写新业务记录。
4. 复用本机 `glossa.learning.last.<bookId>.<entityId>` 旧指针，另按模式记费曼最近会话指针，旧指针继续服务原恢复路径。只读取本机已有指针并去重。`getSession(id)` 验证 `kind`、非 `completed`、非空稿、`bookId`、`entityId`、范围以及书仍存在。概念使用同书 `listConceptCards` 最新版及掌握记录／实体名组装 `QuizConceptMaterial`。允许已有会话在卡缺失但实体可确认时只用名称，空定义和要点。未知或删除实体、其他模式、完成稿及丢失指针略过。读取出错不清掉旧草稿。保留 `LearningWorkbench` 插件槽位，内置模块禁用时不推荐其草稿。直接恢复须复验会话仍在当前书和概念下，失效时返回本任务状态，不隐式新建会话。离线可恢复已有草稿，评分和追问继续用工作台原守卫。

**验收。** 总览按钮按上述顺序选项目并直进复习，无项目有书能进全库任务区。杂合数据按「到期 → 薄弱 → 讲述」出一个主动作。评分后遵循 04，打开证据并继续后显示旧稿，点击恢复无新 `createSession` 或 AI 请求。验证无到期、暂停、草稿仅空白／已完成／失效、第三方模块启用与内置关闭、仅领域范围内实体、项目按书切换、空项目都能处理。固定 fixture 中跨书合并的薄弱概念能出现，外域或外项目项不进入计划。

### 07 · 书级知识页和概念卡回显状态 · M／P1

**改动位置。** `KnowledgePanel.tsx`、`knowledge.css`、`components/knowledge/presentation.ts`，新增同目录 `ConceptLearningStatus.tsx`。在 `renderConcepts` 当前书最新卡片及 `renderWiki` 已打开的实体页标题旁复用同一状态组件。

1. 只有 `platformCapabilities().learning` 时加载。以当前 `bookId` 批量请求 `listMastery({bookId, limit, offset})`、`listReviewQueue(bookId, {includeFuture: true, limit: 500})`，并按 `LearningView` 的口径从 `loadLearningSettings()` 取 `review.paused`，分开处理失败。掌握度列表分页至短页，按 `entityId` 建字典。知识页用已有 `entityWikiPath(entityId)` 与 `selectedPage.path` 精确匹配已知书内实体，并沿用同书概念卡或实体来源核验。章节页、索引页、无法确认的旧路径、跨书卡组和被合并的旧卡保持原布局，不从标题猜实体。
2. 掌握度用文字与可选颜色，如「未检验」「有漏洞」，有数值才显示分值。置信度提示和用户预测把握度采用各自术语。命中有效回顾行时显示「今天可回顾」或「{date} 回顾」，日期用现有本地格式化设施。全局暂停时显示「回顾已暂停」。缺行且未触及上限则显示「未在活跃回顾中」。触及 500 条上限、调用失败或缺少掌握度行时以「回顾状态暂不可用」或「掌握状态暂不可用」表示未知。`includeFuture` 接口本身排除暂停／删除／不合门槛项，缺行不推断单卡是否已暂停。状态条只读。
3. 当前书切换立即清除旧 scope 结果，失败保留知识正文与既有链接。通过 `events.subscribe` 收到相关 `mastery.changed`、`review.completed` 时合并刷新。事件未带书时用已知实体匹配，未知归属可合并读取一次。重新打开面板也重取，组件卸载取消订阅并忽略过期响应。

**验收。** 当前书真实实体的概念卡与对应 wiki 显示同一状态。未检验没有数字 0。未来日期、已到期、全局暂停、缺行、上限与读取失败各有显示。`entityId` 不同但标题相同仍显示各自状态。章节页、跨书卡和移动壳不会冒出学习状态，移动壳不调用学习 IPC。快速换书和本地证据事件后无串书，原文、版本与编译入口可继续使用。

### 08 · 图谱掌握度筛选和就地更新 · M／P1

**改动位置。** `ConceptGraph.tsx`、`concept-graph.css`，同目录新增掌握状态筛选纯函数。必要时在 `ConceptGraph2DForce.tsx`、`ConceptGraph3D.tsx` 校正传入的图集合和清理选中。宿主 `DomainsView`、`LearningView` 和书级 `KnowledgePanel` 继续复用同一组件。

1. 图例旁加带明确文字的「掌握状态」单选下拉。默认「全部」。其余用现有五档 `untested`、`weak`、`learning`、`solid`、`mastered` 和原图例翻译。以现有书／领域范围及阅读进度折叠后的概念集筛选 `kind === 'concept' && node.state === filter`。保留命中概念直接连接的书和主题作为上下文，仅保留端点仍可见的边。全部状态继续使用现有图与布局。筛选无命中保留工具栏和「当前范围没有这个状态的概念」提示，可切回全部。集群降级图仅有聚合节点时禁用状态筛选并说明「请缩小到一本书，再按掌握状态查看」，不把主题的平均状态当作实体状态。
2. 筛选后的图是 2D 结构、力导向、3D 及其邻域和键盘导航的共同数据源，避免聚焦、3D 近邻或键盘遍历引回已过滤节点。保留布局、缩放和能继续看到的选中项。范围切换回全部。只在节点不可见时清其选中和悬停，详情始终有文字状态和来源。
3. 复用 `loadLearningGraph` 和 `events.subscribe('mastery.changed', ...)`。按当前加载范围合并连续事件、重发原查询。书级可按事件书或当前实体命中，跨书图允许重取，无书 ID 事件也要覆盖。重取过程中保留当前图、焦点和筛选，成功替换后按可见性保留选中项。失败保留上一张图并显示可重试信息。卸载忽略在途结果。事件只触发读，无掌握度写入。

**验收。** 混合状态图默认与现状一致。选「有漏洞」后三种视图仅呈现相应概念，关联主题等上下文可解释来源。聚焦、键盘、鼠标不会带出其他状态或进度折叠的概念，确认空态可清除筛选。集群降级提示、按书／领域交集、同实体事件刷新、连续事件合并、过期结果丢弃和失败保留图均可定向测试。阅读侧 `GraphView` 的结构图类型筛选行为照常可用。
