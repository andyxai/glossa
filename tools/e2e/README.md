# 浏览器端 E2E 工装

用 Vite 构建产物 + 浏览器内 mock 的 Tauri 运行时，在没有 `tauri-driver` 的环境里跑真实 React 交互。它验证的是前端链路（导入、阅读、搜索、标注、设置、快捷键），不替代桌面壳的真机验收。

## 文件

| 文件 | 作用 |
|---|---|
| `mock.js` | 注入 `window.__TAURI_INTERNALS__`、内存数据库、asset 协议，并提供 `window.__GLOSSA_DEBUG__` 读取状态 |
| `prepare.py` | 生成浏览器 mock 需要的 base64 小样书（EPUB/TXT/GBK/PDF/扫描 PDF），写到 `out/fixtures.js` |
| `build-site.py` | 先跑 `prepare.py` 与桌面 workspace 的前端构建，再把 `apps/desktop/dist` 复制到 `out/site` 并注入 mock 脚本 |
| `fixtures.js` | `prepare.py` 的产物，不入库 |
| `checks/run.mjs` | UI 断言运行器：起静态服务、无头 Chrome、逐场景断言，产物写 `runs/ui-checks/` |
| `checks/scenarios.mjs` | 场景定义：种子数据、点击步骤、断言清单 |
| `checks/metrics-baseline.mjs` | 指标基线：与 `metrics-baseline.json` 比对，场景/断言变少或出现失败即 exit 1 |
| `checks/metrics-baseline.json` | 基线数值（场景数、断言数、软警告上限、视口清单） |

## 使用

### 自动断言（推荐）

```bash
npm run test:ui                     # 覆盖守卫 → 重建当前源码测试站点 → 全场景 → 指标基线
python3 tools/e2e/build-site.py     # 单独构建；直接跑 run.mjs 前需要执行
node tools/e2e/checks/coverage.mjs  # 只跑覆盖守卫：前端 invoke 命令必须都有 mock 处理器
node tools/e2e/checks/run.mjs       # 只跑全场景
node tools/e2e/checks/metrics-baseline.mjs  # 只比基线；--dir <run> 指定目录，--update 重写基线
npm run test:ui:baseline            # 有意新增场景/断言后更新基线

node tools/e2e/checks/run.mjs --only=project-dialog   # 只跑名字含 project-dialog 的场景
node tools/e2e/checks/run.mjs --inject-bug            # 注入 2026-11-09 的旧缺陷，验证断言真能抓到
node tools/e2e/checks/run.mjs --headed --keep         # 有头调试、保留 Chrome 临时目录
```

CDP 运行器不需要额外 npm 依赖：用 Node 24 自带的 `WebSocket`，自动起静态服务、自动找 Chrome，不需要 `puppeteer`、也不需要另开 `http.server`。产物在仓库内 `runs/ui-checks/<YYYYMMDD-HHMMSS>/`：`metrics.json`（逐条断言结果，供脚本比对）+ 每个场景一张 PNG，不入库。运行器退出码为 0=通过、1=断言失败、2=环境不具备。

