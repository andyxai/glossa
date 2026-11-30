# Glossa 发版规范

`0.1.0` 是 Glossa 的首个产品版本，功能范围和验收记录见 [0.1.0 版本基线](v0.1.0.md)。版本号定义、安装包验收和公开发布分别记录。本地构建可以先交付测试，公开发布以对应 Git 标签和 GitHub Release 为准。

## 版本号

- `0.1.1` 用于兼容性修复，例如阅读器故障、翻译回归或安装问题。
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

`dicts-all|en|zh|none` 表示内置词典选项。DMG 内的应用名称为 `Glossa.app`。`npm run release -- --platform android --android-package direct --release-id local.20261130.icons --android-version-code 1000 --dictionaries none --dry-run` 可预览名称、目录及构建参数。每份验收通过的交付同时生成 `manifest.json` 和 `SHA256SUMS`。

## 发布步骤

1. **冻结版本。** 用 `npm run version:set -- X.Y.Z` 同步版本，填写 `docs/releases/vX.Y.Z.md` 的用户可见变化、各平台支持范围、数据迁移和已知问题。
2. **验证候选提交。** 在干净工作树上运行 `npm ci`、`npm run check` 和 `npm run test:rust`。按计划分发的平台执行[打包交付流程](../DEVELOPMENT.md#打包交付流程)，记录提交、目标架构、词典选项和 Android 版本编号。按[双端测试方案](TEST_PLAN.md)完成安装、核心功能、UI 和平台专项验收。已有上一版时，用同签名包测试覆盖升级，检查书库、笔记和阅读进度。
3. **签收发布包。** 复核每份交付的 `manifest.json` 和 `SHA256SUMS`。公开分发的 macOS DMG 使用 Developer ID 签名并完成 Apple 公证。Android 侧载提供正式签名 APK，Play 提交签名 AAB，并记录对应轨道及验收结果。内部测试包需在说明中标清签名和用途。
4. **标记并发布。** 对验收通过的提交创建附注标签 `vX.Y.Z`。在 GitHub Release 中填写版本说明，按平台和架构上传安装包、清单及校验文件。签名材料留在仓外，构建产物作为发布附件交付。
5. **处理发布后问题。** 保留已发布标签和附件。需要修复时，发布新的补丁版本，并在原发布说明中注明影响和替代版本。

## 0.1.0 当前交付

已完成本地 Android ARM64 APK 和 macOS Apple Silicon APP/DMG 构建及产物校验。这批本地测试包使用调试或临时签名，均未内置离线词典。实际安装启动、正式分发签名及公开发布仍待完成。发布范围以最终验收通过的平台和附件为准。
