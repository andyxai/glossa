# 四期开发计划：连接与开放

- **状态**：可开工计划 v0.10（2026-11-09）。W0 已提交（`6eaf565`）：S7-1 纯验签（`plugin_trust.rs` 9 例）、S2-1 导出契约 + 二进制落盘（TS 6 例、Rust 4 例）、S2-2 Anki CSV 与 S2-3 Obsidian zip（`export_formats.rs` 8 例）已落地，当时全量 Rust 234 例通过；2026-11-09 追加 S2-4 Readwise CSV（导出格式累计 11 例）与 S2-5 统计确认、共享 `ExportDialog`、JSON 回导入口（`export_stats`/`reveal_export_file`、Rust 7 例），`acceptance-phase4.sh` 的 9/7/11 段通过（`runs/phase4-acceptance/20261109/acceptance.log`）；这批改动当前在工作树，尚未提交。S0-2 骨架与 `accept:phase4` 已可跑；S0-1 已生成 v84 基线快照、逐表行数与八条出口签收底稿（`runs/phase4-baseline/20261109/`），八条出口的人工/真机签收待执行，v69 历史快照不可得；S0-3/S0-4 未开工，真实对话框端到端与真实导入校验待验。范围与技术切片已按 `SCHEMA_VERSION = 69` 的当前代码逐项核对；此后代码已到 **84**（79 编译发布、80 长尾格式、82 合集、83 学习项目、84 阅读项目，81 为空号），四期迁移按 **85** 落地。13 个待定项须在对应工作包开工前拍板。
- **依据**：[README.md](README.md)（范围与出口）· [REQUIREMENTS.md](REQUIREMENTS.md)（P0/P1 与验收）· [TECHNICAL.md](TECHNICAL.md)（数据、协议、导出、MCP、插件、切片）· [三期开发计划](../phase-3-learning/PLAN.md)（接缝与验证门）· [PLUGIN_ARCHITECTURE.md](../../../PLUGIN_ARCHITECTURE.md)
- **本文回答**：谁先做、做到什么算完、什么时候能开工、哪些可以并行。范围与验收冲突时以 README 为准；接口与文件边界冲突时以本文为准；数据与协议细节以 TECHNICAL 为准。
- **估算口径**：1 名主程 + agent 协作的“人日”，量级估算（±30%），用于排并行和判断先后，不作为对外日期承诺。不含评审、等待三期出口签收、Windows/移动真机适配与商店审核。

## 1. 结论先行

- **P0 路径约 74.5 人日**：单人串行约 15 周；两条非 UI 线并行约 10–11 周。P1 另加约 13 人日，不阻塞出口。
- **关键路径是 S0 → S1 → S3 → S4**：数据层与合并内核（S1）不做完，局域网与 WebDAV 只能空转；导出、MCP、弱提醒、插件签名都不在关键路径上，可提前并行。
- **最高风险不是协议，而是写点漏接 outbox**：漏一个写点等于某一类修改永远不同步，而且不报错。S1-3 用“每个可同步写点 +1 断言”兜底，验收脚本同时输出写点清单。
- **第二风险是双实例测试与单实例插件冲突**：Tauri 单实例会让“开两个进程互相同步”的 E2E 直接失败。默认用 Rust 进程内双引擎 + 本地 HTTP 做集成测试；整机 E2E 只在显式测试开关或两台真机上跑（T3）。
- **插件签名是从零实现，不是接二期现成方案**：现状只有 `manifest_sha256`，信任档恒为 `tofu`（`plugins.rs:192`、`:664`）。S7 不依赖同步，是最早能开工的线之一。
- **Worker 不是安全沙箱**：只对 `verified` 发布者开放，能力仍经 broker，超时与连续崩溃自动禁用；不把它当“执行任意不可信代码”的通用环境（S8）。
- **四期 P0 只承诺桌面三平台**：Android / iOS 本期只保留“数据型插件导入”P1，不含同步 UI、后台同步与移动端配对，不计入四期出口。
- **同步关闭时必须零请求**：mDNS 广播、HTTP 监听、WebDAV 轮询都只在用户开启后启动；一期/二期的离线验收不得回退。

## 2. 开工前事实（2026-11-06 核对，迁移号按 2026-11-09 更新）

> 迁移号口径：本文及 TECHNICAL 中所有「migration 70 / migration 72 / v70 / 迁移 81」均指同一件事——四期同步迁移，当前编号为 **85**。代码已到 `SCHEMA_VERSION = 84`，81 是空号且不可补写（`migrate()` 只执行 `current < item.version`，见 §1 结论与 TECHNICAL §3）。

| # | 事实 | 证据 | 对计划的影响 |
|---|---|---|---|
| 1 | schema 当前为 84，没有同步相关表；四期统一新建 **migration 85**（70 文档格式、71 知识库查词索引、72–73 助手运行时、74–77 知识层、78 学习质量、79 编译发布、80 长尾格式、82 合集、83 学习项目、84 阅读项目已占用，81 空号） | `db.rs` 的 `SCHEMA_VERSION` 与 `MIGRATIONS` | S1-1 从零建表，不做 85 以后的分片迁移；本文其余「migration 70 / migration 72 / v70」按 85 理解 |
| 2 | 标注删除是硬删除，`deleted_at` 列存在但主列表与导出查询不过滤 | `db.rs:1405`、TECHNICAL §1.2 | 不改成软删；删除前写 `sync_tombstone` |
| 3 | 书签只有 `created_at`，没有更新时间与删除标记 | `db.rs:288` | migration 70 补列并回填 `created_at` |
| 4 | 关系表只有 `version / created_at`，没有 `updated_at` | `db.rs:422` | migration 70 补列并回填 |
| 5 | 设置删除是硬删除 | `db.rs:4490` | 删除传播走墓碑，不改读路径 |
| 6 | 没有 `device_id`、没有 `sync` 模块、没有单实例依赖 | 全仓检索；`Cargo.toml` 无 `tauri-plugin-single-instance` | S0-2 加依赖；S1 建设备身份；S3 接单实例 |
| 7 | 钥匙串只有 macOS 实现，其他平台直接返回“暂不支持” | `keychain.rs:172`、`:184`、`:196` | Windows/Linux 的 WebDAV 密码、同步身份、MCP token 是硬前置（T1） |
| 8 | 导出只能写文本，`ExportTarget.render` 返回 `string` | `export.ts:8`、`lib.rs:1417` | Obsidian zip 需要新增 `renderBinary` 与 `write_binary_file` |
| 9 | 插件锁文件 `version: 1`，只有 `manifestSha256`，`trust_tier` 恒为 `tofu` | `plugins.rs:180`、`:664` | S7 从零实现签名、信任分级与锁 v2 |
| 10 | `EXECUTION_SURFACES` 已声明 `worker`，运行时只加载 iframe | `packages/plugin-api/src/index.ts:405` | S8 新增执行面，不改 manifest 基础字段 |
| 11 | `main.rs` 只有 5 行，直接调用 `glossa_lib::run()` | `main.rs:1-5` | CLI / MCP 参数分流在 `main.rs` 做，命令实现放库内（L0 闸门） |
| 12 | `sync.provider` 与 `export.target` 槽位已存在 | `packages/plugin-api/src/index.ts:116`、`:137` | 不新增槽位；四期只注册内置实现或继续走 target |
| 13 | 设置键共 23 个，TS 与 Rust 各一份白名单 | `db.rs:3803`、`settings.ts:36` | 新增 `learning.reminder` 必须同批改两侧与测试清单 |
| 14 | 三期自动验收全绿，八条出口的人工/真机取证待执行 | [三期 README](../phase-3-learning/README.md) 状态行 | S0-1 先签收；S1 的共享文件改动等签收后再落 |
| 15 | 三期验收脚本曾硬断言 `SCHEMA_VERSION = 69` | `scripts/acceptance-phase3.sh:20` | 已随 migration 71 同批改为 `>= 69` 并通过；四期落地 72 后保持该写法即可 |
| 16 | 现有 HTTP 客户端 `ureq`、`zip`、`flate2`、`sha2`、`base64` 已在依赖 | `Cargo.toml:27-34` | registry / WebDAV / git tarball 不重复引整套栈 |
| 17 | 备份用 `VACUUM INTO` 快照整个数据库，恢复直接换库文件 | `backup.rs:358`、`backup.rs:564` | migration 70 后同步表会随备份走；S1-6 在恢复时重置同步身份与运行态 |

