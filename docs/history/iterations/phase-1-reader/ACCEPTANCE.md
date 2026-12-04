# 一期人工验收手册（macOS release 包）

自动检查用 `bash scripts/acceptance.sh`；本手册只写脚本覆盖不到、需要人或耗时的步骤。
每个出口的证据放 `runs/exit<N>-<主题>-<YYYYMMDD>/`，截图与日志同目录。

| 出口 | 状态 | 依据 |
|---|---|---|
| 1 fixture 书库导入阅读 | 待执行 | 本手册 §1 |
| 2 零网络 | 待执行 | §2 |
| 3 标注还原 | 已验证（大范围缩放待复测） | README 当前状态；§3 |
| 4 性能四项 | 通路已验证，指标待采样 | §4 |
| 5 内存 | 待执行 | §5 |
| 6 崩溃恢复 | 1.2s 点已验证，三时点矩阵待执行 | §6 |
| 7 备份恢复 | 备份端已验证，应用内恢复点选待执行 | §7 |
| 8 键盘全流程 + AA | 对比度已脚本化，键盘流程待执行 | §8 |
| 9 升级迁移 | 已验证 | README 当前状态 |
| 10 插件契约与宿主 | 契约、安装、存储自动测试通过；沙箱真实渲染待实测 | `npm test`（plugin-api 25 项）、`cargo test plugins::`（7 项）、`examples/plugins/hello-frame` |
| 11 无未关闭 P0/P1 | 自动检查全绿（2026-11-04），发布前复核 | `scripts/acceptance.sh`：TS 93、Rust 26、构建、对比度 40 组全过 |

> **2026-11-14 复核更正**：上表「对比度 40 组全过」不可复现。把未改动的 `scripts/contrast-check.py` 跑在 2026-11-04 最后一次提交 `4883e1b` 上，实测 **14 项未达标**（证据：`runs/test-audit-20261114/probe-contrast-history.log`）。该脚本自初始提交 `585ef5b` 以来没有改过，不是口径变化；若当时工作树另有未提交的 CSS 改动，则无法从 git 复现。按现有证据，本条当日应记为**未通过**。2026-11-14 已调整 token 并通过全部 40 组。

应用与数据位置：

- 应用：`glossa/apps/desktop/src-tauri/target/release/bundle/macos/释读.app`
- 数据：`~/Library/Application Support/com.glossa.reader`（库 `glossa.sqlite3`、`logs/perf.log`）
- fixture：`glossa/tools/fixtures/out/`（`python3 tools/fixtures/generate.py` 生成，不入库）

## 1. fixture 书库

1. 应用内点“导入书籍”，或把 `tools/fixtures/out/` 下的文件拖进窗口。
2. 依次导入 7 本书：`zh-novel.epub`、`en-novel.epub`、`academic-text.pdf`、`scanned.pdf`、`gbk.txt`、`rtl.epub`、`footnotes-dense.epub`；另可导入 `huge-50mb.epub`、`million-chars.epub` 供 §4 采样。
3. 每本打开后核对并截图：
   - 中文/英文小说：封面、目录、正文排版、翻页、进度百分比。
   - 学术 PDF：页码、缩放/适宽、单双页切换。
   - 扫描 PDF：页面图像可读、翻页不白屏。
   - GBK TXT：中文不乱码、分章正确。
   - RTL：文字方向与对齐正确，翻页方向不反。
   - 脚注书：脚注可点开、可返回。
4. 重复导入同一文件，核对提示“已存在”，书库条目数不变。
5. 证据：`runs/exit1-fixtures-<日期>/` 存每本首屏截图；异常逐条记录书名 + 操作 + 现象。

已知限制：打开/恢复面板由系统 XPC 进程承载，自动化点击与按键均无法选中文件行，导入必须人工操作。

## 2. 零网络

