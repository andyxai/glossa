# 开源替换与本地模型调研（2026-11）

- 状态：调研记录，非决策；供 [TECHNICAL_REQUIREMENTS.md](../TECHNICAL_REQUIREMENTS.md) §20 第 8 条「默认模型与 provider 策略」及后续排期取用
- 日期：2026-11-06
- 范围：`glossa` 源码仓内仍由自研实现、但可用成熟开源件替换的部分；以及可接入现有 OpenAI 兼容网关的本地模型（Ollama 为主）
- 方法：读源码定位实现与行号；依赖版本与许可证在 2026-11-06 通过 npm / crates.io / Ollama / Hugging Face 核对
- 前置：2026-11 上轮已把模型网关换成 Vercel AI SDK（`ai` 7.0.163），把通用 JSON Schema 校验换成 `@cfworker/json-schema` 4.1.6（[glossa/packages/core/package.json](../../../packages/core/package.json)），本文不重复这两项

> 版本号与许可证是调研当日快照。TRD §20 要求模型权重「记录来源、版本与 LICENSE；采用前复核」，依赖同样按此口径。
>
> **2026-11-09 回写**：本文是 2026-11-06 的审计快照，部分 C 档结论已过期——本地 embedding 与向量索引已落地（`src-tauri/src/embedding.rs`，ONNX/Ollama 两种来源，口径见 [二期技术文档](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/iterations/phase-2-knowledge/TECHNICAL.md)），文件魔数识别已落地；书库虚拟列表、焦点陷阱、Markdown 渲染仍未做。引用前先核对当前代码。

---

## 一、结论摘要

| 分档 | 内容 |
|---|---|
| **A 可直接换** | 两套重复 JSON Schema 校验器、手写 SemVer、图片书 PDF 写入、手写 EXIF Orientation、跨平台钥匙串、HTML/TXT 编码识别 |
| **B 值得试点** | DOCX 导入（mammoth）、HTML 清洗（ammonia）、自定义 CSS 校验（css-tree）、2D 力导向（d3-force）、浮层定位（floating-ui）、结构化输出（generateObject）、EPUB 打包 |
| **C 能力缺口** | 本地 embedding/向量索引、书库虚拟列表、弹窗焦点陷阱、Markdown 渲染、文件魔数识别 |
| **D 不建议换** | TXT 重排、文本重锚、插件 iframe RPC/权限、AI 工具循环、DB 迁移器、frontmatter 解析、FTS5 中文 unigram |
| **本地模型默认档** | `qwen3.5:9b`（Apache-2.0，6.6–7.6GB）；轻量 `qwen3.5:4b`；质量档 `qwen3.5:27b`；备选 `gemma4:12b` |
| **embedding** | TRD 已改为「ONNX 只留 `multilingual-e5-small` 作离线默认 + 本机 Ollama 作可选来源（默认候选 `embeddinggemma-2:270m-nvfp4-text`）」；`bge-m3` 等更大模型改由用户在自己的 Ollama 里承担质量档 |

---

## 二、自研件替换审计

### 2.1 A 档：可直接换（低风险，收益明确）