## 3. 总体节奏

```
S0 接缝与测试底座
 └─► S1 数据层与合并 ─┬─► S3 局域网与配对 ─► S4 WebDAV/调度/状态面板
                      ├─► S2 导出 target（并行）
                      ├─► S5 MCP / CLI（并行）
                      └─► S6 弱提醒（并行）
      S7 插件签名与来源（不依赖 S1）─► S8 Worker 执行面
```

| 阶段 | 目标 | 起跑条件 | 出口 | 人日 |
|---|---|---|---|---|
| S0 接缝与测试底座 | 基线、依赖、单实例开关、双引擎夹具骨架 | 三期自动验收绿；共享文件未被其他线占用 | v69 快照可恢复；`acceptance-phase4.sh` 骨架可跑；双引擎夹具可启动与清理 | 4 |
| S1 数据层与合并 | 变更可捕获、可合并、可收敛；删除不复活 | 三期八条出口签收；T1 已定 | v69→v81 升级与恢复通过；合并/删除/进度/设置用例全绿；备份恢复不克隆同步身份 | 13.5 |
| S2 导出 target | 三种格式可被目标工具导入；JSON 回导幂等 | S0-2 的二进制落盘命令合入；T10 已定 | 格式 fixture 通过；重复导入全部跳过 | 6 |
| S3 局域网与配对 | 两实例可发现、配对、拉取、续传 | S1-1/S1-3/S1-4 合入；T2/T3 已定 | 双引擎集成用例全绿；篡改/重放/撤销被拒 | 14.5 |
| S4 WebDAV 与状态面板 | 无局域网时可同步；失败可诊断；冲突可见 | S3-4 合入；T4/T5 已定 | WebDAV 夹具往返；断网恢复不丢队列；六态 UI 可用 | 10 |
| S5 MCP / CLI | 外部只读访问 wiki、笔记、掌握度 | S0-2 合入；T9 已定 | 五个工具、401/429、只读断言、审计通过 | 7 |
| S6 弱提醒 | 读取现有掌握度，提示正在变弱的概念 | S1-3 的实体依赖稳定；S0-2 合入；T12 已定 | 阈值/7 天/24h/暂停用例通过；不写掌握度 | 3.5 |
| S7 插件签名与来源 | 未签名被拒；升级可回滚；来源可追溯 | S0-1 完成；T6/T7/T11 已定 | 验签/公钥变更/锁迁移/回滚用例通过 | 9 |
| S8 Worker 执行面 | 第三方无 UI 插件隔离运行，崩溃不拖垮宿主 | S7-2 的 `verified` 分级可用；T8 已定 | 越权/超时/崩溃用例通过；宿主仍可用 | 7 |

P0 合计 74.5 人日。泳道代号：L0 内核/共享文件；L1 同步；L2 导出/MCP/提醒；L3 插件；L4 UI 集成。单人施工按波次串行，不按泳道并行。

## 4. 工作包

完成定义（DoD）统一为：代码 + 对应单测/契约测试 + 涉及决策时补 ADR + 不新增未开放 UI 入口 + 不改变一期/二期既有语义。“能演示”不算完成。

### S0 接缝与测试底座（4 人日，L0）

起跑条件：三期自动验收绿；`db.rs`、`lib.rs`、`main.rs`、`Cargo.toml` 无其他线占用。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S0-1 | 三期出口签收与基线快照 **（2026-11-09 部分完成）** | 八条出口的签收记录；v69 历史快照与当前 v84 基线（开工时按最新 `SCHEMA_VERSION` 重取）；标注/书签/掌握度/复习队列逐表行数；`runs/phase4-baseline/<日期>/` | 八条出口逐条有结论（通过/遗留/不涉及）；两个快照均可恢复且行数一致（v69 不可得，见 W0 备注） | 0.5 |
| S0-2 | 依赖、脚本与单实例注入点 | 同步/加密/单实例依赖与许可清单；`scripts/acceptance-phase4.sh` 骨架；`accept:phase4`；单实例只在 `run()` 注入 | `cargo check --features ai,local-infer` 通过；三期脚本的 schema 断言改为 `>= 69` 且仍绿；同步关闭时无监听 | 1 |
| S0-3 | 双实例测试夹具 | Rust 进程内双引擎骨架、临时数据目录、本地 HTTP 端口分配、固定时钟 | 两个引擎可启动、隔离、清理；不依赖 Tauri 窗口；端口冲突可重试；配对/拉取用例在 S3-6 补齐 | 1.5 |
| S0-4 | 安全与测试决策落档 | keyring 方案、单实例/E2E 开关、空间密钥生命周期的 ADR | T1/T3/T5 有默认值与失效条件；决策写入 `docs/adr/` | 1 |

S0 出口（全部满足才进 S1/S3）：

- v69 历史快照与当前 v84 基线快照均可恢复；v69→v85 升级夹具已就位（迁移本身在 S1-1）。
- `bash scripts/acceptance-phase4.sh` 能跑通骨架并明确“尚无出口证据”。
- 双引擎夹具可重复启动与清理；真正的配对/拉取验收在 S3-6。
- 一期/二期/三期验收脚本仍全绿；`git diff tauri.conf.json` 为空。

### S1 数据层与合并内核（13.5 人日，L1；共享文件由 L0 合入）

