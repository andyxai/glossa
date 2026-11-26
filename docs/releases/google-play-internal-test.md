# Google Play 测试发布材料

2026-11-20 · Glossa Android · 应用 ID `com.glossa.reader`。以下商品文案和地区配置供测试发布使用。签名、商店资料与数据声明以实际上传构建和运营方确认的处理方式为准。

## 1. 商品详情

| 商品详情 | 语言 | 适用国家 | 标题 | 简介 |
|---|---|---|---|---|
| 主商品详情 | `en-US` | 默认 | Glossa – Ebook Reader | Read EPUB, PDF and TXT. Save highlights, notes and bookmarks. |
| 日本 | `ja-JP` | JP | Glossa – 電子書籍リーダー | EPUB・PDF・TXTを読み、ハイライトやメモ、しおりを保存できます。 |
| 韩国 | `ko-KR` | KR | Glossa – 전자책 리더 | EPUB, PDF, TXT를 읽고 하이라이트, 메모, 책갈피를 저장하세요. |
| 阿语市场 | `ar` | SA、AE、KW | Glossa – قارئ الكتب | اقرأ ملفات EPUB وPDF وTXT واحفظ التمييزات والملاحظات والإشارات المرجعية. |
| 语言译文 | `es-419`、`es-ES` | 按市场启用 | Glossa – Lector de eBooks | Lee EPUB, PDF y TXT, y guarda tus resaltados, notas y marcadores. |
| 语言译文 | `pt-BR` | 按市场启用 | Glossa – Leitor de eBooks | Leia EPUB, PDF e TXT e salve destaques, notas e marcadores. |