1. 断网可用性：关闭 Wi-Fi 与有线网络，确认浏览器无法访问外网；逐项走导入、打开、翻页、搜索、划线、查词、备份、恢复，全部功能应可用。
2. 零请求抓包（更强证据，在线执行）：恢复网络并启动应用，另开终端执行 `sudo tcpdump -i pktap0 -n 'tcp or udp'`（macOS 没有 `any` 设备；`pktap0` 不可用时改用 `-i en0`），完整走一遍上述流程，结束后 Ctrl-C 保存 pcap；期望除 mDNS/Bonjour 等系统噪声外，没有应用发起的外部 DNS/TCP/UDP。
3. 进程级复核：应用运行中执行 `lsof -nP -iTCP -iUDP | grep -i glossa`，期望无输出。
4. 证据：`runs/exit2-offline-<日期>/`（断网流程截图 + pcap + lsof 输出）。

已知限制：WebKit 网络子进程无法按应用归属到 `glossa` 进程，进程级检查只能证明主进程无 socket；包级结论以 tcpdump 为准。

## 3. 标注还原（剩余项）

已完成：字号 17→18、重启、重开、窗口 1150→1223 px。
剩余：更大范围缩放（如 900 px / 全屏）后划线是否仍覆盖原段落；建议改字号到 20 与窗口 900 各测一次，截图存 `runs/exit3-window-<日期>/`。

## 4. 性能四项

1. 清空旧样本：`rm ~/Library/Application\ Support/com.glossa.reader/logs/perf.log`。
2. 冷启动：退出应用后用秒表计时，从点开图标到书库出现，期望 ≤2s（`startup` 埋点不含进程冷启动，只能作参考）。
3. 打开 50MB：导入 `huge-50mb.epub` 后打开一次，期望 `open` ≤2000ms。
4. 翻页：在任一 EPUB 上翻 20 次以上，期望 `page-turn` p95 ≤100ms。
5. 百万字搜索：打开 `million-chars.epub`，搜一个常见字（如“的”），期望 `search` ≤1000ms。
6. 汇总：`python3 glossa/scripts/perf-summary.py`，输出即证据，粘贴到 `runs/exit4-perf-<日期>/summary.txt`。
7. 连续滚动模式不产生 `page-turn` 记录；采样时保持分页模式。

## 5. 内存

1. 打开一本 EPUB，正常阅读 30 分钟（翻页、搜索、划线、查词都要用到）。
2. 用活动监视器筛选“释读”，记录“内存”列合计；或用 `ps -o rss= -p <主进程 pid>` 取主进程 RSS 作下界。
3. 期望单书常驻 ≤300MB；证据：`runs/exit5-memory-<日期>/`（截图 + 30 分钟前后两次数值）。

## 6. 崩溃恢复

对同一段批注笔记，分别在编辑后 **0.5s / 1s / 2s** 执行 `kill -9 <pid>`，重启后核对：

- 批注不丢，或回到上一次自动保存的内容；不得出现半条记录或锁死的库。
- 1.2s 时点已验证通过，本次补齐 0.5s 与 2s。
- 证据：`runs/exit6-kill-<日期>/`（三时点各一条 SQL 查询结果或截图）。

## 7. 备份恢复

1. 应用内“备份数据”导出 zip（备份端已验证）。
2. 改几处状态（翻页、加一条标注、改字号），记录当前书库/进度/标注/设置。
3. 应用内“恢复数据”，在打开面板中双击备份 zip；恢复后逐项比对第 2 步记录。
4. 证据：`runs/exit7-restore-<日期>/`（恢复前清单 + 恢复后清单 + 截图）。

## 8. 键盘全流程与 AA

1. 只用键盘：Tab/Enter 打开书 → `→` 翻页 → `Cmd+F` 搜索并 Enter 跳转 → 用键盘选中文本（Shift+方向键）→ 触发划线 → 加注并 `Cmd+Enter` 保存 → 在笔记面板导出。
2. 记录任何一步只能用鼠标才能完成的断点。
3. 对比度已由 `python3 scripts/contrast-check.py` 覆盖 token 级文本配对；渲染态（透明度、禁用态、第三方内容）仍需目测。
4. 证据：`runs/exit8-keyboard-<日期>/`（步骤记录 + 断点截图）。

## 9. 平台冒烟

Windows 与 iOS/Android 只要求“导入并读完一章 EPUB”冒烟；需在对应平台构建后执行，本机未验证，不写结论。