起跑条件：S0-1 完成；T1 已定；`db.rs` 由 L0 独占。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S1-1 | migration 85（原计划 70） | `bookmarks` 补 `updated_at/deleted_at`；`relations` 补 `updated_at`；`sync_meta/outbox/base/tombstone/peer/conflict/parked/journal`；索引与回填。注意：70–84 已分别被文档格式、知识库查词、助手运行时、知识层、学习质量、编译发布、长尾格式、合集、学习项目与阅读项目占用，81 为空号；同步实际使用 85，开工前核对 `db.rs` 当前版本 | v84 基线快照升级到 85 后逐表行数一致；旧版本打开新库提示升级；迁移顺序与回滚测试通过 | 3 |
| S1-2 | HLC、设备身份与钥匙串 | `sync/hlc.rs`；`device_id` 生成与持久化；`sync_meta`；钥匙串跨平台存取 | 同毫秒递增、时钟回拨、观察远端、重启恢复、字典序用例通过；macOS 实跑，Windows/Linux 至少单测覆盖 | 2 |
| S1-3 | 实体注册表与变更捕获 | `sync/records.rs`；`record_change`；全部可同步写点接入；删除墓碑；导入路径去重 | 每个写点后 outbox 恰好 +1；远端应用不写 outbox；重复导入不产生变更；书删除不产生同步墓碑 | 3 |
| S1-4 | 合并内核与冲突 | `sync/merge.rs`；三路字段合并；无基线保守冲突；墓碑优先；进度取最大 | 单边改、双边改不同字段、双边改同字段、无基线、删除 vs 修改、墓碑防复活全绿 | 2.5 |
| S1-5 | parked、范围、白名单与清理 | `apply_parked`；范围开关过滤；设置同步白名单；outbox/墓碑/冲突/parked 按 TECHNICAL §3.8 保留期清理；`sync_journal` | 书不在本机入 parked、导入后重放、重复重放幂等；白名单内外正确；各表保留期正确且不误删活记录 | 2 |
| S1-6 | 备份/恢复与同步身份隔离 | 恢复后置 `sync_meta.device_id` 为新值、`hlc_last` 归零、`enabled=0`；清空 `sync_outbox/base/conflict/parked/journal/peer`；保留业务数据与墓碑；清同步钥匙串条目；scrub 失败走现有恢复回滚 | 备份→恢复到另一库：device_id 变化、同步关闭、运行态表为空、业务行数与墓碑不变；同机恢复也需重新配对；scrub 异常可回滚 | 1 |

S1 出口：

- 双内存库的合并/删除/进度/设置用例全绿。
- `SCHEMA_VERSION = 85`；三期验收脚本 schema 断言已放宽并通过。
- 写点清单有测试覆盖；写点新增时验收脚本能提示未登记。
- 备份恢复后不沿用备份里的 `device_id`、outbox、基线、peer 与冲突；同步默认关闭，需重新配对。
- 同步关闭时启动流程不创建监听、不广播、不发起请求。

### S2 导出 target（6 人日，L2，可并行）

起跑条件：S0-2 的 `write_binary_file` 命令已合入（2026-11-08）；T10 已定。旧第三方 target 只实现 `render` 仍可用。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S2-1 | 导出契约与二进制落盘 | `ExportTarget` 增加 `binary/renderBinary/stats`；`write_binary_file`；`.partial` 原子写；64 MiB 上限 | 旧 target 不受影响；二进制落盘成功；超限、相对路径与目录穿越被拒 | 1.5 |
| S2-2 | Anki CSV **（2026-11-08 完成）** | `export_formats.rs`；指令行；三列；HTML 与 CSV 转义；标签 | 逗号/引号/换行/中文 fixture 全部通过；无标注时仍合法（4 例通过） | 1 |
| S2-3 | Obsidian zip **（2026-11-08 完成）** | 章节分文件；frontmatter；`_index.md`；重名后缀；deflate UTF-8 | zip 条目与 frontmatter 快照通过；不打包图片（4 例通过） | 1.5 |
| S2-4 | Readwise CSV | 固定列映射；`Location` 优先稳定页；ISO 时间；空书名兜底 | 用真实导入页校验一次表头；缺书名不静默丢行 | 0.5 |
| S2-5 | 统计、入口与 JSON 回导 **（2026-11-09 完成，真实对话框端到端待验）** | `export_stats`；`ExportDialog` 统计与提示；笔记面板与书库入口；JSON 往返 | 两处入口一致；重复导入全部跳过；缺书提示数量 | 1.5 |

S2 出口：三种格式 fixture 通过；JSON 往返幂等；导出不改变本地数据；导出失败不产生半截文件。

### S3 局域网与配对（14.5 人日，L1 + L4）

起跑条件：S1-1/S1-3/S1-4 合入；T2/T3 已定。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S3-1 | HTTP 服务与加密帧 | `tiny_http` 服务；`/v1/hello`、`/v1/status`、`/v1/changes`；XChaCha20-Poly1305；nonce 重放表；大小与时间窗 | 篡改、重放、超窗请求被拒；响应不含明文实体名 | 2 |
| S3-2 | mDNS 发现与手动连接 | `mdns-sd`；TXT 仅设备名/平台/端口；端口占用回退；手动 IP:端口 | 双引擎可发现；mDNS 关闭时手动连接可用；未配对请求 401 | 2 |
| S3-3 | SPAKE2 配对与密钥 | 6 位码；5 分钟 TTL；5 次锁定；身份交换；空间密钥分发；指纹；撤销 | 错码/过期/超次被拒；配对后双方可解密；撤销后互不拉取 | 3 |
| S3-4 | 拉取、游标与全量重同步 | 每对端游标；500 条分页；同记录取 MAX(HLC)；`410` 快照 | 双实例拉取收敛；中断后续传；老游标触发全量且不删本地 | 2 |
| S3-5 | 单实例与应用生命周期 | `tauri-plugin-single-instance`；启动/暂停/退出；同步开关 | 第二实例只聚焦已有窗口；关闭同步后无监听与重试 | 1 |
| S3-6 | 双引擎集成用例 | 冲突、删除、离线队列、断点、重复包、全量、撤销 | 七类用例全绿；测试可并行且不抢端口 | 3 |
| S3-7 | 设备管理与撤销 UI | 设置页设备列表、配对码、指纹、撤销、手动 IP | 撤销后双方停止；UI 状态与后端一致 | 1.5 |

S3 出口：两临时实例可发现/配对/同步；篡改与重放被拒；撤销生效；断点续传不丢队列。

### S4 WebDAV、调度与状态面板（10 人日，L1 + L4）

起跑条件：S3-4 合入；T4/T5 已定；UI 波次由 L4 独占组件目录。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S4-1 | WebDAV 客户端 | PROPFIND/MKCOL/GET/PUT/DELETE；HTTPS 限制；临时名 + MOVE 退化；阶段化诊断 | 本地 WebDAV 夹具往返；无 MOVE 仍可工作；错误能定位到 DNS/TLS/认证/权限 | 3 |
| S4-2 | 空间密钥、包与轮换 | 包加密与 AAD 路径；设备目录布局；90 天清理；撤销轮换与离线提示 | 服务端只见密文；撤销后旧设备解不开新包；离线对端显示等待密钥更新 | 2 |
| S4-3 | 调度、重试与可观测 | 状态机；启动 5s/变更 3s 防抖；5s→15m 退避；`sync_status`；`sync_journal` | 失败不影响本地读写；暂停立即生效；日志不含正文 | 2 |
| S4-4 | 同步 UI 与冲突处理 | 设置页数据与同步；六态浮层；冲突逐字段两版；范围开关；立即同步/暂停/重试 | 未开启/未配对/已配对/同步中/冲突/失败六态齐全；冲突选择后收敛 | 2.5 |
| S4-5 | WebDAV 夹具与恢复用例 | 本地 WebDAV server fixture；断网脚本；410 用例 | 往返、断网续传、全量重同步通过 | 0.5 |

S4 出口：本地 WebDAV 夹具可往返；断网恢复不丢队列；冲突可见可选择；关闭同步后本地数据完整。

