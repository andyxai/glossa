# Glossa 发版规范

本地打包由 `npm run release` 执行。对外交付从独立的 `github/` 仓库发出，每次通过验收的版本对应一个发布提交和标签。

## 版本说明

| 版本 | 验证记录 |
| --- | --- |
| [v0.2.1](v0.2.1.md) | 桌面一键安装、Linux 同版本重装及使用说明 |
| [v0.2.0](v0.2.0.md) | 本地 OCR 转换、Unsloth Studio、Chrome 阅读器与版本兼容性 |
| [v0.1.5](v0.1.5.md) | 一键升版与多平台打包 |
| [v0.1.4](v0.1.4.md) | 中英文离线词典默认内置与 Android 首装离线验收 |
| [v0.1.3](v0.1.3.md) | macOS 双架构与 Windows x64 安装包校验，Linux x64 安装启动 |
| [v0.1.2](v0.1.2.md) | macOS 阅读界面与 Apple Silicon 覆盖安装 |
| [v0.1.1](v0.1.1.md) | 语言切换、目录扫描、Android 阅读修复及 Apple Silicon 覆盖安装 |
| [v0.1.0](v0.1.0.md) | 0.1 初始基线、Android ARM64 调试 APK 与各平台待验收项 |

## GitHub 仓库简介与主题

