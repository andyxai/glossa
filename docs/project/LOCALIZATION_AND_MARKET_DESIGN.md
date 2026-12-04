# Glossa 多语言与 Google Play 地区发行方案

**状态**　2026-11-20，英语、简中、繁中、日语、韩语、阿语、通用西语和巴葡均已随应用打包。历史模拟器记录覆盖三种新增语言的离线切换、未覆盖设备语言回退英语，以及阿语界面的日韩阿原文混排。已校订韩语书库、阅读工具、朗读、备份与助手常用文案，并修订阿语、西语和巴葡的面板操作名称。后续由 Codex 完成文案复核和 Android 17 稳定版模拟器回归。首批 Play 国家验证按日本、韩国、沙特、阿联酋和科威特推进。 [本地验证记录](https://github.com/andyxai/glossa/blob/a6e3c5c144e617f1434d7637221e9d30da6bc726/docs/history/iterations/mobile-reading-experience/README.md#6-工作树验证记录)

Android 使用同一个 `com.glossa.reader` 和同一套 `ai,cloud` 构建，每个发布版本产出一个供 Google Play 上传的签名 AAB。React 界面文案随应用语言切换，托管翻译按服务地区应用默认值和可用性，Google Play 按 Play 账号国家决定分发和定向商品详情。书库、阅读、标注和学习数据共用现有模型。一个应用承载这些地区差异，也符合 Play 对高度相似应用采用单一应用的方向。 [Google Play 重复内容政策](https://support.google.com/googleplay/android-developer/answer/9899034?hl=en)

## 1. 现状与改造入口

| 现状 | 改造入口 |
|---|---|
| `zh-Hans` 直接用原文，`zh-Hant`、`en`、`ja`、`ko`、`ar`、`es`、`pt-BR` 已接入文案目录。翻译和 AI 输出继续使用独立的共享语言注册表。 | [语言运行态](../../apps/desktop/src/lib/language.ts) · [文案目录](../../apps/desktop/src/lib/i18n/catalog.ts) · [共享语言注册表](../../packages/core/src/language.ts) |
| Android 与桌面共用 WebView 界面。启动经 `system_locale` 取设备首选标签，读本地 `ui.locale`，挂载前设置 `<html lang dir>`。跟随模式在回前台和系统语言变更事件后重新匹配 | [启动入口](../../apps/desktop/src/main.tsx) · [语言设置适配](../../apps/desktop/src/lib/language-settings.ts) · [语言变化处理](../../apps/desktop/src/lib/i18n/index.tsx) |
| 翻译走用户配置的 AI 服务，目标语种支持单书和全局设置，缺省取系统语言。划词译文已按目标语言设置方向，移动端通过能力表隐藏全文翻译 | [翻译服务](../../apps/desktop/src/services/translation.ts) · [平台能力表](../../apps/desktop/src/lib/capabilities.ts) |
| Tauri 的 Android 构建可生成 APK 和单一 AAB，发布脚本收集 AAB 并校验包名、版本和签名。保留生成工程覆盖脚本，可在忽略的 `gen/` 重新同步语言资源及签名配置。 | [构建命令](../../apps/desktop/package.json) · [发布脚本](../../scripts/release.mjs) · [Android 工程覆盖](../../scripts/configure-android.mjs) |

## 2. 语言与地区的生效规则

| 设置或信号 | 生效顺序与用途 |
|---|---|
| 界面语言 `ui.locale` | 首次安装默认「跟随系统」。显式选择优先。自动模式读取设备首选 BCP 47 标签，先匹配完整标签和脚本，再匹配明确共享的通用语言包。首选语言没有可用目录、标签不可读或无效时显示 `en`。 |
| 书籍和原文语言 | 优先用书籍元数据，按现有规则结合段落文字识别。书籍方向、分页和选区由阅读器控制。 |
| AI 输出语言 | 保留已有 `content.outputLanguage`。显式设置优先，自动模式跟随应用界面。 |
| 翻译目标 | 显式单书设置 → 显式全局设置 → 托管翻译的地区默认值（如有）→ 系统语言。用户自配引擎延续当前的系统默认值。默认值只在运行时计算，已有设置都按用户选择处理。 |
| 服务地区 `market` | 用户明确选择的服务地区。待首方托管服务实际需要地区差异时，在启用流程提供国家选择，缺省使用 `GLOBAL`。服务地区控制该服务的默认值、客服入口和发布开关。 |
| Play 账号国家 | 由 Play 用于商品详情定向、轨道分发和购买。用户更改 Glossa 内的语言或服务地区时，Play 仍按自己的账号信号决策。 [Play 国家分发规则](https://support.google.com/googleplay/android-developer/answer/7550024?hl=en) |

例如，用户在沙特，系统偏好为 `ja-JP`，所选服务地区为 `SA`，Play 账号国家为 `JP`，并为当前书指定 `ko`。Glossa 显示日语界面，托管翻译按 `SA` 配置输出韩语，商店展示日本商品详情。首次启用前可保持 `GLOBAL`，语言、时区和 SIM 等设备信号均无需参与服务地区的解析。若上线的服务确实受地域限制，由后端按该服务明确的规则校验资格，用户选择的 `market` 仅代表偏好。

### 首批界面语言包

首批随应用打包英语、简体中文、繁体中文、日语、韩语、现代标准阿拉伯语、通用西班牙语和巴西葡萄牙语。Codex 审校书库、阅读、回收站、扫描、朗读、备份及外部工具的文案，结合实际流程检查术语、动作和错误提示。目录自动测试检查文案键覆盖、占位符、阿语复数分支和设备标签匹配。法语、德语，以及东南亚和南亚的其他语种进入后续候选。 [目录检查](../../apps/desktop/src/lib/i18n.test.ts)

| 设备首选语言示例 | 首批命中的界面包 | 匹配规则 |
|---|---|---|
| `en-US`、`en-GB`、`en-IN` | `en` | 英语通用包，也是全局回退。 |
| `zh-CN`、`zh-SG`、`zh-TW`、`zh-HK` | `zh-Hans`、`zh-Hant` | 显式的 `Hans` 或 `Hant` 优先，其次按区域约定匹配。 |
| `ja-JP`、`ko-KR` | `ja`、`ko` | 分别命中日语、韩语。 |
| `ar-SA`、`ar-AE`、`ar-KW`、`ar-EG` | `ar` | 共用现代标准阿拉伯语，界面走 RTL。 |
| `es-MX`、`es-ES`、`es-419` | `es` | 共享通用西语文案，数字和日期可按原始区域标签格式化。 |
| `pt-BR` | `pt-BR` | 启用巴葡文案。若未交付 `pt-PT` 或通用葡语包，`pt-PT` 自动模式显示英文，用户仍可在设置中选巴葡。 |
| `ne-NP`、`is-IS` 或缺失语言标签 | `en` | 当前没有匹配的已交付文案目录，显示英文。 |

开发构建已开放八种界面语言供验收。设备处于任何国家的用户都可以手动选择，也可以切回「跟随系统」。设置页用各语言的自称展示选项，并保留「界面语言 / Interface language」入口。

验收应覆盖同一个国家的多种系统语言，例如 `en-CA → en`、未交付法语时 `fr-CA → en`。已交付语言在其他国家或区域仍照常可用，例如 `ar-EG → ar`。当设备首选语言未覆盖，即使系统语言列表中的第二项已覆盖，自动模式也显示英文。由此可以用同一套数据测试首次启动、设置页和离线回前台。 [语言匹配测试](../../apps/desktop/src/lib/language.test.ts)

## 3. UI 文案与阿语排版

### 文案与格式

- 继续用现有 React 目录维护共享 UI。新增 `ko.ts`、`ar.ts`、`es.ts`、`pt-BR.ts`，按验收进度注册。UI 匹配层保留原生和 WebView 提供的完整标签，按已交付目录与明确的共享规则匹配，既有 `ui.locale` 保存值继续兼容。共享语言注册表可继续用 `pt` 表示翻译目标等通用语言能力，UI 目录用 `pt-BR` 表示在地文案。沿用现有中文键，并把新增计数文案表示为按复数类别选取的模板。保留英文 `单数|复数` 文案的兼容读取。 [语言运行态](../../apps/desktop/src/lib/language.ts) · [共享语言注册表](../../packages/core/src/language.ts)
- 复数规则用 `Intl.PluralRules`，阿语覆盖 `zero`、`one`、`two`、`few`、`many`、`other`；显示数值用 `Intl.NumberFormat`。统一格式化可见的日期和时间，跟随系统时保留与命中文案匹配的完整语言标签用于格式化。缓存键、导出协议、文件路径和 API Key 使用原始值。CI 扩展现有目录检查，覆盖键集、必需占位符、分支完整性和移动端用户可见错误。未覆盖的运行时键依次查英语和原文。
- 首发路径中的 Rust 与服务端错误逐步映射到稳定的错误码和参数，由 React 给出当前语言的错误说明与操作提示，原始诊断留在详情或日志。
- 同一 AAB 的基础模块携带 WebView 文案和少量 Android 原生字符串。原生 `values` 使用英语默认资源，为已交付语种增加对应 `values-*`，首期关闭 Gradle 语言资源拆分，使已交付语言可以离线切换。应用内显式设置沿用 `ui.locale`，自动模式通过 Android 原生桥读取设备首选标签并响应前后台语言变化，App 控制的原生界面应用同一匹配结果。若后续接入 Android 13+ 的系统级应用语言选择器，以 Android 应用语言为显式偏好源，迁移一次旧设置并让两个入口共享状态。 [Android 本地化资源](https://developer.android.com/training/basics/supporting-devices/languages) · [Android 应用语言偏好](https://developer.android.com/guide/topics/resources/app-languages) · [AAB 语言资源拆分](https://developer.android.com/guide/app-bundle/configure-base)

### 官方语言资源的交付

ReadEra 设置截图中部分语种有下载标记，官方 Play 更新记录也确认新增过界面译文。截图可以用于借鉴语言选择和下载提示的交互。是否通过 Play 语言拆分、应用内资源下载或插件交付，有待现场验证。Play 支持为同一 AAB 按需下载原生语言资源。 [ReadEra Google Play 更新记录](https://play.google.com/store/apps/details?id=org.readera&hl=en_ZA) · [Android 按需下载语言](https://developer.android.com/guide/playcore/feature-delivery/on-demand)

Glossa 首批把官方文案目录当作应用数据管理并随包发布。已有插件协议中的 `catalog.languages` 声明的是语言元数据，例如脚本和方向。若后续长尾语种需要按需下载，使用独立的官方文案数据包，校验应用兼容版本、目录键和内容摘要，下载验证完成后再切换。等待下载、安装失败或离线时保持当前可用语言，自动模式首次启动兜底使用英语。 [Glossa 插件语言元数据](../PLUGIN_DEVELOPER_GUIDE.md)

每次增加语言时，先在 `lib/i18n` 补齐目录并检查占位符、复数和术语，再在 `UI_CATALOG_LOCALES` 注册匹配规则及设置页自称。WebView 目录作为 React 静态资源随基础模块发布。若应用定义了 Android 原生提示文字，则在同一构建补对应资源和英文默认值，并用 Play 安装包在断网状态验证资源可用。系统提供的选择器本身由 Android 负责本地化。 [界面目录](../../apps/desktop/src/lib/i18n/catalog.ts) · [语言选项与匹配](../../apps/desktop/src/lib/language.ts) · [目录检查](../../apps/desktop/src/lib/i18n.test.ts)

### 阅读器与 RTL

- 壳层的布局跟随根节点 `dir`。用 CSS 逻辑属性处理栏位、内外边距和边线，按语义翻转返回、展开等方向图标。原生视图启用 `supportsRtl`，同时检查 Android WebView 的边缘返回、弹层位置、焦点和屏幕阅读顺序。书页翻页箭头和手势依据书籍阅读方向。
- 原文容器使用书籍自己的语言和排版，译文容器显式设置目标语种的 `lang` 和 `dir`，包括阿语界面里的 LTR 译文。搜索和笔记这类内容方向未知的自由输入用 `dir="auto"`，书名、网址、页码等混排片段用双向隔离。测试 EPUB 原文竖排、阿语译文回放、混排数字与标点、选择范围和复制文本。
- 测试构建已开放 `ar`。Codex 使用 Android 17 稳定版模拟器与 macOS 构建，检查书库、导入、阅读、翻译设置、AI Key 配置、错误和离线说明的 RTL 布局，并复核商店截图。

## 4. 地区配置和翻译接入

项目先交付离线可用的语言功能和 `GLOBAL` 基线。等到首方托管翻译需要按市场启停或调整默认值，再接服务端配置。现有自配 AI 服务仍经同一翻译服务和 Gateway 调用。托管服务须由用户主动启用，之后才能把选中的正文发往首方翻译端点。

### 配置契约

托管接入时，由 `composition` 装配地区配置服务，在用户进入托管翻译功能时异步读取，离线启动照常打开书库。服务端负责按 `market` 和 `versionCode` 解析整份快照。以下示例表示沙特托管翻译可用，阿语是默认目标，实际市场参数等服务上线时确认。

```json
{
  "schemaVersion": 1,
  "revision": 27,
  "market": "SA",
  "validUntil": "2026-11-20T00:00:00Z",
  "managedTranslation": {
    "enabled": true,
    "defaultTarget": "ar",
    "policyRevision": "sa-translation-3"
  }
}
```

- 客户端经固定 HTTPS 服务地址请求，支持 `ETag`，按市场及兼容的客户端版本保存最后有效的配置。请求业务参数只需市场和构建版本。配置服务只接受定义过的字段和值域。模型、路由、地区词表和提示词留在服务端，`policyRevision` 标识影响译文或缓存可用性的规则集。
- 在有效期内，超时或临时断网可继续用同市场缓存展示状态。未知、缺失、损坏或过期时回到 `GLOBAL` 基线，托管请求暂停并提供重试。HTTP `304` 只复用仍有效的快照，过期后重新取完整配置。服务端每次执行托管请求都按当前资格和开关校验，因此可立即拦下有旧配置的请求。每次切换地区都撤下旧地区快照并使上一次选择发出的请求失效，即使用户随后切回同一地区。同一市场的配置回滚通过发布更高 `revision` 的有效快照完成。
- 若地区策略会影响译文，托管路线的段落缓存、章节状态和打开章节时的译文回放均以市场和 `policyRevision` 隔离，叠加已有的语言、引擎、提示词及术语表等适用维度。切换策略时，活跃任务停止继续派发，迟到的结果只能归入原任务的缓存范围。后端关停时，所有新托管请求都受校验，译文回放遵循该服务明确的离线使用规则。
- 平台能力表控制功能入口，执行层继续校验对应的平台能力。地区服务判断托管路线是否可用，AI 服务继续检查联网、配置和预算。需要地区 SDK 时，在实际调用前根据已验证的配置和适用同意状态显式初始化，并验证 SDK 的 manifest 自动初始化入口已按需关闭。`getBillingConfigAsync()` 仅留给实际购买场景的一次性查询，按 Play 要求避免持久化或用于画像、广告和营销追踪。 [Google Play Billing 查询规则](https://developer.android.com/google/play/billing/integrate#query-users-billing-config)

## 5. Play 上架、隐私与分发

商品详情各语言草案、测试轨道配置和数据处理核对表见 [Google Play 测试发布材料](../releases/google-play-internal-test.md)。

| 项目 | 执行方式 |
|---|---|
| 签名与产物 | 版本化 Android 原生模板或最小覆盖文件，使干净检出能重建原生设置。扩展发布脚本收集 Gradle AAB 输出，验证应用 ID、递增 `versionCode`、上传密钥签名和移动端依赖排除，记录包哈希。Play 使用 Play App Signing；APK 仍用于本地装机验证。 [Tauri Play 构建指引](https://v2.tauri.app/distribute/google-play/) · [Android 签名](https://v2.tauri.app/distribute/sign/android/) |
| 商品详情 | 主商品详情建议用 `en-US`，配置实际需要的语言译文。日本用日语默认、韩国用韩语默认，沙特/阿联酋/科威特可共享阿语默认商品详情并提供英语译文。某国需要独立截图、客服或卖点时，才拆成该国的自定义详情。同一个国家只能绑定一套按国家定向的自定义详情，自定义详情的语言版本需显式配置。素材展示该市场实际可用的功能。 [自定义商品详情说明](https://support.google.com/googleplay/android-developer/answer/9867158?hl=en) |
| 上架与灰度 | 内部轨道验证同一构建产物和应用内模拟地区，内部轨道本身没有按国家筛选。用目标 Play 国家账号单独核验详情、安装和更新，在封闭轨道验证地区分发。生产按 JP → KR → SA/AE/KW 开放国家；已上架应用的版本更新需要控制覆盖率时，再使用 Play 分阶段发布。托管能力灰度由服务端单独控制。 [国家与轨道](https://support.google.com/googleplay/android-developer/answer/7550024?hl=en) · [分阶段发布](https://support.google.com/googleplay/android-developer/answer/6346149?hl=en) |
| 隐私与同意 | Play Console 与应用共用一个全球可访问的公开 HTML 隐私入口，按浏览器语言或显式语言选择展示，提供稳定的语言链接。地区条款按实际数据流审定，覆盖第三方模型收到的选中文本、传输、保留、删除和 SDK 行为；应用内需要的披露和同意在对应动作前完成，按适用的政策版本记录。Data safety 随实际采集和共享更新。 [Play 用户数据政策](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) · [Data safety 填报说明](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) |
| 内购（引入时） | 同等权益沿用同一个商品 ID，按语言提供名称和描述，按地区设置可用性和价格。订阅的地区定价落在基础方案，客户端展示 Play 返回的购买价格。 [应用内商品](https://support.google.com/googleplay/android-developer/answer/1153481?hl=en) · [订阅基础方案](https://support.google.com/googleplay/android-developer/answer/12154973?hl=en) |

大型模型或词库确有包体压力时，再评估 Play Feature Delivery。按国家的条件交付影响安装时的模块下载，运行时服务授权仍由服务端负责。原生和 WebView 访问可选模块资源的方式单独验证。 [条件交付](https://developer.android.com/guide/playcore/feature-delivery/conditional) · [按需交付](https://developer.android.com/guide/playcore/feature-delivery/on-demand)

## 6. 实施顺序与验收

| 顺序 | 交付及通过条件 |
|---|---|
| 1. 日本和单包基线 | 补齐 Android 系统语言读取与前后台切换测试，验证中英日界面、原有设置迁移及缺省回退。干净环境能构建并签名一个 AAB。通过 Play 测试轨道在真机验证导入、阅读、划词、按章翻译和离线行为。 |
| 2. 韩国 | 注册韩语目录，目录覆盖、占位符和计数检查通过。用韩语系统/英语界面、韩语界面/日语译文等组合验证书籍方向、设置独立性和商品详情。 |
| 3. 阿语与中东 | 复核阿语文案和复数，在 Android 17 稳定版模拟器验证 RTL。覆盖阿语壳 + 日语书、日语壳 + 阿语译文、阿语壳 + 英语译文，以及小屏、大字和混排输入。分别用 SA、AE、KW Play 国家账号核验详情和分发，再按签收开放。 |
| 4. 西语与巴葡 | 由 Codex 审校 `es` 和 `pt-BR`。验证 `es-MX`、`es-ES`、`es-419` 共用文案且格式随区域，`pt-BR` 命中巴葡，未覆盖的 `pt-PT` 或 `ne-NP` 自动回落英文。对应 Play 上架国家和商品详情另按实际市场计划配置。 |
| 按需接入托管地区策略 | 以同一包验证 `ja` 界面 + `SA` 服务 + `ko` 翻译，以及未知地区、离线冷启、配置坏值、过期、切换中的旧响应、服务关停、回滚及旧译文隔离。验证用户自配 Key 仍走已选服务商，切换语言或服务地区时保留书库、翻译偏好和阅读进度。 |

语言模块验收沿用 [现有 i18n 测试](../../apps/desktop/src/lib/i18n.test.ts)。覆盖首选语言不支持但系统列表有其他已支持语种时仍回落英文、手动选择优先、改回自动恢复设备匹配、简繁显式脚本优先、以及联网和断网时得到同一结果。Android 真机及 Play 安装另行签收原生资源、系统语言变更、WebView 排版与账号国家定向。