### S5 MCP / CLI（7 人日，L2，可并行）

起跑条件：S0-2 合入；T9 已定；`main.rs` 由 L0 合入参数分流。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S5-1 | CLI 入口与只读连接 | `main.rs` 参数分流；`--data-dir`；三平台目录；`SQLITE_OPEN_READ_ONLY` + `query_only`；不执行迁移 | `glossa list --data-dir` 可读；库版本不符提示先启动应用；不创建/修改数据库 | 1.5 |
| S5-2 | 五个只读工具 | `glossa_list_books / search_annotations / get_wiki / get_mastery / due_reviews`；来源字段；LIKE 转义；条数上限 | 工具快照通过；每条结果带来源；无写工具；无任意 SQL | 2.5 |
| S5-3 | stdio JSON-RPC | `initialize / tools/list / tools/call / ping`；stdout 只走协议 | 未初始化拒绝调用；错误走 JSON-RPC；日志只落 stderr/文件 | 1 |
| S5-4 | 本地 HTTP、token 与限流 | 只绑 127.0.0.1；Host 校验；Bearer；401/429；无 CORS | 无 token/错 token 401；60 次/分钟 429；浏览器页面读不到响应 | 1.5 |
| S5-5 | 审计与设置入口 | `mcp-audit.jsonl`；5 MiB×3 轮转；token 生成/重置 | 不落 query 原文；写失败不影响调用；重置后旧 token 立即失效 | 0.5 |

S5 出口：stdio 五个查询可用；HTTP 鉴权与限流正确；只读断言通过；审计可查且不含笔记正文。

### S6 弱知识提醒（3.5 人日，L2 + L4，可并行）

起跑条件：S1-3 的实体同步稳定；S0-2 合入；T12 已定。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S6-1 | `peek_mastery` 抽取 | 纯计算函数；`recompute_mastery` 复用；不写库 | 同一证据序列结果一致；提醒路径不写 `mastery`、不软删队列 | 1 |
| S6-2 | 候选、排序与频控 | 阈值 30/40/50；7 天去重；24h 频控；每日上限；`learning.reminder` 本机历史；TS 联合类型与 Rust `SETTING_KEYS`/测试清单同批 | 边界用例通过；关闭开关不计算；清理 30 天前历史；两侧键集合一致 | 1 |
| S6-3 | 学习页卡片与设置 | `WeakConceptsCard`；聚焦复习参数；设置项 | 四态 UI 齐全；点击进入回顾不重置 FSRS；失败不影响今日回顾 | 1.5 |

S6 出口：阈值/7 天/24h/暂停用例通过；提醒只读；与复习队列上限分开计算且界面说明清楚。

### S7 插件签名与来源（9 人日，L3 + L4，可并行）

起跑条件：S0-1 完成；T6/T7/T11 已定；`plugins.rs` 由 L3 独占，命令注册由 L0 合入。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S7-1 | 签名格式与验签 | `signature.json`；`contentDigest`；Ed25519 验签；字段与长度上限 | 成功/失败/摘要不符/超长夹具通过；签名覆盖 `id@version` | 2.5 |
| S7-2 | 信任库与分级 | `plugin-trust.json` 原子写；`verified/new-publisher/dev/rejected`；公钥变更提示 | 首次发布者需确认；公钥变更按新发布者；失败清理暂存 | 1.5 |
| S7-3 | 锁 v2、迁移与回滚校验 | 锁 v1 读兼容；首次写升级 v2；`previousVersion`；回滚验签 | v1 可读；升级不丢旧版；回滚拒绝已撤销发布者 | 1.5 |
| S7-4 | registry 来源 | 索引拉取；版本选择；包下载；sha256 与签名；超时与大小上限 | 索引 2 MiB/包 50 MiB/10s+60s；坏索引给出原因 | 1.5 |
| S7-5 | git 固定 commit 来源 | `git+https://…@<40 位>`；tarball；不跟随分支；不执行仓库脚本 | 分支引用拒绝；包内必须签名；commit 固定可复现 | 1 |
| S7-6 | 安装 UI 与升级确认 | 安装前展示名称/版本/发布者/权限/来源/指纹；升级二次确认；失败回滚提示 | 正式构建不提供未签名安装入口；升级不静默替换；回滚可用 | 1 |

S7 出口：未签名、签名不符、发布者不在信任列表均被拒；新发布者需确认；升级失败可回滚。

### S8 Worker 执行面（7 人日，L3）

起跑条件：S7-2 的 `verified` 分级可用；T8 已定。

| ID | 工作包 | 产出 | 验收 | 人日 |
|---|---|---|---|---|
| S8-1 | 隐藏窗口与引导页 | `plugin_worker.rs`；保留路径 `__worker.html`；按 `entry` 创建 Worker；无 UI 贡献校验 | worker 插件可加载；宿主页不注入插件脚本；Windows 未验证前隐藏入口 | 2 |
| S8-2 | 消息桥与 broker 代理 | `postMessage` 能力请求；Rust broker 权限/速率/审计；结果回传 | 越权拒绝；不回传宿主对象；审计可查 | 2 |
| S8-3 | 生命周期、超时与崩溃 | 加载 10s；调用 15–60s；连续 2 次崩溃自动禁用；销毁与回滚 | 死循环/崩溃后宿主仍可用；插件可单独禁用 | 1.5 |
| S8-4 | Worker 测试与夹具 | 越权、超时、死循环、禁用后不再加载 | 四类用例通过；禁用后重启不加载 | 1.5 |

S8 出口：Worker 插件越权被拒且不影响宿主；崩溃不拖垮应用；可单独禁用与回滚。

### P1（约 13 人日，按序取舍，不阻塞出口）

| ID | 工作包 | 内容 | 人日 |
|---|---|---|---|
| P1-1 | 同步通知与诊断导出 | 失败原因打包、状态通知、日志摘要 | 1.5 |
| P1-2 | 导出预览与模板 | 前 20 条预览、列配置、模板保存 | 1.5 |
| P1-3 | 助手多步任务与主动提醒 | 跨书对照/学习计划、预算预估、可中止；提醒默认关 | 3 |
| P1-4 | 插件市场 | 索引浏览、更新与批量升级、举报下架 | 3 |
| P1-5 | 移动端数据型插件导入 | 同一 manifest，按 `platforms` 过滤，不走 UI 执行面 | 2 |
| P1-6 | Anki `.apkg` / Obsidian 图片附件 | 排 P1 末位，按需再评估；不做不影响出口 | 2 |

## 5. 并行安排

并行上限：最多 2 条非 UI 施工线；L0 的共享文件批次是串行闸门，批次合并时其他线暂停改共享文件。新增界面（同步面板、冲突处理、设备管理、插件安装确认）由 L4 独占 `apps/desktop/src/components`；导出入口与弱提醒卡片这类既有组件接线由 L2 在 L4 的组件契约下改，不另起组件目录。

四期 README 的开工前置仍是“三期出口条件满足”。W0 的三件事都属于不改变现有行为的准备；S1 及任何共享文件改动必须等 S0-1 签收后再落。

