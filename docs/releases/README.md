# Glossa 发版规范

公开交付以 Git 标签和 GitHub Release 为准。本地打包由 `npm run release` 执行。

## 版本说明

| 版本 | 验证记录 |
| --- | --- |
| [v0.1.5](v0.1.5.md) | 一键升版与多平台打包 |
| [v0.1.4](v0.1.4.md) | 中英文离线词典默认内置与 Android 首装离线验收 |
| [v0.1.3](v0.1.3.md) | macOS 双架构与 Windows x64 安装包校验，Linux x64 安装启动 |
| [v0.1.2](v0.1.2.md) | macOS 阅读界面与 Apple Silicon 覆盖安装 |
| [v0.1.1](v0.1.1.md) | 语言切换、目录扫描、Android 阅读修复及 Apple Silicon 覆盖安装 |
| [v0.1.0](v0.1.0.md) | 0.1 初始基线、Android ARM64 调试 APK 与各平台待验收项 |

## GitHub 仓库简介与主题

公开时在仓库主页的 **About** 中设置以下简介与主题。简介覆盖读者会搜的产品类别和用途，README 首段介绍使用方式。各语言标题使用当地读者常见的阅读器、翻译和文件格式术语。

**Description**

> Local-first EPUB and PDF reader with AI translation, book Q&A with source citations, and spaced repetition. Open source for desktop and Android.

**Topics**

`ebook-reader` · `epub-reader` · `pdf-reader` · `local-first` · `ai-translation` · `spaced-repetition` · `tauri` · `android`

公开并完成索引后，在 GitHub 的 **Repositories** 结果中试搜 `"EPUB and PDF reader" in:description`、`"AI translation" in:readme` 和 `topic:epub-reader topic:local-first`。排查单个关键词是否命中时，可追加 `repo:andyxai/glossa`。 [GitHub 仓库搜索](https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories) · [GitHub 仓库主题](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics)

## 开源仓库与发布附件

| 内容 | 位置 |
| --- | --- |
| 源码、构建脚本和锁文件、许可证与第三方声明、贡献指南、版本说明 | Git 仓库 |
| 本地安装包、构建清单、校验文件和构建日志 | 根目录 `releases/`，已被 Git 忽略 |
| 通过验收的用户安装包、发布清单及 SHA-256 | 对应标签的 [GitHub Release](https://github.com/andyxai/glossa/releases) |
| 可独立更新的可选资源 | 独立版本的 GitHub Release 附件，见[按需资源设计](#按需资源设计) |

公开仓库前，核对待公开的 Git 历史、现有标签和授权文件，确认没有签名材料、凭据、私人样书或不可再分发的数据。发布前用 `npm run check:repository` 检查已跟踪文件；`.gitignore` 只影响未跟踪文件。安装包对应的源码和生成脚本通过同一标签提供。第三方资源随附件保留适用的许可证、来源和声明。

## 版本号

- 交付包含兼容性修复或维护性修改的安装包时，应用版本递增补丁号。例如阅读器故障、翻译回归或安装问题的修复从 `0.1.0` 升到 `0.1.1`。
- `0.2.0` 用于新增或调整用户可见能力。处于 `0.x` 期间，如有破坏性变更，至少提升次版本号，并注明迁移、备份和插件兼容要求。
- `1.0.0` 用于首次明确承诺公开兼容契约。此后，破坏公开契约的变更提升主版本号。
- 根 `package.json` 的 `X.Y.Z` 是应用版本。执行 `npm run version:set -- 0.1.1 --dry-run` 查看计划，去掉 `--dry-run` 后同步 npm 工作区及锁文件、Rust 应用及锁文件、Tauri 配置和插件宿主版本，并为新版本生成说明。插件协议和数据库迁移版本按各自契约管理。
- 用 `--release-id rc.N` 区分候选包，同一版本的下一候选包递增 `N`。用 `--release-id local.<标识>` 区分本机包，例如 `local.20261130.icons`。省略参数使用正式版标识。候选标签为 `vX.Y.Z-rc.N`，正式标签为 `vX.Y.Z`。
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
npm run release:all -- 0.1.6 --platforms macos,android --dry-run
```

默认升一个补丁版本。指定版本时可用当前版本重跑，也可以选择更高版本。脚本先校验词典并生成两份内置数据，再同步应用版本、逐平台构建并归档到 `releases/<发布版本>/`，其中包含安装包、构建清单和 SHA-256。Mac 默认构建当前 Mac 架构和 Android ARM64，Linux 默认构建本机 Linux 和 Android ARM64，Windows 默认构建本机 Windows。`--platforms` 可选取当前主机支持的平台。Android 本地编号从既有归档递增，可以显式传入 `--android-version-code`。已配置 Android 签名材料时使用对应签名，否则生成本机调试 APK。

部分平台失败时，命令返回失败状态并报告平台。保留成功的安装包，使用同一数字版本和 `--release-id`，通过 `--platforms` 重跑失败的平台。

一次构建四个平台时，在 GitHub Actions 启动 **Build installers**，填写应用版本和 Android 测试编号。各平台从同一提交运行同一脚本，成功后在该次运行的 Artifacts 中下载。工作流的产物用于验收，正式签名、提交版本变更及发布附件按下节执行。 [GitHub Actions 运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

## 发布步骤

1. **冻结版本。** 用 `npm run version:set -- X.Y.Z` 同步版本，填写 `docs/releases/vX.Y.Z.md` 的用户可见变化、各平台支持范围、数据迁移和已知问题。
2. **验证候选提交。** 在干净工作树上运行 `npm ci`、`npm run check` 和 `npm run test:rust`。按计划分发的平台执行[打包交付流程](../DEVELOPMENT.md#打包交付流程)，记录提交、目标架构、词典选项和 Android 版本编号。按[双端测试方案](TEST_PLAN.md)完成安装、核心功能、UI 和平台专项验收。已有上一版时，用同签名包测试覆盖升级，检查书库、笔记和阅读进度。
3. **签收发布包。** 复核每份交付的 `manifest.json` 和 `SHA256SUMS`。公开分发的 macOS DMG 使用 Developer ID 签名并完成 Apple 公证。Android 侧载提供正式签名 APK，Play 提交签名 AAB，并记录对应轨道及验收结果。内部测试包需在说明中标清签名和用途。
4. **标记并发布。** 对验收通过的提交创建附注标签 `vX.Y.Z`。先建 GitHub Release 草稿，填写版本说明，按平台和架构上传通过验收的用户安装包、清单及校验文件。同一 Release 内各规格的 `manifest.json` 和 `SHA256SUMS` 附件用对应安装包的文件名作前缀，校验文件内部仍使用原安装包名。Android 用户下载 APK，Play 渠道使用 AAB。复核下载和 SHA-256 后公开草稿，候选标签对应预发布。
5. **处理发布后问题。** 保留已发布标签和附件。需要修复时，发布新的补丁版本，并在原发布说明中注明影响和替代版本。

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