日本、韩国和阿语市场的自定义详情同时配置英语译文。西语使用同一套通用文案，可在 Play Console 录入 `es-419` 和 `es-ES`。巴西葡语录入 `pt-BR`。启用译文前完成对应语言审校。商店截图使用双章合成样书，展示书库、阅读界面、阅读设置和划词网页搜索。 [Play 支持的商品详情语言](https://support.google.com/googleplay/android-developer/answer/9844778)

### 完整描述草案

**English**  
Open EPUB, PDF and TXT files from your device. Organize your books, resume where you left off, and save highlights, notes and bookmarks. Search inside a book or select a passage to look up a word or search the web. Use an installed system voice to read text aloud and set a timer to stop playback. Back up your library and restore it from a backup file you choose.

**日本語**  
端末にある EPUB、PDF、TXT ファイルを開けます。本を整理し、前回の続きから読書を再開できます。ハイライト、メモ、しおりを保存できます。本の中を検索したり、文章を選んで単語を調べたり、ウェブで検索したりできます。端末にインストール済みの音声で読み上げ、タイマーで停止できます。書庫はバックアップファイルに保存し、選んだファイルから復元できます。

**한국어**  
기기에 있는 EPUB, PDF, TXT 파일을 열 수 있습니다. 책을 정리하고 마지막으로 읽던 곳에서 이어 읽으세요. 하이라이트, 메모, 책갈피를 저장하고 책 속에서 검색할 수 있습니다. 구절을 선택해 단어를 찾거나 웹에서 검색하세요. 기기에 설치된 음성으로 책을 읽어 주며, 타이머로 낭독을 멈출 수 있습니다. 책 목록을 백업하고 원하는 백업 파일에서 복원할 수 있습니다.

**العربية**  
افتح ملفات EPUB وPDF وTXT من جهازك. نظّم كتبك وتابع القراءة من الموضع الذي توقفت عنده، واحفظ التمييزات والملاحظات والإشارات المرجعية. ابحث داخل الكتاب، أو حدّد مقطعًا للبحث عن كلمة أو البحث على الويب. استمع إلى النص باستخدام صوت مثبت على جهازك واضبط مؤقتًا لإيقاف القراءة. يمكنك إنشاء نسخة احتياطية من مكتبتك واستعادتها من الملف الذي تختاره.

**Español**  
Abre archivos EPUB, PDF y TXT de tu dispositivo. Organiza tus libros, continúa donde te quedaste y guarda resaltados, notas y marcadores. Busca dentro de un libro o selecciona un pasaje para consultar una palabra o buscar en la web. Escucha el texto con una voz instalada en el dispositivo y usa el temporizador para detener la lectura. Haz una copia de tu biblioteca y restáurala desde el archivo que elijas.

**Português do Brasil**  
Abra arquivos EPUB, PDF e TXT do seu dispositivo. Organize seus livros, continue de onde parou e salve destaques, notas e marcadores. Pesquise no livro ou selecione um trecho para consultar uma palavra ou pesquisar na web. Ouça o texto com uma voz instalada no dispositivo e use o temporizador para parar a leitura. Faça um backup da biblioteca e restaure-a a partir do arquivo que escolher.

## 2. 测试轨道与地区

当前手机截图在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1060/play-phone-captures/`。英语、日语、韩语、阿语、通用西语和巴西葡语各有书库、阅读正文、阅读设置、划词网页搜索四张。用同一份 `1060` 通用 APK 和同一本双章合成 EPUB 在断网的 Android 17 ARM64 16 KB 模拟器拍摄，Android 系统演示模式用于统一截图状态栏。对应替代文本、图标、宣传图、文案、校验值和发布准备资料在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1060/Glossa-Google-Play-1060.zip`。 [商品素材规格](https://support.google.com/googleplay/android-developer/answer/9866151)

六套拟用文案的标题、简介和完整描述按 30、80 和 4000 字符的上限校验。初始封闭测试覆盖 JP、KR、SA、AE、KW。 [商店字段限制](https://support.google.com/googleplay/android-developer/answer/9859152)

1. 确认 Play Console 应用 ID、测试账号和上一条已上传的 `versionCode`。用上传密钥构建同一个 AAB，保存包哈希与签名指纹。用 `bundletool validate` 验证，检查目标 API 符合上传当日 Play 要求。 [工程打包](../DEVELOPMENT.md#android-aab) · [目标 API 政策](https://support.google.com/googleplay/android-developer/answer/11926878)
2. 获得授权后上传至内部测试，在带 Google Play 商店的 Android 17 稳定版模拟器用测试链接安装。同一模拟器依次验证首次安装、旧版覆盖更新、阅读及恢复数据、离线切语言和系统朗读。旧版覆盖用同一 Play 签名的已分发版本，本地测试使用独立签名的 APK。
3. 内部测试验证应用构建。国家定向分发在封闭测试轨道用目标 Play 国家账号核对。按日本、韩国、沙特／阿联酋／科威特三批打开，分别记录账号国家、详情语言、看到的截图、安装与更新结果。 [Play 国家与轨道](https://support.google.com/googleplay/android-developer/answer/7550024) · [自定义商品详情](https://support.google.com/googleplay/android-developer/answer/9867158)
4. 在 Console 提交素材、联系人、隐私链接、内容分级和适用的数据声明前，核对实际可见入口。用户选择的界面语言可与 Play 账号国家不同，两项分别验收。

| 封闭测试批次 | Play 可用国家 | 商品详情默认语言 | 商品详情补充译文 |
|---|---|---|---|
| 1 | JP | `ja-JP` | `en-US` |
| 2 | KR | `ko-KR` | `en-US` |
| 3 | SA、AE、KW | `ar` | `en-US` |

每个国家只绑定一份自定义商品详情。三批复用同一包名和同一构建，在测试设备分别核对 Play 账号国家、商品详情语言及 Glossa 自动语言。自定义商品详情只展示已提供的译文和自身默认语言。运营方通过 Play Console 确定封闭测试最终国家列表及启用顺序。 [自定义商品详情](https://support.google.com/googleplay/android-developer/answer/9867158) · [国家与轨道](https://support.google.com/googleplay/android-developer/answer/7550024)

## 3. 隐私文案与 Data safety 核对

| Android 操作 | 数据与去向 | 填报前核对 |
|---|---|---|
| 导入、阅读、标注、目录扫描 | 选中的文档经系统文件选择器读入。授权目录扫描读取名称、相对路径、大小和修改时间。副本、阅读进度、书签和标注保存在应用数据中。 | 设备内处理与用户选择系统文件提供方分别核对。验证最终包权限、目录授权和撤销。 |
| 手动备份和恢复 | 用户选择输出位置与文件提供方，备份 ZIP 可包含书籍和阅读数据。Android 自动云备份关闭，系统云备份和设备迁移规则排除应用存储。 | 复查合并清单和安装包内的系统备份规则。若用户选云存储作为 ZIP 保存位置，按该提供方和用户操作核对。 |
| 划词网页搜索 | 用户确认的查询词编码进搜索引擎 URL，经系统浏览器打开。 | 检查搜索提交前显示的查询和域名、系统浏览器与目标站点各自的数据处理。 |
| 外部提问或词典 | 提问草稿及选文作为纯文本交给用户选中的应用。查词以系统文本处理动作交付。 | 记录接收端版本和实际行为。根据 Play 对用户主动发起传输的规则逐项填写。 |
| 可选 AI 问答和翻译 | 请求发往用户配置的模型服务。内容可能包含问题、选文和功能需要的书籍上下文。当前 Android 用户界面的可用性依配置与服务商而定。 | 以最终包可用的入口和端点为准。用合成文本核对请求字段、服务协议与保留规则。分别确认传输加密、数据类别、目的与删除方式。 |
| 系统朗读 | 将朗读片段交给系统语音引擎。语音依平台和引擎可能需要联网。 | 用本地语音和标有需要网络的语音各验证一次，记录数据去向。 |

Data safety 按同一包名和最终可用的数据路径核对，覆盖代码和第三方 SDK。设备内处理、发往模型服务、用户主动交给所选应用，以及系统语音引擎各自记录。对用户主动发起的交接逐项核查 Play 的适用条件。模型服务的收集、留存、加密与删除声明以实际接收方和配置为准。独立内部测试轨道可按 Play 的规则豁免填报，进入封闭测试前完成核对。 [Play 用户数据政策](https://support.google.com/googleplay/android-developer/answer/10144311) · [Data safety 填报](https://support.google.com/googleplay/android-developer/answer/10787469)

### 候选构建与历史安装包核对

- 通用 APK 与 ARM64 基础分包的 `glossa_data_extraction_rules` 一致。两者同时排除了云备份和设备迁移中的应用根目录、文件、数据库、偏好及应用专用外部存储，并覆盖设备保护存储。整库 ZIP 仍由用户通过系统选择器手动保存。解码后的 `apk-data-extraction-rules.txt`、`split-data-extraction-rules.txt` 和 `aab-manifest.xml` 位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1054/`。
- `1057` 对通用 APK 与 AAB 基础分包的备份规则重新解码，结果与上面的 `1054` 一致。新版合并清单仍声明 `allowBackup=false`、`supportsRtl=true`、`usesCleartextTraffic=false`，本轮改动涉及界面文案。对应的解码记录和合并清单在同一工作区的 `android/1057/`。
- `1058` 的通用 APK 和 AAB 基础分包再次通过备份规则比对。新版外部词典明确列出能处理纯文本的应用，选中后才向该应用传输选文。用户取消时回到查询确认面板。Aurelex 实测记录、英阿两种应用内隐私说明、系统朗读及 GPTAssistant 草稿交接证据均在同一工作区的 `android/1058/`。
- `1054` 的构建清单 `manifest.json` 记录开启了 `ai,cloud`。平台能力表将直接网盘导入入口限制在桌面，Android 仍可通过系统文件选择器选取第三方存储提供方。如果正式包以后开放 Glossa 的网盘连接与下载功能，发布前补核 OAuth 凭证、文件与元数据的去向。 [平台能力表](../../apps/desktop/src/lib/capabilities.ts)
- `1059` 的合并清单声明 `allowBackup=false`、`supportsRtl=true` 和 `usesCleartextTraffic=false`。通用 APK 与 ARM64 基础分包的 `glossa_data_extraction_rules` 解码结果相同，记录位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1059/`。断网安装后，分别用英语和阿语核对应用内隐私说明中的本机存储、手动备份、查词与提问交接、系统朗读、可选模型服务和数据删除。截图和文字记录见同目录的 `api37-privacy-runtime/`。
- 使用联网的独立 Android 17 模拟器复验 `1059` 的划词网页搜索。将合成查询 `EPUB ebook format` 交给 Wikipedia，系统指定的 FOSS Browser `24 (159)` 实际打开搜索结果。地址中的查询词与确认面板一致，切回应用后仍在原章、参考页 1。证据位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1059/real-browser/`。
- 用断网的 Android 17 模拟器确认 `1059` 的提问经系统分享把合成问题与 `EPUB` 原词交给用户选中的 GPTAssistant `3.0.0 (23)`。真实编辑框接收了完整草稿，草稿留在编辑框。系统朗读使用本机 Google 语音引擎，实测产生音频轨并播完样书第二章。证据位于同一 `1059/` 目录中的 `api37-third-party-runtime/` 和 `api37-controls-runtime/`。
- `usesCleartextTraffic=false` 是安装包清单设置。Play 的传输加密答案还需核对最终可用的模型端点、系统语音及第三方接收方。主动分享也需按每个动作实际显示的接收方和内容，判断用户是否可预期。 [Android 清单属性](https://developer.android.com/guide/topics/manifest/application-element#usesCleartextTraffic) · [Play 数据处理定义](https://support.google.com/googleplay/android-developer/answer/10787469)

### 隐私政策发布要求

运营方需确认 Play 商品详情里的主体名称、隐私联系人和生效日期，补齐实际接收方与适用的留存和删除安排。将下列正文发布到无需登录、无地理限制、访客不可编辑的公开 HTTPS 页面。在同一入口提供手动语言选择，未匹配时显示英语。用该地址填入 Play Console 的隐私政策字段，并通过 `VITE_GLOSSA_PRIVACY_POLICY_URL` 写入 Android 构建。Android 的「设置 → 通用 → 隐私政策」可离线查看基本说明。配置地址后同处显示完整政策入口。 [Play 隐私政策要求](https://support.google.com/googleplay/android-developer/answer/10144311)

### 对外正文草案

以下六语正文供运营方确认后使用。方括号内填写实际主体、联系方式和生效日期。

#### Glossa Privacy Policy

**Publisher:** [Publisher name]. **Privacy contact:** [Email address or contact form]. **Effective:** [Date]. This policy covers Glossa for Android.

**Data on your device.** Glossa reads the files you select and stores imported copies, reading progress, bookmarks, highlights, notes, and settings in the app’s storage. When you grant access to a folder, Glossa uses filenames, relative paths, file sizes, and modification times to find new or changed documents. You can remove the folder from the scan list. Glossa disables Android automatic cloud backup and excludes app storage from its Android device-transfer rules. If you export a backup, the ZIP may include your books and reading data. You choose where to save it, including whether to use a cloud storage provider.

**Optional services.** A confirmed web search sends your query to the chosen search engine through the browser. If you choose another app for dictionary lookup or a question, it receives the selected text or your question and excerpt. The system voice engine receives passages for read-aloud playback. Some voices need an internet connection. When you use AI questions or translation, the service you configure may receive your question, selected text, and relevant passages from the book. Each receiving app or service handles the data under its own terms and privacy policy.

**Storage and deletion.** Glossa uses the app’s private device storage for its library and reading data. Books in Trash remain available until you restore or permanently delete them. You can clear Glossa’s app data in Android Settings. Delete exported backups where you saved them. For data a separate provider has retained, use that provider’s deletion options. Contact the publisher above for questions about this policy.

#### Glossa プライバシーポリシー

**提供元** [事業者名]。**お問い合わせ** [メールアドレスまたはフォーム]。**発効日** [日付]。本ポリシーは Android 版 Glossa に適用されます。

**端末に保存されるデータ。** Glossa は、選んだファイルを読み込み、取り込んだファイル、読書の進捗、しおり、ハイライト、メモ、設定をアプリの保存領域に保存します。フォルダーへのアクセスを許可すると、ファイル名、相対パス、サイズ、更新日時を使って追加や変更を見つけます。フォルダーはスキャン対象から外せます。Android の自動クラウドバックアップを無効にし、Android の端末間移行ルールからアプリの保存領域を除外しています。手動で書き出す ZIP には書籍や読書データが含まれる場合があります。クラウドストレージを含め、保存先は自分で選べます。

**任意で利用する外部サービス。** ウェブ検索を実行すると、検索語がブラウザーを通じて選んだ検索エンジンへ送られます。別のアプリで単語を調べたり質問したりすると、選んだ文章、または質問とその文章が選択したアプリに渡されます。読み上げる文章はシステムの音声エンジンに渡され、一部の音声はインターネット接続を使います。AI への質問や翻訳では、質問、選んだ文章、本の関連箇所が設定したサービスに送られる場合があります。データの取り扱いには各サービスの利用規約とプライバシーポリシーが適用されます。

**保存と削除。** 書籍と読書データは、端末上のアプリ専用の保存領域に保存します。ごみ箱の書籍は、復元または完全に削除するまで残ります。Android の設定で Glossa のアプリデータを消去できます。書き出したバックアップの削除は保存先で行ってください。外部サービスに残るデータは、そのサービスの削除手順をご利用ください。本ポリシーについては、上記の窓口までお問い合わせください。

#### Glossa 개인정보 처리방침

**제공자** [사업자명]. **개인정보 문의** [이메일 또는 문의 양식]. **시행일** [날짜]. 이 방침은 Android용 Glossa에 적용됩니다.

**기기에 저장되는 데이터.** Glossa는 사용자가 선택한 파일을 읽고, 가져온 파일과 읽기 진행 상황, 책갈피, 하이라이트, 메모, 설정을 앱 저장 공간에 저장합니다. 폴더 접근을 허용하면 파일 이름, 상대 경로, 크기, 수정 시각을 사용해 새 문서나 변경된 문서를 찾습니다. 해당 폴더는 스캔 목록에서 제거할 수 있습니다. Android 자동 클라우드 백업을 끄고 Android의 기기 간 이전 규칙에서 앱 저장 공간을 제외합니다. 사용자가 내보내는 ZIP에는 책과 읽기 데이터가 포함될 수 있습니다. 클라우드 저장소를 포함한 저장 위치는 사용자가 선택합니다.

**선택해서 사용하는 외부 서비스.** 웹 검색을 실행하면 검색어가 브라우저를 통해 선택한 검색 엔진으로 전송됩니다. 외부 사전이나 다른 앱을 선택하면 해당 앱에 선택한 구절 또는 질문과 구절이 전달됩니다. 시스템 음성 엔진은 낭독할 구절을 받으며, 일부 음성은 인터넷에 연결해야 합니다. AI 질문이나 번역을 사용할 때는 질문, 선택한 구절, 책의 관련 부분이 설정한 서비스로 전송될 수 있습니다. 각 서비스는 자체 이용약관 및 개인정보 처리방침에 따라 데이터를 처리합니다.

**보관과 삭제.** Glossa는 기기 내 앱 전용 저장 공간에 책과 읽기 데이터를 보관합니다. 휴지통에 있는 책은 복원하거나 영구 삭제할 때까지 남아 있습니다. Android 설정에서 Glossa의 앱 데이터를 삭제할 수 있습니다. 내보낸 백업은 저장한 위치에서 삭제하세요. 외부 서비스에 남아 있는 데이터는 해당 서비스의 삭제 절차를 이용하세요. 개인정보 처리방침에 대한 문의는 위 연락처로 보내 주세요.

#### سياسة خصوصية Glossa

**الناشر** [اسم الجهة]. **جهة الاتصال بشأن الخصوصية** [البريد الإلكتروني أو نموذج التواصل]. **تاريخ السريان** [التاريخ]. تسري هذه السياسة على تطبيق Glossa لنظام Android.

**البيانات على جهازك.** يقرأ Glossa الملفات التي تختارها ويحفظ النسخ المستوردة وتقدّم القراءة والإشارات المرجعية والتمييزات والملاحظات والإعدادات في مساحة تخزين التطبيق. عند السماح بالوصول إلى مجلد، يستخدم التطبيق أسماء الملفات ومساراتها النسبية وأحجامها وأوقات تعديلها للعثور على المستندات الجديدة أو المعدّلة. يمكنك إزالة المجلد من قائمة الفحص. يعطّل Glossa النسخ الاحتياطي السحابي التلقائي في Android ويستثني بيانات التطبيق من قواعد النقل بين أجهزة Android. قد يحتوي ملف ZIP الذي تصدّره على كتبك وبيانات القراءة. أنت تختار مكان حفظه، بما في ذلك أي خدمة تخزين سحابي.

**الخدمات الاختيارية.** عند تأكيد البحث على الويب، يرسل المتصفح عبارة البحث إلى محرك البحث الذي اخترته. إذا اخترت تطبيقًا آخر للبحث عن كلمة أو طرح سؤال، يتلقى التطبيق النص المحدد أو السؤال مع المقطع. يتلقى محرك الصوت في النظام المقاطع المراد قراءتها، وتتطلب بعض الأصوات اتصالًا بالإنترنت. عند استخدام الذكاء الاصطناعي للأسئلة أو الترجمة، قد تتلقى الخدمة التي ضبطتها السؤال والنص المحدد والمقاطع ذات الصلة من الكتاب. تعالج كل خدمة البيانات بموجب شروطها وسياسة الخصوصية الخاصة بها.

**الحفظ والحذف.** يحتفظ Glossa بالمكتبة وبيانات القراءة في مساحة التخزين الخاصة بالتطبيق على جهازك. تبقى الكتب في سلة المحذوفات إلى أن تستعيدها أو تحذفها نهائيًا. يمكنك مسح بيانات Glossa من إعدادات Android. احذف النسخ الاحتياطية المصدّرة من مكان حفظها. لحذف البيانات التي تحتفظ بها خدمة خارجية، استخدم إجراءات الحذف لدى تلك الخدمة. للاستفسار عن هذه السياسة، تواصل مع الناشر عبر الجهة المذكورة أعلاه.

#### Política de privacidad de Glossa

**Editor** [Nombre de la entidad responsable]. **Contacto de privacidad** [Correo electrónico o formulario de contacto]. **Fecha de entrada en vigor** [Fecha]. Esta política se aplica a Glossa para Android.

**Datos en tu dispositivo.** Glossa lee los archivos que eliges y guarda en el espacio de almacenamiento de la aplicación las copias importadas, el progreso de lectura, los marcadores, los resaltados, las notas y los ajustes. Si autorizas el acceso a una carpeta, Glossa usa los nombres, las rutas relativas, los tamaños y las fechas de modificación de los archivos para encontrar documentos nuevos o modificados. Puedes quitar la carpeta de la lista de escaneo. Glossa desactiva las copias de seguridad automáticas en la nube de Android y excluye los datos de la aplicación de las reglas de transferencia entre dispositivos Android. Los archivos ZIP que exportes como copias de seguridad pueden incluir tus libros y tus datos de lectura. Tú eliges dónde guardarlos, incluso en un servicio de almacenamiento en la nube.

**Servicios opcionales.** Al confirmar una búsqueda web, el navegador envía tu consulta al buscador que elegiste. Si eliges otra aplicación para consultar una palabra o hacer una pregunta, esa aplicación recibe el texto seleccionado o la pregunta junto con el fragmento. El motor de voz del sistema recibe los fragmentos para leerlos en voz alta. Algunas voces requieren una conexión a Internet. Cuando usas preguntas o traducciones con IA, el servicio que configures puede recibir tu pregunta, el texto seleccionado y los fragmentos pertinentes del libro. Las condiciones de uso y la política de privacidad de cada servicio rigen el tratamiento de los datos que recibe.

**Conservación y eliminación.** Glossa guarda la biblioteca y los datos de lectura en el espacio privado de la aplicación. Los libros permanecen en la papelera hasta que los restaures o los elimines definitivamente. Puedes borrar los datos de Glossa en los ajustes de Android. Elimina las copias de seguridad exportadas desde donde las guardaste. Para borrar datos conservados por un servicio externo, usa las opciones de ese servicio. Si tienes preguntas sobre esta política, usa el contacto indicado arriba.

#### Política de Privacidade do Glossa

**Responsável pelo aplicativo** [Nome da entidade responsável]. **Contato de privacidade** [E-mail ou formulário de contato]. **Início da vigência** [Data]. Esta política se aplica ao Glossa para Android.

**Dados no seu dispositivo.** O Glossa lê os arquivos que você seleciona e guarda as cópias importadas, o progresso da leitura, os marcadores, os destaques, as notas e as configurações no armazenamento do aplicativo. Quando você autoriza o acesso a uma pasta, o Glossa usa os nomes, os caminhos relativos, os tamanhos e as datas de modificação dos arquivos para encontrar documentos novos ou alterados. Você pode remover a pasta da lista de pastas verificadas. O Glossa desativa o backup automático na nuvem do Android e exclui os dados do aplicativo das regras de transferência entre dispositivos Android. Os arquivos ZIP que você exporta como backup podem incluir seus livros e dados de leitura. Você escolhe onde salvá-los, inclusive em um serviço de armazenamento na nuvem.

**Serviços opcionais.** Ao confirmar uma pesquisa na web, o navegador envia sua consulta ao buscador escolhido. Se você escolher outro aplicativo para consultar uma palavra ou fazer uma pergunta, ele recebe o texto selecionado ou a pergunta junto com o trecho. O mecanismo de voz do sistema recebe os trechos para leitura em voz alta. Algumas vozes precisam de conexão com a internet. Ao usar perguntas ou traduções com IA, o serviço que você configurar pode receber sua pergunta, o texto selecionado e trechos relevantes do livro. Os dados recebidos por cada serviço são tratados de acordo com os próprios termos de uso e com a política de privacidade desse serviço.

**Armazenamento e exclusão.** O Glossa guarda a biblioteca e os dados de leitura no armazenamento privado do aplicativo. Os livros ficam na lixeira até que você os restaure ou exclua definitivamente. Você pode apagar os dados do Glossa nas configurações do Android. Exclua os backups exportados no local em que foram salvos. Para apagar dados mantidos por um serviço externo, use as opções de exclusão desse serviço. Em caso de dúvidas sobre esta política, use o contato indicado acima.

## 4. 本地测试构建记录

- 当前 Android 测试构建为 `com.glossa.reader` `0.1.0 (1060)`，位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1060/`。AAB 的 SHA-256 为 `58be730eeff66d72db6edd209a8b502601cca94534b922974662c4a2939a5451`。目标 API 37。`bundletool validate`、通用 APK 和三个 ARM64 设备分包的签名与 16 KB ZIP 对齐均已通过。Android 17 模拟器断网全新安装，复测系统中文、手动英语重启保留、恢复跟随系统、英语回退和阿语混排。用相同测试签名的设备分包从 `1059` 覆盖升级，8 本书及其资产、8 条阅读位置、1 条书签、1 条标注和已保存语言偏好均一致。 [目标 API 政策](https://support.google.com/googleplay/android-developer/answer/11926878)
- `1059` 在 Android 17 上断网全新安装，并用同签名设备分包从 `1058` 覆盖升级。含回收站条目的独立备份经恢复与重复导入复验。对应记录在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1059/`。
- Android 17 稳定版 ARM64 16 KB 模拟器使用 `1054` 通用 APK 断网全新安装，首次启动跟随阿语，从系统选择器导入合成 EPUB 后冷启动保留原章、参考页 1 和书签。另一台使用 `1054` 同签名 AAB 分包覆盖 `1052`。升级前后在应用内导出的备份中，4 本书的 ID 和资产、阅读位置、1 条书签、1 条标注、语言和回收站状态均一致。记录位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/1054/`。
- `1057` 的 12 张本地化截图已核对实际界面语言、SHA-256 和 1080×1920 JPEG 尺寸。复验脚本在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/android/`，截图清单及尺寸日志位于 `1057/play-phone-captures/`。图标与宣传图的尺寸检查记录见 `play-assets-check.log`。
- 历史 `1048` AAB 位于工作区 `runs/mobile-reading/2026-11-20-android-startup/`，SHA-256 为 `0e84a77268ed3f3d366ad9c65dc422a15a4ea78b8f22291ff41d848fdaa7e09c`。Android 15 ARM64 16 KB 模拟器断网覆盖后保留巴葡界面和参考页，后续 Android 版本验收使用 Android 17 稳定版模拟器。
- `1047` 在 Android 12L ARM64 模拟器断网同签名覆盖 `1046`，核对修订后的阿语书库搜索和漫画筛选，并打开原书的混排第二章与原书签。历史构建和验收记录位于工作区 `runs/mobile-reading/2026-11-20-arabic-reader-audit/`。
- `1046` 在 Android 15 ARM64 16 KB 模拟器断网同签名覆盖 `1045`，保留原巴葡书和参考页 1，阅读设置提示仍显示时可立即恢复全局。Android 10 用原装 WebView 74 通过断网全新安装、文件导入、冷启动续读和实际书签跳转。Android 12L 从 `1037` 离线覆盖后比较了两份系统选择器导出的备份，书籍、进度、书签、标注与阿语偏好一致，并复验系统朗读失去音频焦点、恢复和播完。历史构建及记录位于工作区 `runs/mobile-reading/2026-11-20-reader-notice/`。
- `1045` 在 Android 15 ARM64 16 KB 模拟器断网同签名覆盖 `1044`。切到仅本书、改为连续滚动、恢复全局后立即回到分页，冷启动仍继承全局。Android 10 原装 WebView 74 同样离线同签名覆盖 `1044`，保留混排第二章、参考页 1 和书签。历史构建和验收记录位于工作区 `runs/mobile-reading/2026-11-20-reader-scope/`。
- Android 10 原装 WebView 74 下，`1044` 从白屏的 `1042` 同签名离线覆盖，系统选择器可导入双章 EPUB，冷启动从混排第二章、参考页 1 续读并实际跳转到已保存书签。Android 15 ARM64 16 KB 模拟器断网覆盖 `1043` 后保留巴葡界面、已导入 EPUB 和参考页。历史包在工作区 `runs/mobile-reading/2026-11-20-android-compatibility/1044/`。
- `1043` 在 Android 11 原装 WebView 83 下从 `1042` 离线覆盖，续读原书的混排第二章，参考页和书签保留。`1041` 首轮验证 Android 7 在安装阶段拒绝更新，已有安装保留。Android 15 ARM64 16 KB 模拟器断网从 `1039` 覆盖到 `1041` 后保留手动阿语、参考页、章节、标注和书签。
- `1039` 的 AAB 校验和签名通过，通用 APK、Android 11 设备分包与 ARM64 ELF 的 16 KB 对齐通过，整包 lint 通过。两台断网的 ARM64 模拟器从 `1038` 同签名覆盖。Android 11 原装 WebView 83 可打开已导入的书、再次用系统选择器导入 EPUB、冷启动续读并恢复书签。Android 15 16 KB 保留阿语界面、第二章锚点、书签和标注。历史包和记录位于工作区 `runs/mobile-reading/2026-11-20-android-compatibility/1039/`。
- `1037` 整包 lint 通过。手机和平板构建的清单保留普通启动入口，移除模板自带的电视启动入口。Android 12L、Android 15 ARM64 16 KB 模拟器均在断网状态从 `1036` 同签名覆盖，冷启动续读原书。
- `1036` 在 Android 12L 断网同签名覆盖后保留原阅读位置，Google 本地声线播完英语章节。在 Android 15 ARM64 16 KB 模拟器断网全新安装后可恢复备份并冷启动续读。记录在工作区 `runs/mobile-reading/2026-11-20-android-compatibility/`。
- `1034` 的历史测试包在工作区 `runs/mobile-reading/2026-11-20-saf-partial-results/`，AAB 的 SHA-256 为 `cec0b35f07e1c15b3037a8e3dc7ec4b941c2e322e794e301995082c706ab4258`。
- Android 15 ARM64 16 KB 模拟器使用同一旧夹具证书从 `1033` 覆盖 `1034`，系统目录授权保留。断网复验提供方只返回部分目录、报告错误和返回完整目录三种状态。前两种状态保留待导入提醒，完整列表恢复后只提示实际新增文件。Android 12L ARM64 模拟器另用长期本机测试证书，从 `1033` 通用 APK 覆盖到 `1034` AAB 分包，断网冷启动后第二章、参考页 1 和书签保留。
- Android 12L 上的长期签名 `1034` 另经系统选择器恢复 `1031` 旧夹具证书安装导出的备份，重新导出核对两册 EPUB 内容、阅读锚点、书签、标注和阿语偏好均一致。
- `1044` AAB 和通用 APK 声明 `minSdk=26` 与 `targetSdk=37`。历史 `minSdk=24` 构建在 Android 7.0 上安装成功，但 Tauri 初始化 Jackson `2.15.3` 时崩溃。API 26 是该原生依赖支持的起点。`1042` 在 Android 8.0 官方 AOSP ARM64 镜像能安装。该镜像预装 `com.android.webview` 58，系统允许的提供方名单未包含此包，两项默认提供方均缺失。Glossa 创建 WebView 时崩溃。API 26 阅读签收需要一台具备可用 WebView 的 Android 8 设备。Android 10、Android 11、Android 12L 和 Android 15 已验证 EPUB 阅读。 [Jackson 上游说明](https://github.com/FasterXML/jackson-databind/issues/4653) · [Tauri WebView 版本](https://v2.tauri.app/reference/webview-versions/#android-webview-android)
- `1042` 在 Android 10 官方 AOSP ARM64 镜像可安装并启动原生活动。原装 WebView `74.0.3729.185` 界面为空。相同 WebView 的独立探针加载 `1043` 前端资源时，解析 `??` 失败。`1044` 面向 Chromium 74 编译，并补齐旧 WebView 从 `Blob` 读取文件内容的接口。诊断记录位于工作区 `runs/mobile-reading/2026-11-20-android-compatibility/1042/android-api29-stock/`。
- `1033` Android ARM64 测试签名包位于工作区 `runs/mobile-reading/2026-11-20-dictionary-locale/durable-update-android/`。Android 12L ARM64 模拟器曾用旧夹具证书的设备分包在断网状态从 `1032` 覆盖 `1033`，保留阅读位置和书签。
- `1032` 至 `1054` 的 AAB 和通用 APK 使用长期本机测试证书，有效至 2036-11-17。`1032`、`1033` 的历史设备分包使用与 `1031` 相同的旧夹具证书，有效至 2026-11-22。Android 拒绝跨这两个证书直接覆盖。切换本地测试签名时先通过 Glossa 导出并核对备份，再安装新签名包并从备份恢复。Play 测试轨道需用运营方上传密钥重建，并按 Console 已用版本号选择新的 `versionCode`。 [构建与签名命令](../DEVELOPMENT.md#android-aab)
- Android 15 ARM64 16 KB 模拟器断网验证了 `1031` 导出备份、旧夹具证书的 `1033` 分包全新安装和原备份恢复。恢复后重新导出，对比两册合成书及进度、书签、标注均一致。记录位于工作区 `runs/mobile-reading/2026-11-20-dictionary-locale/cross-sign-android/`。
- `1031` 在 Android 15 ARM64 16 KB 模拟器以同签名覆盖 `1030`。断网以 `ACTION_PROCESS_TEXT` 把选中的 `EPUB` 交给 Aurelex `0.5.5`（`505`），核对搜索框自动填入和本地词条，再返回原章节、参考页 1。 [Aurelex 发布版本](https://github.com/rg-software/aurelex/releases/tag/v0.5.5)
- `1030` 在 Android 12L 官方 ARM64 模拟器用同签名覆盖 `1029`，复验工具栏避让、离线导入、混排正文、冷启动位置和书签。另在 Android 15 ARM64 16 KB 模拟器复验阿语阅读设置及系统栏在全屏、设置和退出阅读之间的切换。历史包和证据位于工作区 `runs/mobile-reading/2026-11-20-android-window-insets/`。
- `1029` 在断网的 Android 15 ARM64 16 KB 模拟器从 `1028` 覆盖更新，以阿语验收三类备份拒绝、取消有效预览、导入提示和恢复前后原书位置。包和证据在工作区 `runs/mobile-reading/2026-11-20-localized-backup/android/`。
- `1026` 在 Android 15 的 16 KB 模拟器断网覆盖 `1025`，保留阿语、合成书籍位置和自定义搜索配置。全屏和阿语界面边缘调亮度通过。历史包和验收证据位于工作区 `runs/mobile-reading/2026-11-20-android-rtl-controls/`。
- `1026` 在断网的 Android 15 模拟器使用 Google 本地英语声线。切到系统桌面后暂停并释放音频焦点，返回原章节后可继续，播完后界面给出完成状态。另通过 1 分钟定时停止复验。原生语音日志位于工作区 `runs/mobile-reading/2026-11-20-android-audio-focus/`。
- `1025` Android ARM64 测试签名包为 `com.glossa.reader` `0.1.0 (1025)`，位于工作区 `runs/mobile-reading/2026-11-20-android-annotation-documents/android/`。AAB 的 SHA-256 为 `a5a0b2317b825c369079bc064927da2938013680c4adeca58536028860120393`。AAB 声明 16 KB 对齐，APK 和 ELF 静态对齐通过。在实际页大小为 16 KB 的 Android 15 模拟器上断网覆盖 `1024`，用系统文件选择器验证单书标注 JSON 往返、Obsidian ZIP 写入及整库备份恢复。
- `1024` Android ARM64 测试签名包为 `com.glossa.reader` `0.1.0 (1024)`，位于工作区 `runs/mobile-reading/2026-11-20-korean-reader-copy/android/`。AAB 的 SHA-256 为 `3ce9552e2fbedfbb084b017f34b59946bbe39e3824f82c89cbfdbd57aa1c02cb`。在实际页大小为 16 KB 的 Android 15 模拟器上断网覆盖 `1023`，韩语设置、合成 EPUB 第二章、参考页和书签均保留。韩语标注导出对话框文案已复验。
- 前一 Android ARM64 测试签名包为 `com.glossa.reader` `0.1.0 (1023)`。AAB 通过 `bundletool validate`、签名校验和静态 16 KB 对齐检查。设备分包在断网的 Android 14 模拟器上从 `1022` 同签名覆盖升级，已导入书籍及此前的合成 EPUB 章节可继续打开。AAB、APK 和构建清单在工作区 `runs/mobile-reading/2026-11-20-onboarding-copy/android/`。AAB 的 SHA-256 为 `fc08f21f12a88417316ec0f8fe5cb0f00d19318ec299f9bfae8eb88ac3dc24d8`。Play 测试轨道使用运营方的正式上传密钥重新构建，上传前核对 Console 当前最高版本号。 [构建与收件命令](../DEVELOPMENT.md#android-aab)
- 同一 `1023` AAB 的设备分包已在 Google Android 15 ARM64 模拟器全新安装。`adb shell getconf PAGE_SIZE` 返回 `16384`。飞行模式下通过系统选择器导入双章合成 EPUB，两章正常显示。冷启动重新打开后仍在第二章、参考页 1，书签仍可见。安装清单、正文与重启比对见工作区 `runs/mobile-reading/2026-11-20-android-16k-runtime/`。 [Android 16 KB 运行验证](https://developer.android.com/guide/practices/page-sizes#test-app)
- `1022` 从 `1021` 覆盖升级后，测试目录可重新授权，待导入记录保留。混合导入成功加入 PDF 和 TXT，并按内容识别改名的 EPUB。旧合成 EPUB 在撤销目录授权后仍可打开。证据在工作区 `runs/mobile-reading/2026-11-20-saf-regrant/`。
- `1021` 从 `1020` 同签名覆盖升级后，阿语划词工具和系统浮动菜单分别显示。Markor `2026.10.0`（`164`）的编辑框收到了修改后的问题及阿语选词，返回后 Glossa 保留草稿和阅读页码。证据在工作区 `runs/mobile-reading/2026-11-20-markor-handoff/`。 [Markor 版本](https://f-droid.org/en/packages/net.gsantner.markor/)
- `1019` AAB 已生成基础、ARM64 和 xxhdpi 三个分包，并通过 `bundletool install-apks` 以同一测试证书覆盖原通用 APK。断网启动后，书库和合成 EPUB 的当前章节仍在。AAB、通用 APK 和 ARM64 分包均通过 16 KB 静态对齐检查。分包路径、ELF 段和截图在工作区 `runs/mobile-reading/2026-11-20-aab-delivery/`。[Android 16 KB 核验文档](https://developer.android.com/guide/practices/page-sizes)
- `1013` 的 AAB 合并清单已确认关闭系统自动云备份。APK 内的规则已排除云备份和设备迁移的应用存储。Android 14 模拟器断网时，隐私说明可打开，手动备份恢复后比对书籍 ID、进度、CFI、书签和 EPUB 路径均一致。证据位于工作区 `runs/mobile-reading/2026-11-20-play-privacy/android/` 的 `manifest-check.txt`、`android-runtime-dependencies.log` 和 `backup-roundtrip-check.json`。
- `1014` 在断网模拟器前台发现授权目录的新 TXT。覆盖升级 `1015` 后目录授权和待导入提醒仍在，增量扫描只列出该新文件。导入后提醒消失。此次还审校了 199 条韩语文案，`1016` 补齐各语种的 TXT 编码、分章选项和自动生成的标题，并保留文件原有的标题。
- Android 14 模拟器用调试 APK 分别覆盖安装验证 schema 102 → 103 和 103 → 104。另在干净模拟器安装测试签名 `1002` 并导入合成 EPUB，覆盖到 `1003` 后原书、第二章进度与书签保留。继续覆盖更新，验证断网时韩语与阿语语言设置能正常显示。测试签名、调试签名及 Play 签名各自有独立的覆盖安装路径。
- Android 14 模拟器中，`1007` 在断网状态调用 Google 系统本地语音，合成章节生成音频帧。`1008` 用划词网络搜索唤起实装 Chrome，系统返回后选词与原章节保留。Chrome 停在首次启动条款，网页结果仍待实测。
- Android 14 模拟器中，`1011` 用合成选文经 `ACTION_SEND` 和 `ACTION_PROCESS_TEXT` 分别启动官方 APK 的 DeepSeek `2.8.0` (`297`)。系统分派成功，应用停在首次使用条款。输入框预填需要在完成首次设置的测试设备继续确认。 [DeepSeek 官方下载](https://download.deepseek.com/)
- 当前 macOS ARM64 测试 DMG 在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/desktop/macos/1056/`，只读挂载后通过包结构和临时签名检查。本机 Gatekeeper 拒绝临时签名。正式 macOS 分发需开发者签名与公证。
- macOS ARM64 原生调试构建恢复了 Android `1031` 的两册合成样书备份，再导出并在断网的 Android 15 ARM64 16 KB 模拟器用 `1033` 恢复。三份备份中书籍、阅读位置、书签、标注及阿语设置一致，两端冷启动均可在 RTL 界面续读第二章。验收记录在工作区 `runs/mobile-reading/2026-11-20-macos-cross-platform/`。
- Linux `Glossa_0.1.0_arm64.deb` 已在 Ubuntu 24.04.4 ARM64 虚拟机安装、启动和同版本重装。以合成 EPUB 验证系统导入、备份恢复、朗读、全屏、页面亮度和系统外链交接。阿语、西语和巴西葡语在隔离网络中均可切换。Firefox `160.0.1` 实际加载维基百科和维基词典，返回后保留同一阅读位置。标注 JSON 已在韩语环境通过系统对话框导出。最新升级复验备份拒绝、故障后继续阅读及重试恢复，安装包和校验和位于工作区 `runs/mobile-reading/2026-11-20-localized-backup/linux/`。
- 当前 Linux 安装包及阿语阅读控件、西语和巴葡离线备份恢复位于工作区 `runs/mobile-reading/2026-11-20-final-acceptance/desktop/linux/1056/`。英语回退与实际系统朗读记录位于该构建的 `offline-native/speech/`。历史阿语书库搜索与漫画筛选记录位于 `runs/mobile-reading/2026-11-20-arabic-reader-audit/desktop/linux/`。
- 当前 Windows x64 测试 NSIS 包在工作区 `runs/mobile-reading/2026-11-20-final-acceptance/desktop/windows/1056/installers/`。安装包解包核对、x64 主程序架构和运行库检查通过。目标 Windows 环境中的安装、更新和原生功能验收待执行。 [交叉构建命令](../DEVELOPMENT.md#桌面安装包)