| 波次 | 进行中 | 交接与说明 |
|---|---|---|
| W0 | S7-1 纯验签 **已完成**；S2-1 契约与二进制落盘 **已完成**；S2-2 Anki CSV **已完成**；S2-3 Obsidian zip **已完成**；S2-4 Readwise CSV **已完成**；S2-5 统计/入口/JSON 回导 **已完成**；S0-2 脚本骨架与依赖清单 **部分完成**；S0-1 v84 基线快照与签收底稿 **部分完成（八条出口待人工签收）** | 11-09 批次（S2-4/S2-5）在工作树、未提交；这些工作包未碰 `db.rs`；Readwise 真实上传仍待验；v69 历史快照缺失 |
| W1 | L0 S0-2/S0-3/S0-4；L1 S1-1；L2 S2-2/S2-3/S2-4（均已提前完成） | 迁移由 L0 合入；S0-3 双引擎夹具先于 S3 |
| W2 | L0 共享批次（迁移注册、命令注册）；L1 S1-2/S1-3；L3 S7-2/S7-3 | 写点捕获与信任库并行；共享文件只在 L0 批次改 |
| W3 | L1 S1-4/S1-5/S1-6；L2 S5-1 | S5-1 的参数分流由 L0 合入 `main.rs`；S1-6 的恢复入口由 L0 合入；S2-5 统计、两处入口与 JSON 回导已于 2026-11-09 提前完成，真实对话框端到端待验 |
| W4 | L1 S3-1/S3-2；L3 S7-4/S7-5 | 发现与配对骨架先于 UI；registry/git 来源收尾 |
| W5 | L1 S3-3/S3-4；L2 S5-2/S5-3 + S6-1/S6-2 | 配对与拉取是同步关键路径；MCP 工具与弱提醒并行 |
| W6 | L1 S3-5/S3-6；L2 S5-4/S5-5；L4 S3-7 + S4-4 + S6-3 | UI 只接已稳定的 `sync_status`、设备列表与冲突读取 |
| W7 | L1 S4-1/S4-2/S4-3；L3 S8-1/S8-2；L4 S7-6 | WebDAV 夹具先于状态面板联调；Worker 只做加载与越权拒绝 |
| W8 | L1 S4-5 收尾；L3 S8-3/S8-4；L4 S4-4/S6-3 收尾与全局回归 | 不开新 P0；只修集成问题 |
| W9 | 九条出口逐条取证；P1 按优先级 | 真机/双设备项单独排，不算自动通过 |

单人施工顺序：S0 → S1 → S3 → S4 → S2 → S5 → S6 → S7 → S8。先打通同步关键路径，再做可并行的低风险模块。

### 5.1 W0 三件事与进度

| 事项 | 产出 | 为什么不受阻 | 边界 |
|---|---|---|---|
| S0-1 三期出口签收与基线快照 **（2026-11-09 部分完成：v84 快照与签收底稿）** | 签收记录、v69 历史快照与当前 v84 基线、逐表行数（开工时按最新 `SCHEMA_VERSION` 重取） | 只读检查与备份，不改共享文件 | 不写 migration 85 |
| S2-1 的 TS 契约与 fixture **（2026-11-08 完成契约部分）** | `export-contract.ts`：`binary/renderBinary/stats`、`renderExportPayload`、`encodeBase64`、64 MiB 校验；Rust `write_binary_file` + `.partial` 原子写 | 纯 TS/新文件为主，`lib.rs` 只加命令 | 三种格式 fixture 在 S2-2–S2-4；旧 target 行为不变 |
| S7-1 纯验签模块 **（2026-11-08 完成）** | `plugin_trust.rs`：`contentDigest`、Ed25519 `verify_strict`、字段与长度上限、`id@version` 覆盖；9 例单测 | 新模块，不接 `plugins.rs` | 不改安装流程；不写信任库 |

S7-1 落地备注：

- 依赖新增 `ed25519-dalek = "2"`（锁定 2.2.0；BSD-3-Clause，纯 Rust，`default-features = false`），只用于验签，不做密钥生成。
- `contentDigest` 在 Rust 侧按契约重算，不信任包内自报值；`signedAt` 只做区间检查，不引入日期库。
- 入口 `verify_package(manifest_bytes, id, version, files, signature_json, now_epoch)`；`now_epoch` 由调用方注入，便于测试固定时钟。
- 未做：信任库、锁 v2、安装/回滚接入（S7-2/S7-3），以及夹具签名包（需先定 T7 的公钥分发方式）。

S2-1 落地备注：

- `ExportTarget` 从 `export.ts` 拆到 `export-contract.ts`，旧 target 只实现 `render` 仍然可用；`binary: true` 时必须提供 `renderBinary`，否则生成内容时明确报错。
- 宿主只多一条分支：文本走 `write_text_file`，二进制编码后走 `write_binary_file`；两侧都限制 64 MiB。
- `write_binary_file` 校验绝对路径、拒绝 `..`、父目录必须存在，先写 `<文件名>.partial` 再原子重命名；失败清理半截文件。
- 未做：三种格式 fixture（S2-3/S2-4）、二进制导出端到端 UI 取证；`stats()` 确认对话框已在 S2-5 接线。

S0-1 落地备注（2026-11-09）：

- 新增 `scripts/baseline-phase4.sh`：用 `sqlite3 .backup` 对当前库取只读一致性快照，写 `baseline.sqlite3`/`baseline.json`/`baseline.md`，并自动校验 `PRAGMA integrity_check`、schema 版本与逐表行数；默认输出 `runs/phase4-baseline/<日期>/`。
- 当前 v84 基线：`books 5 / chapters 233 / annotations 0 / bookmarks 0 / reading_progress 5 / learning_projects 1 / projects 5 / settings 15`，快照 SHA-256 见清单；八条出口的自动证据与人工待办整理在 `runs/phase4-baseline/20261109/exit-signoff.md`。
- 遗留：现有最早备份只到 schema 2，**v69 历史快照无法补造**；S1-1 升级验证改为「当前 v84 快照 → 85」。八条出口的人工/真机签收仍需用户执行，S1 共享文件改动继续等签收。

S2-2 落地备注：

- `export_formats::render_anki_csv` 复用 `export::export_rows` 取数，不改 JSON/Markdown 语义；宿主命令 `render_export(format = "anki")` 只返回文本，落盘仍走 S2-1 的 `write_text_file`。
- 输出含 `#separator:Comma`、`#html:true`、`#tags column:3` 与 `Front,Back,Tags` 表头；正文字段做 HTML 转义并把换行转 `<br>`，含逗号/引号/换行的字段按 CSV 规则加引号并双写内部引号。
- 标签形如 `glossa::<slug> type::<kind> color::<color>`，`slug` 保留中文、标点折叠为 `-`；无标注时仍输出指令行、表头与一行 `暂无标注,,`。
- 未做：真实 Anki 导入验证（需人工一次）。Anki target 已于 S2-5 接入共享导出对话框。

S2-3 落地备注：

- `render_obsidian_zip(conn, book_id, date_label, generated_at)` 生成 zip 字节：根目录 `Glossa-<日期>/`，`_index.md` 汇总书名、作者、标注/含笔记数、各章节链接；每书每章一个 Markdown。
- frontmatter 顶层含 `title/author/chapter`，`annotations:` 列表逐条保留 `annotationId/cfi/stablePage/type/color/createdAt/updatedAt`；正文为引用块原文与可选批注，标注间用 `---` 分隔。
- 章节名按 `section` 顺序分组；空章节落 `未分章.md`；章节与书籍目录重名时追加 `-2`、`-3`；文件名与 zip 条目均为 UTF-8，deflate 压缩，不打包图片。
- 时间戳用自带 `civil_from_days` 转 ISO，不引入日期库；`render_export(format = "obsidian")` 返回 base64 与条数，前端 `decodeBase64` 后走 `write_binary_file`。
- 未做：Obsidian 真实打开验证。`stats()` 统计确认对话框已于 S2-5 落地。

