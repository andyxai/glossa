# 开发与验证指南

在 `glossa/` 仓库根执行以下命令。

## 1. 环境与启动

在仓库根目录运行 `bash ./install.sh`，下载并校验仓库指定的桌面发布包，再安装到本机。Windows 使用 Git Bash。要安装当前检出的源码，运行 `bash ./install.sh --source`。后者会安装锁定的 npm 依赖、准备内置词典，并用下列平台工具链构建和安装。 [Tauri 平台构建依赖](https://v2.tauri.app/start/prerequisites/)

桌面和 Android 的 Cargo features、界面能力、AI 来源及助手工具权限在 [platform-profiles.json](../apps/desktop/platform-profiles.json) 维护。`npm run dev`、桌面和 Android 打包、Rust 测试与发布脚本共用这份配置。新增端侧能力时先改对应 profile。Cargo 构建拒绝与目标端冲突的 feature，Android 收包会检查模型资产与 CLI 原生命令。

Android 保留在线 LLM、选段和按章翻译。问答由本机 Glossa 助手执行配置中的只读工具，包括检索原文和标注，读取本机知识页与定位依据。选择不同在线服务也会沿用这套工具权限。桌面模型和 CLI 配置可随备份保存，Android 仅提供当前端支持的来源。

桌面 CLI 的来源名称和配置标识集中在 [ai-cli-providers.json](../apps/desktop/ai-cli-providers.json)，当前包括 Codex、Qoder、Qwen Code 和 Claude Code。新增工具需要同时实现原生适配器的发现、非交互启动和结果读取。桌面 Rust 测试校验配置和原生适配器一一对应。

- Node.js 24 或更新版本。`.nvmrc` 使用 24，最低主版本由 package.json 声明。测试用 Node 原生 TypeScript 执行，通过 `src/**/*.test.ts` 发现用例。
- npm workspaces；依赖以 package-lock.json 锁定，干净检出使用 `npm ci`。
- Rust 最低声明为 Cargo.toml 的 1.85；完整依赖能否用某工具链构建，以实际检查为准。Tauri 系统依赖、平台 SDK 和签名环境另行安装。
- Python 3 用于对比度与 UI fixture 生成，UI 检查还需系统 Chrome/Chromium。仅启动 Vite 不需要 Rust，但只能配合测试 mock 验前端。

```bash
npm ci
npm run demo                    # 生成测试书并启动浏览器演示
npm run dev                     # 真正的桌面应用
npm run dev -w @glossa/desktop   # Vite 前端开发服务
```

浏览器演示运行在 `127.0.0.1:4173`。Vite 开发服务用于前端热更新，直接打开 Vite 页时没有注入演示用的 Tauri mock。用浏览器检查完整交互时走 `npm run demo` 或 `npm run test:ui`。

桌面应用使用 `com.glossa.reader` 标识。同一系统用户下运行两份源码会共享 Tauri 应用数据目录，macOS 默认是 `~/Library/Application Support/com.glossa.reader/`，其中包含 `glossa.sqlite3`、书籍、封面和词典。用浏览器演示、测试系统账号或虚拟机验证新代码，迁移和恢复操作使用数据副本。

「AI 与模型」的「本地模型」页提供 Ollama 和 Unsloth Studio 的安装入口。Ollama 可以从 Glossa 下载推荐模型。Unsloth Studio 使用本机 OpenAI 兼容接口，在 Studio 下载并加载模型后，在 Glossa 填入模型名称与 Studio API Key。真实书籍、模型和签名包按下方[仓外输入](#仓外输入)设置。

桌面书库的「转换并另存…」接受 EPUB、Markdown、带文字层的 PDF、HTML 和 Word（DOCX）。目标可选 EPUB、Markdown 或 PDF。PDF.js 提取 PDF 文字并尽量按书签分章，现有打包器生成 EPUB，均可在应用内运行。EPUB、HTML 或 Word 另存 Markdown 需要本机 Pandoc（命令 `pandoc`），另存 PDF 需要 Calibre（命令 `ebook-convert`）。Glossa 从系统 PATH 与常见安装目录查找命令。若 Markdown 有提取出的附件，移动文件时应带上同级的 `glossa-media-*` 目录。

扫描 PDF 在「转换并另存…」中选择「识别图文并校对（OCR）」，照片或截图在图片书确认页可直接点「导入并识别…」。HEIC 在 macOS 使用系统解码，其他桌面平台需要安装支持 HEIC 的 ImageMagick。首次选择 OCR 时可一键下载模型并安装缺少的运行库。中国大陆系统地区默认用魔搭社区，其他地区默认用 Hugging Face，也可在转换对话框选择。Docling 权重逐文件校验 SHA-256，识别只在本机进行。识别分批保存，可暂停后继续。校对稿自动保存，可重新识别指定页、查看全书目录、调整竖排栏序及合并跨页段落。校对后可单独导出 EPUB、Markdown 或重排 PDF，也可以在同一个目录同时保存三种格式。重排 PDF 使用 Calibre。以下是终端单独准备 Docling 的方法，联网预热使用公开或合成的 PDF 样本，并将 `/absolute/path/to/sample.pdf` 换成样本的实际路径。

```bash
uv tool install --python 3.12 'docling[rapidocr]==2.156.0' --with 'rapidocr==3.10.0' --with 'onnxruntime==1.32.0'
ocr_warmup_dir=$(mktemp -d)
HF_HUB_DISABLE_TELEMETRY=1 docling --to json --ocr-engine rapidocr --ocr-lang ch \
  --image-export-mode placeholder --output "$ocr_warmup_dir" /absolute/path/to/sample.pdf
```

从终端启动时，也可以将安装目录加入 PATH 或设置 `DOCLING_ARTIFACTS_PATH` 指向已下载的模型目录。转换时 Glossa 让 Docling 使用已下载的模型。样本和分阶段验收命令见 [OCR 评测](../tools/eval/ocr/README.md)。

### 扫描书命令行

命令行支持影印 PDF 和照片目录，复用 Glossa 的 OCR 调用、图片书 PDF 生成、校对内容整理及导出器。在仓库根目录构建原生程序，再用包含 `pypdfium2` 和 `Pillow` 的 Python 运行。若将 Docling 安装在独立虚拟环境，可用 `--python` 指定其中的 Python，并把该环境的可执行文件目录加入 PATH。

```bash
cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --features conversion-cli --bin glossa-convert-core
node scripts/glossa-convert.mjs --doctor --formats epub,md
node scripts/glossa-convert.mjs ./photos --output ./output --formats epub,md --pages 1-5 --json
node scripts/glossa-convert.mjs ./scan.pdf --output ./output --formats epub,pdf,md
```

可以用 `--dry-run` 检查规划的文件，用 `--review-only` 生成可编辑校对稿，用 `--rtl` 调整侦测到的中文竖排栏序。用 `--model-size tiny|small|medium` 选择已缓存的 RapidOCR 档位。复用同一个输出目录、页段和模型档位时，已完成的分批识别保存在 `.glossa-ocr/`，命令会优先使用对应的校对稿。已有同名成品受到保护。目录输入的输出目录应放在照片目录之外。面向 AI 代理的调用说明由独立的转换项目维护，不随本仓库发布。

### 本地 OCR 选型与验收

目前的 CPU 基线使用 Docling、RapidOCR 及 PP-OCRv6 small。ONNX 检测与识别权重合计约 30 MiB，Docling 的版面和表格权重另计。 [魔搭官方系列](https://modelscope.cn/collections/PaddlePaddle/PP-OCRv6) · [ONNX 文件清单](https://modelscope.cn/models/42ailab/PaddleOCR-ONNX)

困难页优先评估 2026 年 12 月 3 日发布的 PaddleOCR-VL-1.8 和 PP-DocLayoutV4。官方 BF16 GGUF 识别检查点及视觉投影约 1.82 GB，完整解析还需要版面模型。另选 2026 年秋发布的 MiniCPM-OCR-1.0 作为 1.3B 本地候选，其魔搭权重约 2.62 GB，部署文档列有 llama.cpp 与 Ollama。 [PaddleOCR-VL-1.8](https://modelscope.cn/models/PaddlePaddle/PaddleOCR-VL-1.8-GGUF) · [MiniCPM-OCR-1.0](https://modelscope.cn/models/OpenBMB/MiniCPM-OCR-1.0)

升级前使用同一批真实照片、双栏、竖排繁体、低清影印及混合文字层样本比较整页字符错误率、栏序错序、漏块、峰值内存及每页耗时。发布验收还应包含长书中断重开、EPUBCheck、重排 PDF 中文搜索与复制，以及 Markdown 附件随书移动。后续功能包括跨页脚注链接、双页拆分、纠斜和可搜索影印 PDF。

## 2. 检查入口

| 命令 | 验证范围 |
|---|---|
| `npm run check:repository` | workspace/Cargo/Tauri/锁文件/宿主版本、定版 schema、测试入口、本地 Markdown 文件链接及锚点 |
| `npm run check:boundaries` | AST 与实际模块解析：公开入口、跨包/跨层方向、lib/services 运行时循环依赖 |
| `npm run check:format` / `npm run format` | 自有 TS/TSX 与 scripts JS 的格式校验 / 格式化；不改 vendor |
| `npm run typecheck` | 全部 workspace 生产代码和测试分别编译；生产代码禁止未使用变量/参数 |
| `npm test` | 所有 workspace 的 src/ 测试自动发现，不再维护文件名长清单 |
| `npm run test:tooling` | 架构守卫的绕行/循环回归、Android profile 与发布工装、UI mock 行为契约 |
| `npm run test:ui` | mock 覆盖守卫 → 重新构建测试站点 → Chrome 场景 → 指标基线 |
| `npm run check` | 仓库一致性 → 边界 → 对比度 → 格式 → 类型 → 单测 → 工装 → UI |
| `npm run check:rust-format` | 全部原生 Rust 的 rustfmt 校验 |
| `npm run test:rust` | 使用锁文件，桌面完整特性的原生测试；忽略测试需另提供真实输入 |
| `npm run build -w @glossa/desktop` | TypeScript + Vite 生产构建，不生成安装包 |
| `npm run build` | Tauri 桌面构建，含模型运行库和系统打包 |

定版自动检查至少执行 `npm run check`、`npm run check:rust-format` 与 `npm run test:rust`。它们不替代真实系统文件对话框、WebView、系统钥匙串、安装升级、模型质量和目标平台签收。自动结果及尚未覆盖的项目统一记入[版本基线](releases/v0.1.3.md)。

`npm run test:ui` 每次构建当前源码，不能仅复用 `tools/e2e/out/site` 里的旧页面。只调单场景时，可先运行 `python3 tools/e2e/build-site.py`，再运行 `node tools/e2e/checks/run.mjs --only=project-dialog`。工装细节见 [E2E README](../tools/e2e/README.md)。

知识和学习各有专项入口 `bash scripts/acceptance-knowledge.sh` 与 `bash scripts/acceptance-learning.sh`。按涉及的业务选跑。历史分期验收方法见[迭代记录](https://github.com/andyxai/glossa/tree/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/iterations/README.md)，日常合作者走本页的公共入口。

## 3. 修改代码的落点

1. 先在[代码地图](ARCHITECTURE.md)找到职责：纯计算在 packages，端能力在 Rust/适配层，页面只组织交互。
2. 新增测试放在对应 src/ 中的 `*.test.ts`，由 workspace 自动发现。测试用例需覆盖行为、失败或竞争，避免只检查实现文本。
3. 改公共协议先改 plugin-api 的所有者文件与兼容测试，再更新宿主与插件指南；不暴露 core 或桌面内部对象。
4. 改数据库先读最高 schema；新库初始化与升级路径同步，测试迁移和保留用户资产。同步更新定版文档的 schema 元数据。
5. 新增前端 invoke 时补有行为的 UI mock；未知或不支持的操作应明确拒绝，不用通用空成功吞掉调用。
6. 本地包只经公开 exports 引用。lib 不反向调用服务或界面；页面不依赖启动装配；服务不注册 provider。先确认职责，再新增适配许可。
7. 测试/构建产物保持忽略。禁止顺手修改 vendor 的上游代码、个人数据或旧运行证据。

## 4. 产物与证据

| 路径 | 规则 |
|---|---|
| `runs/<域>/<批次>/` | 验收日志、截图、模型评测与临时诊断，不入库 |
| 根 `releases/<版本>/<平台>/` | 按交付规格归档安装包、manifest、SHA-256 与构建日志，不入库 |
| `docs/releases/` | 版本范围与签收文档，入库 |
| `tools/*/out/`、`dist/`、`target/` | 可重新生成的测试/构建缓存，不入库 |
| `tools/eval/**/gold/`、评测 fixtures | 可复现真值与合成资料，按各工装说明维护，不放私有原书正文 |

证据需标明命令、来源提交/工作树、日期与层级；模型评测另记模型、提示版本、数据集和样本数。更新 UI 指标基线必须检查具体增减及失败原因，不为让检查通过而降低门槛。

### 仓外输入

本地配置由运行者提供。

| 变量 | 用途 |
|---|---|
| `GLOSSA_BOOK_CORPUS`、`GLOSSA_MODEL` | 知识抽取评测用的书仓目录和模型名，也可用评测命令参数传入 |
| `GLOSSA_MD_FOLDER` | 原生真实书稿导入测试 |
| `GLOSSA_RERANK_MODEL_DIR` | 原生重排模型冒烟测试，目录内含 `model_quantized.onnx` |
| `GLOSSA_SIGNED_PACKAGE` | 插件跨语言验签测试用的签名包 |
| `GLOSSA_PLUGIN_DEV_INSTALL` | 置 1 时在 release 构建中开启插件手动安装入口 |
| `ACCEPTANCE_RUN_DIR` | 覆盖专项验收输出目录 |

```bash
node tools/eval/knowledge/run.mjs
GLOSSA_BOOK_CORPUS=/path/to/books node tools/eval/knowledge/run-extraction.mjs --chapters 9
```

## 5. 交付

发布命令、平台验证与回退顺序见[当前版本基线](releases/v0.1.4.md)。打包命令生成本机产物。Git 标签、附件上传与公开发布按[发版规范](releases/README.md#发布步骤)执行。

### 界面语言

桌面和 Android 共用一套界面。新文案使用 `t('简体中文原文')`，在 `apps/desktop/src/lib/i18n/` 补翻译。新增界面语言时，在该目录添加目录文件，在 `locales.ts` 注册语言标签、名称和所需的格式配置。语言选择器、地区匹配和目录完整性检查都从这里读取。应用默认跟随系统首选语言，手动设置优先并保存在本地，未覆盖语种使用英语。

基础功能优先用简体中文和英语验证完整操作。其他语言复用相同流程，用自动化检查核对翻译键、占位符和复数。阿语另实测 RTL、标点和阿语与其他语种混排。正文使用书籍自身的语言和方向，界面语言切换仅改变界面文案和显示格式。

### 桌面安装包

在目标系统运行 `npm run build`。macOS 默认生成 `.app` 和 `.dmg`，Linux 默认生成 `.deb`，Windows 默认通过 NSIS 生成 `.exe` 安装包。需要构建其他受支持的原生包时，可用 `npm run tauri:build -w @glossa/desktop -- --bundles <格式>` 指定。

### 打包交付流程

从项目根执行 `npm run release -- ...`。命令调用平台构建配置，在临时目录验收产物，通过后再把整份交付移到对应版本的目录。每份交付的 `manifest.json` 记录应用版本、发布版本、构建参数、源码状态、架构、签名和体积构成，`SHA256SUMS` 记录可下载文件的完整 SHA-256。可选的 `--max-size-mib` 逐件限制安装包大小。校验失败保留日志和中间目录。可用 `--dry-run` 预览命名和归档路径。`--force` 用于重试尚未分发的同一规格，新包验收通过后保留上一份产物作为备份。文件名与版本规则见[发版规范](releases/README.md#安装包命名)。

目录中的 `<发布版本>` 默认为应用版本。传入 `--release-id rc.N` 或 `--release-id local.<标识>` 时，目录带同样的后缀。

| 交付 | 参数 | 目录 |
|---|---|---|
| macOS | `--platform macos` 默认按本机架构，`--macos-target` 可指定 `aarch64-apple-darwin`、`x86_64-apple-darwin` 或 `universal-apple-darwin` | `releases/<发布版本>/macos/<架构>/dicts-<选项>/` |
| Android 直接分发 | `--platform android --android-package direct --android-version-code <编号>` 默认 ARM64，可用 `--android-target` 指定单一架构 | `releases/<发布版本>/android/<编号>/direct-<ABI>/dicts-<选项>/` |
| Android Play | `--platform android --android-package play --android-version-code <编号>` 生成一个包含各 ABI 的 AAB | `releases/<发布版本>/android/<编号>/play/dicts-<选项>/` |
| Android 兼容旧命令 | `--platform android --android-version-code <编号>` 同时交付 APK 和 AAB | `releases/<发布版本>/android/<编号>/all/dicts-<选项>/` |

macOS 的发布入口先校验已签名的 `.app`，再用 `hdiutil` 生成压缩 DMG，Finder 无需参与。开发机可用临时签名。对外分发仍需由版本负责人完成 Developer ID 签名和 Apple 公证。Android 会核对包名、版本、架构、证书和 16 KB 对齐。已生成的产物可用 `--skip-build --bundle-source <产物目录>` 重新验收，新清单把源码来源标为未知。

两端都支持 `--dictionaries all|en|zh|none`，默认随包安装中英文离线词典。`en` 只保留 WordNet，`zh` 只保留 CC-CEDICT，`none` 省去两份词典。许可文件和界面语言资源照常打包。安装后要使用未内置的词典，可以通过词典管理导入。

签收时按目标平台实际安装。Android 用上版同签名包覆盖升级，检查原阅读位置和词典选项。macOS 从 DMG 安装启动，检查书库和已选词典。上传、对外分发和替换正式发布由运营方单独执行。

Windows 构建环境使用 Visual Studio Build Tools 的 C++ 工具集、Windows SDK 和 Rust MSVC 工具链。安装后从 Windows 验证 WebView2、系统朗读和外部应用能否正常启动。Linux 的 `.deb` 会安装用于外部链接的 `xdg-utils` 依赖，测试朗读需另装 eSpeak NG。 [Tauri 构建环境](https://v2.tauri.app/start/prerequisites/) · [Windows 安装包](https://v2.tauri.app/distribute/windows-installer/)

也可在 macOS 交叉构建 Windows x64 内测包。准备 LLVM-MinGW UCRT、ONNX Runtime 1.31.0 的官方 NuGet 包、`makensis`、`7zz` 和 `unzip`。用非系统默认路径安装 NSIS 时，`NSISDIR` 指向含 `Stubs` 的目录。若环境提供独立的 LLVM 资源编译器，`--llvm-windres` 可指定其可执行文件。

```bash
rustup target add x86_64-pc-windows-gnullvm
node scripts/build-windows-cross.mjs \
  --llvm-mingw /path/to/llvm-mingw \
  --onnx-runtime /path/to/microsoft.ml.onnxruntime.1.31.0.nupkg \
  --dictionaries none \
  --output /path/to/new-windows-test-directory
```

输出目录包含未签名的 NSIS 安装程序、安装包 SHA-256 和解包后的词典及运行库校验记录。`--dictionaries` 也可选 `all`、`en` 或 `zh`，默认采用 `all`。在装有 WebView2 与 x64 Visual C++ v14 运行库的 Windows 11 上验证安装、覆盖升级及阅读功能。 [LLVM-MinGW 下载](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261117) · [ONNX Runtime NuGet 下载](https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.31.0/microsoft.ml.onnxruntime.1.31.0.nupkg) · [WebView2 分发](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) · [Visual C++ 运行库](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/)

### 应用图标

应用内标识和桌面图标共用 [Glossa 图标源文件](../apps/desktop/public/glossa-icon.svg)。调整图案时同步更新 [Android 自适应前景](../apps/desktop/src-tauri/app-icon-foreground.svg)。从仓库根目录重新生成各端资源。

```bash
npm run tauri -w @glossa/desktop -- icon src-tauri/app-icon.json --output "$PWD/apps/desktop/src-tauri/icons"
```

Android 初始化与打包会把已入库的图标资源同步到生成工程。macOS 打包使用同次生成的 `icon.icns`。

### Android AAB

安装 Android SDK、NDK、与生成工程兼容的 JDK，以及 Rust 交叉编译目标。在项目根运行 Android 初始化和打包命令。已有初始化工程可直接打包。界面文案和格式配置随同一 AAB 打包，应用内切换语言可离线完成。

```bash
npm run tauri:android:init -w @glossa/desktop
npm run release -- --platform android --android-package play --android-version-code 1001 --previous-android-version-code 1000
```

本地连接调试设备可运行 `npm run tauri:android:dev -w @glossa/desktop`。直接调用 Android 构建入口可用 `npm run tauri:android:build -w @glossa/desktop`，发布验收使用上面的发布脚本。生成的 Gradle 工程位于 `apps/desktop/src-tauri/gen/android/`。应用原生插件和启动 Activity 源码随仓，重新初始化时由脚本接入生成工程。

Android release 构建默认从原生库剥离静态符号表，保留运行时所需的动态符号。调试构建继续使用原有调试配置。

Android 工具链使用 `ANDROID_HOME`、`NDK_HOME` 和 `JAVA_HOME` 定位。若 `rustup target list --installed` 已列出目标而 Cargo 仍报 `can't find crate for core`，检查 `command -v cargo`、`rustc --print sysroot` 与 `rustup which cargo`。使用 rustup 管理目标时，让该工具链的 Cargo 和 rustc 同时位于 PATH 前面。

正式打包时，将环境变量 `GLOSSA_ANDROID_SIGNING_PROPERTIES` 指向仓库外的 Java properties 文件。文件包含 `storeFile`、`storePassword`、`keyAlias`、`keyPassword` 四项，`storeFile` 相对路径以该文件所在目录为基准。环境变量 `GLOSSA_BUNDLETOOL_JAR` 可指向官方 bundletool 的 JAR。发布脚本会检查 AAB 包名、版本号、格式和签名，并生成独立的产物清单。版本号示例应按 Play 上一发布记录调整。 [Android 签名](https://developer.android.com/studio/publish/app-signing) · [bundletool](https://developer.android.com/tools/bundletool)

应用安装下限由 `tauri.conf.json` 的 `bundle.android.minSdkVersion` 管理，目前为 26。打包前把它同步到现有 Gradle 工程，收件时检查 AAB 和通用 APK 的合并清单与配置一致。Android 的阅读界面依赖设备上的系统 WebView，系统版本与 WebView 版本须一起记录。 [Tauri 的 Android 安装下限](https://v2.tauri.app/distribute/google-play/#changing-the-minimum-supported-android-version) · [Tauri WebView 说明](https://v2.tauri.app/reference/webview-versions/#android-webview-android)

Android 的生成工程配置会关闭自动云备份，并为 Android 12 及以上写入应用存储排除规则。用户可从「设置 → 通用」手动导出和恢复备份。Play 构建使用运营方确认的公开 HTTPS 政策地址作为 `VITE_GLOSSA_PRIVACY_POLICY_URL`，应用的隐私说明会在本地显示，并提供打开完整政策的入口。 [Android 自动备份](https://developer.android.com/identity/data/autobackup) · [Play 隐私材料](releases/google-play-internal-test.md#3-隐私文案与-data-safety-核对)
