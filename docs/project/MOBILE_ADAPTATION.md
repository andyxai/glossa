# 移动端适配方案（iOS / Android）

- 版本：v0.3（2026-11-15）
- 状态：M1 能力层已施工（自动检查绿；浏览器内假壳做过渲染分支双向预走查，真机走查与桌面打包回归未跑）；桌面 Windows/Linux 钥匙串已补代码、只过编译级验证。桌面三平台与移动端的能力基线见 [TECHNICAL_REQUIREMENTS.md §1.3](TECHNICAL_REQUIREMENTS.md#13-端能力基线)，本文只讲移动端怎么落。
- 结论：移动端不另做一套应用，而是同一个 Tauri v2 crate 的交叉编译 + 能力裁剪。首版出口是「能读、能标、能查、能问，AI 只走在线 API」。
- v0.2 口径回摆（2026-11-13）：桌面三平台先做全；移动端只留阅读 + 轻量问答，学习域与知识生成整块砍掉，知识域降为只读浏览。取代 v0.1 的「能力尽量全、复习测验费曼可用」。iOS 暂缓（分发需开发者账号与 App Store 审核），Android 是首版出口。

## 1. 现状与证据

| 项 | 现状 | 证据 |
|---|---|---|
| 壳 | 只有一个 Tauri crate，桌面与移动端共用；`apps/mobile` 目录并不存在 | `glossa/apps/desktop/src-tauri` |
| Android 工程 | Gradle 工程已生成；已产出 `Glossa_0.1.0_arm64.apk`（debug keystore 签名，可侧载、非发布签名），未产出 AAB | `src-tauri/gen/android`、`src-tauri/target/release/bundle/android/` |
| iOS 工程 | 未生成，本机缺 Xcode；分发还需开发者账号与 App Store 审核，本期暂缓 | 无 `gen/apple` |
| 构建特性 | 原先 `ai` 同时含网络网关与 ONNX/tokenizers；现已拆成 `ai` / `local-infer` | `Cargo.toml` `[features]` |
| 平台识别 | 能力表已收口到 `src/lib/capabilities.ts`：渲染判断用 `!isMobileShell()`（浏览器预览保留全部入口），执行守卫用 `isDesktopShell()`；底层仍是 UA 正则 + iPadOS 触点补判，只在 `api.ts` 一处 | `src/lib/capabilities.ts`、`src/lib/api.ts` L55–L70 |
| 裁剪施工 | M1 已施工：主导航无「学习」、落到学习页改回书库、知识页与领域页只读、助手「练/写/办」三组不渲染、全文翻译/云盘导入/图谱/编译/观测入口移除、功能目录去掉学习模块与编译条目、插件工具表与 trace 改用 `isDesktopShell()`；Rust 侧 `reject_on_mobile` 拒绝编译与领域包导出 | `AppHeader.tsx`、`App.tsx`、`KnowledgePanel.tsx`、`DomainsView.tsx`、`AssistantPanel.tsx`、`Reader.tsx`、`Library.tsx`、`settings-sections.tsx`、`composition/phase2.ts`、`src-tauri/src/lib.rs` |
| 已裁剪 | 本地模型/Ollama、embedding 与向量、语义检索与显示设置分区、窗口缩放与拖拽、插件安装、云盘导入、trace/评测面板、领域页写操作 | `ollama.ts`、`embedding.ts`、`settings-sections.tsx`、`phone-layout.ts`、`plugin-install.ts`、`cloud-api.ts`、`runtime-trace.ts`、`DomainsView.tsx` |
| 文件导入 | 桌面走系统路径；Android 选择器返回 `content://`，Rust 侧直接 `PathBuf` 打开会失败 | `src-tauri/src/lib.rs` `import_book`、`tauri-plugin-fs` 的 ContentResolver |
| 凭证 | macOS / Windows / Linux 三平台均已实现（Windows Credential Manager、Linux Secret Service）；Android Keystore 与 iOS Keychain 仍缺，非 mac/win/linux 目标返回「暂不支持」。**Windows/Linux 只过编译级交叉检查，未真机验收** | `src-tauri/src/keychain.rs`、`Cargo.toml` 按目标平台依赖 |
| UI | 已有 ≤760px 与 `data-layout=phone` 的手机排版预览；已补 viewport-fit 与安全区；触控、软键盘、横竖屏仍待真机调 | `src/phone-layout.css`、`src/styles.css` |
| 插件 | 安装层与加载层都已按平台拒绝可执行插件：`manualPluginInstallAllowed()` 在非桌面壳返回 false；`executionAllowedOnPlatform()` 对 iOS 一律拒绝、对 Android 仅在 `allowExecutableOnAndroid` 为真时放行（宿主未传该选项），`data` 型始终放行；manifest `platforms` 由 `supportsPlatform()` 过滤 | `plugin-install.ts` L35、`packages/core/src/host.ts` L138–L149、`user-plugins.ts` L253–L257 |
| 本地 embedding | 已实现，仅桌面、默认关闭、需同意后下载；移动端不接入 | `src-tauri/src/embedding.rs`（已提交 e82179f） |

## 2. 目标与非目标

### 2.1 首版目标（P0）

- 从系统文件选择器或「分享到 Glossa」导入 EPUB / PDF / TXT / Markdown / HTML / DOCX / 图片书，导入后数据落在应用私有目录。
- 阅读、翻页、目录、搜索、标注、笔记、书签、阅读设置与进度保存。
- 书库与笔记的全库搜索走 FTS5 关键词。
- 助手直答问答可用；划词翻译与按章翻译可用。两者只经在线 API，Key 存 iOS Keychain / Android Keystore，离线置灰并说明原因。
- 知识域只读浏览桌面编译好的 wiki / 概念卡 / 领域页（复用已实装的领域包导入，见 §4.4）；无任何生成、编译、写操作入口。
- 备份导出、恢复导入可从系统分享面板完成。
- `data` 型插件可安装；内置插件正常运行。

### 2.2 明确不做（入口不出现，不是置灰）

- 不跑任何本地模型：无 ONNX Runtime、无 tokenizers、无模型权重、无向量索引。
- 不做 OCR、PDF→EPUB 重排、跨书语义检索、全文翻译。
- **整个学习域不提供**：复习卡片、测验出题与评分、费曼讲述、苏格拉底多轮、变式复测、错因、把握度校准、学习项目与学习总览；主导航无「学习」tab。
- **知识生成不提供**：整书/按章/领域知识编译、后台编译、编译进度面板、概念图谱（2D 与 3D 都不出现）。
- 不执行第三方 iframe / Worker 插件；不提供插件安装器、市场与 git 来源。
- 不做云盘分享链接导入、目录监视、多窗口、桌面快捷键、悬浮窗、系统托盘、观测面板（trace / 评测）。
- 不做后台编译、后台同步、后台索引；移动端没有常驻任务。

### 2.3 置灰与不出现的分界

- **不出现**：移动端根本没有这个能力（学习域、知识编译、图谱、OCR、PDF 重排、全文翻译、插件安装器、云盘导入、观测面板）。主导航、设置分区、助手快捷动作、按钮一律不渲染，Rust 侧同时拒绝。
- **置灰**：能力存在但当前不可用（离线、未配置 API Key、未导入知识包）。必须写明原因，不静默排队、不自动重试。

## 3. 适配分层

```
React Web 核心（书库/阅读器/知识只读/设置）
        │  只通过 capabilities 判断能力
        ▼
Capability 适配层（TS）
   ├─ desktop: 窗口尺寸、拖拽、Ollama、ONNX、iframe 插件、学习域、知识编译
   └─ mobile : 系统选择器、分享、Keychain/Keystore、生命周期、问答、划词/按章翻译
        │  invoke
        ▼
Tauri 命令（Rust）
   ├─ 公共：书库、解析、搜索、标注、备份、知识只读查询
   ├─ desktop 专属：PDF 重排、OCR、本地推理、插件安装器、单实例、学习域、知识编译
   └─ mobile 专属：content:// 读取、分享入口、应用生命周期
```

约束：

- 平台判断只在一处：`src/lib/api.ts` 的 `isMobileShell()` / `isDesktopShell()`。业务组件不再自己拼 UA 或判断窗口宽度来决定能力。**能力表已收口到 `src/lib/capabilities.ts`**：`platformCapabilities()` 返回八个布尔位（学习域、知识编译、概念图谱、知识写、全文翻译、云盘导入、观测面板、本地模型），只决定「能力是否存在」即渲染与否；「当前是否可用」（离线、未配 Key、未导入知识包）仍由各组件自己判断并置灰。底层识别仍是 UA 正则，换识别方式只改 `api.ts`，不动能力表。
- 能力判断与命令注册一致：UI 不展示移动端没有的命令，Rust 侧也不注册（或直接拒绝）桌面专属命令。守卫必须用 `isDesktopShell()`，不能用 `isDesktop()`——后者在移动壳里也返回 true，只拦浏览器预览。
- 构建特性决定包体：移动产物只允许 `--features ai`，`local-infer` 不得进入移动构建。

## 4. 分项方案

### 4.1 构建与包体

| 目标 | 构建特性 | 产物 |
|---|---|---|
| macOS / Linux / Windows | `ai,local-infer` | 桌面安装包 |
| Android / iOS | `ai` | APK/AAB、IPA |

- 脚本已拆：`tauri:dev` / `tauri:build` 用 `ai,local-infer`；新增 `tauri:android:dev` / `tauri:android:build` 用 `ai`。
- 移动端配置文件用 Tauri 的平台配置合并：`tauri.android.conf.json` / `tauri.ios.conf.json`。移动端 CSP 去掉本地回环地址，只保留 `https:` 与本应用资源。
- Android 按 ABI 拆包（至少 `arm64-v8a`，模拟器加 `x86_64`），release 开 ProGuard；iOS 在 macOS runner 上构建。
- 打包后做符号与体积检查：产物中不得出现 `libonnxruntime*`、tokenizers 动态库、`*.onnx` 与模型权重目录；体积门槛在 M0 用首包实测后写入 CI，不先拍数字。
- **待验证**：`reqwest` 当前用 `native-tls`，Android 侧会落到 OpenSSL。本机 Homebrew Rust 缺少 Android 标准库，无法完成交叉 `cargo check`；M0 必须在真实 NDK 工具链下验证，不通则改为移动端专用 `rustls`（`ring` provider）或随 NDK 编译 OpenSSL，桌面仍保留 `native-tls`。

### 4.2 文件导入与导出

- 系统选择器返回的是 URI（Android `content://`、iOS 安全作用域 URL），不能当普通路径用。Rust 侧引入 `tauri-plugin-fs`，用其 Android ContentResolver / iOS 作用域读取能力把文件读成字节，再复制进 `<dataDir>/books/`；解析、哈希去重、封面提取全部在私有目录里做。
- 导入接口统一为「先落临时文件，再走现有 `import_book` 流程」，避免把 URI 带进数据库与书架。
- 导出与备份：`save` 对话框同样返回 URI，写文件也要走 `tauri-plugin-fs`，不能 `fs::write(path)`。
- 分享打开：
  - Android：在 Manifest 增加 `ACTION_VIEW` / `ACTION_SEND` 的 intent-filter，覆盖 epub/pdf/txt/md/html/docx；冷启动与热启动都要处理 intent。
  - iOS：在 Info.plist 声明文档类型（UTType），处理 `application(_:open:options:)`。
- 图片书：多选图片与文件夹导入在移动端保留多选；不做目录监视。

### 4.3 凭证

统一接口仍是 `set/get/delete`，按平台实现：

- iOS：`Security.framework` 的 `SecItemAdd` / `SecItemCopyMatching` / `SecItemDelete`，`kSecClassGenericPassword`，`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`。不要复用 macOS 的 `SecKeychain*` 旧 API。
- Android：Keystore 生成不可导出的 AES-GCM 密钥，密文存应用私有 SharedPreferences/DataStore；用一个小的 Kotlin Tauri 插件暴露 `set/get/delete`，Rust 侧 `keychain.rs` 在 Android 目标下委托给它。禁止明文落库、写日志或进备份。
- Windows：`CredWriteW` / `CredReadW` / `CredDeleteW`（Credential Manager）。
- Linux：Secret Service（D-Bus），优先用成熟的 `secret-service` 绑定；无桌面密钥环时明确报错，不静默降级明文。
- 桌面 Windows/Linux 与移动端是两条独立缺口，不能只补一条就宣称「多端凭证可用」。

### 4.4 数据与检索

- 数据库位置沿用 `app_data_dir()`；schema、migration、FTS5 与桌面完全一致，不另开移动 schema。
- 移动端 `chunk_vectors` 永远为空；设置页不展示「语义检索」，助手检索只走 FTS5。离线时 AI 入口置灰，不排队、不自动重试。
- 学习域相关表（复习排期、FSRS、掌握度、测验作答、错因、校准）在移动端不写不读；schema 保留以便备份跨端恢复，但移动端不产生新记录。
- 知识只读浏览复用**已实装的领域包传输**：`knowledge_pack_export` / `knowledge_pack_import`（`src-tauri/src/knowledge_pack.rs`，前端 `lib/knowledge-api.ts` 的 `exportDomainPack` / `importDomainPack`）。格式是 JSON，含领域/书/概念/主题/页，每页带 `sha256` 且导入时校验；导入只新建领域副本，不覆盖既有数据。生成知识单向从编译设备流向移动端，一本书同一时刻只有一个 builder，移动端永远是 consumer。
- 书级 zip 知识包（manifest + bookHash + schemaVersion + 可选向量）尚未实装，但移动端首版不依赖它——领域包已够只读浏览。未导入任何包时知识域显示空态并说明「请在桌面端编译后导出领域包，再在本机导入」，不静默回退为全文上传。
- 移动端只保留领域包**导入**；导出、编译、新建、编辑入口不渲染（`knowledge-api.ts` 目前没有任何平台门控，需补）。
- 备份与恢复沿用现有 JSON/Markdown 导出；移动端只换保存位置与分享面板。
- 插件存储、阅读进度、标注锚点与桌面同构，保证备份可跨端恢复。

### 4.5 UI 与交互

- 移动壳强制手机排版，不读取桌面端的「窗口与排版」设置；该设置分区在移动端隐藏。
- 安全区：`viewport-fit=cover` + `env(safe-area-inset-*)`；已覆盖顶栏、阅读器标题栏、设置页、书库与对话框，真机再校准。
- 触控：可点区域 ≥44×44；去掉 hover 依赖；划词用长按；工具条单行不横滑。
- 软键盘：用 `visualViewport` 调整输入区与底部面板，避免助手输入框、笔记编辑器被键盘遮住。
- 阅读器：单列分页，不做双页；PDF 工具栏收成一行。概念图谱在移动端不出现（不做降级列表）。
- 主导航只保留「书房」「书库」「知识」三项，「学习」不渲染；知识页只读，去掉全部编译/新建/编辑按钮。
- 方向：竖屏为主；横屏保持单页，不切双页。
- 性能：书库虚拟列表；长列表与搜索分页；内存目标沿用 TRD 的移动端 300MB 上限。学习域与图谱不适配，省下的真机走查工作量归桌面主线。

### 4.6 网络与 AI

- 网络请求仍在 TypeScript `HttpClientGateway` 发起；Rust 只保管 Key 与记账。
- 移动端设置页只保留在线 provider；隐藏「本地模型（Ollama）」「本机模型引导」「无需 Key 的本地服务」入口。
- CSP 在移动配置中移除 `http://localhost:*` / `http://127.0.0.1:*`，避免移动端误连本机服务。
- 断网：阅读、笔记、关键词搜索、知识只读浏览、备份可用；问答与划词/按章翻译置灰并说明原因；恢复网络不自动重放。
- 助手快捷动作只保留「直答」「划词翻译」「按章翻译」；「考我 1 题」「讲一遍（费曼）」「苏格拉底」「发起编译」「查看编译进度」在移动端不渲染。
- 助手上下文召回只走 FTS5 关键词，并在界面标注「关键词检索」；不提供全文翻译与整书上传。

### 4.7 插件

- 只加载内置插件与 `execution: data` 插件；宿主在安装与加载两层都拒绝可执行插件，不靠隐藏入口。
- 安装只保留「从文件选择器导入 `.glossa.zip`」；不提供 git / registry / 市场入口。
- iframe 贡献在移动端不创建；`settings.sections` 等宿主槽位按现有契约降级。
- manifest 的 `platforms` 继续作为安装过滤条件，移动端不满足即拒绝并给出原因。

### 4.8 生命周期与后台

- 进入后台前保存阅读位置、标注草稿与设置；恢复时重新读取，不假设进程常驻。
- 正在进行的 AI 流式回答在后台可取消；回前台不自动续跑。
- 不启动编译、索引、模型下载等后台任务；移动端没有前台服务与 WorkManager 依赖。

### 4.9 打包与发布

- 桌面与移动共用一个发布层 `glossa/scripts/release.mjs`：跑对应平台的 Tauri 打包脚本 → 把交付物复制到 `glossa/releases/<版本>/<平台>/` → 校验架构/签名/体积/移动端符号 → 写 manifest（commit、是否 dirty、features、sha256）。glossa 是独立发布单元，版本化产物留在 glossa 仓内（已 gitignore）；`target/` 只当构建缓存。已发布目录默认拒绝覆盖，需 `--force`。
- Android 使用 `com.glossa.reader`。应用安装下限由 Tauri 配置设为 API 26，构建脚本复核 AAB 和 APK 中的实际值。`targetSdk` 按构建时的模板与商店要求核对。Manifest 补文件类型 intent-filter、FileProvider。签名 keystore 放仓外，CI 用环境变量注入。 [Android 发布命令](../DEVELOPMENT.md#android-aab)
- iOS：在 macOS + Xcode 环境生成 `gen/apple`，配置 Bundle ID、文档类型、ATS（只允许 HTTPS）、签名与 TestFlight。
- 图标、启动图、应用名与隐私说明按商店要求补齐；首版不接分析 SDK。

## 5. 实施顺序

| 阶段 | 内容 | 出口 | 估算 |
|---|---|---|---|
| M0 构建解耦 | 特性拆分（已完成）、移动构建脚本、真实 NDK 下编译、TLS 方案验证、符号与体积检查 | `tauri android build --features ai` 出 APK；产物无 ONNX/tokenizers/权重 | 2–3 人日 |
| M1 能力层（已施工） | `capabilities` 收口（UA → 能力表）、主导航砍「学习」、知识页改只读、助手快捷动作与快捷提问裁剪、首启 AI 引导与领域掌握度子页不渲染、编译守卫改 `isDesktopShell()`、命令注册按平台裁剪、设置分区裁剪 | 移动端看不到学习域/编译/图谱/OCR/全文翻译入口，且 Rust 侧拒绝执行。**代码与自动检查已完成（typecheck 0、TS 984 通过、`cargo check --features ai` 0 错误）；浏览器内假壳双向预走查已过（§6.2 第 7 条注）；真机裁剪走查与桌面回归（§6.3）未跑** | 2–3 人日 |
| M2 文件与凭证 | content:// 读写、分享打开、导出/备份落 URI、Android Keystore（iOS Keychain 随 iOS 启动再做） | 七种格式可导入；AI Key 可保存且不出现在日志/备份 | 3–5 人日 |
| M3 UI 真机适配 | 安全区、软键盘、触控目标、阅读器/PDF 工具栏、横竖屏（学习域与图谱不适配） | 手机与平板真机走查无遮挡、无横滑、无不可点 | 2–3 人日 |
| M4 打包验收 | 签名、图标、Android 真机走查、桌面回归（iOS TestFlight 暂缓） | Android 安装包可装可读；桌面构建与行为不变 | 2–3 人日 |

合计约 9–14 人日（v0.1 为 14–21 人日，砍掉学习域/图谱/编译适配与 iOS 后下降）；M2 的凭证与文件 I/O 仍是关键路径。知识只读浏览复用已实装的领域包导入，不需要新传输链路；书级 zip 知识包归四期，不阻塞移动端首版。iOS 依赖 macOS + Xcode + 开发者账号，桌面主线收口后再启动。

## 6. 验收

### 6.1 自动

- `npm run typecheck`、`npm test`。
- 四种 Cargo 特性组合编译：无特性、`ai`、`local-infer`、`ai,local-infer`。
- Android 产物符号扫描已由 `glossa/scripts/release.mjs` 自动化（`unzip -l` 扫 `libonnxruntime*` / tokenizers / `*.onnx` / 权重目录，命中即 exit 1 不发布），同时记录体积与 sha256 到 manifest；首包体积门槛仍待 M0 真实 NDK 构建后写入 CI。
- 桌面验收脚本继续用 `ai,local-infer`，移动脚本只用 `ai`，两边不允许互相带入。

### 6.2 人工（Android 真机为第一批）

1. 冷启动、首次进入、权限与隐私提示。
2. 从文件管理器与「分享到 Glossa」分别导入 EPUB / PDF / TXT / Markdown / HTML / DOCX。
3. 阅读 30 万字 EPUB、PDF 翻页、TXT 分章、图片书多选；旋转屏幕与切后台再回来。
4. 划词、标注、笔记、书签、目录跳转、全文搜索。
5. 知识域只读浏览：导入桌面知识包后能看 wiki 与概念卡；确认无编译/新建/编辑按钮，未导入时显示空态与原因。
6. 配置在线 AI Key，发起一次问答、一次划词翻译、一次按章翻译；断网后确认入口置灰且不排队。
7. **裁剪走查**：主导航无「学习」；助手无「考我 1 题」「讲一遍」「苏格拉底」「发起编译」、无「下一步该复习什么」快捷提问、「+」菜单只剩「答」组；设置无本地模型/语义检索/显示分区；无图谱、OCR、PDF 重排、全文翻译、插件安装器、云盘导入、观测面板入口；首启不弹 AI 引导（Ollama 安装 / 本机模型推荐）；领域详情无「掌握度」子页；知识页与领域页的空态文案不指引编译/加书/钉选，而是指向桌面端导出后导入。逐项确认是「不出现」而非「置灰」。
   - 已做过一轮**浏览器内预走查**（注入假 `__TAURI_INTERNALS__` + CDP 覆盖 UA/viewport，移动壳与桌面壳双向对比）：上述入口与文案均已确认，且 `domain_mastery_view` 在移动壳未被调用。**这不是真机验收**：假壳的 invoke 返回空数据，只验渲染分支与命令是否被调用，不验真实数据、原生插件、性能与打包产物；部分调用因假壳缺事件 API 报 `reading 'invoke'`，属 harness 噪声。
8. 导出备份到系统文件，再恢复；确认标注与进度完整。
9. 安装一个 `data` 型插件；确认可执行插件被拒绝且原因可见。
10. 检查刘海/挖孔/底部手势条不遮挡内容；软键盘不遮输入框。
11. 卸载重装后确认 Key 行为符合平台预期（Android Keystore 随应用删除；iOS Keychain 可能保留，待 iOS 启动后验）。

### 6.3 桌面回归

- macOS 上跑 `tauri:build`（`ai,local-infer`），确认 AI、语义检索、插件、PDF 重排、**学习域（复习/测验/费曼/苏格拉底）、知识编译、概念图谱、全文翻译、观测面板**入口不因移动端裁剪而消失。
- 桌面三平台是功能全集且功能对齐；移动端裁剪只允许影响移动壳，不得用「删功能」代替「按平台隐藏」。
- Windows / Linux 的钥匙串补齐后单独验收；在此之前不把「桌面三平台全功能」视为已闭环。

## 7. 风险与待定

| 风险 | 影响 | 处理 |
|---|---|---|
| Android TLS 后端 | 网络 AI 无法编译或运行 | M0 真实 NDK 下先验证；必要时移动端改 `rustls` |
| `content://` 与安全作用域 | 导入/导出失败 | 统一走 `tauri-plugin-fs`，不手拼路径 |
| Tauri 移动端成熟度 | WebView 差异、生命周期、键盘行为 | 早期真机验证；问题收敛在能力层 |
| iOS 工具链、签名与分发 | 无法出包；正常分发需开发者账号 + App Store 审核 | 本期暂缓，桌面主线收口后再启动；先 Android 侧载验证，iOS走 TestFlight |
| 移动端误导出/编译知识 | 违反「移动端永远是 consumer」 | 知识域只保留导入；导出/编译/新建/编辑入口不渲染，Rust 侧按平台拒绝 |
| 内存与长列表 | 低端机 OOM | 虚拟列表、分页、图片缩略图；按 300MB 目标实测 |
| 插件 iframe / Worker | 移动端能力缺失 | 只开 data 型，契约层明确拒绝 |
| Windows / Linux 钥匙串 | 桌面 AI 与同步不可用 | 代码已补（Credential Manager / Secret Service），交叉编译检查通过；**真机验收未做**，无密钥环时报错不降级明文。与移动凭证分开排期 |
| 商店政策 | 审核不通过 | 不接分析 SDK、不下载可执行代码、隐私说明写清本地优先 |

## 8. 本轮已落 / 待落

已落：

- `Cargo.toml` 拆分 `ai` / `local-infer`；`lib.rs` 按特性注册命令与 `EmbeddingState`。
- 桌面脚本改用 `ai,local-infer`，新增 Android 脚本（仅 `ai`）；二期/三期/3.5/四期验收命令同步。
- `isMobileShell()` / `isDesktopShell()`；移动端强制手机排版、跳过窗口缩放与拖拽、Ollama 探测与设置分区裁剪。
- **M1 裁剪施工**：`src/lib/capabilities.ts` 能力表收口；主导航砍「学习」且任何入口落到学习页都改回书库；知识页与领域页只读（编译卡、增量编译、撤销合并、版本恢复、导出领域包、新建/改书单/改取舍/归档/删除入口不渲染）；概念图谱 2D/3D 与冲突 tab 不渲染；助手「练/写/办」三组不渲染，工具表去掉 `add_to_review`/`create_concept_card`/`update_wiki`/`start_compile`/`compile_status`；全文翻译、云盘导入、观测面板入口移除；设置「功能目录」去掉学习模块与编译条目、引用它们的技能一并去掉；插件工具表与 trace 由 `isDesktop()` 改 `isDesktopShell()`（**口径对齐，当前无行为差异**：加载层已跳过 iframe 插件，`buildPluginToolExecutors` 只注册 iframe 执行面，trace store 内部也已按桌面壳守卫）；Rust 侧 `reject_on_mobile` 在 `create_compile_job`/`domain_job_create`/`domain_compile_commit`/`knowledge_pack_export` 四个命令直接拒绝（`knowledge_pack_import` 保留）。
- **M1 补漏（浏览器渲染分支走查发现，静态审计漏掉的四处）**：首启 AI 引导弹窗（Ollama 安装 + 本机模型推荐）按第八个能力位 `localModel` 整个不渲染；领域详情「掌握度」子页不渲染，且实测 `domain_mastery_view` 未被调用（不是隐藏，是不读）；领域详情概览/书单/概念/页面四处空态文案不再指引「编译领域 / 加入书 / 钉选排除」，改为桌面端编译导出后导入；助手「下一步该复习什么」快捷提问在移动壳不出现（`LEARNING_SUGGESTIONS` 过滤），「+」菜单只剩「答」组。
- **桌面 Windows / Linux 钥匙串**：Windows 走 `CredWriteW`/`CredReadW`/`CredDeleteW`，Linux 走 Secret Service D-Bus（`secret-service` 5.2，Dh 加密 + 纯 Rust crypto，无 OpenSSL 依赖），无密钥环时明确报错不降级明文。**只完成编译级验证**：仓外 scratch crate 交叉 `cargo check` 通过（`x86_64-pc-windows-msvc`、`x86_64-unknown-linux-gnu`），macOS 与 `--features ai` 检查通过；两个平台都没有真机/密钥环守护进程，运行时行为未验。
- `viewport-fit=cover` 与安全区 CSS。
- 本文档；TRD/PRD/设计与二期文档的移动端口径同步。

待落（按 v0.2 新口径）：

- M1 的真机裁剪走查（§6.2 第 7 条）与桌面回归（§6.3）；Windows / Linux 钥匙串的真机验收。
- M0 的真实 Android 构建与 TLS 验证、产物符号扫描。
- content:// 导入导出、分享打开。
- Android Keystore。iOS Keychain 随 iOS 启动再做。
- 书级 zip 知识包归四期，不阻塞首版（领域包 JSON 的导出拒绝 / 导入保留已在本轮落地）。
- 软键盘、触控目标、横竖屏与低端机真机走查。
- 签名、图标与 Android 发布材料；iOS 工程生成暂缓。