S2-4 落地备注：

- `render_readwise_csv(conn, book_id)` 输出固定 8 列（`Highlight,Title,Author,URL,Note,Location,Highlighted at,Category`），返回（内容、导出行数、跳过行数）；复用 `export::export_rows` 取数与 Anki 的 CSV 转义。
- `Location` 优先 `stable:<page>`，非 PDF 书回落 CFI；`Highlighted at` 取 `created_at` 的 ISO 8601 UTC；`Category` 固定 `books`；`Note` 保持纯文本，不做 HTML 转义。
- 书名缺失时用 `books.file_name` 兜底；两者都为空则跳过该行并计入 `skipped`，由 `render_export` 返回，前端 toast 显示跳过条数。
- 前端注册 `export.readwise` target 并用 `renderWithCount` 取得精确条数；笔记面板提示 Readwise 不含类型与颜色。
- 未做：T10 真实导入页列名核对、真实 Readwise 上传验证。

S2-5 落地备注（统计与入口部分）：

- `export::export_stats` + 命令 `export_stats(bookId?)`：单书 `books = 1`，全库按有标注的书去重；`from/to` 取 `created_at` 最值，无标注为 `null`；缺书返回错误。
- `reveal_export_file(path)` 要求绝对路径且文件存在，只打开父目录；非桌面端前端直接空操作。
- 新增共享 `ExportDialog`：统计摘要、日期范围、笔记原文警告、格式单选、结果视图（条数/跳过数/路径/打开所在文件夹）；阅读器笔记面板传当前书，书库 HeaderMenu「导出全库标注」传 `null`。
- JSON 回导：阅读器笔记面板与书库「更多操作 → 导入 JSON 标注」共用 `importAnnotations`，导入后刷新并提示导入/跳过/缺书条数；`json_export_round_trips_and_reimport_is_idempotent` 覆盖首次全部导入、二次全部跳过。
- 验证：Rust `export::tests::` 7 例；桌面 TS 96 例；`acceptance-phase4.sh` 9/7/11 通过。
- 未做：真实 Tauri 保存/导入对话框端到端、真实 Readwise 上传（出口 5 的实机证据仍待补）。

### 5.2 依赖与许可清单（S0-2 增量）

| 依赖 | 版本 | 许可 | 用途 | 状态 |
|---|---|---|---|---|
| `ed25519-dalek`（含 `curve25519-dalek 4.1.3`、`ed25519 2.x`） | 2.2.0 | BSD-3-Clause | S7-1 插件包验签 | 已引入 |
| 同步传输 / 加密 / 单实例依赖 | 待定 | 待定 | S1/S3/S4 | 等 T1/T3/T5 拍板后补；`tauri-plugin-single-instance` 预期 MIT/Apache-2.0 |

## 6. 文件所有权

| 路径 | 所有者 | 规则 |
|---|---|---|
| `apps/desktop/src-tauri/src/db.rs`、`lib.rs`、`main.rs`、`Cargo.toml` | L0 | 只有 L0 改；其他线提交迁移/注册清单；每批合并前跑一期/二期/三期回归 |
| `apps/desktop/src-tauri/src/sync/*` | L1 | 同步引擎、HLC、合并、传输、WebDAV、状态 |
| `apps/desktop/src-tauri/src/backup.rs` | L1 出 scrub/重置函数，L0 合入恢复流程 | 不改备份 zip 格式与现有回滚语义 |
| `apps/desktop/src-tauri/src/export_formats.rs`、`export.rs` | L2 | 导出内容生成；不改 JSON 现有语义 |
| `apps/desktop/src-tauri/src/mcp/*` | L2 | JSON-RPC、工具、审计 |
| `apps/desktop/src-tauri/src/plugin_trust.rs`、`plugins.rs`、`plugin_worker.rs` | L3 | 签名、信任、来源、Worker；安装命令由 L0 注册 |
| `apps/desktop/src-tauri/src/learning.rs` | L2（S6）/ L0 | S6 只抽 `peek_mastery`，不改掌握度公式 |
| `packages/plugin-api` | L0 | 不新增槽位；`worker` 已声明，本期不改契约结构 |
| `apps/desktop/src/lib/{export,settings,api,plugin-install}.ts` | L0/L2/L3 | 类型与 API 包装由对应线提交，L0 合入；设置键由 L0 统一改 |
| `apps/desktop/src/components/sync/*` | L1 → L4 | L1 出状态与冲突接口；L4 接 UI |
| `apps/desktop/src/components/learning/WeakConceptsCard.tsx` | L2 → L4 | L2 出逻辑与 fixture；L4 接入学习页 |
| `apps/desktop/src/components/plugins/*`、`SettingsPage.tsx` | L3 → L4 | L3 出安装确认；L4 统一装配 |
| `apps/desktop/src/components/NotesPanel.tsx`、`LibraryToolbar.tsx` | L4 | 导出入口由 L4 接，L2 只提供 target 列表 |
| `scripts/acceptance-phase4.sh`、根 `package.json` | L0 | 新增脚本；不改一期/二期/三期脚本语义（schema 断言放宽除外） |
| `tauri.conf.json`、CSP | L0 | 本期预期零改动；如必须改，单独评审并补取证 |
| `packages/ui` | 不新建 | 继续空占位；四期 UI 落 `apps/desktop` |

## 7. 待定项：默认值与决策点

不阻塞 W0，但不能拖过对应工作包开工。