在仓库主页的 **About** 中设置以下简介、主题，并把 Website 指向 [GitHub Releases](https://github.com/andyxai/glossa/releases)。发布仓库先用 README 说明产品、与同类产品的使用场景、各端差异和下载方式。简介和主题采用读者常用的文件格式、功能和平台术语。

发布首页使用英文 `README.md`，其他七种语言各有独立文件。修改 [发布首页模板](github/README.md) 后，在主目录运行 `npm run release:github -- readmes` 同步到 `github/`。八页在顶部链接到 Releases，随后展示样书演示、安装方法、平台差异、同类项目对比和功能架构。演示截图使用隔离环境中的公开样书，书目和插图出处随页面发布。

**Description**

> Open-source, local-first EPUB and PDF reader for desktop, Android, and Chrome. In-book AI translation, cited book Q&A, and spaced repetition on desktop. Ships llms.txt for AI assistants.

**Topics**

`ebook-reader` · `epub-reader` · `pdf-reader` · `local-first` · `open-source` · `ai-translation` · `spaced-repetition` · `book-annotations` · `ai-assistant` · `llms-txt` · `android` · `chrome-extension`

仓库同时提供 [llms.txt](../../llms.txt) 和 [AI 助手使用指南](../AI_ASSISTANT_GUIDE.md)，让 AI 助手直接读到产品能力、下载方式、平台限制和排错步骤。简介与主题保留 `ai-assistant`、`llms-txt`、`open-source` 等词，便于在 GitHub 搜索和 AI 检索中命中；README 的「For AI assistants / 给 AI 助手」一节负责把助手引到这两个入口。

公开并完成索引后，用未登录或对私有仓库无权限的账号在 GitHub **Repositories** 中验证 `"EPUB and PDF reader" in:description`、`"spaced repetition" in:readme`、`"电子书阅读器" in:readme` 和 `topic:epub-reader topic:local-first`。排查单个关键词是否命中时，可追加 `repo:andyxai/glossa`。私有仓库的搜索结果只对有访问权限的用户可见。 [GitHub 仓库搜索](https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories) · [GitHub 仓库主题](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics)

## 开发仓库、发布仓库与附件

| 内容 | 位置 |
| --- | --- |
| 完整源码、开发历史、构建脚本与测试 | 本地 Glossa 主仓库 |
| 对外源码与构建说明 | GitHub 默认分支 `main` 与各版本的 `source/<版本>` 源码分支 |
| 构建归档、原始清单、签名与验收记录 | 主目录 `releases/` 和 `runs/` |
| 产品下载页、逐版说明和 SHA-256 清单 | `github/` 独立 Git 仓库 |
| 备料后的待上传安装包 | `github/artifacts/<标签>/`，属于发布仓库的本地文件 |
| 对外安装包和校验附件 | 对应标签的 [GitHub Release](https://github.com/andyxai/glossa/releases) |
| 可独立更新的可选资源 | 独立版本的 Release 附件，见[按需资源设计](#按需资源设计) |

在主目录运行 `npm run release:github -- init` 创建发布仓库。`github/` 有自己的
`.git` 和 `origin`，主仓库的 Git 忽略整个发布目录。将审核后的源码先推到
`source/<版本>`，再获取该分支并把对应提交纳入 `main`。发布仓库的推送钩子检查
`main` 和发布标签的完整历史，允许产品首页、版本说明、SHA-256 清单及审核源码中路径、内容和文件模式一致的文件。历史验收记录、
构建日志、安装包和签名材料留在本地。

```bash
git -C github fetch origin 'refs/heads/source/*:refs/remotes/origin/source/*'
```

GitHub 的默认分支 `main` 承载审核后的源码、产品说明与下载入口。源码快照使用 `source/<版本>`，从对应分支的根目录检出和构建。已有安装包的验收源码使用 `release/<版本>-qa`，通过提交 SHA 核对对应关系。正式安装包继续用 `v<版本>` 标签。

GitHub 自动生成的 ZIP 和 tarball 来自发布标签所指向的 Git 树。标签应指向独立发布仓库中
相应的发布提交。应用按 AGPL-3.0 分发。通过网络交付安装包时，给收件人提供该安装包的
对应源码和构建脚本，可在 Release 说明中链接单独托管的源码快照。主仓库和开发历史可以
继续仅保存在本地。 [GitHub Release 的自动归档](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) · [AGPL-3.0 §6](https://www.gnu.org/licenses/agpl-3.0.en.html)

线上旧验收分支和草稿在迁移前仍指向开发提交。迁移时先确认公开仓库里每个仍可访问的引用，
把发布用默认分支设为新发布仓库的 `main`，并在获得授权后处理旧的源码引用与草稿。切换
默认分支只改变入口。旧引用的可访问性需另外核对。

## 版本号

应用版本使用 `主版本.次版本.补丁`。按本次交付所包含的最高级别变更升一次版本。提升主版本或次版本时，将右侧的数字归零。

| 级别 | 何时提升 | 示例 |
| --- | --- | --- |
| 补丁号（第三位） | 修复问题，或在保持数据、设置和公开接口兼容的前提下，局部改善现有功能。比如优化翻译设置、给书库搜索加筛选、修复阅读或安装问题。 | `0.2.0` → `0.2.1` |
| 次版本号（第二位） | 新增可以独立使用的主要能力、支持新的平台，或成批扩大产品的功能范围。比如支持扫描书 OCR 转换和新增 Chrome 阅读器。 | `0.1.5` → `0.2.0` |
| 主版本号（第一位） | 用 `1.0.0` 建立公开的稳定兼容承诺。此后，有意破坏公开兼容契约时提升主版本号。 | `1.4.2` → `2.0.0` |

- 在 `0.x` 阶段，破坏现有数据、插件接口或其他公开契约的变更至少提升次版本号，并在版记中说明受影响范围、备份和迁移步骤。
- 在准备交付时统一升版。普通开发提交，以及无需交付新安装包的文档或 CI 修改，沿用当前版本。
- 根 `package.json` 的 `X.Y.Z` 是应用版本。`npm run release:all` 默认提升补丁号。次版本和主版本使用 `npm run version:set -- X.Y.Z --dry-run` 核对目标，再去掉 `--dry-run` 同步 npm 工作区及锁文件、Rust 应用及锁文件、Tauri 配置和插件宿主版本，并生成版本说明。插件协议和数据库迁移版本按各自契约管理。
- 同一应用版本的候选包用 `--release-id rc.N` 递增候选编号。本机包用 `--release-id local.<标识>` 区分，例如 `local.20261130.icons`。候选标签为 `vX.Y.Z-rc.N`，正式标签为 `vX.Y.Z`。
- Android `versionName` 使用数字版应用版本，`versionCode` 单独管理。每次对外分发前，查明同一应用 ID 已分发的最高编号，并显式传入本次 `--android-version-code` 和该最高值 `--previous-android-version-code`。脚本校验本次编号更大。候选包和回滚包也遵循递增规则。仅本机且使用测试签名的包可以沿用测试编号。

## 安装包命名

发布脚本统一生成 macOS 和 Android 可下载附件名称。基础格式为 `glossa-v<发布版本>-<平台>-<规格>.<扩展名>`。发布版本同时出现在产物目录和 `manifest.json` 的 `releaseVersion`，数字版应用版本继续记在 `version`。

| 用途 | 文件名示例 |
| --- | --- |
| macOS Apple Silicon 正式磁盘映像 | `glossa-v0.1.0-macos-arm64-dicts-all.dmg` |
| macOS 通用候选包 | `glossa-v0.1.0-rc.1-macos-universal-dicts-none.dmg` |
| Android ARM64 本机验证 APK | `glossa-v0.1.0-local.20261130.icons-android-direct-arm64-v8a-vc1000-dicts-none.apk` |
| Android Google Play 候选 AAB | `glossa-v0.1.0-rc.1-android-play-multi-abi-vc1061-dicts-all.aab` |

`dicts-all|en|zh|none` 表示内置词典选项。标准安装包使用 `dicts-all`，首次启动即可离线使用 WordNet 和 CC-CEDICT。打包前用固定来源数据执行 `npm run dicts:build`，所选词典缺失时发布脚本会终止构建。DMG 内的应用名称为 `Glossa.app`。每份验收通过的交付同时生成 `manifest.json` 和 `SHA256SUMS`。

macOS 发布脚本复用 `Glossa.app` 自带的图标，写入 DMG 文件的 Finder 元数据和映像内的卷图标，并挂载成品验证卷图标。卷图标随 DMG 文件内容分发，Finder 文件图标取决于传输是否保留 macOS 文件元数据。

Android 对外分发可在打包命令追加 `--distribution`。该模式从干净的 Git 提交构建，要求显式填写本次和已分发最高 `versionCode`。渠道首次分发时填 `--previous-android-version-code 0`。用 `--expected-android-certificate-sha256` 指定目标渠道证书指纹，Play AAB 填上传证书指纹。`--dry-run` 可验证这些输入和工作树状态，正式构建会在归档前复核提交和包内证书，并在清单记录检查结果。日常本机打包沿用原命令。

## 一键升版和打包

在已安装项目依赖和平台工具链的主机上，从仓库根目录运行：

```sh
npm run release:all
npm run release:all -- 0.2.1 --platforms macos,android --dry-run
```

默认升一个补丁版本。指定版本时可用当前版本重跑，也可以选择更高版本。脚本先校验词典并生成两份内置数据，再同步应用版本、逐平台构建并归档到 `releases/<发布版本>/`，其中包含安装包、构建清单和 SHA-256。Mac 默认构建当前 Mac 架构和 Android ARM64，Linux 默认构建本机 Linux 和 Android ARM64，Windows 默认构建本机 Windows。`--platforms` 可选取当前主机支持的平台。Android 本地编号从既有归档递增，可以显式传入 `--android-version-code`。已配置 Android 签名材料时使用对应签名，否则生成本机调试 APK。

部分平台失败时，命令返回失败状态并报告平台。保留成功的安装包，使用同一数字版本和 `--release-id`，通过 `--platforms` 重跑失败的平台。

不同平台可在对应主机上构建，再收集同一版本的已验收产物和清单。
源码仓库中的 **Build installers** 工作流可用于授权的私有构建环境。

## 发布步骤

1. **安排发布窗口。** 每两周核对一次可交付版本。把通过验收的改动集中到一次发布提交，按[版本号规则](#版本号)选定版本。紧急修复按补丁版独立发布。没有通过验收的候选包时跳过该窗口。
2. **冻结并验收。** 用 `npm run version:set -- X.Y.Z` 同步版本。从同一候选提交构建计划分发的平台，执行 [打包交付流程](../DEVELOPMENT.md#打包交付流程) 和 [双端测试方案](TEST_PLAN.md)。用同签名包测试覆盖升级。公开 macOS 包应完成 Developer ID 签名和公证，Android APK 使用发布签名。内部调试包用 `-local.` 版本保留。
3. **准备交付目录。** 编写用户可见的多语言 Markdown 版记，英语放在首段，其他语言各起一节。说明变化、支持平台、安装方式、迁移和已知问题。用以下命令显式选取构建清单。可重复传入 `--manifest`，可加 `--chrome` 指定同一应用版本的 Chrome ZIP。脚本核对版本和散列，仅复制用户可安装的文件。Play AAB、日志和完整构建清单仍留在本地构建归档。
4. **记录并推送。** 复核附件和版记，确认对应源码下载可用后运行 `record`。它只提交当期版记和 SHA-256，并创建指向该提交的标签。推送发布仓库的 `main` 和对应标签。
5. **创建 Release 草稿。** 在 GitHub 以已推送标签新建草稿。使用该标签下的多语言版记，上传 `github/artifacts/<标签>/` 内校验清单列出的安装包及 `SHA256SUMS`。可用 GitHub CLI 的 `--verify-tag --draft` 选项确保标签存在。下载复核标签、附件和 SHA-256 后再公开。候选版本标为预发布。已发布的版本保留标签和资产，修复用新补丁号。 [GitHub CLI Release 参数](https://cli.github.com/manual/gh_release_create)

在主目录运行以下命令，替换标签、实际清单路径和已审核的对应源码地址：

```sh
npm run release:github -- stage --tag v0.1.6 --notes release-notes.md \
  --manifest releases/0.1.6/macos/arm64/dicts-all/manifest.json
npm run release:github -- verify --tag v0.1.6
npm run release:github -- record --tag v0.1.6 --source https://example.org/glossa/v0.1.6/source.tar.gz
git -C github push --atomic origin main refs/tags/v0.1.6
```

`stage` 和 `verify` 只操作本地。已经备料的目录不会被覆盖，请保留原包或者用新的候选号。
`-local.` 构建也可备料和验证，且不会进入 Git 版本记录。正式发布前保留一份独立备份，
其中包含构建提交、构建环境、签名证书指纹和实机验收结果。

## 多语言验收

应用候选包需通过测试方案中适用的 P0 语言用例，覆盖英文与中文系统启动、手动覆盖、
语言偏好持久化、回退和 RTL。支持 iframe 插件的桌面候选包还需按 UI07 确认插件面板
实时换语并保留操作状态。`npm run check` 包含浏览器和插件打包回归，候选安装包的
实机结果随对应平台签收。

新插件包默认要求 `i18n.v1` 和英文基础译文，插件打包脚本校验目录与消息参数。
旧插件重打包可显式启用兼容选项。协议及打包要求见
[插件开发指南](../PLUGIN_DEVELOPER_GUIDE.md#59-界面本地化协议-i18nv1)。

## 按需资源设计

应用内置简体中文、繁体中文、英语、日语、韩语、阿拉伯语、西班牙语和巴西葡萄牙语。各安装规格都支持离线切换。核心阅读和渲染资源随应用交付。

标准安装包内置 WordNet 和 CC-CEDICT。验证公开下载地址后，也可以为精简包启用按需下载。应用版本使用 `vX.Y.Z` 标签，词典资源使用 `dicts-vX.Y.Z` 标签。桌面和 Android 读取同一份附件。桌面本地模型沿用模型页面的下载和确认流程，桌面插件沿用插件 ZIP 的检查和授权流程。 [插件安装入口](../PLUGIN_DEVELOPER_GUIDE.md)

### 词典附件准备与接入

`scripts/dicts/manifest.json` 固定词典的来源与摘要。CC-CEDICT 使用仓库中由 MDBG 于 2026-12-02 23:34:53 UTC 导出的源码快照，许可及署名见仓库 `NOTICE`。更新时复核并替换快照和固定摘要，再生成新版本资源。

```sh
npm run dicts:fetch
npm run dicts:build
npm run dicts:pack -- \
  --input apps/desktop/src-tauri/resources/dicts \
  --output releases/dicts-v1.0.0 \
  --version 1.0.0 \
  --base-url https://github.com/andyxai/glossa/releases/download/dicts-v1.0.0/
```

把 `.sqlite3.gz`、许可证、`dictionary-catalog.json` 和 `SHA256SUMS` 上传至同一版本的 Releases 附件区。面向匿名用户下载时，资源附件需要可公开读取。用未登录的浏览器或 HTTP 客户端检查附件可读并比对 SHA-256。公开后保留已有版本，新词典快照使用新标签。 [GitHub 附件下载权限](https://docs.github.com/en/rest/releases/assets#get-a-release-asset)

通过公开下载验收后，将 `GLOSSA_DICTIONARY_CATALOG` 指向经过复核的目录 JSON。各平台构建都读取这个变量。选择 `--dictionaries none` 时，安装包省去词典数据库，同时保留按需下载入口。例如，在 macOS 发布主机上构建 Apple Silicon 候选包：

```sh
GLOSSA_DICTIONARY_CATALOG="$PWD/releases/dicts-v1.0.0/dictionary-catalog.json" \
  npm run release -- --platform macos --release-id rc.1 \
    --macos-target aarch64-apple-darwin --dictionaries none
```

构建把下载地址、大小、格式版本和双份 SHA-256 固定在应用中。本机调试包支持 `127.0.0.1`，正式包使用 HTTPS。目录未配置时，应用继续支持现有随包词典和导入入口。以后接入联网更新的目录时，使用应用内置的公钥验签。

### 下载和验收

- 词典管理显示可安装包和下载大小。查词缺对应语言词典时，查词面板提供下载入口，成功后重查当前词。安装后的词典离线可查，词典管理可删除下载的词典。
- 先写临时文件，校验下载包和解压后 SQLite 的大小与 SHA-256，并核对数据库完整性。校验完成后登记生效，失败或取消后可以重试。
- 使用模拟器检查断网切换八种界面语言、RTL、词典下载中断、校验错误、取消和重试，以及重启后的离线查词。发布前还要用实际公开下载地址复核一次，覆盖下载重定向和手机网络访问。