场景定义以 `checks/scenarios.mjs` 为准。覆盖书库导入与筛选、学习项目、设置、观测、阅读器翻页和排版、知识面板和章节练习，以及 Android 配置下的轻量助手入口。各日期的场景和断言计数见[版本验收](../../docs/releases/v0.1.0.md#本仓交接验证)。

指标基线：`npm run test:ui` 最后一步会读最新一次 `metrics.json`，与 `checks/metrics-baseline.json` 比场景数、断言数、失败数、软警告、步骤失败、页面报错与视口清单。断言数掉下基线、出现失败或页面报错都会 exit 1；`--inject-bug` 的预期失败不参与比对。本机全量门可直接跑 `bash scripts/check-all.sh`（边界 → 对比度 → 类型 → 单测 → UI + 基线）。

> `checks/` 目录与根 `package.json` 的 `test:ui` 已入库（2026-11-15）；干净检出即可运行。

### 手动走查

```bash
npm run demo
```

打开 `http://127.0.0.1:4173`，通过 `window.__GLOSSA_DEBUG__` 检查状态：

- `state`：书库、书籍、标注、设置
- `books`：当前 mock 书库
- `seed`：本次注入的种子数据
- `reset()` / `resetAll()`：清空内存状态（刷新页面也可）

## 断言能拦什么

`checks/scenarios.mjs` 里的每条断言对应一类真实缺陷：

| kind | 拦的缺陷 |
|---|---|
| `text` | 字段空白、文案没渲染、占位符顶替真实数据 |
| `noZeroWidth` / `notClipped` | 元素被压成 0 宽、文字被裁切（本次书名消失） |
| `noOverflow` / `contained` / `pageNoOverflow` | 行内横向溢出、元素跑出容器、整页横滚 |
| `order` | 复选框顺序错位、操作按钮移位 |
| `clickable` | 按钮被浮层/遮罩压住，点不到 |
| `contrast` | 前景背景对比度低于 4.5:1 |
| `count` | 列表条数与数据不符 |
| `custom` | 状态联动（选中后名称自动填充等） |

新增界面缺陷时，先在 `scenarios.mjs` 补一条能复现的断言，再修代码；`--inject-bug` 用来验证断言不是空转。

## 已验证的检查路径

自动（`checks/run.mjs`）：

- 书库网格 / 列表 / 空库：书名有字且不被压成 0 宽/裁切、列表作者列有内容、卡片可点、整页无横滚
- 学习总览：项目卡、目标、书脊数量、下一步入口
- 新建项目对话框与「调整目标与书单」：书单每行书名非空且非 0 宽、不溢出、复选框在书名前、选中/取消选中状态联动
- 三档宽度：1280 / 768 / 390 下同一组断言
- 导入链路：TXT 选择后出现编码/分章预览与章节、确认导入后自动打开新书；文档导入两种打开方式可见、确认后打开；图片书显示页数/缩略图/书名并可确认导入
- 网盘导入：对话框、分享链接输入、关闭按钮可用；底部按钮不得被说明文字挤成竖排
- 命令面板：打开后命令列表非空，输入「设置」收敛结果，Esc 关闭，回车真正打开阅读设置
- 脚注：目录跳到第四章后，经 CDP 盒模型点击正文里的 noteref，脚注弹层出现且正文正确（`clickDom` 步骤可穿透闭合影子 DOM）
- 设置整页：分区数量、导航项与主标题一致
- 阅读器交互：目录条目非空且可点、书签列表读取、书内搜索有命中、阅读设置分区与选项可关闭
- 文字排版：切到「竖排（右起）」后书内文档的 `<style>` 真的带 `writing-mode: vertical-rl !important`，切到「横排（右起）」带 `direction: rtl !important`；方向选项按两列排布（`domStyle` 断言读注入样式，`FLOW-07` 守选项行数）
- PDF：工具条出现、单页/双页按钮可点，切到双页后 `renderer.spread` 为 `auto`、翻页页码前进、无失败提示
- 指标基线：场景/断言数量不得低于 `metrics-baseline.json`，失败与页面报错必须为 0

手动：

- 导入 EPUB / TXT / GBK / PDF，打开后渲染与分页
- 书内搜索（EPUB/TXT/PDF，`Cmd/Ctrl+F`）
- 选区标注、笔记面板、批注自动保存与关闭前 flush
- 阅读设置（字号/行距/字体/主题）持久化
- `?` / `Cmd/Ctrl+/` 快捷键面板；Esc 关闭
- 无障碍基础项：44px 触控目标、可见焦点环、对比度 token

## 边界

- 该工装不启动 Rust/Tauri 进程，SQLite 迁移、备份恢复、崩溃恢复由 Rust 测试与人工验收覆盖。
- 断言只看「元素是否真实可见可点、状态是否联动」，不判断视觉美观；深色主题、动画中途状态、真实字体度量不在覆盖内。
- 只跑 Chromium（系统 Chrome / Chromium），WebKit 与真机浏览器未覆盖。
- 种子数据有限：目前是 4 本书 + 1 个项目的边界集，长书名、500 本、特殊字符尚未纳入。
- `out/` 已加入 `.gitignore`；生成物不要提交。
- 真实桌面 E2E（`tauri-driver` + WebDriverIO）尚未接入，见一期 TECHNICAL §8.7。