| 编号 | 事项 | 默认建议 | 必须定在 | 不定的后果 |
|---|---|---|---|---|
| T1 | 钥匙串三平台实现 | 保留 macOS Security.framework 现有实现；Windows/Linux 用 `keyring`，同一 trait 两套测试 | S1-2 开工前 | Windows/Linux 的 WebDAV 密码、同步身份、MCP token 无处存 |
| T2 | 同步传输默认后端 | 局域网优先，WebDAV 兜底；同一时刻只启用一个；切换不清空队列 | S3-1 开工前 | 两套后端同时跑，游标与密钥语义混乱 |
| T3 | 双实例测试方式 | Rust 进程内双引擎 + 本地 HTTP；整机 E2E 用显式环境开关跳过单实例 | S0-3 开工前 | 自动化测试被单实例插件挡住，冲突/续传只能人工碰运气 |
| T4 | 冲突“两边都留”的预览 | 只读拼接预览 + 两版对照，不提供编辑器 | S4-4 开工前 | 冲突 UI 复杂度失控，且容易改写原文 |
| T5 | 空间密钥轮换与离线补发 | 撤销即轮换；离线对端显示“等待密钥更新”，下次与在线设备连接时补发；旧数据不回收 | S4-2 开工前 | 被撤销设备仍能解密 WebDAV 新包 |
| T6 | 正式构建是否开放本地 zip 安装 | 不开放；正式构建只走 registry / git，本地 zip 仅开发构建；README 的 P0 来源描述同批改为“registry / git” | S7-6 开工前 | 需求文档与技术文档口径冲突，验收时无法判定 |
| T7 | registry 默认索引与签名 | 本期不设默认地址，用户手填 URL；不要求索引签名，插件包签名强制 | S7-4 开工前 | 无默认源时可能做成“假市场”，或把索引信任误当包信任 |
| T8 | Worker 的 Windows 可用性 | 先开 macOS/Linux；Windows WebView2 真机验证前隐藏入口，不承诺可用 | S8-1 开工前 | Windows 用户看到入口但加载失败 |
| T9 | MCP HTTP 的启动方式 | 本期只支持独立进程 `glossa --mcp-http`；设置页内置服务推迟 P1 | S5-4 开工前 | 进程内服务与单实例、端口、权限边界纠缠，扩大 P0 |
| T10 | Readwise 列名与格式 | 以当前真实导入页为准校验一次；变更只改表头映射 | S2-4 开工前 | 导出文件无法直接导入 |
| T11 | 插件锁 v1 的信任语义 | 读 v1 视为 `dev/tofu`，首次写入升级 v2；不静默提升为 `verified` | S7-3 开工前 | 旧插件被误标为已验证 |
| T12 | 弱提醒与复习上限的关系 | 独立上限（3/5/10），不与 `learning.review` 的每日复习条数共用 | S6-2 开工前 | 两个入口互相挤占，用户无法解释今天为何少 |
| T13 | 备份恢复后的同步身份 | 视为新设备：重生成 `device_id`、清运行态表与同步密钥、同步置为关闭，用户重新配对；备份 zip 格式不变 | S1-6 开工前 | 换机恢复后两台设备同 `device_id`，HLC、游标与 peer 记录互相污染，冲突判定失真 |

T1 同时是桌面三平台全功能的前置：API Key 也走同一套钥匙串，Windows/Linux 不补齐时 AI 供应商 Key 无处存（2026-11-07 平台口径，见 [总纲差异登记 10](../README.md)）。

## 8. 出口条件映射

| 四期出口（README） | 主责阶段 | 验收方式 | 证据落点 |
|---|---|---|---|
| 1 冲突不静默覆盖 | S1-4、S3-6、S4-4 | 合并用例 + 双引擎冲突用例 + 两真机交替编辑 | `runs/phase4-acceptance/<日期>/conflict/` |
| 2 删除不复活 | S1-3、S1-4、S3-6 | 墓碑/删除 vs 修改用例 + 真机离线删除 | 单测输出 + 真机记录 |
| 3 同步中断可续传 | S3-4、S4-3 | 分页中断、断网恢复、退避用例 | `runs/phase4-acceptance/<日期>/resume/` |
| 4 导出关键字段不丢 | S2-2/S2-3/S2-4 | 三格式字段快照 + 目标工具真实导入 | 快照文件 + 导入截图 |
| 5 JSON 可回导且幂等 | S2-5 | 清空后导入、重复导入 | 往返测试输出 |
| 6 MCP/CLI 只读与鉴权 | S5-2/S5-3/S5-4/S5-5 | 五个工具、401/429、只读断言、审计 | 工具快照 + 审计样例 |
| 7 本地数据所有权 | S4-4、S1-5 | 关闭同步后本地完整性、撤销设备不回收 | 关闭前后行数/哈希比对 |
| 8 插件签名与回滚 | S7-1–S7-6 | 未签名/签名不符/新发布者/升级回滚 | 夹具包 + 安装记录 |
| 9 Worker 隔离 | S8-1–S8-4 | 越权、超时、崩溃、单独禁用 | 用例输出 + 真机稳定性记录 |

### 8.1 需求到工作包

| 需求 | 优先级 | 工作包 | 备注 |
|---|---|---|---|
| F-SY-01 多端同步 | P0 | S1、S3、S4 | 局域网优先，WebDAV 兜底 |
| F-SD-07 导出 target | P0 | S2-1–S2-5 | Anki/Obsidian/Readwise/JSON |
| F-SD-09 MCP/CLI | P0 | S5-1–S5-5 | 只读、本地鉴权、审计 |
| F-RV-03 弱知识提醒 | P0 | S6-1–S6-3 | 只读掌握度，不新建模型 |
| 插件受信分发 | P0 | S7-1–S7-6 | 签名、信任、来源、锁 v2 |
| Worker 执行面 | P0 | S8-1–S8-4 | 能力仍走 broker |
| 冲突处理 | P0 | S1-4、S3-6、S4-4 | 字段级合并、墓碑、HLC |
| 同步状态面板 | P0 | S4-3/S4-4 | 出口 3/7 需要失败原因与待处理冲突可见 |
| 导出预览/模板 | P1 | P1-2 | 不阻塞出口 |
| 插件市场 | P1 | P1-4 | 不阻塞出口 |
| 移动端数据型插件导入 | P1 | P1-5 | 只数据型，不含同步 UI |
| 助手多步任务/主动提醒 | P1 | P1-3 | 默认关 |

## 9. 验证与合并门

每个工作包合并前：

```bash
npm run typecheck
npm test
cd apps/desktop/src-tauri && cargo test --features ai,local-infer
node scripts/check-boundaries.mjs
```

每个阶段 gate 额外跑：

```bash
bash scripts/acceptance.sh            # 一期出口不回退
bash scripts/acceptance-phase2.sh     # 二期出口不回退
bash scripts/acceptance-phase3.sh     # schema 断言已是 >= 69；四期保持不写死
bash scripts/acceptance-phase4.sh     # S0-2 起提供，按阶段增量
```

合并门：

- 同步关闭时零请求：不监听端口、不广播 mDNS、不轮询 WebDAV；一期离线抓包仍为零。
- 一期/二期/三期验收全绿；`git diff tauri.conf.json` 为空（如需改 CSP，单独评审并补取证）。
- 不新增槽位；`sync.provider` 与 `export.target` 按现有契约使用。
- MCP/CLI 只读：代码中不出现写 SQL、不注册写工具；审计不落笔记正文。
- 导出失败不产生半截文件；JSON 回导不覆盖已存在记录。
- 插件正式构建只放行 `verified`；Worker 只对 `verified` 开放；回滚可验签。
- 每个可同步写点有 outbox 断言；新增写点未登记时验收脚本失败。
- 移动端三端仍可编译；同步/Worker 相关代码如不兼容移动，按平台 `cfg` 排除并在计划中登记。

## 10. 风险与回退