| # | 自研位置 | 现状 | 候选 | 许可 | 收益 | 牵动面 |
|---|---|---|---|---|---|---|
| A1 | [learning/src/quiz/schema.ts:30](../../../packages/learning/src/quiz/schema.ts#L30)（81 行）<br>[knowledge/src/pipeline.ts:248](../../../packages/knowledge/src/pipeline.ts#L248)（约 70 行） | 两套**重复**的极简校验器，返回 `string[]`，只覆盖项目用到的子集 | `@cfworker/json-schema` 4.1.6 | MIT，已在 core 依赖中 | 删掉两份重复实现；draft 校验、`oneOf`/`anyOf`、嵌套路径一次到位 | core 现有 [schema.ts](../../../packages/core/src/schema.ts) 只返回首个错误字符串，需补一个「多错误」入口；`instanceLocation` 是 URI 编码的 JSON Pointer，中文错误映射要重写；牵动 `knowledge/pipeline.test.ts`、`feynman/rubric.test.ts` 的错误文案断言 |
| A2 | [plugin-api/src/index.ts:569](../../../packages/plugin-api/src/index.ts#L569)–702（约 130 行） | 手写 SemVer 子集：支持 `^ ~ >= <= > < = * \|\|` 与部分版本号，但 `parseVersion` 直接剥掉预发布标签 | `semver` 7.8.6 | ISC | 修真实语义 bug：`>=1.0.0` 当前会把 `1.0.0-beta` 判为满足；补连字符范围 | `@glossa/plugin-api` 目前**零依赖**（[package.json](../../../packages/plugin-api/package.json)），加依赖会进入宿主与插件契约包，需要接受多一条供应链 |
| A3 | [image_book.rs:49](../../../apps/desktop/src-tauri/src/image_book.rs#L49) `PdfWriter`、[:73](../../../apps/desktop/src-tauri/src/image_book.rs#L73) `finish`、[:396](../../../apps/desktop/src-tauri/src/image_book.rs#L396) `write_pdf` | 手拼 PDF 对象、xref 表与 trailer | `printpdf` 0.12.8 | MIT | 不再维护 xref/字节偏移，图片与字体有现成对象 API | 输出结构会变，必须回归「生成的图片书 PDF 能被 foliate/系统阅读器打开」；只想要底层可换 `pdf-writer` 0.15.0（MIT/Apache），但仍需自己拼对象，收益小 |
| A4 | [image_book.rs:227](../../../apps/desktop/src-tauri/src/image_book.rs#L227) `jpeg_orientation`、[:255](../../../apps/desktop/src-tauri/src/image_book.rs#L255) `parse_tiff_orientation` | 手写 JPEG APP1 + TIFF IFD 解析，只认 JPEG | `kamadak-exif` 0.6.2 | BSD-2 | 直接读 Orientation，顺带覆盖 TIFF/PNG/WebP/HEIF | 纯增量，可删约百行解析；异常图片容错要与现行为一致（坏 EXIF 应退回未旋转而不是导入失败） |
| A5 | [keychain.rs:172](../../../apps/desktop/src-tauri/src/keychain.rs#L172)（184、196 同） | 只有 macOS 有实现；Windows/Linux 三个函数直接返回「当前平台暂不支持系统钥匙串」 | `keyring` 4.2.0 | MIT/Apache | 补齐 Windows 凭据管理器与 Linux Secret Service，非 macOS 不再是死路 | `keyring` **不覆盖 Android**，移动端仍需单独方案；Linux 无 Secret Service 的桌面要明确降级提示 |
| A6 | [doc_import/html.rs:21](../../../apps/desktop/src-tauri/src/doc_import/html.rs#L21) `decode` | 只看 BOM 和 `<meta charset>`，其余一律 UTF-8 | `chardetng` 1.0.0 | Apache/MIT | 中文 GBK/Big5 老网页不再乱码 | Rust 侧只动编码判定；meta charset 仍是首选，检测只做兜底 |
| A7 | [reader/src/txt/encoding.ts](../../../packages/reader/src/txt/encoding.ts) `detectTxtEncoding` / `decodeText` | 手写 BOM/严格 UTF-8/GB18030 与 Big5 择优，短样本会出现 Big5 与 GB18030 同分 | `chardet` 2.2.0（已接入） | MIT | 统计判定更稳，启发式保留为兜底 | **只替换「猜编码」，不替换解码**；现有失败会落到 `LEGACY_ERROR`，说明目标环境不保证支持 GB18030，解码仍需自己或 wasm 方案 |

**优先做 A1 + A2 + A4**：改动都在百行级、有测试兜底，A2 顺手修掉一个真实语义 bug。

### 2.2 B 档：值得试点（改动大或需先验证）

1. **DOCX 导入 → `mammoth` 1.13.0（BSD-2）**
   自研在 [doc_import/docx.rs](../../../apps/desktop/src-tauri/src/doc_import/docx.rs)（616 行手写 OOXML）。mammoth 是 **JS 库**，跑在 WebView，不能直接替换 Rust 导入器；采用等于把导入链路从 Rust 挪到 JS，属于架构改动。只在 docx.rs 维护成本持续升高时做。

2. **HTML 清洗 → `ammonia` 4.2.4（MIT/Apache）**
   自研在 [html.rs:9](../../../apps/desktop/src-tauri/src/doc_import/html.rs#L9) 的 allowlist 与 DOM 遍历。ammonia 能做标签/属性 allowlist，但现有 [sanitize_css:93](../../../apps/desktop/src-tauri/src/doc_import/html.rs#L93)（去 `@import`、非 data URI 的 `url()` 换 `none`）是阅读器专用规则，要迁成 ammonia 配置；不能无脑替换。

3. **自定义 CSS 校验 → `css-tree` 3.2.1（MIT）**
   现在是 [settings.ts:226](../../../apps/desktop/src/lib/settings.ts#L226) 正则黑名单。AST 解析能抓住混淆写法（`@im\port`、`u\72l()`），误报更少。纯前端，风险低；需保留「解析失败即拒绝」的兜底。

4. **2D 力导向 → `d3-force` 3.0.1（ISC）或 `force-graph` 1.52.0（MIT）**
   自研力学 [graph/force.ts:129](../../../packages/learning/src/graph/force.ts#L129)（225 行）+ canvas 渲染 [force-graph-2d.ts](../../../apps/desktop/src/components/learning/force-graph-2d.ts)（743 行）。3D 已用 `3d-force-graph`，2D 手写不一致。
   - **前置 1**：d3-force 默认 `Math.random`，必须注入 seeded `randomSource`，否则布局不可复现、测试会抖。
   - **前置 2**：只替换力学计算，不改变 [ADR 0001](../adr/0001-concept-graph-renderer.md) 的「默认自绘 SVG」结论；但 ADR 写的「默认路径零新增依赖」会被打破，采用前需在 ADR 里登记增补（主包当前 275.40KB gzip，d3-force 约再增十几 KB）。

5. **浮层定位 → `@floating-ui/dom` 1.8.0（MIT）**
   [LookupPopover.tsx](../../../apps/desktop/src/components/LookupPopover.tsx)、[TranslationPopover.tsx](../../../apps/desktop/src/components/TranslationPopover.tsx) 都是 `getBoundingClientRect` + 手动 clamp。floating-ui 的 flip/shift/overflow 处理更完整，工作量可控。

6. **结构化输出 → AI SDK `generateObject` + `jsonSchema` + `repairText`**
   可把 `parseJsonObject`/`parseJsonText` 与 A1 两套校验一起收掉。**不建议现在做**：依赖供应商原生 JSON mode，OpenAI 兼容的本地模型不一定支持；走 prompt 兜底时与手写解析差别不大，还会丢掉流式体验。

7. **EPUB 打包 → `rbook` 0.7.12（Apache-2.0）/ `epub-builder` 0.8.3（MPL-2.0）**
   自研在 `epub_build.rs`。两者成熟度一般；`epub-builder` 的 MPL-2.0 是文件级 copyleft，会引入许可审查成本。除非现有打包出过 bug，否则不划算。

### 2.3 C 档：能力缺口（不是替换）

1. **~~本地 embedding 未落地~~（已落地）**：审计时 `infer.rs` 只有状态桩、`Cargo.toml` 无 `ort`；2026-11-07 已定案并实装 `embedding.rs`（ONNX Runtime + `multilingual-e5-small` 离线默认，Ollama `embeddinggemma` 可选来源）。最终没有采用 `fastembed`，直接使用 `ort` 与模型下载流程；`sqlite-vec` 仍未引入，向量检索继续暴力扫描。
2. **向量检索是暴力全表扫描**：[db.rs:1986](../../../apps/desktop/src-tauri/src/db.rs#L1986) 逐行算距离。书库规模上去后是第一个瓶颈，与上一条同源。
3. **书库无虚拟列表**：[Library.tsx:553](../../../apps/desktop/src/components/Library.tsx#L553) 直接 `visibleBooks.map`。`@tanstack/react-virtual` 3.14.26（MIT）是标准答案。
4. **弹窗无障碍不统一**：26 个文件有 `role="dialog"`，0 个使用焦点陷阱。`focus-trap-react` 或 Radix Dialog 可统一 Tab 循环、Esc、`aria-modal`。
5. **Wiki 页是纯文本**：[KnowledgePanel.tsx:1792](../../../apps/desktop/src/components/KnowledgePanel.tsx#L1792) 用 `<pre>` 原样显示 Markdown。属产品缺口，`marked`/`markdown-it` + 清洗即可。
6. **~~文件类型只认扩展名~~（已落地）**：`image_book.rs` 改用 `image` crate 自带的 `guess_format` 按魔数判定 JPEG/PNG/WebP，扩展名只在魔数未知时兜底，不必再引 `infer`。

### 2.4 D 档：明确不建议替换

| 自研件 | 原因 |
|---|---|
| [reader/src/txt.ts](../../../packages/reader/src/txt.ts)（1542 行） | foliate-js 不支持纯文本；章节切分、分页、搜索、标注都与现有标注体系绑定，换库等于重写阅读器 |
| `core/src/anchors.ts` 文本重锚 | 格式特定逻辑 + 现成测试，无合适上游 |
| 插件 iframe RPC / 权限 | Comlink 只解决消息传输；能力配额与授权策略是核心资产 |
| `assistant/loop.ts` 工具循环 | AI SDK agent/`toolApproval` 语义与现有「可持久化审批」不匹配 |
| DB 迁移器 | 需要迁移前快照钩子，现成迁移库给不了 |
| frontmatter 解析（`wiki.ts:63`） | 自有受控格式、几十行，引依赖反而扩大解析面 |
| FTS5 中文 unigram（`db.rs:1618`） | trigram 覆盖不了 1–2 字查询，现方案是绕 `unicode61` 的正确解法 |

已在用成熟方案、无需动：foliate-js、ts-fsrs、3d-force-graph、lucide-react、docx-preview、rusqlite/FTS5、`image`、`zip`、`roxmltree`、`pulldown-cmark`、`scraper`、`encoding_rs`。

### 2.5 建议顺序

1. **第一批（半天级，测试全覆盖）**：A1 合并两套校验器 → A2 `semver` → A4 `kamadak-exif`。
2. **第二批（各 1–2 天）**：A3 PDF 写入 → A5 跨平台钥匙串 → A6 HTML 编码识别（A7 视解码方案一起定）。
3. **第三批（体验/质量）**：B5 浮层定位 → B3 CSS AST 校验 → C3 虚拟列表 → C4 焦点陷阱。
4. **跟 embedding 计划一起做**：C1/C2，不单独立项。
5. B1（mammoth）、B6（`generateObject`）各起一个技术验证，验完再决定立项。

---

## 三、本地模型调研（Ollama）

### 3.1 场景约束

Glossa 的本地模型要同时满足：

1. **中文**：读中文书、中文问答、中文出题与批改。
2. **工具调用**：`search_text` / `search_annotations` / `read_wiki` / `get_context` / `lookup_concept` 多轮调用，参数必须符合 JSON Schema。
3. **结构化输出**：quiz 与费曼 rubric 需要稳定 JSON，一次通过率直接决定重试成本。
4. **桌面可跑**：16GB 内存机器是底线；32GB 可上质量档；不假设独显。
5. **低延迟**：流式回答的首字延迟比峰值吞吐更重要。
6. **许可**：优先 Apache-2.0/MIT；权重不随包分发，但应用内「一键下载」也算分发路径，采用前复核。

上下文长度不是瓶颈：现有请求是系统提示 + 阅读边界 + 600/900 字书页上下文 + 会话历史，通常 1–4k tokens；但**历史可能很长**，需注意 Ollama 默认上下文。

### 3.2 对 Ollama「newest local」列表的评述

该列表当前以专用决策模型和超大 MoE 为主，大多不适合主链路：

| 模型 | 为什么不作为主力 |
|---|---|
| `kimi-k3.1-pro` | 2.81T 参数、1M 上下文，桌面完全跑不动 |
| `glm-5.3-flash` | 321B 总参数（18B 激活），权重仍是数百 GB 级，不是「18B 就能本地跑」 |
| `flint`（40B MoE）、`nemotron-3.5-bolt`（e4b） | 偏 coding/agent，中文阅读与文学语境不是强项 |
| `lfm3`（1.7B） | 太小，中文与多步工具调用撑不住主链路 |
| `d1` / `kev` / `tev1` / `pplx-decider` / `autotrust` / `nimble` / `strands-decider` / `clef-flash` | 单次前向输出选择题/评分，不是对话模型 |

其中 `kev`（对给定文本的答题做结构化打分）理论上贴近费曼批改，但接口、流式与多语言质量都未验证，只放观察名单，不进主链路。

### 3.3 推荐分档

| 档位 | 模型 | 下载大小 | 许可 | 适用 | 注意 |
|---|---|---|---|---|---|
| **默认** | `qwen3.5:9b` | 6.6–7.6GB | Apache-2.0 | 16GB 机器主力：中文强、tools/thinking/vision、256K 上下文 | 必须关 thinking；`num_ctx` 调大 |
| 轻量 | `qwen3.5:4b` | 3.3–4.0GB | Apache-2.0 | 8GB 机器、查词/短问答 | 多步工具调用与 JSON 不可靠，只用于短任务 |
| 质量档 | `qwen3.5:27b` | 17–20GB | Apache-2.0 | 32GB+ 统一内存：出题、费曼批改 | 首字延迟与内存占用明显更高 |
| 备选 | `gemma4:12b` | 7.7–8.0GB | Apache-2.0 | 原生 system prompt、128K/256K、vision tools | 中文文学理解一般弱于 Qwen；适合做第二意见 |
| 备选质量档 | `gemma4:26b` | 16–19GB | Apache-2.0 | 32GB+ | 同上 |
| 尝鲜 | `qwen3.8:27b` | 18GB | **待确认** | 最新、256K、vision/thinking | Qwen3.8-Flash-Next 已出现 Qwen Community License 变体，27B 许可采用前逐个确认 |

任务对应：

- **阅读问答（带原文）**：9B 起步；4B 容易出现「引用不在原文里」的幻觉。
- **工具调用**：必须 9B+；小模型常漏调工具或参数不合法。
- **出题/编译（JSON Schema）**：9B 可跑，27B 一次通过率更稳。
- **费曼批改**：9B 是下限，27B 打分更稳定。

### 3.4 接入现有网关的要点

1. **不用改代码**：Ollama 的 `/v1/chat/completions` 兼容 OpenAI 协议，支持 tools 与 JSON mode；现有网关允许自填 `baseUrl`、本机地址走 HTTP、`noKey` 不发送鉴权头（[gateway.ts:20](../../../packages/assistant/src/gateway.ts#L20)）。填 `http://localhost:11434/v1` 即可。
2. **必须调大上下文**：Ollama 默认 `num_ctx` 是 **4096**，系统提示 + 书页上下文 + 长历史很容易被静默截断。建议 `OLLAMA_CONTEXT_LENGTH=16384` 起步，或在 Modelfile 固定 `num_ctx`。
3. **关闭 thinking**：Qwen3.5/3.8 默认可能带思考链，显著拉高首字延迟，也可能污染 JSON。Ollama 原生 API 支持 `think: false`；`/v1` 兼容层不一定透传，最稳是 Modelfile 固定或使用 `/no_think` 软开关，落地时实测。
4. **量化与硬件**：默认 `q4_K_M`；16GB 机器把 `num_ctx` 控制在 8k–16k，否则 9B + KV cache 会吃紧；Apple Silicon 有 MLX tag，可实测后决定 GGUF 还是 MLX。

### 3.5 Embedding

> 2026-11-07 更新：TRD §10.1 已改为「ONNX 只维护 `multilingual-e5-small` 作离线默认（不随包、用户一键下载），Ollama 作可选来源，默认候选 `embeddinggemma-2:270m-nvfp4-text`」。本节其余内容保留为当时的候选对比记录。

TRD 旧口径曾计划用 `bge-m3`（MIT，1.2GB，8K 上下文，dense+sparse，100+ 语言）作质量档；现把质量档甩给用户已有的 Ollama：

| 模型 | 规格 | 许可 | 说明 |
|---|---|---|---|
| `bge-m3` | 567m / 1.2GB / 8K | MIT | 中文强，dense+sparse；现作为 Ollama 可选质量档 |
| `qwen3-embedding:0.6b` | 0.6B / 40K / 100+ 语言 | Apache-2.0（按 Qwen3 系列，采用前复核） | 中文检索质量对照；0.6B 体积可控 |
| `embeddinggemma-2:740m` | 740m / 768 维 / 8K | Gemma 4 系 Apache-2.0（页面未单列，采用前复核） | 多语言不错，中文不保证优于 Qwen |

**运行形态**：ONNX（`ort`）仍是默认离线路径；Ollama 作为显式可选来源，不作为硬依赖——用户不装 Ollama 时功能不受影响。移动端不跑本地模型（2026-11-07 定，取代本文早前「移动端小模型」口径），AI 只接在线 API。

### 3.6 实测矩阵

候选：`qwen3.5:4b`、`qwen3.5:9b`、`qwen3.5:27b`、`gemma4:12b`（可选 `qwen3.8:27b`）。

| 任务 | 夹具 | 指标 |
|---|---|---|
| 中文阅读问答 | 一本已编译书 + 3 个章节，带原文上下文 | 引用准确率、拒答率、首字延迟、tok/s |
| 多轮工具调用 | `search_text` + `read_wiki` 组合问题 | 工具调用成功率、参数合法率、轮数 |
| 出题 JSON | quiz schema，同一章生成 10 题 | schema 一次通过率、重试次数、题目可答性 |
| 费曼批改 | 同一份讲解 + rubric | 评分稳定性（重复 3 次方差）、评语可用性 |

同时记录内存峰值与 `num_ctx` 取值。结论写回 TRD §20 第 8 条。

---

## 四、与现有文档的关系

- 本次调研不改变 [ADR 0001](../adr/0001-concept-graph-renderer.md) 的渲染器结论；B4 只替换力学计算，采用时需在 ADR 增补「新增依赖」。
- 本地模型分端策略沿用 [TECHNICAL_REQUIREMENTS.md](../TECHNICAL_REQUIREMENTS.md) §6.7：桌面跑 embedding/OCR；移动端不跑任何本地模型，AI 只接在线 API（2026-11-07 定）；模型缺失时禁用功能，不静默上传全文。
- embedding 与索引仍按 §10.1：模型或切分策略变更时索引失效并重建，不跨模型混用。
- 默认模型与 provider 策略仍挂在 §20 第 8 条「待定」，本文提供候选与实测口径，不替代决策。

## 五、后续动作

- [x] A1/A2 已落地：`@cfworker/json-schema` 多错误入口统一两套校验器；`semver` 修正预发布区间判断（含回归测试）
- [x] A7 已落地：`chardet` 2.2.0 承担统计判定，原启发式降为兜底并补 Big5/GB18030 夹具
- [x] C6 已落地：图片格式按魔数识别（Rust 侧 `cargo check` 因本机 Xcode 许可未跑，待环境恢复后补验）
- [ ] A3/A4/A5/A6 排入下一批；A5 需先确认 Android 的密钥存储方案，A6 需先解决 Rust 工具链
- [ ] B4 采用前更新 ADR 0001（新增依赖与确定性要求）
- [ ] 本地模型按 §3.6 跑一轮四模型 × 四任务实测，回写 TRD §20 第 8 条
- [ ] embedding 与 `sqlite-vec`/BLOB 方案合并做一次性能实测（§20 第 6 条）

## 六、来源

- Ollama：
  - [newest local 列表](https://ollama.com/search?c=local&o=newest)
  - [tools 列表](https://ollama.com/search?c=tools&o=newest)
  - [embedding 列表](https://ollama.com/search?c=embedding&o=newest)
  - [Qwen3.5](https://ollama.com/library/qwen3.5)、[Qwen3.8](https://ollama.com/library/qwen3.8)、[Gemma 4](https://ollama.com/library/gemma4)、[GLM-5.3-Flash](https://ollama.com/library/glm-5.3-flash)、[Kimi K3.1 Pro](https://ollama.com/library/kimi-k3.1-pro)
  - [OpenAI 兼容层](https://docs.ollama.com/api/openai-compatibility)、[工具调用](https://docs.ollama.com/capabilities/tool-calling)、[结构化输出](https://docs.ollama.com/capabilities/structured-outputs)、[FAQ（默认 num_ctx）](https://docs.ollama.com/faq)
- 许可：
  - [Qwen3.5-35B-A3B LICENSE（Apache-2.0）](https://huggingface.co/Qwen/Qwen3.5-35B-A3B/blob/main/LICENSE)
  - [Gemma 4 采用 Apache 2.0（Google Open Source Blog）](https://opensource.googleblog.com/2026/03/gemma-4-expanding-the-gemmaverse-with-apache-20.html)
- 依赖版本与许可：npm registry / crates.io（2026-11-06 核对）