| 风险 | 触发信号 | 对策 |
|---|---|---|
| 写点漏接 outbox | 某类修改不同步且无报错 | S1-3 写点清单 + 每点 +1 测试；验收脚本扫描写点 |
| 双实例测试与单实例冲突 | E2E 只能开一个窗口 | T3：进程内双引擎；E2E 显式测试开关 |
| 密钥跨平台 | Windows/Linux 无法保存凭证 | T1：trait 抽象 + 平台测试；失败保留 macOS 原实现 |
| WebDAV 服务差异 | PROPFIND/MOVE 不可用 | 最小方法集；不依赖 MOVE；阶段化诊断 |
| 空间密钥撤销不彻底 | 被撤销设备仍解密新包 | 撤销即轮换；轮换后只写新密钥包；离线对端提示等待密钥更新 |
| 导出格式漂移 | 目标工具导入失败 | 版本化 fixture；真实导入页校验；只改表头映射 |
| MCP 权限过大 | 本地网页探测或数据泄漏 | 只读、回环、token、Host 校验、无 CORS、限速、审计 |
| 插件供应链 | 仿冒或恶意升级 | 强制签名、固定 commit、首次确认、锁版本、回滚验签 |
| Worker 隔离不足 | 插件越权或崩溃拖垮宿主 | 仅 `verified`；能力走 broker；超时与自动禁用；不做通用沙箱承诺 |
| 三期出口未签收 | 学习数据仍在未验证状态 | S0-1 先签收；S1 共享文件改动等签收；S2/S7 纯模块可先做 |
| 验收脚本断链 | 三期脚本断言写死版本 | 三期脚本已是 `>= 69`；四期脚本在 S1-1 前不写死版本，落地后断言 85 |
| 备份恢复克隆同步身份 | 恢复后两台设备同 `device_id`，队列/游标/peer 互相污染 | S1-6 恢复时重置 `device_id`、清运行态表与同步密钥、同步置为关闭，要求重新配对 |
| 移动端编译回归 | 新依赖在 Android/iOS 不兼容 | 保留三端构建检查；平台 `cfg` 排除；移动只做 P1 数据型插件 |
| P1 范围蔓延 | 市场/助手任务挤占 P0 | P1 不进出口；未做标“未开放” |

## 11. 第一周清单

1. L0：完成 S0-1，签收三期八条出口，生成 v69 历史快照与当前 v84 基线快照（开工时按最新 `SCHEMA_VERSION` 重取）、逐表行数，落 `runs/phase4-baseline/<日期>/`。**（2026-11-09：v84 快照、逐表行数与签收底稿已完成，落 `runs/phase4-baseline/20261109/`；八条出口人工/真机签收待执行，v69 历史快照无法补造）**
2. L0：完成 S0-2 依赖与许可清单、`acceptance-phase4.sh` 骨架、`accept:phase4`；三期脚本的 schema 断言已提前改为 `>= 69`，无需再改。
3. L2：完成 S2-1 的 TS 契约与三种格式 fixture 样本，先覆盖逗号/引号/换行/中文。**（契约与二进制落盘 2026-11-08 完成；三种格式 fixture 留给 S2-2–S2-4）**
4. L3：完成 S7-1 纯验签模块与夹具包，不接 `plugins.rs`。**（验签模块 2026-11-08 完成；夹具签名包待 T7 定公钥分发方式后补）**
5. 产品/安全：拍 T1、T3、T6、T9；T6 拍板后同批回改 README 的 P0 来源描述。
6. 以上完成前不写 migration 85（70–84 已占用，81 为空号不可补写）；三期出口签收、知识层与学习质量按序合并后再起 S1-1。

## 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-11-06 | 首版：按 `SCHEMA_VERSION = 69` 核对开工前事实；S0–S8 拆 44 个工作包（P0 约 73.5 人日），P1 约 13 人日；补并行波次、文件所有权、12 个待定项、九条出口映射与合并门；同步状态面板从 P1 提前到 P0（出口 3/7 需要）；登记三期验收脚本 schema 断言、单实例与双实例测试冲突、本地 zip 来源口径冲突 |
| v0.2 | 2026-11-06 | 补备份/恢复缺口：`backup.rs` 用 `VACUUM INTO` 整库快照，migration 70 后换机恢复会克隆 `device_id` 与同步运行态。新增 S1-6（1 人日）与 T13：恢复视为新设备，重生成 `device_id`、清 outbox/base/conflict/parked/journal/peer 与同步密钥、同步置关闭；S1 增至 13.5 人日，P0 增至 74.5 人日，共 45 个工作包、13 个待定项 |
| v0.3 | 2026-11-07 | 迁移编号由 72 改为 80：72–73 助手运行时、74–77 知识层、78 学习质量已占用，79 预留；S1-1、出口、起跑条件与基线快照改按 80 执行；其余「migration 70/72」按 80 理解 |
| v0.4 | 2026-11-08 | W0 开工：S7-1 纯验签落地（`plugin_trust.rs`，9 例；全量 Rust 224 例），新增 `ed25519-dalek 2.2.0`（BSD-3-Clause）并补 §5.2 依赖与许可清单；S0-2 的 `acceptance-phase4.sh` 骨架与 `accept:phase4` 可跑；核对代码已到 `SCHEMA_VERSION = 79`（79 被编译发布占用），同步迁移仍为 80，文档中「79 预留」改为「79 已占用」 |
| v0.5 | 2026-11-08 | S2-1 契约与二进制落盘落地：`export-contract.ts`（`binary/renderBinary/stats`、base64、64 MiB）、`write_binary_file` + `.partial` 原子写；TS 6 例、Rust 4 例，全量 Rust 226 例；旧 target 不变；三种格式 fixture 与 `stats()` 确认对话框留在后续工作包 |
| v0.6 | 2026-11-08 | S2-2 Anki CSV 落地：`export_formats.rs`（指令行、三列、HTML/CSV 转义、`glossa::` 与 `type::`/`color::` 标签、空导出仍合法），4 例通过，全量 Rust 230 例；`render_export` 命令接 `anki`；Anki target 已注册到前端导出清单，对话框统计留 S2-5 |
| v0.7 | 2026-11-08 | S2-3 Obsidian zip 落地：`render_obsidian_zip`（`_index.md`、每书每章 Markdown、frontmatter 逐条字段、重名后缀、未分章、deflate UTF-8），`render_export` 接 `obsidian` 并返回 base64 + 条数，前端 `decodeBase64` 与二进制 payload `count`；导出格式 8 例、全量 Rust 234 例、桌面 TS 68 例；真实 vault 打开与 S2-5 统计待后续 |
| v0.8 | 2026-11-08 | 迁移编号再顺延：80 被长尾格式导入（MOBI/AZW3/FB2/FBZ/CBZ 重建 `books` CHECK）占用，`SCHEMA_VERSION = 80`；四期同步迁移由 80 改为 **81**，S1-1、出口、基线快照、起跑条件与验收断言同步改号 |
| v0.9 | 2026-11-09 | W0 随 `6eaf565` 提交；代码已到 `SCHEMA_VERSION = 84`（82 合集、83 学习项目、84 阅读项目），81 成为不可用空号（`migrate()` 只跑 `current < version`）。同步迁移由 81 改为 **85**；S1-1、S1 出口、基线快照（v78→v84）、起跑条件、风险表与验收断言同步更新；§2 增加迁移号统一口径说明 |
| v0.10 | 2026-11-09 | S2-4 Readwise CSV 落地：固定列映射、`Location` 优先稳定页、ISO 时间、空书名跳过计数；导出格式累计 11 例。同日 S2-5 统计与入口落地：`export::export_stats` + `export_stats(bookId?)` 命令（单书/全库去重、时间范围、缺书报错）、`reveal_export_file`、共享 `ExportDialog` 接入阅读器笔记面板与书库两处、JSON 回导往返幂等（Rust 7 例）；`acceptance-phase4.sh` 9/7/11 段通过；改动在工作树，未提交；真实对话框端到端、Anki/Obsidian/Readwise 真实导入仍待人工 |
